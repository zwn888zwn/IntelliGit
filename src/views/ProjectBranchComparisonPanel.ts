import * as vscode from "vscode";
import { resolveBranchChanges } from "../services/branchComparison";
import type { ProjectComparisonFile, ProjectComparisonTarget } from "../types";
import type { RepositoryEntry } from "../services/RepositoryContextService";
import {
    getDiffRefFromUri,
    getDiffOriginalFilePathFromUri,
    getProjectComparisonIdFromUri,
    getRepoRelativeFilePathFromUri,
    openBranchComparisonFileDiff,
} from "../services/diffService";
import { openBranchComparisonChanges } from "../services/multiDiffService";
import { getErrorMessage } from "../utils/errors";
import { buildWebviewShellHtml } from "./webviewHtml";
import { IconThemeService } from "./shared";
import type {
    ProjectComparisonInbound,
    ProjectComparisonOutbound,
    ProjectComparisonViewState,
} from "../webviews/react/project-comparison/types";
import type { DiffNavigationState } from "./CommitPanelViewProvider";

export class ProjectBranchComparisonPanel implements vscode.WebviewViewProvider, vscode.Disposable {
    static readonly viewType = "intelligit.projectBranchComparison";
    private view?: vscode.WebviewView;
    private readonly sessions: Comparison[] = [];
    private nextId = 1;
    private displayed?: Comparison;
    private active?: Comparison;
    private readonly icons: IconThemeService;

    constructor(private readonly extensionUri: vscode.Uri, readonly navigationChanged: () => void) {
        this.icons = new IconThemeService(extensionUri);
    }

    resolveWebviewView(view: vscode.WebviewView): void {
        this.view = view;
        this.displayed = undefined;
        const { webview } = view;
        webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist")],
        };
        this.icons.attachWebview(webview);
        this.updateBadge();
        webview.onDidReceiveMessage((message: ProjectComparisonOutbound) => {
            if (this.view !== view) return;
            return this.receive(message).catch(error => {
                void vscode.window.showErrorMessage(getErrorMessage(error));
            });
        });
        view.onDidChangeVisibility(() => {
            if (this.view === view && view.visible) void this.render();
        });
        view.onDidDispose(() => {
            if (this.view !== view) return;
            this.view = undefined;
            this.displayed = undefined;
            this.icons.dispose();
        });
        webview.html = buildWebviewShellHtml({
            extensionUri: this.extensionUri, webview, scriptFile: "webview-projectcomparison.js",
            title: "Branch Comparisons",
        });
    }

    async open(repository: RepositoryEntry, branchName: string, target: ProjectComparisonTarget): Promise<void> {
        let item = this.sessions.find(session => session.repository.root === repository.root &&
            session.branchName === branchName && session.target.kind === target.kind &&
            session.target.label === target.label && !!session.target.fromMergeBase === !!target.fromMergeBase);
        if (!item) {
            item = new Comparison(this, String(this.nextId++), repository, branchName, target);
            this.sessions.push(item);
        }
        this.active = item;
        this.updateBadge();
        this.navigationChanged();
        void item.refresh();
        void this.render();
        if (this.view) this.view.show(false);
        else await vscode.commands.executeCommand(ProjectBranchComparisonPanel.viewType + ".focus");
    }

    private updateBadge(): void {
        if (!this.view) return;
        const value = this.sessions.length;
        this.view.badge = value ? { value, tooltip: value === 1 ? "1 comparison" : `${value} comparisons` } : undefined;
    }

    private async receive(message: ProjectComparisonOutbound): Promise<void> {
        if (message.type === "ready") return this.render();
        if (message.type === "newComparison") {
            const command = message.committed
                ? "intelligit.compareCurrentBranchWithBranch" : "intelligit.compareProjectWithBranch";
            await vscode.commands.executeCommand(command, this.active?.repository.uri);
            return;
        }
        if (message.type === "activate" || message.type === "close") {
            const index = this.sessions.findIndex(item => item.id === message.id);
            if (index < 0) return;
            const item = this.sessions[index];
            if (message.type === "close") {
                item.dispose();
                this.sessions.splice(index, 1);
                if (this.active === item) this.active = this.sessions[index] ?? this.sessions[index - 1];
                this.updateBadge();
            } else {
                this.active = item;
            }
            this.navigationChanged();
            return this.render();
        }
        const session = this.active;
        if (!session || message.id !== session.id) return;
        switch (message.type) {
            case "viewState": session.viewState = message.state; break;
            case "refresh": await session.refresh(); break;
            case "openDiff": await session.openFile(message.path); break;
            case "openAllDiffs": await session.openAll(); break;
        }
    }

    getActivePanel(): Comparison | undefined { return this.active; }

    syncActiveEditor(editor: vscode.TextEditor | undefined): void {
        const uri = editor?.document.uri;
        if (!uri) return;
        const session = this.active?.getFileForUri(uri) ? this.active
            : this.sessions.find(item => item.getFileForUri(uri));
        if (!session) return;
        const changed = this.active !== session;
        this.active = session;
        session.syncActiveEditor(editor);
        if (changed) void this.render();
    }

    post(session: Comparison, message: ProjectComparisonInbound): void {
        // During a switch the old tree can still be visible while icons resolve.
        if (this.active === session && this.displayed === session) void this.view?.webview.postMessage(message);
    }

    async render(): Promise<void> {
        const view = this.view;
        if (!view) return;
        const session = this.active;
        if (!session) {
            this.displayed = undefined;
            void view.webview.postMessage({ type: "empty" });
            return;
        }
        const files = session.files;
        const current = () => view === this.view && session === this.active && files === session.files;
        await this.icons.initIconThemeData();
        if (!current()) return;
        const decorated = await this.icons.decorateProjectComparisonFiles(files);
        const folderIconsByName = await this.icons.getFolderIconsByProjectComparisonFiles(files);
        if (!current()) return;
        const { folderIcons, iconFonts } = this.icons.getThemeData();
        const { target, displayRef, comparisonTarget, repository } = session;
        this.displayed = session;
        this.post(session, {
            type: "update",
            id: session.id,
            tabs: this.sessions.map(item => ({
                id: item.id, repo: item.repository.info.name,
                label: `${item.branchName} ${item.target.fromMergeBase ? "…" : "↔"} ${item.target.label}`,
            })),
            branchName: displayRef,
            targetLabel: comparisonTarget.label,
            scopeLabel: target.fromMergeBase
                ? target.kind === "working-tree" ? "从共同祖先比较 · 包含未提交修改" : "本分支已提交改动 · 不含工作区修改"
                : undefined,
            repository: repository.info,
            files: decorated,
            folderIcon: folderIcons.folderIcon,
            folderExpandedIcon: folderIcons.folderExpandedIcon,
            folderIconsByName,
            iconFonts,
            viewState: session.viewState ?? null,
            refreshing: session.refreshing,
        });
        if (session.lastError) this.post(session, { type: "error", message: session.lastError });
    }

    dispose(): void {
        this.view = undefined;
        this.displayed = undefined;
        for (const session of this.sessions) session.dispose();
        this.sessions.length = 0;
        this.active = undefined;
        this.icons.dispose();
    }
}

