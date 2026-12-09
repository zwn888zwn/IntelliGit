// Auto-refresh service extracted from extension.ts.
// Manages debounced light (commit panel only) and full
// (branches + graph + panel + conflicts) refresh cycles,
// plus file system watchers on the .git directory.

import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { GitOps } from "../git/operations";
import type { Branch } from "../types";
import { CommitGraphViewProvider } from "../views/CommitGraphViewProvider";
import { CommitPanelViewProvider } from "../views/CommitPanelViewProvider";
import { MergeConflictsTreeProvider } from "../views/MergeConflictsTreeProvider";

export interface RefreshServiceDeps {
    gitOps: GitOps;
    commitGraph: CommitGraphViewProvider;
    commitPanel: CommitPanelViewProvider;
    mergeConflicts: MergeConflictsTreeProvider;
    mergeConflictsView: vscode.TreeView<unknown>;
    onBranchesUpdated: (branches: Branch[]) => Promise<void> | void;
    onMergeConflictsRefreshed?: () => Promise<void>;
    onMergeConflictsDetected?: (count: number) => Promise<void>;
}

export class RefreshService implements vscode.Disposable {
    private conflictRefreshPending = false;
    private lightTimer: ReturnType<typeof setTimeout> | undefined;
    private fullTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly fsWatchers: fs.FSWatcher[] = [];
    private readonly disposables: vscode.Disposable[] = [];
    private readonly gitWatcherDisposables: vscode.Disposable[] = [];
    private lastConflictCount: number | undefined;

    constructor(
        private readonly deps: RefreshServiceDeps,
        private repoRoots: string[] = [],
    ) {}

    updateRepositoryRoots(repoRoots: string[]): void {
        const normalized = [...repoRoots].sort();
        if (
            this.repoRoots.length === normalized.length &&
            this.repoRoots.every((value, index) => value === normalized[index])
        ) {
            return;
        }
        this.repoRoots = normalized;
        this.disposeGitDirWatchers();
        this.registerGitDirWatchers();
    }

    async refreshMergeConflicts(): Promise<void> {
        const count = await this.deps.mergeConflicts.refresh();
        const previousCount = this.lastConflictCount;
        this.lastConflictCount = count;
        this.deps.mergeConflictsView.description = count > 0 ? `${count}` : "";
        await vscode.commands.executeCommand(
            "setContext",
            "intelligit.hasMergeConflicts",
            count > 0,
        );
        if (count > 0 && (previousCount === undefined || previousCount === 0)) {
            await this.deps.onMergeConflictsDetected?.(count);
        }
    }

    async refreshConflictUi(): Promise<void> {
        await this.deps.commitPanel.refresh();
        await this.refreshMergeConflicts();
    }

    async refreshAll(): Promise<void> {
        await vscode.commands.executeCommand("intelligit.refresh");
    }

    debouncedLightRefresh(refreshConflicts = false): void {
        this.conflictRefreshPending ||= refreshConflicts;
        if (this.lightTimer) clearTimeout(this.lightTimer);
        this.lightTimer = setTimeout(() => {
            const refreshConflicts = this.conflictRefreshPending;
            this.conflictRefreshPending = false;
            void (async () => {
                await this.deps.commitPanel.refresh();
                if (refreshConflicts) {
                    await this.refreshMergeConflicts();
                    await this.deps.onMergeConflictsRefreshed?.();
                }
            })().catch((err) => {
                console.error("[IntelliGit] Light refresh failed:", err);
            });
        }, 300);
    }

    debouncedFullRefresh(): void {
        if (this.fullTimer) clearTimeout(this.fullTimer);
        this.fullTimer = setTimeout(() => {
            void (async () => {
                const branches = await this.deps.gitOps.getBranches();
                await this.deps.onBranchesUpdated(branches);
                this.deps.commitGraph.setBranches(branches);
                await this.deps.commitGraph.refresh();
                await this.deps.commitPanel.refresh();
                await this.refreshMergeConflicts();
                await this.deps.onMergeConflictsRefreshed?.();
            })().catch((err) => {
                console.error("[IntelliGit] Full refresh failed:", err);
            });
        }, 500);
    }

    registerFileWatchers(): void {
        const handler = () => this.debouncedLightRefresh();

        this.disposables.push(
            vscode.workspace.onDidChangeTextDocument(handler),
            vscode.workspace.onDidSaveTextDocument(handler),
            vscode.workspace.onDidCreateFiles(handler),
            vscode.workspace.onDidDeleteFiles(handler),
            vscode.workspace.onDidRenameFiles(handler),
        );

        this.registerGitDirWatchers();
    }

    private resolveGitDir(repoRoot: string): string {
        const dotGit = path.join(repoRoot, ".git");
        try {
            const stat = fs.statSync(dotGit);
            if (stat.isFile()) {
                const content = fs.readFileSync(dotGit, "utf8").replace(/[\r\n]+$/, "");
                if (content.startsWith("gitdir: ") && content.length > "gitdir: ".length) {
                    const gitDir = content.slice("gitdir: ".length);
                    return path.isAbsolute(gitDir) ? gitDir : path.resolve(repoRoot, gitDir);
                }
            }
        } catch {
            // Fall through to default
        }
        return dotGit;
    }

