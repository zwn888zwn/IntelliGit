// WebviewViewProvider for the bottom panel commit graph.
// Loads the CommitGraphApp React app, handles pagination, branch filtering,
// and posts selected commit hashes back to the extension host.

import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { GitOps } from "../git/operations";
import { assertGitRelativePath } from "../git/pathEncoding";
import type {
    Branch,
    Commit,
    CommitDetail,
    GraphRefInfo,
    HistoryFilters,
    GitTag,
    GitWorktree,
    RepositoryContextInfo,
    ThemeFolderIconMap,
} from "../types";
import type {
    BranchAction,
    BranchPopupAction,
    CommitAction,
    CommitGraphOutbound,
    CommitGraphInbound,
    EditHistoryPrompt,
    BatchWorktreeRepo, BatchWorktreeRequest, BatchWorktreeResult,
    CreateWorktreePayload,
    OpenWorktreeDialogPayload,
    WorktreeGroups, WorktreePathPayload,
    WorktreeChatSummary,
} from "../webviews/react/commitGraphTypes";
import { getErrorMessage } from "../utils/errors";
import { IconThemeService } from "./shared";
import { registerThemeChangeListeners, disposeAll } from "./shared/themeListeners";
import { COMMIT_HISTORY_LOADING } from "../utils/constants";
import { buildWebviewShellHtml } from "./webviewHtml";
import type { RepositoryEntry } from "../services/RepositoryContextService";
import { listGitWorktrees } from "../services/worktreeService";
import { PipelineService } from "../services/pipelineService";

interface CommitGraphRefreshOptions {
    reset?: boolean;
}

