import { defaultWorktreeCheckout } from "./utils/worktreeBranch";
import { registerJsonPreview } from "./views/JsonPreviewPanel";
import { showSelectionHistory } from "./services/selectionHistory";
// Extension entry point. Registers coordinated IntelliGit webviews:
// commit graph (with integrated branch column/details) and commit panel.
// The extension host is the sole data coordinator -- views never talk directly.

import * as path from "path";
import * as fs from "fs/promises";
import * as vscode from "vscode";
import { readBranchTracking } from "./git/branchTracking";
import { UpstreamPushDeclinedError } from "./git/operations";
import { CommitGraphViewProvider } from "./views/CommitGraphViewProvider";
import { CommitInfoViewProvider } from "./views/CommitInfoViewProvider";
import { CommitPanelViewProvider } from "./views/CommitPanelViewProvider";
import { MergeConflictSessionPanel } from "./views/MergeConflictSessionPanel";
import { MergeConflictsTreeProvider } from "./views/MergeConflictsTreeProvider";
import { NoWorkspaceViewProvider } from "./views/NoWorkspaceViewProvider";
import { ProjectBranchComparisonPanel } from "./views/ProjectBranchComparisonPanel";
import type { Branch, CommitDetail, GitWorktree, ProjectComparisonTarget } from "./types";
import { getErrorMessage } from "./utils/errors";
import { assertRepoRelativePath, deleteFileWithFallback } from "./utils/fileOps";
import { handleCommitContextAction } from "./commands/commitCommands";
import { checkoutBranchKeepingChanges, createBranchCommands, mergeBranchIntoCurrent, updateBranchFromUpstream } from "./commands/branchCommands";
import { BranchStatusBarController } from "./commands/branchPopup";
import { registerProjectSwitcher } from "./commands/projectPopup";
import { RefreshService } from "./services/refreshService";
import {
    openJetBrainsMergeToolForFile,
    getJetBrainsMergeToolPath,
    getPreferExternalMergeTool,
    detectAndPickJetBrainsMergeToolPath,
} from "./services/jetbrainsMergeService";
import {
    compareEditorFileWithBranch,
    compareEditorFileWithRevision,
    compareCommitInfoFileWithLocal,
    applySelectedCommitFileChange,
    commitDiffSourceFileExists,
    getCommitDiffEditorUri,
    openCommitFileDiff,
    openCommitDiffSourceFile,
    registerDiffContentProvider,
    getEditorContextFileUri,
    getCommitInfoFileContext,
    getDiffOriginalFilePathFromUri,
} from "./services/diffService";
import { EditorBlameController } from "./services/EditorBlameController";
import { SymbolInsightsProvider } from "./services/SymbolInsightsProvider";
import { TodoViewProvider } from "./views/TodoViewProvider";
import { openCommitChanges } from "./services/multiDiffService";
import { GoImplementationHints } from "./services/GoImplementationHints";
import { GoSwaggerDefinitionProvider } from "./services/GoSwaggerDefinitionProvider";
import { GoRelationshipDecorations } from "./services/GoRelationshipDecorations";
import { DiffOverlayController, openMergeInOverlay } from "./services/DiffOverlayController";
import { CopilotStatusBarController } from "./services/CopilotStatusBarController";
import { runWithNotificationProgress } from "./utils/notifications";
import { showPushSuccessWithRequestLink } from "./utils/pushMergeRequest";
import {
    RepositoryContextService,
    createRepositoryScopedGitOps,
    type RepositoryEntry,
} from "./services/RepositoryContextService";
import {
    checkoutBranch,
    isValidBranchName,
} from "./services/gitHelpers";
import {
    syncWorktreeMaster,
    buildWorktreeAddArgs,
    buildWorktreeRemoveArgs,
    cleanupRemovedWorktreeDirectory,
    removeGeneratedWorktreeWorkspace,
    copyWorktreeLocalFiles,
    copyWorktreeWorkspaceFile,
    findWorktreeWorkspacePath,
    findWorktreeForBranch,
    getDefaultWorktreeLocation,
    getDefaultWorktreeProjectName,
    sanitizeWorktreeNamePart,
    getWorktreeWorkspacePath,
    isCurrentWorktreePath,
    listGitWorktrees,
    resolveAndValidateWorktreeTarget,
    resolveRemoteBranchTarget,
} from "./services/worktreeService";
import type { BatchWorktreeRequest, BatchWorktreeResult, CreateWorktreePayload, WorktreePathPayload } from "./webviews/react/commitGraphTypes";

