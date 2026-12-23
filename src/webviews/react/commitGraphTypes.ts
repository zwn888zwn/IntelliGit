// Typed message protocol for communication between the commit graph webview
// and the extension host. Defines all inbound and outbound message shapes.

import type {
    Branch,
    BranchTrackingPreview,
    Commit,
    CommitDetail,
    GitTag,
    GitWorktree,
    HistoryFilters,
    PipelineStatus,
    RepositoryContextInfo,
    ThemeFolderIconMap,
    ThemeIconFont,
    ThemeTreeIcon,
} from "../../types";

export const BRANCH_ACTION_VALUES = [
    "checkout",
    "openWorktree",
    "newBranchFrom",
    "newWorktreeFrom",
    "checkoutAndRebase",
    "rebaseCurrentOnto",
    "mergeIntoCurrent",
    "updateBranch",
    "pushBranch",
    "renameBranch",
    "deleteBranch",
] as const;

export const BRANCH_POPUP_ACTION_VALUES = [
    "updateProject",
    "commit",
    "push",
    "newBranch",
    "newWorktree",
    "checkoutRevision",
    "worktrees",
    "switchRepository",
] as const;

export const COMMIT_ACTION_VALUES = [
    "copyRevision",
    "createPatch",
    "cherryPick",
    "checkoutRevision",
    "resetCurrentToHere",
    "revertCommit",
    "pushAllUpToHere",
    "undoCommit",
    "editCommitMessage",
    "squashCommits",
    "dropCommit",
    "interactiveRebaseFromHere",
    "newBranch",
    "newTag",
    "pushTag",
    "deleteTag",
] as const;

export type BranchAction = (typeof BRANCH_ACTION_VALUES)[number];
export type BranchPopupAction = (typeof BRANCH_POPUP_ACTION_VALUES)[number];
export type CommitLinkAction = "goToChild" | "goToParent" | "openInBrowser";
export type CommitAction = (typeof COMMIT_ACTION_VALUES)[number];

export interface OpenWorktreeDialogPayload {
    repository: RepositoryContextInfo;
    branch: Branch;
    defaultLocation: string;
    defaultProjectName: string;
    worktrees: GitWorktree[];
}

export interface CreateWorktreePayload {
    repoRoot: string;
    branchName: string;
    createBranch: boolean;
    newBranchName?: string;
    projectName: string;
    location: string;
}

export interface BatchWorktreeRepo {
    root: string;
    name: string;
    targetPrefix: string;
    branches: Branch[];
}

export interface BatchWorktreeRequest {
    id: number;
    branch: string;
    targets: { root: string; base: string }[];
    destination?: "codex";
}

export interface BatchWorktreeResult {
    id: number;
    created: Record<string, string>;
    errors: Record<string, string>;
    message?: string;
    opened?: boolean;
}

export interface WorktreeChatSummary {
    count: number;
    threadId: string;
    title: string;
}

export type CodexResumeTarget = "picker" | { threadId: string };

export interface WorktreeGroupMenu { id: string; names: string[] }
export type WorktreeGroups = Record<string, WorktreeGroupMenu[]>;

export interface WorktreePathPayload {
    marker?: string;
    groupId?: string;
    resumeTarget?: CodexResumeTarget;
    codexAction?: "openInCodex" | "openGroupInCodex" | "resumeCodex" | "resumeGroupInCodex";
    repoRoot: string;
    path: string;
}

export function isBranchAction(value: string): value is BranchAction {
    return BRANCH_ACTION_VALUES.includes(value as BranchAction);
}

export function isCommitAction(value: string): value is CommitAction {
    return COMMIT_ACTION_VALUES.includes(value as CommitAction);
}

export interface EditHistoryPrompt {
    operation: "squash" | "reword";
    repository: string;
    branch: string;
    commits: { hash: string; subject: string }[];
    message: string;
}