class Comparison {
    files: ProjectComparisonFile[] = [];
    private activeFile: ProjectComparisonFile | null = null;
    lastError: string | null = null;
    private disposed = false;
    private diffRequest = 0;
    private refreshRequest = 0;
    refreshing = true;
    private comparisonRef: string;
    comparisonTarget: ProjectComparisonTarget;
    displayRef: string;
    viewState?: ProjectComparisonViewState;

    constructor(
        private readonly owner: ProjectBranchComparisonPanel,
        readonly id: string,
        readonly repository: RepositoryEntry,
        readonly branchName: string,
        readonly target: ProjectComparisonTarget,
    ) {
        this.comparisonRef = branchName;
        this.displayRef = branchName;
        this.comparisonTarget = target;
    }

    dispose(): void {
        this.disposed = true;
        this.refreshRequest++;
        this.diffRequest++;
    }

    async refresh(): Promise<void> {
        if (this.disposed) return;
        this.refreshing = true;
        this.owner.post(this, { type: "refreshing", active: true });
        const request = ++this.refreshRequest;
        ++this.diffRequest;
        try {
            let ref = this.branchName;
            let target = this.target;
            let displayRef = this.branchName;
            if (target.fromMergeBase) {
                const snapshot = await resolveBranchChanges(this.repository.executor, this.branchName);
                ref = snapshot.base;
                target = target.kind === "current-branch"
                    ? { kind: "current-branch", ref: snapshot.head, label: `HEAD ${snapshot.head.slice(0, 8)} · 本分支已提交改动` }
                    : { kind: "working-tree", label: "Working Tree" };
                displayRef = `${this.branchName} 共同祖先 ${snapshot.base.slice(0, 8)}`;
            }
            const files = await this.repository.gitOps.getBranchComparisonFiles(ref, target);
            if (this.disposed || request !== this.refreshRequest) return;
            this.comparisonRef = ref;
            this.comparisonTarget = target;
            this.displayRef = displayRef;
            this.files = files;
            this.lastError = null;
            if (this.activeFile && !files.some((file) => file.path === this.activeFile?.path)) {
                this.setActiveFile(null);
            }
            if (this.owner.getActivePanel() === this) await this.owner.render();
            if (this.disposed || request !== this.refreshRequest) return;
            if (this.target.fromMergeBase && this.activeFile && this.owner.getActivePanel() === this) {
                const selected = files.find((file) => file.path === this.activeFile?.path);
                if (selected) await this.openFileDiff(selected);
            }
        } catch (error) {
            if (request !== this.refreshRequest || this.disposed) return;
            this.files = [];
            this.setActiveFile(null);
            this.lastError = getErrorMessage(error);
            if (this.owner.getActivePanel() === this) {
                void vscode.window.showErrorMessage(this.lastError);
                await this.owner.render();
            }
        } finally {
            if (request === this.refreshRequest) {
                this.refreshing = false;
                this.owner.post(this, { type: "refreshing", active: false });
            }
        }
    }