export class CommitGraphViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = "intelligit.commitGraph";

    private view?: vscode.WebviewView;
    private readonly historyFilterFile?: string;
    private historyRoots: string[] | null = null;
    private currentBranch: string | null = null;
    private filterText = "";
    private filters: HistoryFilters = {};
    private authorsRequest = 0;
    private offset = 0;
    private loadingCommits = false;
    private webviewReady = false;
    private pendingRevealHash: string | null = null;
    private pendingBranchPopup = false;
    private requestSeq = 0;
    private historyDialogId = 0;
    private resolveHistoryDialog?: (message?: string) => void;
    private readonly PAGE_SIZE = 500;
    private repository?: RepositoryContextInfo | null;

    private branches: Branch[] = [];
    private branchSnapshotsByRoot: Record<string, Branch[]> = {};
    private worktreeSnapshotsByRoot: Record<string, GitWorktree[]> = {};
    private selectedCommitDetail: CommitDetail | null = null;
    private loadedCommits: Commit[] = [];
    private folderIconsByName: ThemeFolderIconMap = {};
    private branchFolderIconsByName: ThemeFolderIconMap = {};
    private commitDetailSeq = 0;
    private themeChangeDisposables: vscode.Disposable[] = [];
    private readonly iconTheme: IconThemeService;
    private readonly pipelines = new PipelineService();
    private pipelineTimer?: ReturnType<typeof setTimeout>;
    private pipelineSequence = 0;
    private forcePipelineRefresh = false;
    private pipelineCommitKeys = new Set<string>();
    private pipelineLinks = new Map<string, string>();

    private readonly _onCommitSelected = new vscode.EventEmitter<{ hash: string; repoRoot: string }>();
    readonly onCommitSelected = this._onCommitSelected.event;

    private readonly _onBranchFilterChanged = new vscode.EventEmitter<string | null>();
    readonly onBranchFilterChanged = this._onBranchFilterChanged.event;

    private readonly _onBranchAction = new vscode.EventEmitter<{
        action: BranchAction;
        branchName: string;
        repoRoot?: string;
        allRepositories?: boolean;
    }>();
    readonly onBranchAction = this._onBranchAction.event;

    private readonly _onBranchPopupAction = new vscode.EventEmitter<{
        action: BranchPopupAction;
        root?: string;
        refName?: string;
        allRepositories?: boolean;
    }>();
    readonly onBranchPopupAction = this._onBranchPopupAction.event;

    private readonly _onChooseWorktreeLocation = new vscode.EventEmitter<{
        currentLocation?: string;
    }>();
    readonly onChooseWorktreeLocation = this._onChooseWorktreeLocation.event;

    private readonly _onBatchWorktrees = new vscode.EventEmitter<BatchWorktreeRequest>();
    readonly onBatchWorktrees = this._onBatchWorktrees.event;

    private readonly _onCreateWorktree = new vscode.EventEmitter<CreateWorktreePayload>();
    readonly onCreateWorktree = this._onCreateWorktree.event;

    private readonly _onOpenWorktree = new vscode.EventEmitter<WorktreePathPayload>();
    readonly onOpenWorktree = this._onOpenWorktree.event;

    private readonly _onDeleteWorktree = new vscode.EventEmitter<WorktreePathPayload>();
    readonly onDeleteWorktree = this._onDeleteWorktree.event;

    private readonly _onCommitAction = new vscode.EventEmitter<{
        action: CommitAction;
        hash: string;
        repoRoot: string;
        hashes?: string[];
    }>();
    readonly onCommitAction = this._onCommitAction.event;

    private readonly _onOpenCommitFileDiff = new vscode.EventEmitter<{
        commitHash: string;
        filePath: string;
        repoRoot: string;
    }>();
    readonly onOpenCommitFileDiff = this._onOpenCommitFileDiff.event;
    private readonly _onOpenCommitChanges = new vscode.EventEmitter<{
        commitHash: string;
        repoRoot: string;
    }>();
    readonly onOpenCommitChanges = this._onOpenCommitChanges.event;

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly gitOps: GitOps,
        private readonly listRepositories: () => RepositoryEntry[] = () => [],
        private readonly getRepositoryByRoot: (root: string) => RepositoryEntry | null = () => null,
        storageUri?: vscode.Uri,
        private readonly loadWorktreeChats?: (paths: string[]) => Promise<Record<string, WorktreeChatSummary>>,
    ) {
        this.iconTheme = new IconThemeService(this.extensionUri);
        if (storageUri) {
            this.historyFilterFile = path.join(storageUri.fsPath, "history-filter.json");
            try {
                const { roots } = JSON.parse(fs.readFileSync(this.historyFilterFile, "utf8"));
                if (roots === null || (Array.isArray(roots) && roots.every(root => typeof root === "string"))) {
                    this.historyRoots = roots;
                }
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                    console.warn("IntelliGit could not read the history project filter.", error);
                }
            }
        }
    }

    resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ): void {
        this.stopPipelines();
        this.disposeThemeChangeDisposables();
        this.iconTheme.dispose();
        this.view = webviewView;
        this.webviewReady = false;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist")],
        };
        this.iconTheme.attachWebview(webviewView.webview);
        this.registerThemeChangeListeners();
        this.pipelines.configure(vscode.workspace.getConfiguration("intelligit").get("pipeline.providers", []));
        this.themeChangeDisposables.push(vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration("intelligit.log.showAllRefs")) {
                void this.refresh({ reset: true });
            }
            if (!event.affectsConfiguration("intelligit.pipeline.providers")) return;
            this.pipelines.configure(vscode.workspace.getConfiguration("intelligit").get("pipeline.providers", []));
            this.pipelineLinks.clear();
            this.postToWebview({ type: "setPipelineStatuses", reset: true, statuses: [] });
            this.refreshPipelines();
        }));
        this.themeChangeDisposables.push(webviewView.onDidChangeVisibility(() => {
            this.stopPipelines();
            if (webviewView.visible) this.refreshPipelines();
            else this.closeHistoryDialog();
        }));

        webviewView.onDidDispose(() => {
            if (this.view === webviewView) {
                this.stopPipelines();
                this.closeHistoryDialog();
                this.view = undefined;
                this.webviewReady = false;
                this.iconTheme.dispose();
                this.disposeThemeChangeDisposables();
            }
        });

        webviewView.webview.html = this.getHtml(webviewView.webview);

        webviewView.webview.onDidReceiveMessage(async (msg: CommitGraphOutbound) => {
            try {
                switch (msg.type) {
                    case "finishHistoryEdit":
                        if (msg.id === this.historyDialogId) this.closeHistoryDialog(typeof msg.message === "string" ? msg.message : undefined);
                        break;
                    case "getWorktreeChats": {
                        if (!this.loadWorktreeChats || !Array.isArray(msg.paths)) break;
                        const known = new Set(Object.values(this.worktreeSnapshotsByRoot).flat().map(tree => tree.path));
                        const paths = msg.paths.filter(location => known.has(location));
                        // A missing CLI must not interrupt Git operations or show an error popup.
                        const summaries = await this.loadWorktreeChats(paths).catch(() => ({}));
                        this.postToWebview({ type: "worktreeChats", requestId: msg.requestId, summaries });
                        break;
                    }
                    case "getTrackingPreview": {
                        if (msg.repoRoot !== this.repository?.root) break;
                        const snapshot = this.branchSnapshotsByRoot[msg.repoRoot] ?? [];
                        const branch = snapshot.find(item => !item.isRemote && item.name === msg.branchName);
                        const upstream = branch?.upstream && snapshot.find(item => item.name === branch.upstream);
                        if (branch && upstream) {
                            // Use the same local ref snapshot as the badge counts. Hover never fetches.
                            const preview = await this.getRepositoryEntry(msg.repoRoot).gitOps
                                .getBranchTrackingPreview(branch, upstream.hash).catch(() => undefined);
                            if (preview) this.postToWebview({ type: "trackingPreview", requestId: msg.requestId, preview });
                        }
                        break;
                    }
                    case "setPipelineCommits":
                        this.stopPipelines();
                        this.pipelineCommitKeys = new Set(msg.commits.map(({ repoRoot, hash }) => `${repoRoot}\u0000${hash}`));
                        if (this.pipelineCommitKeys.size > 0) {
                            this.pipelineTimer = setTimeout(() => this.refreshPipelines(), 250);
                        }
                        break;
                    case "commitLink":
                        await this.followCommitLink(msg);
                        break;
                    case "openPipeline": {
                        const url = this.pipelineLinks.get(`${msg.repoRoot}\u0000${msg.hash}`);
                        if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
                        break;
                    }
                    case "ready":
                        this.closeHistoryDialog();
                        this.webviewReady = true;
                        if (this.repository !== undefined) {
                            this.postToWebview({ type: "setRepositoryContext", repository: this.repository });
                        }
                        await this.iconTheme.initIconThemeData();
                        await this.sendBranches();
                        this.postToWebview({ type: "setSelectedBranch", branch: this.currentBranch });
                        this.postToWebview({ type: "setFilterText", text: this.filterText });
                        this.postToWebview({ type: "setHistoryFilters", filters: this.filters });
                        await this.loadInitial();
                        this.postCommitDetailState();
                        if (this.pendingRevealHash) {
                            const hash = this.pendingRevealHash;
                            this.pendingRevealHash = null;
                            await this.revealCommit(hash);
                        }
                        if (this.pendingBranchPopup) {
                            this.pendingBranchPopup = false;
                            this.postToWebview({ type: "openBranchPopup" });
                        }
                        break;
                    case "selectCommit":
                        if (msg.repoRoot) {
                            this._onCommitSelected.fire({ hash: msg.hash, repoRoot: msg.repoRoot });
                        } else {
                            this._onCommitSelected.fire(msg.hash as never);
                        }
                        break;
                    case "revealCommit":
                        await this.revealCommit(msg.hash);
                        break;
                    case "loadMore":
                        await this.loadMore();
                        break;
                    case "filterText":
                        await this.filterByText(msg.text);
                        break;
                    case "getHistoryAuthors":
                        await this.sendHistoryAuthors();
                        break;
                    case "chooseHistoryPath":
                        await this.chooseHistoryPath(msg.folder);
                        break;
                    case "filterHistory":
                        await this.filterHistory(msg.filters);
                        break;
                    case "filterBranch":
                        await this.filterByBranch(msg.branch, false);
                        break;
                    case "chooseProjectFilter":
                        await this.chooseProjectFilter();
                        break;
                    case "chooseBranchFilter":
                        await this.chooseBranchFilter();
                        break;
                    case "branchAction":
                        this._onBranchAction.fire({
                            action: msg.action,
                            branchName: msg.branchName,
                            repoRoot: msg.repoRoot,
                            allRepositories: msg.allRepositories,
                        });
                        break;
                    case "branchPopupAction":
                        if (msg.action === "switchRepository" && msg.root &&
                            this.getRepositories().some(entry => entry.root === msg.root)) {
                            const alreadyActive = this.repository?.root === msg.root;
                            if (alreadyActive && !this.currentBranch &&
                                this.historyRoots?.length === 1 && this.historyRoots[0] === msg.root) break;
                            this.setHistoryProjects([msg.root]);
                            this.setBranchFilter(null, false);
                            if (alreadyActive) {
                                await this.loadInitial();
                                break;
                            }
                            // Switching the active repository refreshes the graph with its new branches.
                        }
                        this._onBranchPopupAction.fire({
                            action: msg.action,
                            root: msg.root,
                            refName: msg.refName,
                            allRepositories: msg.allRepositories,
                        });
                        break;
                    case "chooseWorktreeLocation":
                        this._onChooseWorktreeLocation.fire({
                            currentLocation: msg.currentLocation,
                        });
                        break;
                    case "createBatchWorktrees":
                        this._onBatchWorktrees.fire(msg.request);
                        break;
                    case "createWorktree":
                        this._onCreateWorktree.fire(msg.payload);
                        break;
                    case "openWorktree":
                        this._onOpenWorktree.fire(msg.payload);
                        break;
                    case "deleteWorktree":
                        this._onDeleteWorktree.fire(msg.payload);
                        break;
                    case "commitAction":
                        if (msg.repoRoot) {
                            this._onCommitAction.fire({
                                action: msg.action,
                                hash: msg.hash,
                                repoRoot: msg.repoRoot,
                                hashes: msg.hashes,
                            });
                        } else {
                            this._onCommitAction.fire({
                                action: msg.action,
                                hash: msg.hash,
                            } as never);
                        }
                        break;
                    case "openCommitFileDiff":
                        if (msg.repoRoot) {
                            this._onOpenCommitFileDiff.fire({
                                commitHash: msg.commitHash,
                                filePath: msg.filePath,
                                repoRoot: msg.repoRoot,
                            });
                        } else {
                            this._onOpenCommitFileDiff.fire({
                                commitHash: msg.commitHash,
                                filePath: msg.filePath,
                            } as never);
                        }
                        break;
                    case "openCommitChanges":
                        if (msg.repoRoot) {
                            this._onOpenCommitChanges.fire({
                                commitHash: msg.commitHash,
                                repoRoot: msg.repoRoot,
                            });
                        }
                        break;
                }
            } catch (err) {
                const message = getErrorMessage(err);
                vscode.window.showErrorMessage(`Commit graph error: ${message}`);
                this.postToWebview({ type: "error", message });
            }
        });
    }

    setBranches(branches: Branch[]): void {
        this.branches = branches;
    }

    openBranchPopup(): void {
        if (!this.webviewReady) {
            this.pendingBranchPopup = true;
            return;
        }

        this.postToWebview({ type: "openBranchPopup" });
    }

    openBatchWorktrees(id: number, repos: BatchWorktreeRepo[], selectedRoots?: string[]): void {
        this.postToWebview({ type: "openBatchWorktrees", id, repos, selectedRoots });
    }

    setBatchWorktreeResult(result: BatchWorktreeResult): void {
        this.postToWebview({ type: "batchWorktreeResult", result });
    }

    openWorktreeDialog(payload: OpenWorktreeDialogPayload): void {
        this.postToWebview({ type: "openWorktreeDialog", payload });
    }

    setWorktreeLocationSelected(location: string): void {
        this.postToWebview({ type: "worktreeLocationSelected", location });
    }

    setWorktreeCreateResult(result: { success: true; path: string } | { success: false; message: string }): void {
        this.postToWebview(
            result.success
                ? { type: "worktreeCreateResult", success: true, path: result.path }
                : { type: "worktreeCreateResult", success: false, message: result.message },
        );
    }

    setRepositoryWorktrees(root: string, worktrees: GitWorktree[]): void {
        this.worktreeSnapshotsByRoot = {
            ...this.worktreeSnapshotsByRoot,
            [root]: worktrees,
        };
        this.postToWebview({
            type: "setRepositoryWorktrees",
            worktreesByRoot: this.worktreeSnapshotsByRoot,
        });
    }

    openWorktreesDialog(root?: string, groups?: WorktreeGroups): void {
        this.postToWebview(
            { type: "openWorktreesDialog", repoRoot: root, groups },
        );
    }

    setWorktreeDeleteResult(result: { success: true; path: string } | { success: false; message: string }): void {
        this.postToWebview(
            result.success
                ? { type: "worktreeDeleteResult", success: true, path: result.path }
                : { type: "worktreeDeleteResult", success: false, message: result.message },
        );
    }

    async editHistoryMessage(prompt: EditHistoryPrompt): Promise<string | undefined> {
        const view = this.view;
        if (!this.webviewReady || !view?.visible) return;
        this.closeHistoryDialog();
        const id = ++this.historyDialogId;
        const response = new Promise<string | undefined>(resolve => { this.resolveHistoryDialog = resolve; });
        try {
            if (!await view.webview.postMessage({ type: "editHistory", id, prompt }) && id === this.historyDialogId) {
                this.closeHistoryDialog();
            }
        } catch (error) {
            if (id === this.historyDialogId) this.closeHistoryDialog();
            throw error;
        }
        return response;
    }

    private closeHistoryDialog(message?: string): void {
        if (!this.resolveHistoryDialog) return;
        this.resolveHistoryDialog(message);
        this.resolveHistoryDialog = undefined;
        this.postToWebview({ type: "closeHistoryEdit" });
    }

    setRepositoryContext(repository: RepositoryContextInfo | null): void {
        if (this.repository?.root !== repository?.root) this.closeHistoryDialog();
        this.repository = repository;
        this.postToWebview({ type: "setRepositoryContext", repository });
        if (!repository) {
            this.currentBranch = null;
            this.filterText = "";
            this.filters = {};
            this.postToWebview({ type: "setHistoryFilters", filters: this.filters });
            this.offset = 0;
            this.loadingCommits = false;
            this.loadedCommits = [];
            this.postToWebview({ type: "setSelectedBranch", branch: null });
            this.postToWebview({ type: "setFilterText", text: "" });
            this.postToWebview({
                type: "loadCommits",
                commits: [],
                hasMore: false,
                append: false,
                unpushedHashes: [],
            });
            this.postToWebview({ type: "clearCommitDetail" });
        }
    }

    async filterByBranch(branch: string | null, clearText = true): Promise<void> {
        this.setBranchFilter(branch, clearText);
        await this.loadInitial();
    }

    private setBranchFilter(branch: string | null, clearText: boolean): void {
        this.pendingRevealHash = null;
        this.currentBranch = branch;
        if (clearText) this.filterText = "";
        this._onBranchFilterChanged.fire(branch);
        this.postToWebview({ type: "setSelectedBranch", branch });
        this.postToWebview({ type: "setFilterText", text: this.filterText });
    }

    async refresh(options: CommitGraphRefreshOptions = {}): Promise<void> {
        // The ready handler loads the initial snapshot once the webview can receive it.
        if (!this.webviewReady) return;
        await this.iconTheme.initIconThemeData();
        await this.sendBranches();
        if (options.reset) {
            await this.loadInitial();
            return;
        }
        await this.reloadCurrentWindow();
    }

    setCommitDetail(detail: CommitDetail): void {
        const requestId = ++this.commitDetailSeq;
        this.selectedCommitDetail = detail;
        this.folderIconsByName = {};
        this.postCommitDetailState();
        this.decorateAndStoreCommitDetail(detail, requestId).catch((err) => {
            if (requestId !== this.commitDetailSeq) return;
            const message = getErrorMessage(err);
            vscode.window.showErrorMessage(`Commit detail error: ${message}`);
        });
    }

    clearCommitDetail(): void {
        this.commitDetailSeq += 1;
        this.selectedCommitDetail = null;
        this.folderIconsByName = {};
        this.postCommitDetailState();
    }

    private getRepositories(): RepositoryEntry[] {
        const repositories = this.listRepositories();
        if (repositories.length > 0) return repositories;
        if (!this.repository) return [];
        return [
            {
                root: this.repository.root,
                uri: { fsPath: this.repository.root, path: this.repository.root } as vscode.Uri,
                info: this.repository,
                gitOps: this.gitOps,
                executor: {} as RepositoryEntry["executor"],
            },
        ];
    }

    getHistoryRepositories(): RepositoryEntry[] {
        const selected = this.historyRoots;
        const repositories = this.getRepositories();
        if (this.currentBranch) return repositories.filter(entry => entry.root === this.repository?.root);
        return selected ? repositories.filter(entry => selected.includes(entry.root)) : repositories;
    }

    private async chooseProjectFilter(): Promise<void> {
        const items = this.getRepositories().map(({ info, root }) => ({
            label: info.name,
            description: root,
            root,
            picked: this.currentBranch ? this.repository?.root === root : this.historyRoots?.includes(root) ?? true,
        }));
        const selected = await vscode.window.showQuickPick(items, {
            canPickMany: true,
            title: "Filter commit history by project",
            placeHolder: "Select projects to show together",
        });
        if (!selected) return;
        const roots = selected.length === items.length ? null : selected.map(item => item.root);
        this.setHistoryProjects(roots);
        await this.filterByBranch(null, false);
    }

    private setHistoryProjects(roots: string[] | null): void {
        if (this.historyFilterFile) {
            const temp = this.historyFilterFile + "." + randomUUID() + ".tmp";
            try {
                fs.mkdirSync(path.dirname(this.historyFilterFile), { recursive: true });
                fs.writeFileSync(temp, JSON.stringify({ roots }, null, 2) + "\n", "utf8");
                fs.renameSync(temp, this.historyFilterFile);
            } finally {
                fs.rmSync(temp, { force: true });
            }
        }
        this.historyRoots = roots;
        this.postToWebview({ type: "setHistoryProjects", roots: this.historyRoots });
    }

    private async sendHistoryAuthors(): Promise<void> {
        const request = ++this.authorsRequest;
        try {
            const groups = await Promise.all(this.getHistoryRepositories().map(entry =>
                entry.gitOps.getHistoryAuthors(this.currentBranch ?? undefined, this.showAllLogRefs)));
            if (request !== this.authorsRequest) return;
            const authors = [...new Set(groups.flat())].sort((a, b) => a.localeCompare(b));
            this.postToWebview({ type: "setHistoryAuthors", authors });
        } catch (error) {
            if (request === this.authorsRequest) {
                this.postToWebview({ type: "setHistoryAuthors", authors: [], error: getErrorMessage(error) });
            }
        }
    }

    private async chooseHistoryPath(folder: boolean): Promise<void> {
        const roots = this.getHistoryRepositories().map(entry => entry.root);
        if (!roots.length) return;
        const [selected] = await vscode.window.showOpenDialog({
            title: folder ? "Filter by folder" : "Filter by file",
            defaultUri: vscode.Uri.file(roots.find(root => root === this.repository?.root) ?? roots[0]),
            canSelectFiles: !folder, canSelectFolders: folder, canSelectMany: false,
        }) ?? [];
        if (!selected) return;
        const root = roots.sort((a, b) => b.length - a.length).find(root => {
            const relative = path.relative(root, selected.fsPath);
            return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
        });
        if (!root || !this.getHistoryRepositories().some(entry => entry.root === root)) {
            void vscode.window.showWarningMessage("Choose a path inside a repository shown in the log.");
            return;
        }
        await this.filterHistory({ ...this.filters, path: path.relative(root, selected.fsPath) || undefined });
    }

    private async filterHistory({ authors, date, path: relative }: HistoryFilters): Promise<void> {
        const next: HistoryFilters = {};
        if (authors === "me" || authors?.length) next.authors = authors;
        if (date) next.date = date;
        if (relative) next.path = assertGitRelativePath(relative);
        this.filters = next;
        this.pendingRevealHash = null;
        this.postToWebview({ type: "setHistoryFilters", filters: next });
        await this.loadInitial();
    }

    private async chooseBranchFilter(): Promise<void> {
        const repositoryRoot = this.repository?.root;
        const items: Array<vscode.QuickPickItem & { branch: string | null }> = [
            { label: "All branches", description: "Show all branch histories", branch: null },
            ...this.branches.map((branch) => ({
                label: branch.name,
                description: branch.isCurrent ? "Current branch" : branch.isRemote ? "Remote branch" : "Local branch",
                branch: branch.name,
            })),
        ];
        const selected = await vscode.window.showQuickPick(items, {
            title: this.getRepositories().length > 1 ? `Filter commits by branch · ${this.repository?.name}` : "Filter commits by branch",
            placeHolder: "Search branches, or choose All branches",
        });
        if (!selected || this.repository?.root !== repositoryRoot) return;
        await this.filterByBranch(selected.branch, false);
    }

    private async followCommitLink({ action, hash, repoRoot }: Extract<CommitGraphOutbound, { type: "commitLink" }>): Promise<void> {
        const source = this.loadedCommits.find(row => row.repoRoot === repoRoot && row.hash === hash);
        if (!source) return;
        const entry = this.getRepositoryEntry(repoRoot);
        if (action === "openInBrowser") {
            const url = await this.pipelines.commitUrl(entry, hash);
            if (!url) {
                void vscode.window.showInformationMessage("No GitHub or GitLab remote found for this commit.");
            } else if (!await vscode.env.openExternal(vscode.Uri.parse(url))) {
                void vscode.window.showWarningMessage("Could not open the commit in your browser.");
            }
            return;
        }

        const requestId = this.requestSeq;
        // Shared histories have one row per hash, possibly owned by another visible repository.
        const rows = this.loadedCommits;
        const parent = action === "goToParent";
        // Git's --date-order lists every child before its parents, even across pages.
        // A text/hash search can omit those rows, so consult the underlying history then.
        const targets = parent ? source.parentHashes : this.filterText || Object.keys(this.filters).length
            ? await entry.gitOps.getChildHashes(hash, this.currentBranch ?? undefined, this.showAllLogRefs)
            : rows.filter(row => row.parentHashes.includes(hash)).map(row => row.hash);
        if (this.requestSeq !== requestId) return;
        if (!targets.length) {
            void vscode.window.showInformationMessage(`No ${parent ? "parent" : "child"} commit in this history.`);
            return;
        }
        const choices = targets.map(target => {
            const commit = rows.find(row => row.hash === target);
            return { label: commit?.message || target.slice(0, 8), description: commit?.shortHash, hash: target };
        });
        const choice = choices.length === 1 ? choices[0] : await vscode.window.showQuickPick(choices, {
            title: parent ? "Go to Parent Commit" : "Go to Child Commit",
        });
        if (!choice || this.requestSeq !== requestId) return;
        const target = rows.find(row => row.hash === choice.hash);
        if (target) {
            this.postToWebview({ type: "revealCommit", hash: target.hash, repoRoot: target.repoRoot });
        } else {
            await this.revealCommit(choice.hash, true);
        }
    }

    async revealCommit(hash: string, keepBranch = false): Promise<void> {
        this.pendingRevealHash = hash;
        if (!this.webviewReady) return;

        const requestId = ++this.requestSeq;
        if (!keepBranch) {
            this.currentBranch = null;
            this.postToWebview({ type: "setSelectedBranch", branch: null });
        }
        this.filterText = "";
        if (Object.keys(this.filters).length) {
            this.filters = {};
            this.postToWebview({ type: "setHistoryFilters", filters: this.filters });
        }
        this.postToWebview({ type: "setFilterText", text: "" });

        this.loadingCommits = true;
        try {
            const [loadResult, unpushedHashes] = await Promise.all([
                this.loadCommitsUntilHash(hash, requestId),
                this.getUnpushedHashes(),
            ]);
            if (requestId !== this.requestSeq) return;
            const commits = loadResult.commits;
            const foundCommit = commits.find((commit) => this.matchesCommitHash(commit, hash)) ?? null;
            this.loadedCommits = commits;
            this.offset = commits.length;
            this.postToWebview({
                type: "loadCommits",
                commits,
                hasMore: loadResult.hasMore,
                append: false,
                unpushedHashes,
            });

            if (!foundCommit) {
                if (this.pendingRevealHash === hash) {
                    this.pendingRevealHash = null;
                }
                vscode.window.showWarningMessage(`Commit '${hash.slice(0, 8)}' was not found.`);
                return;
            }

            if (this.pendingRevealHash === hash) this.pendingRevealHash = null;
            if (keepBranch) {
                // Use the same selection and detail request ordering as a row click.
                this.postToWebview({ type: "revealCommit", hash: foundCommit.hash, repoRoot: foundCommit.repoRoot });
                return;
            }
            this.postToWebview({ type: "revealCommit", hash: foundCommit.hash });

            try {
                const detail = foundCommit.repoRoot
                    ? await this.getRepositoryEntry(foundCommit.repoRoot).gitOps.getCommitDetail(foundCommit.hash)
                    : await this.gitOps.getCommitDetail(foundCommit.hash);
                if (requestId !== this.requestSeq) return;
                this.setCommitDetail(detail);
            } catch (err) {
                if (requestId !== this.requestSeq) return;
                const message = getErrorMessage(err);
                vscode.window.showErrorMessage(`Commit graph error: ${message}`);
                this.postToWebview({ type: "error", message });
            }
        } catch (err) {
            if (requestId !== this.requestSeq) return;
            const message = getErrorMessage(err);
            vscode.window.showErrorMessage(`Commit graph error: ${message}`);
            this.postToWebview({ type: "error", message });
        } finally {
            if (requestId === this.requestSeq) {
                this.loadingCommits = false;
            }
        }
    }

    private async sendBranches(): Promise<void> {
        const repositories = this.getRepositories();
        const branchesByRoot: Record<string, Branch[]> = {};
        const tagsByRoot: Record<string, GitTag[]> = {};
        const worktreesByRoot: Record<string, GitWorktree[]> = {};
        await Promise.all(
            repositories.map(async (entry) => {
                if (entry.root === this.repository?.root) {
                    branchesByRoot[entry.root] = this.branches;
                } else {
                    branchesByRoot[entry.root] = await entry.gitOps.getBranches().catch(() => []);
                }
                tagsByRoot[entry.root] =
                    typeof (entry.gitOps as Partial<GitOps>).getTags === "function"
                        ? await entry.gitOps.getTags().catch(() => [])
                        : [];
                worktreesByRoot[entry.root] = await this.getWorktrees(entry);
            }),
        );
        if (this.historyRoots) {
            const remaining = this.historyRoots.filter(root => repositories.some(entry => entry.root === root));
            this.historyRoots = repositories.length < 2 || (this.historyRoots.length > 0 && remaining.length === 0)
                ? null : remaining;
        }
        this.postToWebview({ type: "setHistoryProjects", roots: this.historyRoots });
        this.branchSnapshotsByRoot = branchesByRoot;
        this.worktreeSnapshotsByRoot = worktreesByRoot;
        this.branchFolderIconsByName = await this.iconTheme.getFolderIconsByBranches(this.branches);
        const { folderIcons, iconFonts } = this.iconTheme.getThemeData();
        this.postToWebview({
            type: "setRepositories",
            repositories: repositories.map((entry) => entry.info),
        });
        this.postToWebview({ type: "setRepositoryBranches", branchesByRoot });
        this.postToWebview({ type: "setRepositoryTags", tagsByRoot });
        this.postToWebview({ type: "setRepositoryWorktrees", worktreesByRoot });
        this.postToWebview({
            type: "setBranches",
            branches: this.branches,
            folderIcon: folderIcons.folderIcon,
            folderExpandedIcon: folderIcons.folderExpandedIcon,
            folderIconsByName: this.branchFolderIconsByName,
            iconFonts,
        });
    }

    private async getWorktrees(entry: RepositoryEntry): Promise<GitWorktree[]> {
        if (typeof entry.executor?.run !== "function") return [];
        try {
            return await listGitWorktrees(entry.executor);
        } catch {
            return [];
        }
    }

    private async loadInitial(): Promise<void> {
        const requestId = ++this.requestSeq;
        this.offset = 0;
        this.loadingCommits = false;

        if (this.getRepositories().length === 0) {
            this.loadedCommits = [];
            this.postToWebview({
                type: "loadCommits",
                commits: [],
                hasMore: false,
                append: false,
                unpushedHashes: [],
            });
            return;
        }

        if (this.currentBranch && !this.branches.some((b) => b.name === this.currentBranch)) {
            this.currentBranch = null;
            this.postToWebview({ type: "setSelectedBranch", branch: null });
        }

        this.loadingCommits = true;
        try {
            const [commits, unpushedHashes] = await Promise.all([
                this.loadPage(0),
                this.getUnpushedHashes(),
            ]);
            if (requestId !== this.requestSeq) return;
            this.offset = commits.length;
            this.loadedCommits = commits;
            this.postToWebview({
                type: "loadCommits",
                commits,
                hasMore: commits.length >= this.PAGE_SIZE,
                append: false,
                unpushedHashes,
            });
        } catch (err) {
            if (requestId !== this.requestSeq) return;
            const message = getErrorMessage(err);
            vscode.window.showErrorMessage(`Git log error: ${message}`);
            this.postToWebview({ type: "loadError", message });
        } finally {
            if (requestId === this.requestSeq) {
                this.loadingCommits = false;
            }
        }
    }

    private async reloadCurrentWindow(): Promise<void> {
        if (this.loadedCommits.length === 0) {
            await this.loadInitial();
            return;
        }

        const requestId = ++this.requestSeq;
        this.loadingCommits = false;

        if (this.getRepositories().length === 0) {
            this.loadedCommits = [];
            this.offset = 0;
            this.postToWebview({
                type: "loadCommits",
                commits: [],
                hasMore: false,
                append: false,
                unpushedHashes: [],
            });
            return;
        }

        if (this.currentBranch && !this.branches.some((branch) => branch.name === this.currentBranch)) {
            this.currentBranch = null;
            this.postToWebview({ type: "setSelectedBranch", branch: null });
            await this.loadInitial();
            return;
        }

        const windowSize = Math.max(this.loadedCommits.length, this.offset, this.PAGE_SIZE);

        this.loadingCommits = true;
        try {
            const [loadResult, unpushedHashes] = await Promise.all([
                this.loadWindow(windowSize),
                this.getUnpushedHashes(),
            ]);
            if (requestId !== this.requestSeq) return;
            this.loadedCommits = loadResult.commits;
            this.offset = loadResult.commits.length;
            this.postToWebview({
                type: "loadCommits",
                commits: loadResult.commits,
                hasMore: loadResult.hasMore,
                append: false,
                unpushedHashes,
            });
        } catch (err) {
            if (requestId !== this.requestSeq) return;
            const message = getErrorMessage(err);
            vscode.window.showErrorMessage(`Git log error: ${message}`);
            this.postToWebview({ type: "loadError", message });
        } finally {
            if (requestId === this.requestSeq) {
                this.loadingCommits = false;
            }
        }
    }

    private async loadMore(): Promise<void> {
        if (this.getRepositories().length === 0 || this.loadingCommits) return;
        this.loadingCommits = true;
        const requestId = ++this.requestSeq;
        try {
            const [commits, unpushedHashes] = await Promise.all([
                this.loadPage(this.offset),
                this.getUnpushedHashes(),
            ]);
            if (requestId !== this.requestSeq) return;
            this.offset += commits.length;
            this.loadedCommits = [...this.loadedCommits, ...commits];
            this.postToWebview({
                type: "loadCommits",
                commits,
                hasMore: commits.length >= this.PAGE_SIZE,
                append: true,
                unpushedHashes,
            });
        } catch (err) {
            if (requestId !== this.requestSeq) return;
            const message = getErrorMessage(err);
            vscode.window.showErrorMessage(`Git log error: ${message}`);
            this.postToWebview({ type: "loadError", message });
        } finally {
            if (requestId === this.requestSeq) {
                this.loadingCommits = false;
            }
        }
    }

    private async filterByText(text: string): Promise<void> {
        this.filterText = text;
        await this.loadInitial();
    }

    private async loadCommitsUntilHash(
        hash: string,
        requestId: number,
    ): Promise<{ commits: Commit[]; hasMore: boolean }> {
        const commits: Commit[] = [];
        let skip = 0;

        for (;;) {
            const page = await this.loadPage(skip);
            if (requestId !== this.requestSeq) return { commits, hasMore: false };
            commits.push(...page);
            if (page.some((commit) => this.matchesCommitHash(commit, hash))) {
                return { commits, hasMore: page.length >= this.PAGE_SIZE };
            }
            if (page.length < this.PAGE_SIZE) {
                return { commits, hasMore: false };
            }
            skip += page.length;
        }
    }

    private async loadWindow(count: number): Promise<{ commits: Commit[]; hasMore: boolean }> {
        const limit = Math.max(count, 1);
        if (this.isHashFilterQuery(this.filterText)) {
            const commits = await this.loadHashSearchResults(this.filterText, limit);
            return {
                commits: this.decorateCommitsWithGraphRefs(commits.slice(0, limit)),
                hasMore: commits.length > limit,
            };
        }

        if (this.currentBranch) {
            if (!this.repository) return { commits: [], hasMore: false };
            const commits = await this.gitOps.getLog(
                limit + 1,
                this.currentBranch ?? undefined,
                this.filterText || undefined,
                0,
                this.showAllLogRefs, this.filters,
            );
            return {
                commits: commits.slice(0, limit),
                hasMore: commits.length > limit,
            };
        }

        const pages = await Promise.all(
            this.getHistoryRepositories().map(async (entry) =>
                entry.gitOps.getLog(limit + 1, undefined, this.filterText || undefined, 0, this.showAllLogRefs, this.filters),
            ),
        );

        const merged = this.decorateCommitsWithGraphRefs(
            pages.length === 1
                ? pages[0]
                : pages.flat().sort((a, b) => Date.parse(b.date) - Date.parse(a.date)),
        );
        return {
            commits: merged.slice(0, limit),
            hasMore: merged.length > limit,
        };
    }

    private matchesCommitHash(commit: Commit, hash: string): boolean {
        const normalizedHash = hash.trim().toLowerCase();
        if (!normalizedHash) return false;

        const fullHash = commit.hash.toLowerCase();
        const shortHash = commit.shortHash.toLowerCase();
        return (
            fullHash === normalizedHash ||
            shortHash === normalizedHash ||
            fullHash.startsWith(normalizedHash) ||
            shortHash.startsWith(normalizedHash)
        );
    }

    private async loadPage(skip: number): Promise<Commit[]> {
        if (this.isHashFilterQuery(this.filterText)) {
            const commits = await this.loadHashSearchResults(
                this.filterText,
                skip + this.PAGE_SIZE,
            );
            return commits.slice(skip, skip + this.PAGE_SIZE);
        }

        if (this.currentBranch) {
            if (!this.repository) return [];
            return this.decorateCommitsWithGraphRefs(
                await this.gitOps.getLog(
                    this.PAGE_SIZE,
                    this.currentBranch ?? undefined,
                    this.filterText || undefined,
                    skip,
                    this.showAllLogRefs, this.filters,
                ),
            );
        }

        const pages = await Promise.all(
            this.getHistoryRepositories().map(async (entry) =>
                entry.gitOps.getLog(
                    this.PAGE_SIZE + skip,
                    undefined,
                    this.filterText || undefined,
                    0,
                    this.showAllLogRefs, this.filters,
                ),
            ),
        );

        return this.decorateCommitsWithGraphRefs((pages.length === 1
            ? pages[0]
            : pages.flat().sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
        )).slice(skip, skip + this.PAGE_SIZE);
    }

    private async getUnpushedHashes(): Promise<string[]> {
        if (this.currentBranch) {
            return this.gitOps.getUnpushedCommitHashes();
        }
        const hashes = await Promise.all(
            this.getHistoryRepositories().map((entry) => entry.gitOps.getUnpushedCommitHashes()),
        );
        return Array.from(new Set(hashes.flat()));
    }

    private isHashFilterQuery(text: string): boolean {
        const normalized = text.trim();
        return normalized.length >= 4 && /^[0-9a-f]+$/i.test(normalized);
    }

    private get showAllLogRefs(): boolean {
        return vscode.workspace.getConfiguration("intelligit").get<boolean>("log.showAllRefs", false);
    }

    private async loadHashSearchResults(hashPrefix: string, limit: number): Promise<Commit[]> {
        if (this.currentBranch) {
            if (!this.repository) return [];
            return this.decorateCommitsWithGraphRefs(
                await this.gitOps.findCommitsByHashPrefix(hashPrefix, limit + 1, this.currentBranch, this.showAllLogRefs, this.filters),
            );
        }

        const pages = await Promise.all(
            this.getHistoryRepositories().map((entry) =>
                entry.gitOps.findCommitsByHashPrefix(hashPrefix, limit + 1, undefined, this.showAllLogRefs, this.filters),
            ),
        );

        return this.decorateCommitsWithGraphRefs((pages.length === 1
            ? pages[0]
            : pages.flat().sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
        )).slice(0, limit + 1);
    }

    private decorateCommitsWithGraphRefs(commits: Commit[]): Commit[] {
        // Shared histories can appear in several repositories. Deduplicate before
        // pagination so each hash has exactly one row and one graph node.
        const seenHashes = new Set<string>();
        return commits.filter((commit) => {
            if (seenHashes.has(commit.hash)) return false;
            seenHashes.add(commit.hash);
            return true;
        }).map((commit) => ({
            ...commit,
            graphRefs: this.buildGraphRefs(commit),
        }));
    }

    private buildGraphRefs(commit: Commit): GraphRefInfo[] {
        const branches = this.branchSnapshotsByRoot[commit.repoRoot] ?? [];
        const trackedRemoteNames = new Set(
            branches
                .filter((branch) => !branch.isRemote && Boolean(branch.upstream))
                .map((branch) => branch.upstream as string),
        );

        const graphRefs: GraphRefInfo[] = [];
        for (const ref of commit.refs) {
            if (ref === "HEAD" || ref.startsWith("HEAD -> ")) {
                if (ref.startsWith("HEAD -> ")) {
                    const branchName = ref.slice("HEAD -> ".length).trim();
                    graphRefs.push({ name: branchName, type: "head" });
                    graphRefs.push({ name: branchName, type: "local" });
                    continue;
                }
                graphRefs.push({ name: "HEAD", type: "head" });
                continue;
            }
            if (ref.startsWith("tag:")) {
                graphRefs.push({ name: ref.slice("tag:".length).trim(), type: "tag" });
                continue;
            }

            const branch = branches.find((item) => item.name === ref);
            if (branch) {
                if (branch.isRemote) {
                    graphRefs.push({
                        name: branch.name,
                        type: "remote",
                        tracked: trackedRemoteNames.has(branch.name),
                    });
                    continue;
                }
                graphRefs.push({ name: branch.name, type: "local" });
                continue;
            }

            if (/^[^/]+\/HEAD$/.test(ref)) {
                graphRefs.push({ name: ref, type: "other" });
                continue;
            }
            if (/^[^/]+\/.+/.test(ref)) {
                graphRefs.push({
                    name: ref,
                    type: "remote",
                    tracked: trackedRemoteNames.has(ref),
                });
                continue;
            }
            graphRefs.push({ name: ref, type: "other" });
        }

        const seen = new Set<string>();
        return graphRefs.filter((ref) => {
            const key = `${ref.type}:${ref.name}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    private getRepositoryEntry(root: string): RepositoryEntry {
        const repository =
            this.getRepositoryByRoot(root) ??
            this.getRepositories().find((entry) => entry.root === root) ??
            null;
        if (!repository) {
            throw new Error(`No repository found for '${root}'.`);
        }
        return repository;
    }

    private postToWebview(msg: CommitGraphInbound): void {
        if (msg.type === "loadCommits") {
            this.stopPipelines();
            this.pipelineCommitKeys.clear();
        }
        this.view?.webview.postMessage(msg);
    }

    private stopPipelines(): void {
        this.pipelineSequence++;
        clearTimeout(this.pipelineTimer);
        this.pipelines.stop();
    }

    refreshVisiblePipelineStatuses(): void {
        // A graph reload clears the visible range until the webview reports it again.
        this.forcePipelineRefresh = true;
        this.refreshPipelines();
    }

    private refreshPipelines(): void {
        this.stopPipelines();
        if (!this.webviewReady || !this.view?.visible || !this.pipelines.enabled) return;
        const commits = this.loadedCommits.filter((commit) => this.pipelineCommitKeys.has(`${commit.repoRoot}\u0000${commit.hash}`));
        if (!commits.length) return;
        const sequence = this.pipelineSequence;
        void this.pipelines.scan(commits, this.getRepositories(), (statuses) => {
            if (sequence !== this.pipelineSequence) return;
            for (const item of statuses) {
                const key = `${item.repoRoot}\u0000${item.hash}`;
                if (item.pipeline?.url) this.pipelineLinks.set(key, item.pipeline.url);
                else this.pipelineLinks.delete(key);
            }
            this.postToWebview({ type: "setPipelineStatuses", statuses });
        }, this.forcePipelineRefresh).catch(() => {
            // CI failures must not interrupt the local Git log.
        }).finally(() => {
            if (sequence === this.pipelineSequence) {
                this.forcePipelineRefresh = false;
                this.pipelineTimer = setTimeout(() => this.refreshPipelines(), 30_000);
            }
        });
    }

    private postCommitDetailState(): void {
        const { folderIcons, iconFonts } = this.iconTheme.getThemeData();
        if (this.selectedCommitDetail) {
            this.postToWebview({
                type: "setCommitDetail",
                detail: this.selectedCommitDetail,
                folderIcon: folderIcons.folderIcon,
                folderExpandedIcon: folderIcons.folderExpandedIcon,
                folderIconsByName: this.folderIconsByName,
                iconFonts,
            });
            return;
        }
        this.postToWebview({ type: "clearCommitDetail" });
    }

    private async decorateAndStoreCommitDetail(
        detail: CommitDetail,
        requestId: number,
    ): Promise<void> {
        const decorated = await this.iconTheme.decorateCommitDetailWithFolderIcons(detail);
        if (requestId !== this.commitDetailSeq) return;
        this.selectedCommitDetail = decorated.detail;
        this.folderIconsByName = decorated.folderIconsByName;
        this.postCommitDetailState();
    }

    private getHtml(webview: vscode.Webview): string {
        return buildWebviewShellHtml({
            extensionUri: this.extensionUri,
            webview,
            scriptFile: "webview-commitgraph.js",
            title: "Commit Graph",
            loadingLabel: COMMIT_HISTORY_LOADING,
            backgroundVar: "var(--vscode-editor-background)",
        });
    }

    dispose(): void {
        this.closeHistoryDialog();
        this.stopPipelines();
        this.iconTheme.dispose();
        this.disposeThemeChangeDisposables();
        this._onCommitSelected.dispose();
        this._onBranchFilterChanged.dispose();
        this._onBranchAction.dispose();
        this._onBranchPopupAction.dispose();
        this._onChooseWorktreeLocation.dispose();
        this._onCreateWorktree.dispose();
        this._onBatchWorktrees.dispose();
        this._onOpenWorktree.dispose();
        this._onDeleteWorktree.dispose();
        this._onCommitAction.dispose();
        this._onOpenCommitFileDiff.dispose();
        this._onOpenCommitChanges.dispose();
    }

    private refreshThemeDataWithErrorHandling(): void {
        this.refreshThemeData().catch((err) => {
            const message = getErrorMessage(err);
            vscode.window.showErrorMessage(`Commit graph error: ${message}`);
            this.postToWebview({ type: "error", message });
        });
    }

    private async refreshThemeData(): Promise<void> {
        await this.iconTheme.initIconThemeData();
        await this.sendBranches();
        if (!this.selectedCommitDetail) {
            this.postCommitDetailState();
            return;
        }
        const requestId = ++this.commitDetailSeq;
        await this.decorateAndStoreCommitDetail(this.selectedCommitDetail, requestId);
    }

    private registerThemeChangeListeners(): void {
        this.themeChangeDisposables.push(
            ...registerThemeChangeListeners(() => this.refreshThemeDataWithErrorHandling()),
        );
    }

    private disposeThemeChangeDisposables(): void {
        disposeAll(this.themeChangeDisposables);
    }
}