/** Messages sent FROM the webview TO the extension host. */
export type CommitGraphOutbound =
    | { type: "finishHistoryEdit"; id: number; message?: string }
    | { type: "getWorktreeChats"; requestId: number; paths: string[] }
    | { type: "getTrackingPreview"; repoRoot: string; branchName: string; requestId: number }
    | { type: "setPipelineCommits"; commits: Array<{ repoRoot: string; hash: string }> }
    | { type: "openPipeline"; repoRoot: string; hash: string }
    | { type: "commitLink"; action: CommitLinkAction; repoRoot: string; hash: string }
    | { type: "ready" }
    | { type: "selectCommit"; hash: string; repoRoot: string }
    | { type: "revealCommit"; hash: string }
    | { type: "filterText"; text: string }
    | { type: "filterHistory"; filters: HistoryFilters }
    | { type: "getHistoryAuthors" }
    | { type: "chooseHistoryPath"; folder: boolean }
    | { type: "loadMore" }
    | { type: "filterBranch"; branch: string | null }
    | { type: "chooseProjectFilter" }
    | { type: "chooseBranchFilter" }
    | {
          type: "branchAction";
          action: BranchAction;
          branchName: string;
          repoRoot?: string;
          allRepositories?: boolean;
      }
    | { type: "chooseWorktreeLocation"; currentLocation?: string }
    | { type: "createBatchWorktrees"; request: BatchWorktreeRequest }
    | { type: "createWorktree"; payload: CreateWorktreePayload }
    | { type: "openWorktree"; payload: WorktreePathPayload }
    | { type: "deleteWorktree"; payload: WorktreePathPayload }
    | {
          type: "branchPopupAction";
          action: BranchPopupAction;
          root?: string;
          refName?: string;
          allRepositories?: boolean;
      }
    | { type: "commitAction"; action: CommitAction; hash: string; repoRoot: string; hashes?: string[] }
    | { type: "openCommitFileDiff"; commitHash: string; filePath: string; repoRoot: string }
    | { type: "openCommitChanges"; commitHash: string; repoRoot: string };

/** Messages sent FROM the extension host TO the webview. */
export type CommitGraphInbound =
    | { type: "editHistory"; id: number; prompt: EditHistoryPrompt }
    | { type: "closeHistoryEdit" }
    | { type: "worktreeChats"; requestId: number; summaries: Record<string, WorktreeChatSummary> }
    | { type: "trackingPreview"; requestId: number; preview: BranchTrackingPreview }
    | {
          type: "setPipelineStatuses";
          reset?: boolean;
          statuses: Array<{ repoRoot: string; hash: string; pipeline?: PipelineStatus }>;
      }
    | {
          type: "loadCommits";
          commits: Commit[];
          hasMore: boolean;
          append: boolean;
          unpushedHashes: string[];
      }
    | {
          type: "setBranches";
          branches: Branch[];
          folderIcon?: ThemeTreeIcon;
          folderExpandedIcon?: ThemeTreeIcon;
          folderIconsByName?: ThemeFolderIconMap;
          iconFonts?: ThemeIconFont[];
      }
    | { type: "setHistoryProjects"; roots: string[] | null }
    | { type: "setRepositories"; repositories: RepositoryContextInfo[] }
    | { type: "setRepositoryBranches"; branchesByRoot: Record<string, Branch[]> }
    | { type: "setRepositoryTags"; tagsByRoot: Record<string, GitTag[]> }
    | { type: "setRepositoryWorktrees"; worktreesByRoot: Record<string, GitWorktree[]> }
    | { type: "setRepositoryContext"; repository: RepositoryContextInfo | null }
    | { type: "setSelectedBranch"; branch: string | null }
    | { type: "setFilterText"; text: string }
    | { type: "setHistoryFilters"; filters: HistoryFilters }
    | { type: "setHistoryAuthors"; authors: string[]; error?: string }
    | { type: "openBranchPopup" }
    | { type: "openWorktreesDialog"; repoRoot?: string; groups?: WorktreeGroups }
    | { type: "openBatchWorktrees"; id: number; repos: BatchWorktreeRepo[]; selectedRoots?: string[] }
    | { type: "batchWorktreeResult"; result: BatchWorktreeResult }
    | { type: "openWorktreeDialog"; payload: OpenWorktreeDialogPayload }
    | { type: "worktreeLocationSelected"; location: string }
    | { type: "worktreeCreateResult"; success: true; path: string }
    | { type: "worktreeCreateResult"; success: false; message: string }
    | { type: "worktreeDeleteResult"; success: true; path: string }
    | { type: "worktreeDeleteResult"; success: false; message: string }
    | {
          type: "setCommitDetail";
          detail: CommitDetail;
          folderIcon?: ThemeTreeIcon;
          folderExpandedIcon?: ThemeTreeIcon;
          folderIconsByName?: ThemeFolderIconMap;
          iconFonts?: ThemeIconFont[];
      }
    | { type: "revealCommit"; hash: string; repoRoot?: string }
    | { type: "clearCommitDetail" }
    | { type: "loadError"; message: string }
    | { type: "error"; message: string };