import { cleanupBatchWorkspaces, worktreeGroupsFor, worktreeMarker } from "./services/worktreeGroups";
import { openCodexChat, registerCodexWorktree, resumeWorktreeGroupInCodex, startWorktreeCodexChat, worktreeChatSummaries } from "./services/codexWorktree";
import { registerSsh } from "./views/SshView";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    registerSsh(context);
    registerJsonPreview(context);
    context.subscriptions.push(new DiffOverlayController());
    context.subscriptions.push(new CopilotStatusBarController(context));
    registerProjectSwitcher(context);
    context.subscriptions.push(vscode.commands.registerCommand('intelligit.showTodo',
        () => vscode.commands.executeCommand('intelligit.todo.focus')));
    context.subscriptions.push(new GoImplementationHints());
    context.subscriptions.push(vscode.languages.registerDefinitionProvider(
        { language: "go", scheme: "file" }, new GoSwaggerDefinitionProvider(),
    ));
    const goRelationships = new GoRelationshipDecorations(!vscode.workspace.workspaceFolders?.length);
    context.subscriptions.push(goRelationships);
    const COMMIT_DIFF_SOURCE_EXISTS_CONTEXT = "intelligit.commitDiffSourceExists";
    const DIFF_NAVIGATION_ACTIVE_CONTEXT = "intelligit.diffNavigation.active";
    const DIFF_NAVIGATION_HAS_PREVIOUS_CONTEXT = "intelligit.diffNavigation.hasPrevious";
    const DIFF_NAVIGATION_HAS_NEXT_CONTEXT = "intelligit.diffNavigation.hasNext";
    type DiffNavigationState = {
        active: boolean;
        hasPrevious: boolean;
        hasNext: boolean;
        currentFile: number;
        totalFiles: number;
    };
    type ActiveCommitDiffNavigation = {
        commitHash: string;
        parentRef: string;
        parentDisplayHash: string;
        repoRoot: string;
        filePath: string;
        files: string[];
    };
    const inactiveDiffNavigationState: DiffNavigationState = {
        active: false,
        hasPrevious: false,
        hasNext: false,
        currentFile: 0,
        totalFiles: 0,
    };
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
        const noWorkspaceMessage =
            "Open a folder or workspace that contains a Git repository to use IntelliGit. Loose files opened without a workspace are not enough for repository-backed views.";
        context.subscriptions.push(
            vscode.window.registerWebviewViewProvider(
                CommitGraphViewProvider.viewType,
                new NoWorkspaceViewProvider("IntelliGit unavailable", noWorkspaceMessage),
            ),
            vscode.window.registerWebviewViewProvider(
                CommitPanelViewProvider.viewType,
                new NoWorkspaceViewProvider("IntelliGit unavailable", noWorkspaceMessage),
            ),
        );
        context.subscriptions.push(vscode.window.registerWebviewViewProvider(
            TodoViewProvider.viewType, new NoWorkspaceViewProvider("TODO unavailable", noWorkspaceMessage),
        ));
        return;
    }
    registerCodexWorktree(context);
    const workspaceFilePath =
        vscode.workspace.workspaceFile?.scheme === "file"
            ? vscode.workspace.workspaceFile.fsPath
            : null;

    const repositoryService = new RepositoryContextService(
        () => vscode.workspace.workspaceFolders?.map(folder => folder.uri.fsPath) ?? [],
    );
    const discoverNested = await repositoryService.initialize();
    const symbolInsights = new SymbolInsightsProvider(
        (uri) => repositoryService.getRepositoryForUri(uri),
        async (document) => {
            const editor = vscode.window.activeTextEditor?.document.uri.toString() === document.uri.toString()
                ? vscode.window.activeTextEditor
                : vscode.window.visibleTextEditors.find(candidate => candidate.document.uri.toString() === document.uri.toString());
            if (editor) await blameController.toggleEditor(editor);
        },
        goRelationships,
    );
    context.subscriptions.push(symbolInsights);
    const todoView = new TodoViewProvider(context.extensionUri, () => repositoryService.getCurrentRepository());
    context.subscriptions.push(todoView);
    const gitOps = createRepositoryScopedGitOps(repositoryService);
    registerDiffContentProvider(context.subscriptions);

    // Cached branch list for webview context menu lookups
    let currentBranches: Branch[] = [];
    let currentCommitDetail: CommitDetail | null = null;
    const commitDiffNavigationsByUri = new Map<string, ActiveCommitDiffNavigation>();
    let commitDetailRequestSeq = 0;

    // --- Providers ---

    const commitGraph = new CommitGraphViewProvider(
        context.extensionUri,
        gitOps,
        () => repositoryService.listRepositories(),
        (root) => repositoryService.listRepositories().find((entry) => entry.root === root) ?? null,
        context.storageUri,
        paths => worktreeChatSummaries(context.globalStorageUri.fsPath, paths),
    );
    const commitInfo = new CommitInfoViewProvider(context.extensionUri);
    const branchStatusBar = new BranchStatusBarController();
    const diffFileCountStatusBar = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Left,
        98,
    );
    diffFileCountStatusBar.name = "IntelliGit Diff File Position";
    diffFileCountStatusBar.tooltip = "Current file in IntelliGit diff";
    diffFileCountStatusBar.hide();
    context.subscriptions.push(diffFileCountStatusBar);
    const commitPanel = new CommitPanelViewProvider(
        context.extensionUri,
        gitOps,
        () => repositoryService.getCurrentRepository()?.uri,
        () => repositoryService.listRepositories(),
        (root) => repositoryService.listRepositories().find((entry) => entry.root === root) ?? null,
        async (root) => {
            if (repositoryService.switchRepository(root)) {
                await applyCurrentRepositoryContext({ resetGraph: true });
            }
        },
        () => {
            void updateIntelliGitDiffNavigationContext();
        },
    );
    const mergeConflicts = new MergeConflictsTreeProvider(
        gitOps,
        () => repositoryService.getCurrentRepository()?.uri,
    );
    const blameController = new EditorBlameController(
        workspaceFolder.uri.fsPath,
        gitOps,
        async (hash) => {
            await vscode.commands.executeCommand("intelligit.revealCommitInGraph", hash);
        },
        () => repositoryService.getCurrentRepository()?.root ?? null,
        () => repositoryService.requireCurrentRepository().gitOps,
        (uri) => repositoryService.getRepositoryForUri(uri),
    );

    const getCurrentRepository = () => repositoryService.getCurrentRepository();
    const requireCurrentRepository = () => repositoryService.requireCurrentRepository();
    const resolveRepositoryForEditorContext = (ctx?: unknown) => {
        const fileUri = getEditorContextFileUri(ctx);
        return fileUri ? repositoryService.getRepositoryForUri(fileUri) : getCurrentRepository();
    };
    const getCommitDiffNavigationForEditor = (
        editor: vscode.TextEditor | null | undefined,
    ): ActiveCommitDiffNavigation | null => {
        const uri = editor?.document.uri;
        return uri ? commitDiffNavigationsByUri.get(uri.toString()) ?? null : null;
    };
    const registerCommitDiffNavigation = (
        navigation: ActiveCommitDiffNavigation,
        uris: vscode.Uri[],
    ): void => {
        for (const uri of uris) {
            commitDiffNavigationsByUri.set(uri.toString(), navigation);
        }
    };
    const getAdjacentCommitDiffFile = (
        direction: "next" | "previous",
        active: ActiveCommitDiffNavigation,
    ): string | null => {
        const index = active.files.findIndex((file) => file === active.filePath);
        if (index < 0) return null;
        const nextIndex = direction === "next" ? index + 1 : index - 1;
        return active.files[nextIndex] ?? null;
    };
    const getCommitDiffNavigationState = async (
        editor: vscode.TextEditor | null | undefined,
    ): Promise<DiffNavigationState> => {
        const navigation = getCommitDiffNavigationForEditor(editor);
        if (!navigation || !editor) return inactiveDiffNavigationState;
        const filePath = getDiffOriginalFilePathFromUri(editor.document.uri);
        if (!filePath || filePath !== navigation.filePath) {
            return inactiveDiffNavigationState;
        }
        const currentIndex = navigation.files.findIndex((file) => file === navigation.filePath);
        if (currentIndex < 0) return inactiveDiffNavigationState;
        return {
            active: true,
            hasPrevious: currentIndex > 0,
            hasNext: currentIndex < navigation.files.length - 1,
            currentFile: currentIndex + 1,
            totalFiles: navigation.files.length,
        };
    };
    let diffNavigationContextSeq = 0;
    async function updateIntelliGitDiffNavigationContext(): Promise<void> {
        const requestId = ++diffNavigationContextSeq;
        const editor = vscode.window.activeTextEditor ?? null;
        const projectState =
            await ProjectBranchComparisonPanel.getActivePanel()?.getDiffNavigationState(editor);
        const commitDiffState = projectState?.active
            ? inactiveDiffNavigationState
            : await getCommitDiffNavigationState(editor);
        const state = projectState?.active
            ? projectState
            : commitDiffState.active
              ? commitDiffState
              : await commitPanel.getDiffNavigationState(editor);
        if (requestId !== diffNavigationContextSeq) return;
        if (state.active) {
            diffFileCountStatusBar.text = `${state.currentFile}/${state.totalFiles} files`;
            diffFileCountStatusBar.show();
        } else {
            diffFileCountStatusBar.hide();
        }
        await Promise.all([
            vscode.commands.executeCommand(
                "setContext",
                DIFF_NAVIGATION_ACTIVE_CONTEXT,
                state.active,
            ),
            vscode.commands.executeCommand(
                "setContext",
                DIFF_NAVIGATION_HAS_PREVIOUS_CONTEXT,
                state.hasPrevious,
            ),
            vscode.commands.executeCommand(
                "setContext",
                DIFF_NAVIGATION_HAS_NEXT_CONTEXT,
                state.hasNext,
            ),
        ]);
    }
    const getFileUriFromCommandContext = (ctx?: unknown): vscode.Uri | null => {
        if (!ctx || typeof ctx !== "object") return null;
        const maybe = ctx as { scheme?: unknown; fsPath?: unknown; path?: unknown };
        if (typeof maybe.scheme === "string" && typeof maybe.fsPath === "string") {
            return ctx as vscode.Uri;
        }
        return null;
    };
    const resolveRepositoryForResourceContext = (ctx?: unknown) => {
        const fileUri = getFileUriFromCommandContext(ctx);
        if (fileUri) {
            return repositoryService.getRepositoryForUri(fileUri);
        }
        return getCurrentRepository();
    };
    const pickProjectComparisonBranch = async (
        repository: RepositoryEntry,
        targetKind: ProjectComparisonTarget["kind"],
        title?: string,
        chooseBase = true,
    ): Promise<{ refName: string; target: ProjectComparisonTarget } | null> => {
        const branches = await repository.gitOps.getBranches();
        const currentBranch = branches.find((branch) => branch.isCurrent);
        const target: ProjectComparisonTarget =
            targetKind === "current-branch"
                ? { kind: targetKind, label: currentBranch?.name ?? "HEAD" }
                : { kind: targetKind, label: "Working Tree" };
        const picks = branches
            .filter((branch) => targetKind !== "current-branch" || !branch.isCurrent)
            .slice()
            .sort((a, b) => {
                if (a.isRemote !== b.isRemote) return a.isRemote ? 1 : -1;
                if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
                return a.name.localeCompare(b.name);
            })
            .map((branch) => ({
                label: branch.isCurrent ? `${branch.name} (current)` : branch.name,
                description: branch.isRemote ? "remote branch" : "local branch",
                detail: currentBranch && currentBranch.hash === branch.hash
                    ? `${branch.hash} · 与 HEAD 是同一提交${targetKind === "working-tree" ? "，只比较未提交的文件" : "，已提交差异为 0"}`
                    : branch.hash,
                refName: branch.name,
            }));
        const targetName =
            targetKind === "current-branch" ? "Current Branch" : "Working Tree";
        const picked = await vscode.window.showQuickPick(picks, {
            title: title ?? `Compare ${targetName} with Branch`,
            placeHolder: `Select a branch for ${repository.info.relativePath ?? repository.info.name}`,
            ignoreFocusOut: true,
            matchOnDescription: true,
            matchOnDetail: true,
        });
        if (!picked) return null;
        if (!chooseBase) return { refName: picked.refName, target };
        const scope = target.kind === "working-tree" ? "包含未提交修改" : "仅已提交内容，不含未提交修改";
        const mode = await vscode.window.showQuickPick([
            { label: "直接比较", description: scope,
                detail: `以 ${picked.refName} 当前版本为起点（原来的比较方式）`, fromMergeBase: false },
            { label: "从共同祖先比较", description: scope,
                detail: `以 ${picked.refName} 与当前分支的共同祖先为起点，查看分叉以来的改动`, fromMergeBase: true },
        ], {
            title: `${picked.refName} · 选择比较方式`,
            placeHolder: "选择比较起点", ignoreFocusOut: true,
        });
        if (!mode) return null;
        return { refName: picked.refName, target: mode.fromMergeBase ? { ...target, fromMergeBase: true } : target };
    };
    let commitDiffSourceContextSeq = 0;
    const updateCommitDiffSourceContext = async (
        editor: vscode.TextEditor | undefined = vscode.window.activeTextEditor,
    ): Promise<void> => {
        const requestId = ++commitDiffSourceContextSeq;
        const repository = getCurrentRepository();
        const enabled = await commitDiffSourceFileExists(
            getCommitDiffEditorUri(editor?.document.uri),
            repository?.uri,
        );
        if (requestId !== commitDiffSourceContextSeq) return;
        await vscode.commands.executeCommand(
            "setContext",
            COMMIT_DIFF_SOURCE_EXISTS_CONTEXT,
            enabled,
        );
    };
    const openCommitDiffNavigationFile = async (
        filePath: string,
        navigation: ActiveCommitDiffNavigation,
    ): Promise<void> => {
        const repository = requireRepository(navigation.repoRoot);
        const result = await openCommitFileDiff(
            navigation.commitHash,
            filePath,
            repository.root,
            repository.gitOps,
            repository.executor,
            {
                parentRef: navigation.parentRef,
                parentDisplayHash: navigation.parentDisplayHash,
            },
        );
        if (!result) return;
        const nextNavigation = {
            ...navigation,
            repoRoot: repository.root,
            filePath: assertRepoRelativePath(filePath),
            parentRef: result.parentRef,
            parentDisplayHash: result.parentDisplayHash,
        };
        registerCommitDiffNavigation(nextNavigation, [result.leftUri, result.rightUri]);
    };
    const navigateCommitFileDiff = async (direction: "next" | "previous"): Promise<void> => {
        const editor = vscode.window.activeTextEditor;
        const navigation = getCommitDiffNavigationForEditor(editor);
        const state = await getCommitDiffNavigationState(editor);
        if (!state.active || !navigation) return;
        const target = getAdjacentCommitDiffFile(direction, navigation);
        if (target) await openCommitDiffNavigationFile(target, navigation);
    };
    const navigateIntelliGitDiffFile = async (direction: "next" | "previous"): Promise<void> => {
        const projectPanel = ProjectBranchComparisonPanel.getActivePanel();
        const editor = vscode.window.activeTextEditor ?? null;
        const projectState = await projectPanel?.getDiffNavigationState(editor);
        const commitDiffState = projectState?.active
            ? inactiveDiffNavigationState
            : await getCommitDiffNavigationState(editor);
        if (projectPanel && projectState?.active) {
            await projectPanel.navigateFile(direction);
        } else if (commitDiffState.active) {
            await navigateCommitFileDiff(direction);
        } else {
            await commitPanel.navigateFile(direction, editor ?? undefined);
        }
        await updateIntelliGitDiffNavigationContext();
    };

    const applyCurrentRepositoryContext = async (
        options: { resetGraph?: boolean; deferPanelRefresh?: boolean } = {},
    ): Promise<void> => {
        symbolInsights.invalidate();
        todoView.refresh();
        const repository = getCurrentRepository();
        const repositoryInfo = repository?.info ?? null;
        commitGraph.setRepositoryContext(repositoryInfo);
        commitPanel.setRepositoryContext(repositoryInfo);
        mergeConflicts.setRepositoryRoot(repository?.uri);
        refreshService.updateRepositoryRoots(
            repositoryService.listRepositories().map((entry) => entry.root),
        );

        if (!repository) {
            currentBranches = [];
            currentCommitDetail = null;
            branchStatusBar.update(null, currentBranches);
            commitDiffNavigationsByUri.clear();
            commitGraph.setBranches([]);
            await commitGraph.refresh({ reset: true });
            if (!options.deferPanelRefresh) {
                await commitPanel.refresh();
                await refreshService.refreshMergeConflicts();
            }
            clearSelection();
            await updateCommitDiffSourceContext();
            return;
        }

        currentBranches = await repository.gitOps.getBranches();
        branchStatusBar.update(repository, currentBranches, {
            mergeInProgress: await repository.gitOps.isMergeInProgress(),
        });
        commitGraph.setBranches(currentBranches);
        await commitGraph.refresh({ reset: options.resetGraph ?? true });
        if (!options.deferPanelRefresh) {
            await commitPanel.refresh();
            await refreshService.refreshMergeConflicts();
        }
        clearSelection();
        await updateCommitDiffSourceContext();
    };

    // --- Register views ---

    const emptyTreeProvider: vscode.TreeDataProvider<never> = {
        getTreeItem: () => {
            throw new Error("unreachable");
        },
        getChildren: () => [],
    };
    const badgeView = vscode.window.createTreeView("intelligit.fileCountBadge", {
        treeDataProvider: emptyTreeProvider,
    });
    const mergeConflictsView = vscode.window.createTreeView("intelligit.mergeConflicts", {
        treeDataProvider: mergeConflicts,
    });

    const updateBadge = (count: number) => {
        badgeView.badge =
            count > 0
                ? { tooltip: `${count} changed file${count !== 1 ? "s" : ""}`, value: count }
                : undefined;
    };

    // --- Refresh service ---

    type MergeConflictSessionOptions = {
        sourceBranch?: string;
        targetBranch?: string;
        repository?: RepositoryEntry;
    };

    let openConflictSession: (options?: MergeConflictSessionOptions) => Promise<void> =
        async () => undefined;

    const refreshService = new RefreshService(
        {
            gitOps,
            commitGraph,
            commitPanel,
            mergeConflicts,
            mergeConflictsView,
            onBranchesUpdated: async (branches) => {
                symbolInsights.invalidate();
                todoView.refresh();
                currentBranches = branches;
                branchStatusBar.update(getCurrentRepository(), currentBranches, {
                    mergeInProgress: await gitOps.isMergeInProgress(),
                });
            },
            onMergeConflictsRefreshed: async () => {
                const repository = getCurrentRepository();
                if (repository) await MergeConflictSessionPanel.refreshIfOpen({ repoRoot: repository.root });
            },
            onMergeConflictsDetected: async (count) => {
                const repository = getCurrentRepository();
                if (repository && MergeConflictSessionPanel.isOpen(repository.root)) return;
                await openConflictSession({
                    repository: repository ?? undefined,
                    targetBranch: currentBranches.find((branch) => branch.isCurrent)?.name,
                });
                vscode.window.showWarningMessage(
                    `Detected ${count} unresolved merge conflict file${count === 1 ? "" : "s"}. Opened Conflicts session.`,
                );
            },
        },
        repositoryService.listRepositories().map((entry) => entry.root),
    );

    // --- Merge conflict helpers ---

    let isFinalizingMerge = false;
    let isContinuingRebase = false;

    const ensureRepositoryContextActive = async (repository: RepositoryEntry): Promise<void> => {
        if (repository.root === getCurrentRepository()?.root) return;
        if (repositoryService.switchRepository(repository.root)) {
            await applyCurrentRepositoryContext({ resetGraph: true });
        }
    };

    const finalizeMergeIfReady = async (
        repository: RepositoryEntry = requireCurrentRepository(),
    ): Promise<boolean> => {
        if (isFinalizingMerge) return false;
        const conflicts = await repository.gitOps.getConflictFilesDetailed();
        if (conflicts.length > 0) return false;
        if (!(await repository.gitOps.isMergeInProgress())) return false;

        isFinalizingMerge = true;
        try {
            await ensureRepositoryContextActive(repository);
            const message = (await repository.gitOps.getPendingCommitMessage()) || "Merge commit";
            await runWithNotificationProgress("Committing merge...", async () => {
                await repository.gitOps.commit(message, false);
            });
            vscode.window.showInformationMessage("Merge committed successfully.");
            await vscode.commands.executeCommand("intelligit.refresh");
            return true;
        } finally {
            isFinalizingMerge = false;
        }
    };

    const continueRebaseIfReady = async (
        repository: RepositoryEntry = requireCurrentRepository(),
    ): Promise<boolean> => {
        if (isContinuingRebase) return false;
        const conflicts = await repository.gitOps.getConflictFilesDetailed();
        if (conflicts.length > 0) return false;
        if (!(await repository.gitOps.isRebaseInProgress())) return false;

        isContinuingRebase = true;
        try {
            await ensureRepositoryContextActive(repository);
            try {
                await runWithNotificationProgress("Continuing rebase...", async () => {
                    await repository.gitOps.continueRebase();
                });
            } catch (error) {
                if (!(await repository.gitOps.isRebaseInProgress()) ||
                    !(await repository.gitOps.getConflictFilesDetailed()).length) throw error;
                await refreshService.refreshConflictUi();
                vscode.window.showWarningMessage("Rebase stopped at the next conflicting commit.");
                return false;
            }
            vscode.window.showInformationMessage("Rebase continued successfully.");
            await vscode.commands.executeCommand("intelligit.refresh");
            return true;
        } finally {
            isContinuingRebase = false;
        }
    };

    const handleConflictStateChanged = async (
        repository: RepositoryEntry,
        resolvedPath?: string,
        refreshSession: boolean = true,
        finishWhenReady: boolean = true,
    ): Promise<void> => {
        await ensureRepositoryContextActive(repository);
        await refreshService.refreshConflictUi();
        if (resolvedPath && refreshSession) {
            await MergeConflictSessionPanel.refreshIfOpen({
                resolvedPath,
                repoRoot: repository.root,
            });
        }
        if (!finishWhenReady) return;
        if (await continueRebaseIfReady(repository)) return;
        await finalizeMergeIfReady(repository);
    };

    const openBuiltInMergeEditorForFile = async (
        repository: RepositoryEntry,
        filePath: string,
        inOverlay = false,
    ): Promise<void> => {
        const fileUri = vscode.Uri.file(
            path.join(repository.root, assertRepoRelativePath(filePath)),
        );
        try {
            const open = async () => { await vscode.commands.executeCommand("git.openMergeEditor", fileUri); };
            if (inOverlay) await openMergeInOverlay(fileUri, open);
            else await open();
        } catch (error) {
            const message = getErrorMessage(error);
            vscode.window.showWarningMessage(
                `VS Code merge editor command failed (${message}). Opening the file instead.`,
            );
            await vscode.commands.executeCommand("vscode.open", fileUri);
        }
    };

    const openMergeConflictForFile = async (
        filePath: string,
        repository: RepositoryEntry = requireCurrentRepository(),
        inOverlay = false,
    ): Promise<void> => {
        const safePath = assertRepoRelativePath(filePath);
        await ensureRepositoryContextActive(repository);
        const preferExternal = getPreferExternalMergeTool();

        if (preferExternal && getJetBrainsMergeToolPath()) {
            const opened = await openJetBrainsMergeToolForFile(
                safePath,
                repository.root,
                repository.gitOps,
                async () => {
                    await ensureRepositoryContextActive(repository);
                    await refreshService.refreshConflictUi();
                },
                (pathToOpen) => openBuiltInMergeEditorForFile(repository, pathToOpen, inOverlay),
            );
            if (opened) return;
        }

        await openBuiltInMergeEditorForFile(repository, safePath, inOverlay);
    };

    openConflictSession = async (options: MergeConflictSessionOptions = {}): Promise<void> => {
        const repository = options.repository ?? getCurrentRepository();
        if (!repository) return;
        await ensureRepositoryContextActive(repository);
        const labels = {
            sourceBranch: options.sourceBranch,
            targetBranch: options.targetBranch,
        };
        await MergeConflictSessionPanel.open(
            context.extensionUri,
            repository.gitOps,
            labels,
            {
                onOpenMergeConflict: async (filePath) => {
                    await openMergeConflictForFile(filePath, repository, true);
                },
                onConflictStateChanged: async (resolvedPath) => {
                    await handleConflictStateChanged(repository, resolvedPath, false, false);
                },
                onFinish: async () => {
                    if (await repository.gitOps.isRebaseInProgress()) return continueRebaseIfReady(repository);
                    return finalizeMergeIfReady(repository);
                },
                onAbort: async () => {
                    await vscode.commands.executeCommand("intelligit.refresh");
                },
            },
            { repoRoot: repository.root },
        );
    };

    // --- Register view providers ---

    context.subscriptions.push(
        badgeView,
        mergeConflictsView,
        commitPanel.onDidChangeFileCount(updateBadge),
        vscode.window.registerWebviewViewProvider(CommitGraphViewProvider.viewType, commitGraph),
        vscode.window.registerWebviewViewProvider(CommitInfoViewProvider.viewType, commitInfo),
        vscode.window.registerWebviewViewProvider(CommitPanelViewProvider.viewType, commitPanel),
    );

    // --- Wire data flow ---

    context.subscriptions.push(
        commitGraph.onCommitSelected(async (selection) => {
            const hash = typeof selection === "string" ? selection : selection.hash;
            const repoRoot =
                typeof selection === "string" ? requireCurrentRepository().root : selection.repoRoot;
            const requestId = ++commitDetailRequestSeq;
            try {
                const repository = repositoryService.listRepositories().find((entry) => entry.root === repoRoot);
                if (!repository) return;
                const detail = await repository.gitOps.getCommitDetail(hash);
                if (requestId !== commitDetailRequestSeq) return;
                currentCommitDetail = detail;
                commitGraph.setCommitDetail(detail);
                commitInfo.setCommitDetail(detail);
            } catch (err) {
                const msg = getErrorMessage(err);
                vscode.window.showErrorMessage(`Failed to load commit: ${msg}`);
            }
        }),
    );

    context.subscriptions.push(
        commitGraph.onBranchFilterChanged(() => {
            commitGraph.clearCommitDetail();
            commitInfo.clear();
            currentCommitDetail = null;
        }),
    );

    // Forward branch actions from webview context menu to VS Code commands
    context.subscriptions.push(
        commitGraph.onBranchAction(async ({ action, branchName, repoRoot, allRepositories }) => {
            if (allRepositories) {
                await runBranchActionInAllRepositories(action, branchName);
                return;
            }
            const targetRepository =
                repoRoot === undefined
                    ? getCurrentRepository()
                    : repositoryService.listRepositories().find(entry => entry.root === repoRoot);
            if (!targetRepository) {
                vscode.window.showWarningMessage("The selected repository is no longer open.");
                return;
            }
            const branches = await targetRepository.gitOps.getBranches();
            const branch = branches.find(branch => branch.name === branchName);
            if (!branch) return;
            if (action === "openWorktree") {
                await openWorktreeForBranch(targetRepository, branch);
                return;
            }
            if (targetRepository.root !== getCurrentRepository()?.root) {
                repositoryService.switchRepository(targetRepository.root);
                await applyCurrentRepositoryContext({ resetGraph: true });
            }
            if (action === "newWorktreeFrom") {
                await openNewWorktreeDialog(targetRepository, branch);
                return;
            }
            const item = { branch, repoRoot: targetRepository.root };
            await vscode.commands.executeCommand(`intelligit.${action}`, item);
        }),
    );

    context.subscriptions.push(
        commitGraph.onBranchPopupAction(async ({ action, root, refName, allRepositories }) => {
            if (
                action === "worktrees" &&
                !root &&
                repositoryService.listRepositories().length > 1
            ) {
                await openAllWorktreesDialog();
                return;
            }
            if (action === "newWorktree" && allRepositories && !root && repositoryService.listRepositories().length > 1) {
                try {
                    await openBatchWorktreeDialog();
                } catch (error) {
                    vscode.window.showErrorMessage(getErrorMessage(error));
                }
                return;
            }
            const targetRepository = root
                ? repositoryService.listRepositories().find(entry => entry.root === root) ?? null
                : getCurrentRepository();
            if (root && !targetRepository) {
                vscode.window.showWarningMessage("The selected repository is no longer open.");
                return;
            }
            if (targetRepository && targetRepository.root !== getCurrentRepository()?.root) {
                repositoryService.switchRepository(targetRepository.root);
                await applyCurrentRepositoryContext({ resetGraph: true });
            }
            switch (action) {
                case "switchRepository":
                    return;
                case "commit":
                    await vscode.commands.executeCommand("intelligit.commitPanel.focus");
                    return;
                case "checkoutRevision": {
                    if (allRepositories && refName) {
                        await checkoutRefInAllRepositories(refName);
                        return;
                    }
                    if (!targetRepository) return;
                    const revision =
                        refName ??
                        (await vscode.window.showInputBox({
                            prompt: "Checkout tag, branch, or revision",
                            placeHolder: "tag, branch, or commit hash",
                            ignoreFocusOut: true,
                        }));
                    const trimmed = revision?.trim();
                    if (!trimmed) return;
                    try {
                        if (!refName) {
                            const branches = await targetRepository.gitOps.getBranches();
                            const branch = branches.find(candidate => !candidate.isRemote && candidate.name === trimmed);
                            if (branch) {
                                await vscode.commands.executeCommand("intelligit.checkout", { branch, repoRoot: targetRepository.root });
                                return;
                            }
                        }
                        if (refName) {
                            await targetRepository.executor.run(["switch", "--no-overwrite-ignore", "--detach", "--", `refs/tags/${refName}`]);
                        } else {
                            // A trailing path separator keeps checkout from interpreting the revision as a file.
                            if (trimmed.startsWith("-") && trimmed !== "-") throw new Error("Enter a branch, tag, or commit.");
                            await targetRepository.executor.run(["checkout", "--no-overwrite-ignore", trimmed, "--"]);
                        }
                        vscode.window.showInformationMessage(`Checked out ${trimmed}`);
                        await vscode.commands.executeCommand("intelligit.refresh");
                    } catch (error) {
                        const message = getErrorMessage(error);
                        vscode.window.showErrorMessage(`Checkout failed: ${message}`);
                    }
                    return;
                }
                case "updateProject":
                case "push": {
                    if (!targetRepository) return;
                    const name = (await targetRepository.executor.run(["branch", "--show-current"])).trim();
                    if (name) {
                        const command = action === "push" ? "pushBranch" : "updateBranch";
                        await vscode.commands.executeCommand(`intelligit.${command}`, {
                            branch: { name },
                            repoRoot: targetRepository.root,
                        });
                    }
                    return;
                }
                case "newBranch":
                    await createBranchFromPopup(targetRepository);
                    return;
                case "newWorktree": {
                    if (!targetRepository) return;
                    const branches = await targetRepository.gitOps.getBranches();
                    const branch =
                        branches.find((item) => item.isCurrent && !item.isRemote) ??
                        branches.find((item) => !item.isRemote) ??
                        branches[0];
                    if (!branch) {
                        vscode.window.showWarningMessage(
                            `No branch was found in ${targetRepository.info.name}.`,
                        );
                        return;
                    }
                    await openNewWorktreeDialog(targetRepository, branch);
                    return;
                }
                case "worktrees":
                    if (targetRepository) {
                        await openWorktreesDialog(targetRepository);
                    }
                    return;
            }
        }),
    );

    context.subscriptions.push(
        commitGraph.onChooseWorktreeLocation(async ({ currentLocation }) => {
            const picked = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select",
                defaultUri: currentLocation ? vscode.Uri.file(currentLocation) : undefined,
            });
            const selected = picked?.[0]?.fsPath;
            if (selected) {
                commitGraph.setWorktreeLocationSelected(selected);
            }
        }),
    );

    if (vscode.lm?.registerTool) {
        type WorktreeInput = { repoRoot: string; fromBranch: string; newBranch?: string };
        context.subscriptions.push(vscode.lm.registerTool<WorktreeInput>("intelligit_create_worktree", {
            prepareInvocation({ input }) {
                return {
                    invocationMessage: "Creating IntelliGit worktree",
                    confirmationMessages: {
                        title: "Create worktree and open a new window?",
                        message: `Repository: ${input.repoRoot}\nBase: ${input.fromBranch}\nBranch: ${input.newBranch ?? input.fromBranch}\nCopy local configuration and open the new worktree.`,
                    },
                };
            },
            async invoke({ input }, token) {
                if (!vscode.workspace.isTrusted) throw new Error("Workspace trust is required to create a worktree.");
                if (token.isCancellationRequested) throw new vscode.CancellationError();
                const result = await createWorktree({
                    repoRoot: input.repoRoot,
                    branchName: input.fromBranch,
                    createBranch: input.newBranch !== undefined,
                    newBranchName: input.newBranch,
                    location: getDefaultWorktreeLocation(input.repoRoot),
                    projectName: getDefaultWorktreeProjectName(input.repoRoot, input.newBranch ?? input.fromBranch),
                });
                return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(result))]);
            },
        }));
    }
    let batchSequence = 0;
    let batch: {
        id: number;
        selectionKey: string;
        primaryRepository?: string;
        created: Map<string, { path: string; marker: string | null }>;
        branch?: string;
        workspace?: string;
        openedWorkspace?: string;
        chatId?: string;
        busy: boolean;
    } | undefined;
    context.subscriptions.push(commitGraph.onBatchWorktrees(handleBatchWorktrees));
    context.subscriptions.push(commitGraph.onCreateWorktree(handleCreateWorktreeRequest));
    context.subscriptions.push(commitGraph.onOpenWorktree(handleOpenWorktreeRequest));
    context.subscriptions.push(commitGraph.onDeleteWorktree(handleDeleteWorktreeRequest));

    context.subscriptions.push(
        commitGraph.onCommitAction(async (payload) => {
            const action = payload.action;
            const hash = payload.hash;
            try {
                const repository = requireRepository(payload.repoRoot);
                await handleCommitContextAction({
                    action,
                    hash,
                    hashes: payload.hashes,
                    editHistoryMessage: prompt => commitGraph.editHistoryMessage(prompt),
                    executor: repository.executor,
                    gitOps: repository.gitOps,
                    repoRoot: repository.root,
                    refreshAll: () => refreshService.refreshAll(),
                });
            } catch (error) {
                const message = getErrorMessage(error);
                console.error(`Commit action '${action}' failed:`, error);
                vscode.window.showErrorMessage(`Commit action failed: ${message}`);
            }
        }),
    );

    const handleOpenCommitFileDiff = async (params: {
        commitHash: string;
        filePath: string;
        repoRoot: string;
    }): Promise<void> => {
        try {
            const repository = requireRepository(params.repoRoot);
            const detail =
                currentCommitDetail?.hash === params.commitHash &&
                currentCommitDetail.repoRoot === repository.root
                    ? currentCommitDetail
                    : await repository.gitOps.getCommitDetail(params.commitHash);
            currentCommitDetail = detail;
            const result = await openCommitFileDiff(
                params.commitHash,
                params.filePath,
                repository.root,
                repository.gitOps,
                repository.executor,
            );
            if (!result) return;
            const navigation = {
                commitHash: params.commitHash,
                parentRef: result.parentRef,
                parentDisplayHash: result.parentDisplayHash,
                repoRoot: repository.root,
                filePath: assertRepoRelativePath(params.filePath),
                files: detail.files.map((file) => assertRepoRelativePath(file.path)),
            };
            registerCommitDiffNavigation(navigation, [result.leftUri, result.rightUri]);
            await updateIntelliGitDiffNavigationContext();
        } catch (error) {
            const message = getErrorMessage(error);
            vscode.window.showErrorMessage(`Failed to open commit diff: ${message}`);
        }
    };

    const handleOpenCommitChanges = async (params: {
        commitHash: string;
        repoRoot: string;
    }): Promise<void> => {
        try {
            const repository = repositoryService
                .listRepositories()
                .find((entry) => entry.root === params.repoRoot);
            if (!repository) throw new Error("Repository is no longer open.");
            await openCommitChanges(
                params.commitHash,
                repository.root,
                repository.executor,
            );
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to open commit changes: ${getErrorMessage(error)}`);
        }
    };

    context.subscriptions.push(
        commitGraph.onOpenCommitFileDiff(handleOpenCommitFileDiff),
        commitInfo.onOpenCommitFileDiff(handleOpenCommitFileDiff),
        commitGraph.onOpenCommitChanges(handleOpenCommitChanges),
        commitInfo.onOpenCommitChanges(handleOpenCommitChanges),
    );

    // --- Helper ---

    const clearSelection = () => {
        commitGraph.clearCommitDetail();
        commitInfo.clear();
        currentCommitDetail = null;
    };

    async function listWorktrees(repository: RepositoryEntry): Promise<GitWorktree[]> {
        return listGitWorktrees(repository.executor);
    }

    async function refreshRepositoryWorktrees(repository: RepositoryEntry): Promise<GitWorktree[]> {
        const worktrees = await listWorktrees(repository);
        commitGraph.setRepositoryWorktrees(repository.root, worktrees);
        return worktrees;
    }

    async function openWorktreesDialog(repository: RepositoryEntry): Promise<void> {
        try {
            const trees = await refreshRepositoryWorktrees(repository);
            const groups = await getWorktreeGroups(trees.map(tree => tree.path));
            commitGraph.openWorktreesDialog(repository.root, groups);
        } catch (error) {
            const message = getErrorMessage(error);
            vscode.window.showErrorMessage(`Failed to load worktrees: ${message}`);
        }
    }

    async function getWorktreeGroups(paths: string[]) {
        if (!context.globalStorageUri || !vscode.workspace.isTrusted || vscode.env.remoteName) return {};
        return worktreeGroupsFor(context.globalStorageUri.fsPath, paths);
    }

    async function openAllWorktreesDialog(): Promise<void> {
        try {
            const lists = await Promise.all(repositoryService.listRepositories().map(refreshRepositoryWorktrees));
            commitGraph.openWorktreesDialog(undefined, await getWorktreeGroups(lists.flat().map(tree => tree.path)));
        } catch (error) {
            const message = getErrorMessage(error);
            vscode.window.showErrorMessage(`Failed to load worktrees: ${message}`);
        }
    }

    async function openWorktreeForBranch(
        repository: RepositoryEntry,
        branch: Branch,
    ): Promise<void> {
        try {
            const worktrees = await refreshRepositoryWorktrees(repository);
            const worktree = findWorktreeForBranch(branch, worktrees);
            if (!worktree) {
                vscode.window.showWarningMessage(
                    `No worktree is checked out for '${branch.name}'.`,
                );
                return;
            }
            await openWorktreePath(worktree.path);
        } catch (error) {
            const message = getErrorMessage(error);
            vscode.window.showErrorMessage(`Failed to open worktree: ${message}`);
        }
    }

    async function handleOpenWorktreeRequest(payload: WorktreePathPayload): Promise<void> {
        try {
            const repository = repositoryService
                .listRepositories()
                .find((entry) => entry.root === payload.repoRoot);
            if (!repository) throw new Error("Repository was not found for the requested worktree.");

            const worktrees = await refreshRepositoryWorktrees(repository);
            const worktree = findWorktreeByPath(worktrees, payload.path);
            if (!worktree) throw new Error(`Worktree was not found: ${payload.path}`);
            if (worktree.prunable || (payload.marker !== undefined && payload.marker !== worktree.marker)) {
                throw new Error("The worktree changed. Reopen Worktrees and try again.");
            }
            if (payload.codexAction === "openGroupInCodex" || payload.codexAction === "resumeGroupInCodex") {
                const groups = await getWorktreeGroups([worktree.path]);
                const group = groups[worktree.path]?.find(candidate => candidate.id === payload.groupId);
                if (!group) throw new Error("This worktree group changed or a member was removed. Reopen Worktrees to refresh.");
                const storage = context.globalStorageUri.fsPath;
                if (payload.codexAction === "resumeGroupInCodex") {
                    await resumeWorktreeGroupInCodex(storage, group);
                } else {
                    const id = await startWorktreeCodexChat(storage, group.roots, worktree.path);
                    if (id) await openCodexChat(id);
                }
                return;
            }
            if (payload.codexAction === "openInCodex" || payload.codexAction === "resumeCodex") {
                await vscode.commands.executeCommand("intelligit." + payload.codexAction, vscode.Uri.file(worktree.path), payload.resumeTarget);
                return;
            }
            await openWorktreePath(worktree.path);
        } catch (error) {
            const message = getErrorMessage(error);
            vscode.window.showErrorMessage(`Failed to open worktree: ${message}`);
        }
    }

    async function handleDeleteWorktreeRequest(payload: WorktreePathPayload): Promise<void> {
        try {
            const repository = repositoryService
                .listRepositories()
                .find((entry) => entry.root === payload.repoRoot);
            if (!repository) throw new Error("Repository was not found for the requested worktree.");

            const worktrees = await listWorktrees(repository);
            const worktree = findWorktreeByPath(worktrees, payload.path);
            if (!worktree) throw new Error(`Worktree was not found: ${payload.path}`);
            const actualPath = await fs.realpath(worktree.path).catch(() => worktree.path);
            const openRoots = await Promise.all(repositoryService.listRepositories().map(entry =>
                fs.realpath(entry.root).catch(() => entry.root)));
            if (openRoots.some(root => isCurrentWorktreePath(root, actualPath))) {
                throw new Error("A worktree open in this window cannot be deleted.");
            }

            const marker = await worktreeMarker(worktree.path).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== "ENOENT") throw error;
                return undefined;
            });
            const changedMessage = "The worktree changed. Reopen Worktrees and try again.";
            if (marker !== payload.marker) throw new Error(changedMessage);
            const originalDirectory = await fs.lstat(worktree.path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== "ENOENT") throw error;
                return null;
            });
            const remove = (force: boolean) => runWithNotificationProgress(
                `Deleting worktree ${path.basename(worktree.path)}...`,
                async () => {
                    const currentMarker = await worktreeMarker(worktree.path).catch((error: NodeJS.ErrnoException) => {
                        if (error.code !== "ENOENT") throw error;
                        return undefined;
                    });
                    if (marker !== currentMarker || (force && !currentMarker)) throw new Error(changedMessage);
                    return repository.executor.run(force
                        ? ["worktree", "remove", "--force", worktree.path]
                        : buildWorktreeRemoveArgs(worktree.path));
                },
            );
            let removalError: unknown;
            try {
                await remove(false);
            } catch (error) {
                removalError = error;
                if (/contains modified or untracked files, use --force to delete it/i.test(getErrorMessage(error))) {
                    const choice = await vscode.window.showWarningMessage(
                        `Worktree ${path.basename(worktree.path)} has modified or untracked files.`,
                        {
                            modal: true,
                            detail: `Force deleting ${worktree.path} permanently discards its local changes and untracked files.`,
                        },
                        "Force Delete Worktree",
                    );
                    if (choice !== "Force Delete Worktree") {
                        commitGraph.setWorktreeDeleteResult({
                            success: false,
                            message: "Deletion canceled. Worktree and local files were kept.",
                        });
                        return;
                    }
                    try {
                        await remove(true);
                        removalError = undefined;
                    } catch (forceError) {
                        removalError = forceError;
                    }
                }
            }
            // Git may unregister the worktree even when its final rmdir fails.
            const remaining = await refreshRepositoryWorktrees(repository).catch(error => {
                throw removalError ?? error;
            });
            if (findWorktreeByPath(remaining, worktree.path)) {
                throw removalError ?? new Error(`Worktree is still registered: ${worktree.path}`);
            }
            let cleanupWarning: string | undefined;
            try {
                await cleanupRemovedWorktreeDirectory(worktree.path, originalDirectory);
            } catch (error) {
                cleanupWarning = `Worktree unregistered; directory kept at ${worktree.path}: ${getErrorMessage(error)}`;
            }
            const workspacePath = getWorktreeWorkspacePath(worktree.path);
            try {
                if (marker) await removeGeneratedWorktreeWorkspace(worktree.path, marker);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                    vscode.window.showWarningMessage(
                        `Worktree deleted, but could not remove workspace file ${workspacePath}: ${getErrorMessage(error)}`,
                    );
                }
            }
            if (marker && context.globalStorageUri) {
                await cleanupBatchWorkspaces(context.globalStorageUri.fsPath, worktree.path, marker).catch(error =>
                    vscode.window.showWarningMessage(`Worktree deleted, but its batch workspace could not be updated: ${getErrorMessage(error)}`));
            }
            commitGraph.setWorktreeDeleteResult({ success: true, path: worktree.path });
            if (cleanupWarning) vscode.window.showWarningMessage(cleanupWarning);
            else vscode.window.showInformationMessage(`Deleted worktree at ${worktree.path}.`);
        } catch (error) {
            const message = getErrorMessage(error);
            commitGraph.setWorktreeDeleteResult({ success: false, message });
            vscode.window.showErrorMessage(`Failed to delete worktree: ${message}`);
        }
    }

    async function openWorktreePath(
        worktreePath: string,
        preferredWorkspacePath?: string | null,
    ): Promise<void> {
        let targetWorkspacePath = preferredWorkspacePath;
        if (targetWorkspacePath === undefined) {
            const isOpenInCurrentWorkspace = repositoryService
                .listRepositories()
                .some((repository) => sameFsPath(repository.root, worktreePath));
            targetWorkspacePath =
                isOpenInCurrentWorkspace && workspaceFilePath
                    ? workspaceFilePath
                    : await findWorktreeWorkspacePath(worktreePath);
        }
        await vscode.commands.executeCommand(
            "vscode.openFolder",
            vscode.Uri.file(targetWorkspacePath ?? worktreePath),
            true,
        );
    }

    function findWorktreeByPath(worktrees: GitWorktree[], worktreePath: string): GitWorktree | null {
        return worktrees.find((worktree) => sameFsPath(worktree.path, worktreePath)) ?? null;
    }

    function sameFsPath(left: string, right: string): boolean {
        const normalizedLeft = path.resolve(left);
        const normalizedRight = path.resolve(right);
        return process.platform === "win32"
            ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
            : normalizedLeft === normalizedRight;
    }

    async function openNewWorktreeDialog(
        repository: RepositoryEntry,
        branch: Branch,
    ): Promise<void> {
        try {
            const worktrees = await refreshRepositoryWorktrees(repository);
            commitGraph.openWorktreeDialog({
                repository: repository.info,
                branch,
                defaultLocation: getDefaultWorktreeLocation(repository.root),
                defaultProjectName: getDefaultWorktreeProjectName(repository.root, branch.name),
                worktrees,
            });
        } catch (error) {
            const message = getErrorMessage(error);
            vscode.window.showErrorMessage(`Failed to open New Worktree dialog: ${message}`);
        }
    }

    async function handleCreateWorktreeRequest(payload: CreateWorktreePayload): Promise<void> {
        try {
            const result = await createWorktree(payload);
            for (const warning of result.warnings) vscode.window.showWarningMessage(warning);
            commitGraph.setWorktreeCreateResult({ success: true, path: result.path });
            vscode.window.showInformationMessage(`Created worktree at ${result.path}.`);
        } catch (error) {
            const message = getErrorMessage(error);
            commitGraph.setWorktreeCreateResult({ success: false, message });
            vscode.window.showErrorMessage(`Failed to create worktree: ${message}`);
        }
    }

    async function openBatchWorktreeDialog(): Promise<void> {
        if (batch?.busy) return;
        const id = ++batchSequence;
        const primaryRepository = getCurrentRepository()?.root;
        const repos = await Promise.all(repositoryService.listRepositories().map(async repo => ({
            root: repo.root,
            name: repo.info.name,
            targetPrefix: path.join(getDefaultWorktreeLocation(repo.root), path.basename(repo.root) + "-"),
            branches: await repo.gitOps.getBranches(),
        })));
        if (id !== batchSequence || batch?.busy) return;
        const selectionKey = "worktreeBatchSelection:" + JSON.stringify(repos.map(repo => repo.root).sort());
        batch = { id, selectionKey, primaryRepository, created: new Map(), busy: false };
        commitGraph.openBatchWorktrees(id, repos, context.globalState?.get<string[]>(selectionKey));
    }

    async function handleBatchWorktrees(request: BatchWorktreeRequest): Promise<void> {
        const session = batch;
        if (!session || request.id !== session.id || session.busy) return;
        session.busy = true;
        const result: BatchWorktreeResult = { id: session.id, created: {}, errors: {} };
        const verifyCreatedWorktrees = async () => {
            for (const checkout of session.created.values()) {
                const marker = await worktreeMarker(checkout.path).catch(() => null);
                if (!marker || marker !== checkout.marker) {
                    throw new Error(`A worktree from this batch changed at ${checkout.path}. Reopen Worktrees before retrying.`);
                }
            }
        };
        try {
            if (!vscode.workspace.isTrusted) throw new Error("Workspace trust is required to create worktrees.");
            const name = request.branch.trim();
            if (!isValidBranchName(name) || (session.branch && session.branch !== name)) {
                throw new Error("Choose a valid new branch for the batch.");
            }
            await verifyCreatedWorktrees();
            const plans: Awaited<ReturnType<typeof prepareWorktree>>[] = [];
            const gitDirs = new Set<string>();
            const paths = new Set<string>();
            // Check the entire selection before the first fetch or worktree add.
            for (const { root, base } of request.targets) {
                if (session.created.has(root)) continue;
                try {
                    const plan = await prepareWorktree({
                        repoRoot: root, branchName: base, createBranch: true, newBranchName: name,
                        location: getDefaultWorktreeLocation(root), projectName: getDefaultWorktreeProjectName(root, name),
                    });
                    const common = (await plan.repository.executor.run(["rev-parse", "--git-common-dir"])).trim();
                    const gitDir = await fs.realpath(path.resolve(root, common));
                    const dest = path.join(await fs.realpath(path.dirname(plan.targetPath)), path.basename(plan.targetPath));
                    const key = process.platform === "win32" ? dest.toLowerCase() : dest;
                    if (gitDirs.has(gitDir)) throw new Error("Another selected checkout uses the same Git repository.");
                    if (paths.has(key)) throw new Error(`Duplicate target directory: ${dest}`);
                    gitDirs.add(gitDir);
                    paths.add(key);
                    plans.push(plan);
                } catch (error) {
                    result.errors[root] = getErrorMessage(error);
                }
            }
            if (Object.keys(result.errors).length) return;

            for (const plan of plans) {
                try {
                    const added = await addPreparedWorktree(plan, false);
                    session.created.set(plan.repository.root, {
                        path: added.path, marker: await worktreeMarker(added.path).catch(() => null),
                    });
                    session.branch = name;
                    session.workspace = undefined;
                    session.chatId = undefined;
                    for (const warning of added.warnings) void vscode.window.showWarningMessage(warning);
                } catch (error) {
                    result.errors[plan.repository.root] = getErrorMessage(error);
                }
            }
            if (Object.keys(result.errors).length) return;
            if (!session.created.size) throw new Error("Select at least one repository.");

            await verifyCreatedWorktrees();
            // Keep original membership separate from the editable VS Code workspace.
            if (!session.workspace) {
                const storage = path.join(context.globalStorageUri.fsPath, "workspaces");
                await fs.mkdir(storage, { recursive: true });
                const directory = await fs.mkdtemp(path.join(storage, "batch-"));
                const file = path.join(directory, "worktrees-" + sanitizeWorktreeNamePart(name) + ".code-workspace");
                const members = Array.from(session.created, ([root, target]) => ({ name: path.basename(root), ...target }));
                const folders = members.map(({ name, path }) => ({ name, path }));
                await fs.writeFile(file, JSON.stringify({ folders }, null, 2) + "\n", { flag: "wx" });
                await fs.writeFile(path.join(directory, "members.json"), JSON.stringify({ folders: members }), { flag: "wx" });
                session.workspace = file;
            }
            await context.globalState?.update(session.selectionKey, Array.from(session.created.keys()))
                .then(undefined, error => console.warn("IntelliGit could not remember worktree selection", error));
            if (session.openedWorkspace !== session.workspace) {
                await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(session.workspace), true);
                session.openedWorkspace = session.workspace;
            }
            if (request.destination === "codex") {
                await verifyCreatedWorktrees();
                const paths = Array.from(session.created.values(), item => item.path);
                const primary = (session.primaryRepository && session.created.get(session.primaryRepository)?.path) || paths[0];
                session.chatId ??= await startWorktreeCodexChat(context.globalStorageUri.fsPath, paths, primary);
                if (!session.chatId) return;
                await verifyCreatedWorktrees();
                await openCodexChat(session.chatId);
            }
            result.opened = true;
            batch = undefined;
        } catch (error) {
            result.message = getErrorMessage(error);
        } finally {
            session.busy = false;
            result.created = Object.fromEntries(Array.from(session.created, ([root, checkout]) => [root, checkout.path]));
            commitGraph.setBatchWorktreeResult(result);
        }
    }

    async function prepareWorktree(payload: CreateWorktreePayload) {
        const repository = repositoryService
            .listRepositories()
            .find((entry) => entry.root === payload.repoRoot);
        if (!repository) {
            throw new Error("Repository was not found for the requested worktree.");
        }

        const branches = await repository.gitOps.getBranches();
        const branch = branches.find(branch => branch.name === payload.branchName);
        if (!branch) {
            throw new Error(`Branch '${payload.branchName}' was not found.`);
        }

        const newBranchName = payload.createBranch ? payload.newBranchName?.trim() ?? "" : undefined;
        if (payload.createBranch && (!newBranchName || !isValidBranchName(newBranchName))) {
            throw new Error(`Invalid branch name '${newBranchName}'.`);
        }

        if (newBranchName) {
            await repository.executor.run(["check-ref-format", "--branch", newBranchName]);
            const conflict = branches.filter(branch => !branch.isRemote).map(branch => branch.refName ?? branch.name)
                .find(name => name === newBranchName || name.startsWith(newBranchName + "/") || newBranchName.startsWith(name + "/"));
            if (conflict) throw new Error(`Branch '${newBranchName}' conflicts with local branch '${conflict}'.`);
        }

        const targetPath = await resolveAndValidateWorktreeTarget(
            payload.location,
            payload.projectName,
        );
        const worktrees = await listWorktrees(repository);
        const checkout = newBranchName ? undefined : defaultWorktreeCheckout(branch, branches, worktrees);
        if (checkout?.error) throw new Error(checkout.error);

        if (worktrees.some(tree => sameFsPath(tree.path, targetPath))) throw new Error(`Worktree already registered at ${targetPath}.`);
        return { repository, branch, newBranchName, targetPath, worktrees, checkout };
    }

    async function createWorktree(payload: CreateWorktreePayload) {
        const prepared = await prepareWorktree(payload);
        return addPreparedWorktree(prepared, true);
    }

    async function addPreparedWorktree(prepared: Awaited<ReturnType<typeof prepareWorktree>>, openSingle: boolean) {
        const { repository, branch, newBranchName, targetPath, worktrees, checkout } = prepared;
        const warnings: string[] = [];
        const remoteTarget = resolveRemoteBranchTarget(branch);
        await runWithNotificationProgress(`Creating worktree ${path.basename(targetPath)}...`, async () => {
            const sourceName = branch.refName ?? branch.name;
            let base = `refs/heads/${sourceName}`;
            if (remoteTarget) {
                const trackingRef = `refs/remotes/${remoteTarget.remote}/${remoteTarget.remoteBranch}`;
                await repository.executor.run([
                    "fetch", "--recurse-submodules=no", "--progress", "--", remoteTarget.remote,
                    `+refs/heads/${remoteTarget.remoteBranch}:${trackingRef}`,
                ]);
                base = trackingRef;
            }
            if ((!branch.isRemote && sourceName === "master") ||
                (remoteTarget && checkout?.name === "master" && !checkout.createTrackingBranch)) {
                base = await syncWorktreeMaster(repository.executor, worktrees);
            }
            const fromBranch = checkout && !checkout.createTrackingBranch ? checkout.name : base;
            const createdBranch = checkout?.createTrackingBranch ? checkout.name : newBranchName;
            try {
                await repository.executor.run(buildWorktreeAddArgs({
                    targetPath, fromBranch, newBranchName: createdBranch, track: checkout?.createTrackingBranch,
                }));
            } catch (error) {
                // Git registers the checkout before invoking post-checkout. A hook
                // failure can therefore leave a usable worktree despite a failed exit.
                const expectedHead = await repository.executor.run(["rev-parse", "--verify", fromBranch]).catch(() => "");
                const registered = await listWorktrees(repository).then(trees => findWorktreeByPath(trees, targetPath), () => null);
                if (!registered || registered.branch !== (createdBranch ?? checkout?.name) ||
                    !registered.head || registered.head !== expectedHead.trim() ||
                    !await worktreeMarker(registered.path).catch(() => null)) throw error;
                warnings.push(`Worktree registered at ${targetPath}, but Git reported an error: ${getErrorMessage(error)}`);
            }
        });

        try {
            await copyWorktreeLocalFiles(repository.root, targetPath);
        } catch (error) {
            warnings.push(
                `Worktree created, but failed to copy .envrc or .vscode: ${getErrorMessage(error)}`,
            );
        }

        let createdWorkspacePath: string | null = null;
        if (openSingle && workspaceFilePath) {
            try {
                createdWorkspacePath = await copyWorktreeWorkspaceFile(
                    workspaceFilePath,
                    repository.root,
                    targetPath,
                );
            } catch (error) {
                warnings.push(
                    `Worktree created, but failed to copy the workspace file: ${getErrorMessage(error)}`,
                );
            }
        }

        try {
            await refreshRepositoryWorktrees(repository);
        } catch (error) {
            warnings.push(`Worktree created, but could not refresh the list: ${getErrorMessage(error)}`);
        }
        try {
            if (openSingle) await openWorktreePath(targetPath, createdWorkspacePath);
        } catch (error) {
            warnings.push(`Worktree created, but could not open the window: ${getErrorMessage(error)}`);
        }
        return { path: targetPath, workspacePath: createdWorkspacePath, warnings };
    }

    const checkoutBranchInAllRepositories = async (branchName: string): Promise<void> => {
        const repositories = repositoryService.listRepositories();
        const targets: Array<{ repository: (typeof repositories)[number]; branch: Branch; branches: Branch[] }> = [];
        for (const repository of repositories) {
            let branches: Branch[];
            try {
                branches = await repository.gitOps.getBranches();
            } catch (error) {
                vscode.window.showErrorMessage(`Batch checkout was not started. Could not read branches for ${repository.info.name}: ${getErrorMessage(error)}`);
                return;
            }
            const branch = branches.find(branch => branch.name === branchName);
            if (!branch) {
                vscode.window.showErrorMessage(
                    `Batch checkout was not started. '${branchName}' does not exist in ${repository.info.name}.`,
                );
                return;
            }
            targets.push({ repository, branch, branches });
        }

        const outcomes = targets.map(() => "not attempted");
        let failure: string | undefined;
        let conflicts = false;
        try {
            await runWithNotificationProgress(`Checking out ${branchName} in all repositories...`, async () => {
                for (const [index, target] of targets.entries()) {
                    try {
                        const result = await checkoutBranchKeepingChanges(target.repository, target.branch, target.branches,
                            openConflictSession, () => refreshService.refreshConflictUi());
                        if (result.status === "cancelled") {
                            outcomes[index] = "cancelled";
                            break;
                        }
                        if (result.status === "conflicts") {
                            outcomes[index] = "switched with conflicts (backup in Stash)";
                            conflicts = true;
                            break;
                        }
                        outcomes[index] = result.keptStash ? "switched (changes in Stash)" : "switched";
                    } catch (error) {
                        outcomes[index] = "failed";
                        failure = getErrorMessage(error);
                        break;
                    }
                }
            });
            const summary = targets.map(({ repository }, i) => `${repository.info.name}: ${outcomes[i]}`).join(" · ");
            const message = `Checkout '${branchName}' — ${summary}`;
            if (failure !== undefined) vscode.window.showErrorMessage(`${message}\n${failure}`);
            else if (conflicts) vscode.window.showWarningMessage(message);
            else vscode.window.showInformationMessage(message);
        } finally {
            await vscode.commands.executeCommand("intelligit.refresh");
        }
    };

    const runBranchActionInAllRepositories = async (
        action: string,
        branchName: string,
    ): Promise<void> => {
        if (action === "checkout") {
            await checkoutBranchInAllRepositories(branchName);
            return;
        }

        const supportedActions = new Set([
            "checkoutAndRebase",
            "rebaseCurrentOnto",
            "mergeIntoCurrent",
            "updateBranch",
            "pushBranch",
        ]);
        if (!supportedActions.has(action)) return;

        const repositories = repositoryService.listRepositories();
        const targets: Array<{
            repository: (typeof repositories)[number];
            branch: Branch;
            branches: Branch[];
            currentBranchName?: string;
            tracked?: { remote: string; remoteBranch: string };
        }> = [];

        for (const repository of repositories) {
            const branches = await repository.gitOps.getBranches();
            const branch = branches.find(branch => branch.name === branchName);
            if (!branch) {
                vscode.window.showErrorMessage(
                    `Action failed: '${branchName}' does not exist in ${repository.info.name}.`,
                );
                return;
            }
            if ((action === "updateBranch" || action === "pushBranch") && branch.isRemote) {
                vscode.window.showErrorMessage(
                    `Action failed: '${branchName}' is not a local branch in ${repository.info.name}.`,
                );
                return;
            }
            let tracked;
            if (action === "updateBranch") {
                try {
                    tracked = (await readBranchTracking(repository.executor, branch.refName ?? branch.name)).upstream ?? undefined;
                    if (!tracked) throw new Error(`No tracked remote branch configured for '${branch.name}'.`);
                } catch (error) {
                    vscode.window.showErrorMessage(`Update failed in ${repository.info.name}: ${getErrorMessage(error)}`);
                    return;
                }
            }
            targets.push({
                repository,
                branch,
                branches,
                currentBranchName: (await repository.executor.run(["branch", "--show-current"])).trim() || undefined,
                tracked,
            });
        }

        const actionLabel =
            action === "mergeIntoCurrent"
                ? "Merging"
                : action === "rebaseCurrentOnto"
                  ? "Rebasing"
                  : action === "updateBranch"
                    ? "Updating"
                    : action === "pushBranch"
                      ? "Pushing"
                      : "Checking out and rebasing";
        const successVerb =
            action === "mergeIntoCurrent"
                ? "Merged"
                : action === "rebaseCurrentOnto"
                  ? "Rebased"
                  : action === "updateBranch"
                    ? "Updated"
                    : action === "pushBranch"
                      ? "Pushed"
                      : "Checked out and rebased";
        try {
            const pushOutputs: string[] = [];
            const completed = await runWithNotificationProgress(
                `${actionLabel} ${branchName} in all repositories...`,
                async () => {
                    for (const target of targets) {
                        switch (action) {
                            case "mergeIntoCurrent":
                                if (!await mergeBranchIntoCurrent(target.repository, target.branch.name, target.currentBranchName, openConflictSession)) {
                                    await refreshService.refreshConflictUi();
                                    return false;
                                }
                                break;
                            case "rebaseCurrentOnto":
                                await target.repository.executor.run(["rebase", target.branch.name]);
                                break;
                            case "checkoutAndRebase": {
                                const onto = target.currentBranchName;
                                if (!onto) {
                                    throw new Error(
                                        `No current branch found in ${target.repository.info.name}.`,
                                    );
                                }
                                const checkedOut = await checkoutBranch(
                                    target.branch,
                                    target.branches,
                                    target.repository.executor,
                                );
                                if (checkedOut !== onto) {
                                    await target.repository.executor.run(["rebase", onto]);
                                }
                                break;
                            }
                            case "updateBranch":
                                if (!target.tracked) throw new Error(`Missing upstream for '${target.branch.name}'.`);
                                if (!await updateBranchFromUpstream(target.repository, target.branch, target.tracked,
                                    openConflictSession, () => refreshService.refreshConflictUi())) return false;
                                break;
                            case "pushBranch":
                                pushOutputs.push(await target.repository.gitOps.push(target.branch.refName ?? target.branch.name));
                                break;
                        }
                    }
                    return true;
                },
            );
            if (!completed) {
                await vscode.commands.executeCommand("intelligit.refresh");
                return;
            }
            const successMessage = `${successVerb} ${branchName} in ${targets.length} repositories.`;
            if (action === "pushBranch") {
                await showPushSuccessWithRequestLink(successMessage, pushOutputs.join("\n"));
            } else {
                vscode.window.showInformationMessage(successMessage);
            }
            await vscode.commands.executeCommand("intelligit.refresh");
        } catch (error) {
            if (error instanceof UpstreamPushDeclinedError) return;
            const message = getErrorMessage(error);
            vscode.window.showErrorMessage(`Action failed: ${message}`);
        }
    };

    const checkoutRefInAllRepositories = async (refName: string): Promise<void> => {
        const repositories = repositoryService.listRepositories();
        for (const repository of repositories) {
            try {
                await repository.executor.run(["show-ref", "--verify", `refs/tags/${refName}`]);
            } catch {
                vscode.window.showErrorMessage(
                    `Checkout failed: tag '${refName}' does not exist in ${repository.info.name}.`,
                );
                return;
            }
        }
        try {
            await runWithNotificationProgress(`Checking out ${refName} in all repositories...`, async () => {
                for (const repository of repositories) {
                    await repository.executor.run(["switch", "--no-overwrite-ignore", "--detach", "--", `refs/tags/${refName}`]);
                }
            });
            vscode.window.showInformationMessage(
                `Checked out ${refName} in ${repositories.length} repositories.`,
            );
            await vscode.commands.executeCommand("intelligit.refresh");
        } catch (error) {
            const message = getErrorMessage(error);
            vscode.window.showErrorMessage(`Checkout failed: ${message}`);
        }
    };

    const createBranchFromPopup = async (
        preferredRepository: ReturnType<typeof getCurrentRepository>,
    ): Promise<void> => {
        const repositories = repositoryService.listRepositories();
        let selectedRoots: string[] | null = preferredRepository ? [preferredRepository.root] : null;
        if (repositories.length > 1) {
            const picked = await vscode.window.showQuickPick(
                [
                    {
                        label: "All",
                        description: "Create and checkout in every repository",
                        roots: repositories.map((repository) => repository.root),
                    },
                    ...repositories.map((repository) => ({
                        label: repository.info.name,
                        description: repository.info.relativePath ?? repository.info.root,
                        roots: [repository.root],
                    })),
                ],
                { placeHolder: "Select repository root", ignoreFocusOut: true },
            );
            if (!picked) return;
            selectedRoots = picked.roots;
        }

        const currentBranchName = preferredRepository
            ? (await preferredRepository.executor.run(["branch", "--show-current"])).trim() || undefined
            : undefined;
        const branchName = await vscode.window.showInputBox({
            prompt: "New branch from current branch",
            value: currentBranchName,
            valueSelection: currentBranchName ? [0, currentBranchName.length] : undefined,
            placeHolder: "branch-name",
            ignoreFocusOut: true,
        });
        const trimmed = branchName?.trim();
        if (!trimmed) return;
        if (!isValidBranchName(trimmed)) {
            vscode.window.showErrorMessage(
                `Invalid branch name '${trimmed}'. Names must contain only alphanumeric characters, dots, dashes, underscores, or slashes, and must not start with a dash.`,
            );
            return;
        }

        const roots = selectedRoots ?? repositories.map((repository) => repository.root);
        const targets = repositories.filter((repository) => roots.includes(repository.root));
        for (const repository of targets) {
            const branches = await repository.gitOps.getBranches();
            if (branches.some((branch) => !branch.isRemote && (branch.refName ?? branch.name) === trimmed)) {
                vscode.window.showErrorMessage(
                    `Failed to create branch: '${trimmed}' already exists in ${repository.info.name}.`,
                );
                return;
            }
        }
        try {
            await runWithNotificationProgress(`Creating ${trimmed}...`, async () => {
                for (const repository of targets) {
                    await repository.executor.run(["checkout", "--no-track", "-b", trimmed]);
                }
            });
            vscode.window.showInformationMessage(
                `Created and checked out ${trimmed} in ${targets.length} repository${targets.length === 1 ? "" : "s"}.`,
            );
            await vscode.commands.executeCommand("intelligit.refresh");
        } catch (error) {
            const message = getErrorMessage(error);
            vscode.window.showErrorMessage(`Failed to create branch: ${message}`);
        }
    };

    // --- Commands ---

    let refreshingCommitGraph = false;
    context.subscriptions.push(
        vscode.commands.registerCommand("intelligit.refreshCommitGraph", async () => {
            if (refreshingCommitGraph) return;
            refreshingCommitGraph = true;
            const repositories = commitGraph.getHistoryRepositories();
            const errors: string[] = [];
            try {
                await runWithNotificationProgress("Fetching and refreshing commit graph...", async progress => {
                    for (const repository of repositories) {
                        progress.report({ message: repository.info.name });
                        try {
                            await repository.executor.runWithStderr(["fetch", "--all", "--prune", "--recurse-submodules=no"]);
                        } catch (error) {
                            errors.push(`${repository.info.name}: ${getErrorMessage(error)}`);
                        }
                    }
                    await vscode.commands.executeCommand("intelligit.refresh");
                    commitGraph.refreshVisiblePipelineStatuses();
                });
                if (errors.length) vscode.window.showErrorMessage(`Fetch failed:\n${errors.join("\n")}`);
            } finally {
                refreshingCommitGraph = false;
            }
        }),

        vscode.commands.registerCommand("intelligit.refresh", async () => {
            const previousRoot = repositoryService.getCurrentRepository()?.root ?? null;
            await repositoryService.refreshRepositories();
            const nextRoot = repositoryService.getCurrentRepository()?.root ?? null;
            await applyCurrentRepositoryContext({ resetGraph: previousRoot !== nextRoot });
        }),

        vscode.commands.registerCommand(
            "intelligit.filterByBranch",
            async (branchName?: string) => {
                await commitGraph.filterByBranch(branchName ?? null);
                await clearSelection();
            },
        ),

        vscode.commands.registerCommand("intelligit.showGitLog", async () => {
                await vscode.commands.executeCommand("intelligit.commitGraph.focus");
            }),

        vscode.commands.registerCommand("intelligit.revealCommitInGraph", async (hash: unknown) => {
            if (typeof hash !== "string" || !hash.trim()) return;
            await vscode.commands.executeCommand("intelligit.commitGraph.focus");
            await commitGraph.revealCommit(hash.trim());
        }),

        vscode.commands.registerCommand("intelligit.switchRepository", async () => {
            const repositories = repositoryService.listRepositories();
            if (repositories.length === 0) {
                vscode.window.showWarningMessage("No git repositories found in the current workspace.");
                return;
            }
            const picked = await vscode.window.showQuickPick(
                repositories.map((repository) => ({
                    label: repository.info.name,
                    description: repository.info.relativePath ?? repository.info.root,
                    root: repository.root,
                })),
                { placeHolder: "Select IntelliGit repository" },
            );
            if (!picked) return;
            if (repositoryService.switchRepository(picked.root)) {
                await applyCurrentRepositoryContext({ resetGraph: true });
            }
        }),

        vscode.commands.registerCommand("intelligit.refreshRepositories", async () => {
            const previousRoot = repositoryService.getCurrentRepository()?.root ?? null;
            await repositoryService.refreshRepositories();
            const nextRoot = repositoryService.getCurrentRepository()?.root ?? null;
            await applyCurrentRepositoryContext({ resetGraph: previousRoot !== nextRoot });
        }),

        vscode.commands.registerCommand("intelligit.showBranchPopup", async () => {
            await vscode.commands.executeCommand("intelligit.commitGraph.focus");
            commitGraph.openBranchPopup();
        }),

        vscode.commands.registerCommand("intelligit.abortMerge", async () => {
            if (!(await gitOps.isMergeInProgress())) {
                vscode.window.showInformationMessage("No merge in progress.");
                await vscode.commands.executeCommand("intelligit.refresh");
                return;
            }

            const confirm = await vscode.window.showWarningMessage(
                "Abort the current merge and discard merge conflict resolutions?",
                { modal: true },
                "Abort Merge",
            );
            if (confirm !== "Abort Merge") return;

            try {
                await runWithNotificationProgress("Aborting merge...", async () => {
                    await gitOps.abortMerge();
                });
                vscode.window.showInformationMessage("Merge aborted.");
                await vscode.commands.executeCommand("intelligit.refresh");
            } catch (error) {
                const message = getErrorMessage(error);
                vscode.window.showErrorMessage(`Abort merge failed: ${message}`);
            }
        }),

        vscode.commands.registerCommand("intelligit.annotateWithGitBlame", async () => {
            await blameController.annotateActiveEditor();
        }),

        vscode.commands.registerCommand("intelligit.clearGitBlame", async () => {
            await blameController.clear();
        }),

        vscode.commands.registerCommand("intelligit.mergeConflictsRefresh", async () => {
            await refreshService.refreshMergeConflicts();
        }),
    );

    const isFilePathContext = (value: unknown): value is { filePath: string } => {
        return (
            !!value &&
            typeof value === "object" &&
            "filePath" in value &&
            typeof value.filePath === "string"
        );
    };

    const getUriFromUnknown = (value: unknown): vscode.Uri | null => {
        if (!value || typeof value !== "object") return null;
        const maybe = value as { scheme?: unknown; fsPath?: unknown };
        return typeof maybe.scheme === "string" && typeof maybe.fsPath === "string"
            ? (value as vscode.Uri)
            : null;
    };

    const resolveConflictPath = (ctx: unknown): string | null =>
        isFilePathContext(ctx) ? ctx.filePath : null;

    const resolveConflictRepository = (ctx: unknown): RepositoryEntry | null => {
        if (!ctx || typeof ctx !== "object") return getCurrentRepository();
        const maybe = ctx as { uri?: unknown; resourceUri?: unknown; repoRoot?: unknown };
        const repoRoot = typeof maybe.repoRoot === "string" ? maybe.repoRoot : undefined;
        if (repoRoot) {
            const repository = repositoryService
                .listRepositories()
                .find((entry) => entry.root === repoRoot);
            if (repository) return repository;
        }
        const uri = getUriFromUnknown(maybe.uri ?? maybe.resourceUri);
        return repositoryService.getRepositoryForUri(uri ?? undefined) ?? getCurrentRepository();
    };

    context.subscriptions.push(
        vscode.commands.registerCommand("intelligit.openMergeConflict", async (ctx: unknown) => {
            const filePath = resolveConflictPath(ctx);
            if (!filePath) return;
            const repository = resolveConflictRepository(ctx);
            if (!repository) return;
            await openMergeConflictForFile(filePath, repository);
        }),
        vscode.commands.registerCommand("intelligit.showSelectionHistory", async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.document.uri.scheme !== "file") {
                vscode.window.showInformationMessage("请在工作区源文件中选择代码后查看历史。");
                return;
            }
            const repository = repositoryService.getRepositoryForUri(editor.document.uri);
            if (!repository) {
                vscode.window.showWarningMessage("所选文件不在 Git 仓库中。");
                return;
            }
            await showSelectionHistory(context.extensionUri, repository, editor);
        }),
        vscode.commands.registerCommand("intelligit.compareWithRevision", async (ctx?: unknown) => {
            const repository = resolveRepositoryForEditorContext(ctx);
            if (!repository) {
                vscode.window.showWarningMessage("No git repository found for the selected file.");
                return;
            }
            await compareEditorFileWithRevision(
                ctx,
                repository.root,
                repository.gitOps,
                repository.executor,
            );
        }),
        vscode.commands.registerCommand("intelligit.compareWithBranch", async (ctx?: unknown) => {
            const repository = resolveRepositoryForEditorContext(ctx);
            if (!repository) {
                vscode.window.showWarningMessage("No git repository found for the selected file.");
                return;
            }
            await compareEditorFileWithBranch(
                ctx,
                repository.root,
                repository.gitOps,
                repository.executor,
            );
        }),
        vscode.commands.registerCommand("intelligit.showBranchChanges", async (ctx?: unknown) => {
            const repository = resolveRepositoryForResourceContext(ctx);
            if (!repository) return;
            try {
                const picked = await pickProjectComparisonBranch(repository, "current-branch", "查看本分支引入的改动 · 选择目标分支", false);
                if (!picked) return;
                ProjectBranchComparisonPanel.open(context.extensionUri, repository, picked.refName,
                    { kind: "current-branch", label: picked.target.label, fromMergeBase: true },
                    () => { void updateIntelliGitDiffNavigationContext(); });
            } catch (error) {
                vscode.window.showErrorMessage(`无法查看本分支改动：${getErrorMessage(error)}`);
            }
        }),
        vscode.commands.registerCommand(
            "intelligit.compareProjectWithBranch",
            async (ctx?: unknown) => {
                const repository = resolveRepositoryForResourceContext(ctx);
                if (!repository) {
                    vscode.window.showWarningMessage("No git repository found for the selected resource.");
                    return;
                }

                try {
                    const picked = await pickProjectComparisonBranch(repository, "working-tree");
                    if (!picked) return;

                    ProjectBranchComparisonPanel.open(
                        context.extensionUri,
                        repository,
                        picked.refName,
                        picked.target,
                        () => {
                            void updateIntelliGitDiffNavigationContext();
                        },
                    );
                } catch (error) {
                    const message = getErrorMessage(error);
                    vscode.window.showErrorMessage(`Compare project with branch failed: ${message}`);
                }
            },
        ),
        vscode.commands.registerCommand(
            "intelligit.compareCurrentBranchWithBranch",
            async (ctx?: unknown) => {
                const repository = resolveRepositoryForResourceContext(ctx);
                if (!repository) {
                    vscode.window.showWarningMessage("No git repository found for the selected resource.");
                    return;
                }

                try {
                    const picked = await pickProjectComparisonBranch(repository, "current-branch");
                    if (!picked) return;

                    ProjectBranchComparisonPanel.open(
                        context.extensionUri,
                        repository,
                        picked.refName,
                        picked.target,
                        () => {
                            void updateIntelliGitDiffNavigationContext();
                        },
                    );
                } catch (error) {
                    const message = getErrorMessage(error);
                    vscode.window.showErrorMessage(
                        `Compare current branch with branch failed: ${message}`,
                    );
                }
            },
        ),
        vscode.commands.registerCommand("intelligit.resolveSimpleInMergeEditor", async () => {
            const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
            const result = await vscode.commands.executeCommand<{ success: boolean }>(
                "mergeEditor.acceptAllCombination",
            );
            if (result?.success && vscode.window.tabGroups.activeTabGroup.activeTab === tab) {
                await vscode.commands.executeCommand("merge.goToNextUnhandledConflict");
            }
        }),
        vscode.commands.registerCommand("intelligit.openConflictSession", async (root?: string) => {
            const repository = typeof root === "string" ? repositoryService.listRepositories().find(entry => entry.root === root) : getCurrentRepository();
            if (!repository) {
                vscode.window.showInformationMessage("No unresolved merge conflicts found.");
                return;
            }
            const conflicts = await repository.gitOps.getConflictFilesDetailed();
            if (conflicts.length === 0) {
                const [mergeInProgress, rebaseInProgress] = await Promise.all([
                    repository.gitOps.isMergeInProgress(),
                    repository.gitOps.isRebaseInProgress(),
                ]);
                if (!mergeInProgress && !rebaseInProgress) {
                    vscode.window.showInformationMessage("No unresolved merge conflicts found.");
                    return;
                }
            }
            await openConflictSession({ repository });
        }),
        vscode.commands.registerCommand("intelligit.detectJetBrainsMergeTool", async () => {
            await detectAndPickJetBrainsMergeToolPath();
        }),
        vscode.commands.registerCommand(
            "intelligit.openMergeConflictInJetBrains",
            async (ctx: unknown) => {
                const filePath = resolveConflictPath(ctx);
                if (!filePath) return;
                const repository = resolveConflictRepository(ctx);
                if (!repository) return;
                await ensureRepositoryContextActive(repository);
                await openJetBrainsMergeToolForFile(
                    filePath,
                    repository.root,
                    repository.gitOps,
                    async () => {
                        await ensureRepositoryContextActive(repository);
                        await refreshService.refreshConflictUi();
                    },
                    (pathToOpen) => openBuiltInMergeEditorForFile(repository, pathToOpen),
                );
            },
        ),
        ...([
            ["intelligit.conflictAcceptYours", "ours", "current branch", false],
            ["intelligit.conflictAcceptTheirs", "theirs", "incoming branch", false],
            ["intelligit.conflictKeepUpstream", "ours", "upstream version", true],
            ["intelligit.conflictKeepLocalCommit", "theirs", "local commit version", true],
        ] as const).map(([command, side, label, rebase]) => vscode.commands.registerCommand(command, async (ctx: unknown) => {
            const filePath = resolveConflictPath(ctx);
            const repository = resolveConflictRepository(ctx);
            if (!filePath || !repository) return;
            try {
                if (await repository.gitOps.isRebaseInProgress() !== rebase) {
                    await refreshService.refreshConflictUi();
                    return;
                }
                await runWithNotificationProgress(`Accepting ${label} for ${filePath}...`, () =>
                    repository.gitOps.acceptConflictSide(filePath, side));
                vscode.window.showInformationMessage(`Accepted ${label} for ${filePath}`);
                await handleConflictStateChanged(repository, filePath);
            } catch (error) {
                vscode.window.showErrorMessage(`Accept ${label} failed: ${getErrorMessage(error)}`);
            }
        })),
    );

    // --- Branch action commands ---

    function requireRepository(root?: string) {
        if (root === undefined) return requireCurrentRepository();
        const repository = repositoryService.listRepositories().find(entry => entry.root === root);
        if (!repository) throw new Error("The selected repository is no longer available.");
        return repository;
    }

    const branchCommands = createBranchCommands({
        requireRepository,
        openConflictSession,
        refreshConflictUi: () => refreshService.refreshConflictUi(),
        finalizeMergeIfReady,
    });

    for (const cmd of branchCommands) {
        context.subscriptions.push(
            vscode.commands.registerCommand(cmd.id, (item: unknown) => {
                const validated =
                    item && typeof item === "object" && "branch" in item
                        ? (item as { branch?: Branch; repoRoot?: string })
                        : { branch: undefined };
                return cmd.handler(validated);
            }),
        );
    }

    // --- Commit panel file context menu commands ---

    context.subscriptions.push(
        vscode.commands.registerCommand(
            "intelligit.commitFileCompareWithLocal",
            async (ctx: unknown) => {
                const fileCtx = getCommitInfoFileContext(ctx);
                const repository = requireRepository(fileCtx?.repoRoot);
                await compareCommitInfoFileWithLocal(
                    ctx,
                    repository.root,
                    repository.gitOps,
                    repository.executor,
                );
            },
        ),
        vscode.commands.registerCommand(
            "intelligit.commitFileCherryPickChange",
            async (ctx: unknown) => {
                const fileCtx = getCommitInfoFileContext(ctx);
                const repository = requireRepository(fileCtx?.repoRoot);
                await applySelectedCommitFileChange(ctx, "cherry-pick", repository.executor, () =>
                    refreshService.refreshConflictUi(),
                );
            },
        ),
        vscode.commands.registerCommand(
            "intelligit.commitFileRevertChange",
            async (ctx: unknown) => {
                const fileCtx = getCommitInfoFileContext(ctx);
                const repository = requireRepository(fileCtx?.repoRoot);
                await applySelectedCommitFileChange(ctx, "revert", repository.executor, () =>
                    refreshService.refreshConflictUi(),
                );
            },
        ),
        vscode.commands.registerCommand(
            "intelligit.fileRollback",
            async (ctx: { filePath?: string; filePaths?: string[]; repoRoot?: string }) => {
                const paths =
                    Array.isArray(ctx?.filePaths) && ctx.filePaths.length > 0
                        ? ctx.filePaths
                        : ctx?.filePath
                          ? [ctx.filePath]
                          : [];
                if (paths.length === 0) return;
                try {
                    const repository = requireRepository(ctx.repoRoot);
                    const confirm = await vscode.window.showWarningMessage(
                        paths.length === 1 ? `Rollback ${paths[0]}?` : `Rollback ${paths.length} file(s)?`,
                        { modal: true },
                        "Rollback",
                    );
                    if (confirm !== "Rollback") return;
                    requireRepository(repository.root);
                    await repository.gitOps.rollbackFiles(paths);
                    vscode.window.showInformationMessage("Changes rolled back.");
                } catch (error) {
                    const message = getErrorMessage(error);
                    console.error("Failed to rollback file:", error);
                    vscode.window.showErrorMessage(`Rollback failed: ${message}`);
                } finally {
                    await commitPanel.refresh();
                }
            },
        ),
        vscode.commands.registerCommand(
            "intelligit.fileJumpToSource",
            async (ctx: { filePath?: string; repoRoot?: string }) => {
                if (!ctx?.filePath) return;
                const repository = requireRepository(ctx.repoRoot);
                const uri = vscode.Uri.joinPath(
                    repository.uri,
                    assertRepoRelativePath(ctx.filePath),
                );
                await vscode.window.showTextDocument(uri);
            },
        ),
        vscode.commands.registerCommand(
            "intelligit.fileCopyPath",
            async (ctx: { filePath?: string; repoRoot?: string }) => {
                if (!ctx?.filePath) return;
                const repository = ctx.repoRoot
                    ? repositoryService.listRepositories().find((entry) => entry.root === ctx.repoRoot)
                    : getCurrentRepository();
                if (!repository) return;
                const uri = vscode.Uri.joinPath(repository.uri, assertRepoRelativePath(ctx.filePath));
                await vscode.env.clipboard.writeText(uri.fsPath);
            },
        ),
        vscode.commands.registerCommand("intelligit.openCommitDiffSource", async (ctx: unknown) => {
            const repository = getCurrentRepository();
            if (!repository) return;
            await openCommitDiffSourceFile(ctx, repository.uri);
            await updateCommitDiffSourceContext();
        }),
        vscode.commands.registerCommand(
            "intelligit.fileDelete",
            async (ctx: { filePath?: string; repoRoot?: string }) => {
                if (!ctx?.filePath) return;
                const safePath = assertRepoRelativePath(ctx.filePath);
                const repository = requireRepository(ctx.repoRoot);
                const confirm = await vscode.window.showWarningMessage(
                    `Delete ${safePath}?`,
                    { modal: true },
                    "Delete",
                );
                if (confirm !== "Delete") return;

                requireRepository(repository.root);
                const deleted = await deleteFileWithFallback(
                    repository.gitOps,
                    repository.uri,
                    safePath,
                );
                if (!deleted) return;

                vscode.window.showInformationMessage(`Deleted ${safePath}`);
                await commitPanel.refresh();
            },
        ),
        vscode.commands.registerCommand(
            "intelligit.fileShelve",
            async (ctx: { filePath?: string; repoRoot?: string }) => {
                if (!ctx?.filePath) return;
                try {
                    const repository = requireRepository(ctx.repoRoot);
                    await repository.gitOps.shelveSave([ctx.filePath]);
                    vscode.window.showInformationMessage(`Shelved ${ctx.filePath}.`);
                } catch (error) {
                    const message = getErrorMessage(error);
                    console.error("Failed to shelve file:", error);
                    vscode.window.showErrorMessage(`Shelve failed: ${message}`);
                } finally {
                    await commitPanel.refresh();
                }
            },
        ),
        vscode.commands.registerCommand(
            "intelligit.fileShowHistory",
            async (ctx: { filePath?: string; repoRoot?: string }) => {
                if (!ctx?.filePath) return;
                try {
                    const repository = requireRepository(ctx.repoRoot);
                    const history = await repository.gitOps.getFileHistory(ctx.filePath);
                    const doc = await vscode.workspace.openTextDocument({
                        content: history || "No history found.",
                        language: "git-commit",
                    });
                    await vscode.window.showTextDocument(doc, { preview: true });
                } catch (error) {
                    const message = getErrorMessage(error);
                    console.error("Failed to load file history:", error);
                    vscode.window.showErrorMessage(`Show history failed: ${message}`);
                }
            },
        ),
        vscode.commands.registerCommand("intelligit.fileRefresh", async () => {
            await commitPanel.refresh();
        }),
        vscode.commands.registerCommand("intelligit.fileRefreshing", () => {
            // No-op: visual-only command shown while refreshing (disabled via enablement).
        }),
        vscode.commands.registerCommand("intelligit.previousDiffFile", async () => {
            await navigateIntelliGitDiffFile("previous");
        }),
        vscode.commands.registerCommand("intelligit.nextDiffFile", async () => {
            await navigateIntelliGitDiffFile("next");
        }),
    );

    // --- Initial load ---

    await applyCurrentRepositoryContext({ resetGraph: true, deferPanelRefresh: true });
    const initialRepository = getCurrentRepository();
    if (initialRepository && !MergeConflictSessionPanel.isOpen(initialRepository.root)) {
        const [mergeInProgress, rebaseInProgress] = await Promise.all([
            initialRepository.gitOps.isMergeInProgress(),
            initialRepository.gitOps.isRebaseInProgress(),
        ]);
        if (mergeInProgress || rebaseInProgress) {
            await openConflictSession({ repository: initialRepository });
        }
    }
    commitPanel.syncActiveEditor(vscode.window.activeTextEditor);
    ProjectBranchComparisonPanel.syncActiveEditor(vscode.window.activeTextEditor);
    await updateIntelliGitDiffNavigationContext();
    await blameController.initialize();

    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(async (editor) => {
            if (await repositoryService.followActiveEditor(editor)) {
                await applyCurrentRepositoryContext({ resetGraph: true });
                commitPanel.syncActiveEditor(editor);
                ProjectBranchComparisonPanel.syncActiveEditor(editor);
                await updateIntelliGitDiffNavigationContext();
                return;
            }
            commitPanel.syncActiveEditor(editor);
            ProjectBranchComparisonPanel.syncActiveEditor(editor);
            await updateCommitDiffSourceContext(editor);
            await updateIntelliGitDiffNavigationContext();
        }),
        vscode.window.onDidChangeTextEditorSelection((event) => {
            // A diff opened behind the overlay can emit selection events while
            // the reviewed file still has focus.
            if (event.textEditor !== vscode.window.activeTextEditor) return;
            commitPanel.syncActiveEditor(event.textEditor);
            ProjectBranchComparisonPanel.syncActiveEditor(event.textEditor);
            void updateIntelliGitDiffNavigationContext();
        }),
        vscode.workspace.onDidCloseTextDocument((document) => {
            commitDiffNavigationsByUri.delete(document.uri.toString());
        }),
        vscode.workspace.onDidChangeWorkspaceFolders(async () => {
            await repositoryService.refreshRepositories();
            await applyCurrentRepositoryContext({ resetGraph: true });
        }),
        vscode.workspace.onDidCreateFiles(async () => {
            await updateCommitDiffSourceContext();
        }),
        vscode.workspace.onDidDeleteFiles(async () => {
            await updateCommitDiffSourceContext();
        }),
        vscode.workspace.onDidRenameFiles(async () => {
            await updateCommitDiffSourceContext();
        }),
    );

    // Load working files in the background so repository scans do not delay graph activation.
    commitPanel.refresh().catch((err) => {
        console.error("Initial commit panel refresh failed:", err);
    });
    refreshService.refreshMergeConflicts().catch((err) => {
        console.error("Initial merge conflicts refresh failed:", err);
    });

    if (discoverNested) {
        const initialRoots = new Set(repositoryService.listRepositories().map(entry => entry.root));
        void repositoryService.refreshRepositories().then(async () => {
            const roots = repositoryService.listRepositories().map(entry => entry.root);
            if (roots.length === initialRoots.size && roots.every(root => initialRoots.has(root))) return;
            if (getCurrentRepository()?.root === initialRepository?.root &&
                await repositoryService.followActiveEditor(vscode.window.activeTextEditor)) {
                await applyCurrentRepositoryContext({ resetGraph: true });
            } else {
                refreshService.updateRepositoryRoots(roots);
                await Promise.all([commitGraph.refresh(), commitPanel.refresh()]);
            }
        }).catch(error => console.error("Nested Git repository discovery failed:", error));
    }

    // --- Auto-refresh on file changes ---

    refreshService.registerFileWatchers();

    // --- Disposables ---

    context.subscriptions.push(
        refreshService,
        branchStatusBar,
        blameController,
        commitGraph,
        commitInfo,
        commitPanel,
        mergeConflicts,
    );
}

export function deactivate(): void {}
