export interface Branch {
    name: string;
    /** Git's short display name can contain a disambiguating prefix such as heads/. */
    refName?: string;
    hash: string;
    isRemote: boolean;
    isCurrent: boolean;
    upstream?: string;
    remote?: string;
    ahead: number;
    behind: number;
}

export interface BranchTrackingPreview {
    incoming: string[];
    outgoing: string[];
}

export interface GitTag {
    name: string;
    hash: string;
}

export interface GraphRefInfo {
    name: string;
    type: "head" | "local" | "remote" | "tag" | "other";
    tracked?: boolean;
}

export interface RepositoryContextInfo {
    repoId: string;
    name: string;
    root: string;
    relativePath?: string;
    color: string;
}

export interface GitWorktree {
    path: string;
    marker?: string;
    head?: string;
    branch?: string;
    detached: boolean;
    bare?: boolean;
    prunable?: string;
}

export interface RepoPathRef {
    repoRoot: string;
    path: string;
}

export interface ThemeTreeIcon {
    uri?: string;
    glyph?: string;
    color?: string;
    fontFamily?: string;
    fontSize?: string;
    fontWeight?: string;
    fontStyle?: string;
}

export interface ThemeNamedFolderIcon {
    collapsed?: ThemeTreeIcon;
    expanded?: ThemeTreeIcon;
}

export type ThemeFolderIconMap = Record<string, ThemeNamedFolderIcon>;

export interface ThemeIconFont {
    fontFamily: string;
    src: string;
    format?: string;
    weight?: string;
    style?: string;
}

export interface PipelineStatus {
    state: "success" | "failed" | "running" | "pending" | "canceled" | "skipped" | "unknown";
    title: string;
    url?: string;
}

export interface HistoryFilters {
    authors?: "me" | string[];
    date?: "24h" | "7d" | "30d" | "1y" | { from?: string; to?: string };
    path?: string;
}

export interface Commit {
    repoId: string;
    repoRoot: string;
    hash: string;
    shortHash: string;
    message: string;
    author: string;
    email: string;
    date: string;
    parentHashes: string[];
    refs: string[];
    graphRefs?: GraphRefInfo[];
}

export interface CommitFile {
    path: string;
    status: "A" | "M" | "D" | "R" | "C" | "T";
    additions: number;
    deletions: number;
    icon?: ThemeTreeIcon;
}

export interface CommitDetail {
    repoId: string;
    repoRoot: string;
    hash: string;
    shortHash: string;
    message: string;
    body: string;
    author: string;
    email: string;
    date: string;
    parentHashes: string[];
    refs: string[];
    containingBranches?: string[];
    files: CommitFile[];
}

export interface WorkingFile {
    renamedFrom?: string;
    repoId: string;
    repoRoot: string;
    path: string;
    status: "M" | "A" | "D" | "U" | "?" | "R" | "C";
    staged: boolean;
    additions: number;
    deletions: number;
    icon?: ThemeTreeIcon;
}

export interface ProjectComparisonFile {
    repoId: string;
    repoRoot: string;
    path: string;
    oldPath?: string;
    status: "A" | "M" | "D" | "R" | "C" | "T";
    additions: number;
    deletions: number;
    icon?: ThemeTreeIcon;
}

export type ProjectComparisonTarget =
    | { kind: "current-branch"; label: string; ref?: string; fromMergeBase?: boolean }
    | { kind: "working-tree"; label: string; fromMergeBase?: boolean };

export interface StashEntry {
    index: number;
    message: string;
    date: string;
    hash: string;
}

export interface GitBlameLine {
    line: number;
    commitHash: string;
    shortHash: string;
    author: string;
    authorEmail?: string;
    date: string;
    summary: string;
    isUncommitted: boolean;
}

export type MergeConflictSideState = "Modified" | "Added" | "Deleted";

export interface MergeConflictFile {
    path: string;
    code: string;
    ours: MergeConflictSideState;
    theirs: MergeConflictSideState;
}

export type GitLogRequest =
    | { type: "getInitialData" }
    | { type: "loadMore" }
    | { type: "selectCommit"; hash: string }
    | { type: "filterBranch"; branch: string | null }
    | { type: "filterText"; text: string }
    | { type: "checkoutBranch"; name: string }
    | { type: "refresh" };

export type GitLogResponse =
    | {
          type: "initialData";
          branches: Branch[];
          commits: Commit[];
          currentBranch: string;
          hasMore: boolean;
      }
    | { type: "moreCommits"; commits: Commit[]; hasMore: boolean }
    | { type: "commitDetails"; detail: CommitDetail }
    | { type: "error"; message: string };