    private resolveCommonGitDir(gitDir: string): string {
        try {
            const commonDir = fs.readFileSync(path.join(gitDir, "commondir"), "utf8").replace(/[\r\n]+$/, "");
            if (commonDir) {
                return path.isAbsolute(commonDir)
                    ? commonDir
                    : path.resolve(gitDir, commonDir);
            }
        } catch {
            // Normal repositories keep refs in gitDir and have no commondir file.
        }
        return gitDir;
    }

    private registerGitDirWatchers(): void {
        const watchedWorktreeRoots = new Set<string>();
        const gitStateFiles = new Set([
            "HEAD",
            "FETCH_HEAD",
            "packed-refs",
            "MERGE_HEAD",
            "REBASE_HEAD",
            "index",
        ]);

        for (const repoRoot of this.repoRoots) {
            const gitDir = this.resolveGitDir(repoRoot);
            const commonGitDir = this.resolveCommonGitDir(gitDir);
            if (!watchedWorktreeRoots.has(commonGitDir)) {
                try {
                    // Watch from the existing common directory so the first worktree
                    // is detected even before Git creates its worktrees directory.
                    const pattern = new vscode.RelativePattern(
                        vscode.Uri.file(commonGitDir),
                        "worktrees{,/**}",
                    );
                    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
                    const handler = (uri: vscode.Uri) => {
                        const filename = path.basename(uri.fsPath);
                        // Status refreshes can touch the index and its lock. The current
                        // worktree's index changes already have a light-refresh watcher.
                        if (filename === "index" || filename.endsWith(".lock")) return;
                        this.debouncedFullRefresh();
                    };
                    this.gitWatcherDisposables.push(
                        watcher.onDidChange(handler),
                        watcher.onDidCreate(handler),
                        watcher.onDidDelete(handler),
                        watcher,
                    );
                    // Dropping a non-top stash rewrites its shared reflog without moving refs/stash.
                    const stashLog = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(
                        vscode.Uri.file(commonGitDir), "logs/refs/stash",
                    ));
                    const refreshStash = () => this.debouncedLightRefresh();
                    this.gitWatcherDisposables.push(
                        stashLog.onDidCreate(refreshStash), stashLog.onDidChange(refreshStash),
                        stashLog.onDidDelete(refreshStash), stashLog,
                    );
                    this.watchReftable(commonGitDir);
                    watchedWorktreeRoots.add(commonGitDir);
                } catch {
                    /* common git dir may not be watchable */
                }
            }
            if (gitDir !== commonGitDir) this.watchReftable(gitDir);
            try {
                const dirWatcher = fs.watch(gitDir, (_event, filename) => {
                    if (!filename) {
                        this.debouncedFullRefresh();
                        return;
                    }
                    if (gitStateFiles.has(filename)) {
                        if (filename === "index") {
                            this.debouncedLightRefresh(true);
                        } else {
                            this.debouncedFullRefresh();
                        }
                    }
                });
                this.fsWatchers.push(dirWatcher);
            } catch {
                /* .git dir may not be watchable */
            }

            try {
                const refsPath = path.join(commonGitDir, "refs");
                if (process.platform === "linux") {
                    const pattern = new vscode.RelativePattern(vscode.Uri.file(refsPath), "**/*");
                    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
                    const handler = () => this.debouncedFullRefresh();
                    this.gitWatcherDisposables.push(
                        watcher.onDidChange(handler),
                        watcher.onDidCreate(handler),
                        watcher.onDidDelete(handler),
                        watcher,
                    );
                } else {
                    const refsWatcher = fs.watch(refsPath, { recursive: true }, () =>
                        this.debouncedFullRefresh(),
                    );
                    this.fsWatchers.push(refsWatcher);
                }
            } catch {
                /* refs dir may not exist yet or may not be watchable */
            }
        }
    }

    private watchReftable(gitDir: string): void {
        try {
            const tables = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(
                vscode.Uri.file(gitDir), "reftable/tables.list",
            ));
            const refresh = () => this.debouncedFullRefresh();
            this.gitWatcherDisposables.push(
                tables.onDidCreate(refresh), tables.onDidChange(refresh), tables.onDidDelete(refresh), tables,
            );
        } catch {
            /* the Git directory may not be watchable */
        }
    }

    dispose(): void {
        if (this.lightTimer) clearTimeout(this.lightTimer);
        if (this.fullTimer) clearTimeout(this.fullTimer);
        this.disposeGitDirWatchers();
        for (const watcher of this.fsWatchers) {
            watcher.close();
        }
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
    }

    private disposeGitDirWatchers(): void {
        for (const watcher of this.fsWatchers) {
            watcher.close();
        }
        this.fsWatchers.length = 0;
        for (const disposable of this.gitWatcherDisposables) {
            disposable.dispose();
        }
        this.gitWatcherDisposables.length = 0;
    }
}