    async openFile(path: string): Promise<void> {
        const file = this.files.find(item => item.path === path);
        if (file) await this.openFileDiff(file);
    }

    async openAll(): Promise<void> {
        if (!this.files.length) return;
        await openBranchComparisonChanges(this.files, this.comparisonRef, this.comparisonTarget,
            this.repository.root, this.repository.executor, this.displayRef);
    }

    private async openFileDiff(file: ProjectComparisonFile): Promise<void> {
        const request = ++this.diffRequest;
        const current = () => !this.disposed && this.owner.getActivePanel() === this && request === this.diffRequest;
        if (!current()) return;
        await openBranchComparisonFileDiff(
            file, this.comparisonRef, this.comparisonTarget,
            this.repository.root, this.repository.gitOps, this.repository.executor,
            vscode.ViewColumn.Active, this.id,
            async (original, modified, title) => {
                if (current()) await vscode.commands.executeCommand("vscode.diff", original, modified, title,
                    { viewColumn: vscode.ViewColumn.Active, preview: true });
            },
            this.displayRef,
        );
        if (current()) this.setActiveFile(file);
    }

    private setActiveFile(file: ProjectComparisonFile | null): void {
        this.activeFile = file;
        if (this.viewState) this.viewState.activePath = file?.path ?? null;
        this.owner.post(this, { type: "setActiveFile", path: file?.path ?? null });
        this.owner.navigationChanged();
    }

    private getAdjacentFile(
        direction: "next" | "previous",
        activeFile: ProjectComparisonFile | null = this.activeFile,
    ): ProjectComparisonFile | null {
        if (this.files.length === 0) return null;
        if (!activeFile) {
            return direction === "next" ? this.files[0] : this.files[this.files.length - 1];
        }
        const currentIndex = this.files.findIndex((file) => file.path === activeFile.path);
        if (currentIndex < 0) {
            return direction === "next" ? this.files[0] : this.files[this.files.length - 1];
        }
        const nextIndex = direction === "next" ? currentIndex + 1 : currentIndex - 1;
        return this.files[nextIndex] ?? null;
    }

    syncActiveEditor(editor: vscode.TextEditor | undefined): void {
        const file = this.getFileForUri(editor?.document.uri);
        if (file && file.path !== this.activeFile?.path) {
            this.setActiveFile(file);
            return;
        }
        this.owner.navigationChanged();
    }

    async navigateFile(direction: "next" | "previous"): Promise<void> {
        const target = this.getAdjacentFile(direction);
        if (!target) return;
        await this.openFileDiff(target);
    }

    async getDiffNavigationState(
        editor: vscode.TextEditor | null | undefined = undefined,
    ): Promise<DiffNavigationState> {
        if (editor === null) {
            return {
                active: false,
                hasPrevious: false,
                hasNext: false,
                currentFile: 0,
                totalFiles: 0,
            };
        }
        const activeFile = editor ? this.getFileForUri(editor.document.uri) : this.activeFile;
        const currentIndex = activeFile
            ? this.files.findIndex((file) => file.path === activeFile.path)
            : -1;
        if (currentIndex < 0) {
            return {
                active: false,
                hasPrevious: false,
                hasNext: false,
                currentFile: 0,
                totalFiles: 0,
            };
        }
        return {
            active: true,
            hasPrevious: currentIndex > 0,
            hasNext: currentIndex < this.files.length - 1,
            currentFile: currentIndex + 1,
            totalFiles: this.files.length,
        };
    }

    getFileForUri(uri: vscode.Uri | undefined): ProjectComparisonFile | null {
        const path = this.getProjectComparisonPathFromUri(uri);
        if (!path) return null;
        return this.files.find((file) => file.path === path || file.oldPath === path) ?? null;
    }

    private getProjectComparisonPathFromUri(uri: vscode.Uri | undefined): string | null {
        if (!uri) return null;
        if (uri.scheme === "file") {
            if (this.target.kind !== "working-tree") return null;
            // The working side can be shared with Commit or another branch
            // comparison. Only the original side identifies the owning panel.
            const input = vscode.window.tabGroups.activeTabGroup?.activeTab?.input;
            if (input && (!(input instanceof vscode.TabInputTextDiff) ||
                input.modified.toString() !== uri.toString() ||
                getProjectComparisonIdFromUri(input.original) !== this.id)) return null;
            return getRepoRelativeFilePathFromUri(uri, this.repository.root);
        }
        const ref = getDiffRefFromUri(uri);
        const targetRef = this.comparisonTarget.kind === "current-branch" ? this.comparisonTarget.ref ?? "HEAD" : "working-tree";
        if (ref !== this.comparisonRef && ref !== targetRef) return null;
        if (getProjectComparisonIdFromUri(uri) !== this.id) return null;
        return getDiffOriginalFilePathFromUri(uri);
    }
}
