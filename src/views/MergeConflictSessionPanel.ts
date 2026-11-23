import * as vscode from "vscode";
import * as path from "path";
import { GitOps } from "../git/operations";
import { buildWebviewShellHtml } from "./webviewHtml";
import { getErrorMessage } from "../utils/errors";
import { runWithNotificationProgress } from "../utils/notifications";
import type { MergeConflictFile } from "../types";
import type {
    MergeConflictSessionData,
    MergeConflictSessionFile,
} from "../webviews/react/merge-conflicts-session/types";

interface MergeConflictSessionLabels {
    sourceBranch?: string;
    targetBranch?: string;
}

interface MergeConflictSessionCallbacks {
    onOpenMergeConflict: (filePath: string) => Promise<void>;
    onConflictStateChanged: (resolvedPath?: string) => Promise<void>;
    onFinish: () => Promise<boolean>;
    onAbort: () => Promise<void>;
}

interface MergeConflictSessionContext {
    repoRoot?: string;
}

export class MergeConflictSessionPanel {
    private static currentPanel: MergeConflictSessionPanel | undefined;

    private readonly panel: vscode.WebviewPanel;
    private disposed = false;
    private sourceBranch = "incoming branch";
    private targetBranch = "current branch";
    private lastFiles: MergeConflictFile[] = [];
    private readonly sessionFiles = new Map<string, MergeConflictFile>();
    private replayedCommit?: string;

    private constructor(
        panel: vscode.WebviewPanel,
        private readonly extensionUri: vscode.Uri,
        private gitOps: GitOps,
        labels: MergeConflictSessionLabels,
        private callbacks: MergeConflictSessionCallbacks,
        private repoRoot?: string,
    ) {
        this.panel = panel;
        this.updateLabels(labels);

        panel.webview.html = this.getHtml(panel.webview);

        panel.webview.onDidReceiveMessage(async (msg) => {
            try {
                await this.handleMessage(msg);
            } catch (error) {
                if (!this.isAlive()) return;
                const message = getErrorMessage(error);
                vscode.window.showErrorMessage(message);
                try {
                    if (!this.isAlive()) return;
                    await this.panel.webview.postMessage({ type: "loadError", message });
                } catch {
                    // Panel may have been disposed between the active check and postMessage.
                }
            }
        });

        panel.onDidChangeViewState(({ webviewPanel }) => {
            if (webviewPanel.active) {
                void this.postSessionData().catch((error) => {
                    if (this.isAlive()) vscode.window.showErrorMessage(getErrorMessage(error));
                });
            }
        });

        panel.onDidDispose(() => {
            this.disposed = true;
            if (MergeConflictSessionPanel.currentPanel === this) {
                MergeConflictSessionPanel.currentPanel = undefined;
            }
        });
    }

    static async open(
        extensionUri: vscode.Uri,
        gitOps: GitOps,
        labels: MergeConflictSessionLabels,
        callbacks: MergeConflictSessionCallbacks,
        sessionContext: MergeConflictSessionContext = {},
    ): Promise<void> {
        const existing = MergeConflictSessionPanel.currentPanel;
        if (existing && !existing.disposed) {
            existing.updateSession(gitOps, labels, callbacks, sessionContext);
            existing.panel.reveal(vscode.ViewColumn.Active);
            await existing.postSessionData();
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            "intelligit.mergeConflictSession",
            "Conflicts",
            vscode.ViewColumn.Active,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [vscode.Uri.joinPath(extensionUri, "dist")],
            },
        );

