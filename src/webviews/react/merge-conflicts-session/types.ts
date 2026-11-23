import type { MergeConflictFile } from "../../../types";

export interface MergeConflictSessionFile extends MergeConflictFile {
    resolved: boolean;
}

export interface MergeConflictSessionData {
    operation: "merge" | "rebase" | null;
    replayedCommit?: string;
    sourceBranch: string;
    targetBranch: string;
    files: MergeConflictSessionFile[];
    selectedPath?: string | null;
}

export type OutboundMessage =
    | { type: "ready" }
    | { type: "refresh" }
    | { type: "openMerge"; filePath: string }
    | { type: "keepUpstream" | "keepLocalCommit"; filePath: string; replayedCommit?: string }
    | { type: "acceptYours"; filePath: string }
    | { type: "acceptTheirs"; filePath: string }
    | { type: "acceptAndFinish" }
    | { type: "abort" }
    | { type: "close" };

export type InboundMessage =
    | { type: "setSessionData"; data: MergeConflictSessionData }
    | { type: "loadError"; message: string };