        const instance = new MergeConflictSessionPanel(
            panel,
            extensionUri,
            gitOps,
            labels,
            callbacks,
            sessionContext.repoRoot,
        );
        MergeConflictSessionPanel.currentPanel = instance;
        await instance.postSessionData();
    }

    static async refreshIfOpen(
        options: { resolvedPath?: string; repoRoot?: string } = {},
    ): Promise<void> {
        const existing = MergeConflictSessionPanel.currentPanel;
        if (!existing || existing.disposed) return;
        if (options.repoRoot && existing.repoRoot && existing.repoRoot !== options.repoRoot) return;
        await existing.postSessionData({ resolvedPath: options.resolvedPath });
    }

    static isOpen(repoRoot?: string): boolean {
        const panel = MergeConflictSessionPanel.currentPanel;
        if (!panel || panel.disposed) return false;
        return !repoRoot || !panel.repoRoot || panel.repoRoot === repoRoot;
    }

    private updateLabels(labels: MergeConflictSessionLabels): void {
        const source = labels.sourceBranch?.trim();
        const target = labels.targetBranch?.trim();
        this.sourceBranch = source || this.sourceBranch;
        this.targetBranch = target || this.targetBranch;
    }

    private updateCallbacks(callbacks: MergeConflictSessionCallbacks): void {
        this.callbacks = callbacks;
    }

    private updateSession(
        gitOps: GitOps,
        labels: MergeConflictSessionLabels,
        callbacks: MergeConflictSessionCallbacks,
        sessionContext: MergeConflictSessionContext,
    ): void {
        this.gitOps = gitOps;
        this.repoRoot = sessionContext.repoRoot;
        this.sourceBranch = "incoming branch";
        this.targetBranch = "current branch";
        this.updateLabels(labels);
        this.updateCallbacks(callbacks);
        this.replayedCommit = undefined;
        this.resetFiles();
    }

    private resetFiles(): void {
        this.lastFiles = [];
        this.sessionFiles.clear();
    }

    private async handleMessage(msg: { type?: unknown; filePath?: unknown; replayedCommit?: unknown }): Promise<void> {
        const type = typeof msg.type === "string" ? msg.type : "";
        switch (type) {
            case "ready":
            case "refresh":
                await this.postSessionData();
                return;

            case "openMerge": {
                const filePath = this.getFilePath(msg.filePath);
                if (!filePath) return;
                const file = this.lastFiles.find(item => item.path === filePath);
                if (!file) return;
                if (file.code === "DU" || file.code === "UD") {
                    await this.resolveDeletionConflict(file);
                    await this.postSessionData();
                    return;
                }
                await this.callbacks.onOpenMergeConflict(filePath);
                await this.postSessionData({ selectedPath: filePath });
                return;
            }

            case "keepUpstream":
            case "keepLocalCommit":
            case "acceptYours":
            case "acceptTheirs": {
                const filePath = this.getFilePath(msg.filePath);
                if (!filePath) return;
                const rebaseAction = type === "keepUpstream" || type === "keepLocalCommit";
                if (rebaseAction && (!(await this.gitOps.isRebaseInProgress()) ||
                    msg.replayedCommit !== await this.gitOps.getReplayedCommitHash())) {
                    await this.postSessionData();
                    return;
                }
                const side = type === "acceptYours" || type === "keepUpstream" ? "ours" : "theirs";
                await runWithNotificationProgress(
                    `Accepting ${side} for ${filePath}...`,
                    async () => {
                        await this.gitOps.acceptConflictSide(filePath, side);
                    },
                );
                await this.callbacks.onConflictStateChanged(filePath);
                await this.postSessionData({ resolvedPath: filePath });
                return;
            }

            case "acceptAndFinish": {
                if ((await this.gitOps.getConflictFilesDetailed()).length > 0) return;
                if (await this.callbacks.onFinish()) this.panel.dispose();
                else await this.postSessionData();
                return;
            }

            case "close":
                this.panel.dispose();
                return;

            case "abort": {
                const gitOps = this.gitOps;
                const operation = await gitOps.getConflictOperation();
                if (!operation) {
                    this.panel.dispose();
                    return;
                }
                const confirm = await vscode.window.showWarningMessage(
                    `Abort ${operation}?`,
                    { modal: true },
                    "Abort",
                );
                if (confirm !== "Abort") return;
                if (!this.isAlive() || this.gitOps !== gitOps || await gitOps.getConflictOperation() !== operation) return;
                await runWithNotificationProgress(`Aborting ${operation}...`, async () => {
                    if (operation === "rebase") await gitOps.abortRebase();
                    else await gitOps.abortMerge();
                });
                await this.callbacks.onAbort();
                vscode.window.showInformationMessage(operation === "rebase" ? "Rebase aborted." : "Merge aborted.");
                this.panel.dispose();
                return;
            }

            default:
                return;
        }
    }

    private getFilePath(value: unknown): string | null {
        return typeof value === "string" && value.length > 0 ? value : null;
    }

    private async resolveDeletionConflict(file: MergeConflictFile): Promise<void> {
        if (!this.repoRoot) return;
        const gitOps = this.gitOps;
        const replayedCommit = this.replayedCommit;
        const uri = vscode.Uri.file(path.join(this.repoRoot, file.path));
        const deletedBy = file.code === "DU" ? "current" : "incoming";
        const choice = await vscode.window.showWarningMessage(
            `The ${deletedBy} side deleted ${file.path}. Keep the working copy or delete the file?`,
            { modal: true }, "Keep Working File", "Delete File",
        );
        if ((choice !== "Keep Working File" && choice !== "Delete File") || !this.isAlive() || gitOps !== this.gitOps) return;
        if (replayedCommit && replayedCommit !== await gitOps.getReplayedCommitHash()) return;
        const conflicts = await gitOps.getConflictFilesDetailed();
        if (!conflicts.some(item => item.path === file.path && item.code === file.code)) return;
        if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.toString() === uri.toString())) {
            vscode.window.showWarningMessage(`Save or discard your edits to ${file.path} before resolving it.`);
            return;
        }
        // Pass a literal Git pathspec, even for names containing brackets or asterisks.
        const pathspec = `:(literal)${file.path}`;
        if (choice === "Keep Working File") {
            const stat = await vscode.workspace.fs.stat(uri);
            if (stat.type & vscode.FileType.Directory) throw new Error(`Expected a file at ${file.path}.`);
            await gitOps.stageFile(pathspec);
        } else {
            await gitOps.deleteFile(pathspec);
        }
        await this.callbacks.onConflictStateChanged(file.path);
    }

    private isAlive(): boolean {
        return !this.disposed;
    }

    private async postSessionData(
        options: {
            resolvedPath?: string;
            selectedPath?: string;
        } = {},
    ): Promise<void> {
        if (!this.isAlive()) return;
        const operation = await this.gitOps.getConflictOperation();
        const replayedCommit = operation === "rebase" ? await this.gitOps.getReplayedCommitHash() : undefined;
        const files = await this.gitOps.getConflictFilesDetailed();
        if (!this.isAlive()) return;
        if (replayedCommit !== this.replayedCommit) {
            this.resetFiles();
            this.replayedCommit = replayedCommit;
        }
        const previousFiles = this.lastFiles;
        for (const file of files) {
            this.sessionFiles.set(file.path, file);
        }

        const selectedPath =
            options.selectedPath ??
            this.pickNextSelectedPath(files, previousFiles, options.resolvedPath);
        this.lastFiles = files;
        const unresolvedPaths = new Set(files.map((file) => file.path));
        const sessionFiles: MergeConflictSessionFile[] = Array.from(this.sessionFiles.values()).map(
            (file) => ({ ...file, resolved: !unresolvedPaths.has(file.path) }),
        );

        const data: MergeConflictSessionData = {
            operation,
            replayedCommit,
            sourceBranch: this.sourceBranch,
            targetBranch: this.targetBranch,
            files: sessionFiles,
            selectedPath,
        };

        if (!this.isAlive()) return;
        await this.panel.webview.postMessage({ type: "setSessionData", data });
    }

    private getHtml(webview: vscode.Webview): string {
        return buildWebviewShellHtml({
            extensionUri: this.extensionUri,
            webview,
            scriptFile: "webview-mergeconflictsession.js",
            styleFiles: ["webview-mergeconflictsession.css"],
            title: "Conflicts",
        });
    }

    private pickNextSelectedPath(
        files: MergeConflictFile[],
        previousFiles: MergeConflictFile[],
        resolvedPath?: string,
    ): string | null {
        if (!resolvedPath) return null;
        if (files.some((file) => file.path === resolvedPath)) return resolvedPath;

        const previousIndex = previousFiles.findIndex((file) => file.path === resolvedPath);
        if (previousIndex < 0) return files[0]?.path ?? null;

        const remaining = new Set(files.map((file) => file.path));
        for (let i = previousIndex + 1; i < previousFiles.length; i++) {
            const path = previousFiles[i]?.path;
            if (path && remaining.has(path)) return path;
        }
        for (let i = 0; i < previousIndex; i++) {
            const path = previousFiles[i]?.path;
            if (path && remaining.has(path)) return path;
        }
        return files[0]?.path ?? null;
    }
}
