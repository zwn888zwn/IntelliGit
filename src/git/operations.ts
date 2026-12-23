import * as fs from "fs";
import * as path from "path";
import { tmpdir } from "os";
import { resolveBranchPush } from "./branchTracking";
import { dropStash, saveSelectedStash, stashRefFormat } from "./stash";
import { GitExecutor } from "./executor";
import { assertGitRelativePath, decodeGitQuotedPath } from "./pathEncoding";
import type {
    Branch,
    BranchTrackingPreview,
    Commit,
    CommitDetail,
    CommitFile,
    GitBlameLine,
    HistoryFilters,
    ProjectComparisonFile,
    ProjectComparisonTarget,
    WorkingFile,
    StashEntry,
    MergeConflictFile,
    GitTag,
} from "../types";
import { getErrorMessage, sanitizeErrorMessage } from "../utils/errors";

declare const require: (id: string) => unknown;

const FIELD_SEP = "<<|>>";
const RECORD_SEP = "<<||>>";
const OUTPUT_CHANNEL_NAME = "IntelliGit";

type VsCodeApi = typeof import("vscode");
type OutputChannelLike = { appendLine: (value: string) => void };
type ConfirmSetUpstreamPush = (remote: string, branch: string) => Promise<boolean>;
type RepoMetadata = { repoId: string; repoRoot: string };

let cachedVsCodeApi: VsCodeApi | null | undefined;
let outputChannel: OutputChannelLike | undefined;

function getVsCodeApi(): VsCodeApi | null {
    if (cachedVsCodeApi !== undefined) return cachedVsCodeApi;
    try {
        cachedVsCodeApi = require("vscode") as VsCodeApi;
    } catch {
        cachedVsCodeApi = null;
    }
    return cachedVsCodeApi;
}

function getOutputChannel(): OutputChannelLike {
    if (outputChannel) return outputChannel;
    const vscode = getVsCodeApi();
    outputChannel = vscode
        ? vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME)
        : { appendLine: (value: string) => console.warn(value) };
    return outputChannel;
}

function logGitOpsWarning(context: string, err: unknown, options?: { notifyUser?: boolean }): void {
    const channel = getOutputChannel();
    const message = getErrorMessage(err);
    channel.appendLine(`[GitOps] ${context}: ${message}`);
    if (err instanceof Error && err.stack) {
        channel.appendLine(sanitizeErrorMessage(err.stack));
    }
    if (options?.notifyUser) {
        const vscode = getVsCodeApi();
        if (vscode) {
            void vscode.window.showWarningMessage(
                `${context}. Some change stats may be unavailable.`,
            );
        }
    }
}

function assertStashIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0) {
        throw new Error(`Invalid stash index: ${index}`);
    }
}

function normalizeGitOutputPath(filePath: string | undefined): string {
    return decodeGitQuotedPath(filePath ?? "");
}

function stripGitCommitCommentLines(message: string): string {
    return message
        .replace(/\r\n/g, "\n")
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("#"))
        .join("\n")
        .trim();
}

export class UpstreamPushDeclinedError extends Error {
    constructor() {
        super("Upstream push declined by user");
        this.name = "UpstreamPushDeclinedError";
    }
}

export class GitOps {
    constructor(
        private readonly executor: GitExecutor,
        private readonly confirmSetUpstreamPush?: ConfirmSetUpstreamPush,
        private readonly repoMetadata?: RepoMetadata,
    ) {}

    async isRepository(): Promise<boolean> {
        try {
            await this.executor.run(["rev-parse", "--is-inside-work-tree"]);
            return true;
        } catch {
            return false;
        }
    }

    async getBranches(): Promise<Branch[]> {
        const format =
            "%(refname)\t%(refname:short)\t%(objectname:short)\t%(upstream:short)\t%(upstream:track,nobracket)\t%(HEAD)";
        const result = await this.executor.run([
            "branch",
            "-a",
            "--sort=-committerdate",
            `--format=${format}`,
        ]);

        const branches: Branch[] = [];
        for (const line of result.trim().split("\n")) {
            if (!line.trim()) continue;
            const [refname, name, hash, upstream, track, head] = line.split("\t");

            const isRemote = refname.startsWith("refs/remotes/");

            // Skip symbolic refs like origin/HEAD (refname:short resolves to just "origin")
            if (refname.endsWith("/HEAD")) continue;
            const actualName = refname.slice(isRemote ? "refs/remotes/".length : "refs/heads/".length);

            let remote: string | undefined;
            if (isRemote) {
                // refname:short for remote is "origin/main", first segment is the remote name
                remote = actualName.split("/")[0];
            } else if (upstream) {
                remote = upstream.split("/")[0];
            }

            let ahead = 0,
                behind = 0;
            if (track) {
                const a = track.match(/ahead (\d+)/);
                const b = track.match(/behind (\d+)/);
                if (a) ahead = parseInt(a[1]);
                if (b) behind = parseInt(b[1]);
            }

            branches.push({
                name,
                ...(name === actualName ? {} : { refName: actualName }),
                hash,
                isRemote,
                isCurrent: head === "*",
                upstream: upstream || undefined,
                remote,
                ahead,
                behind,
            });
        }
        return branches;
    }

    async getBranchTrackingPreview(branch: Branch, upstreamHash: string): Promise<BranchTrackingPreview> {
        const subjects = async (from: string, to: string) => {
            const output = await this.executor.run([
                "log", "--max-count=3", "--format=%s", "--no-notes", "--no-show-signature", "--no-decorate", "--no-color",
                `${from}..${to}`, "--",
            ]);
            return output.trimEnd().split("\n").filter(Boolean).map(subject => subject.slice(0, 240));
        };
        const [incoming, outgoing] = await Promise.all([
            branch.behind > 0 ? subjects(branch.hash, upstreamHash) : [],
            branch.ahead > 0 ? subjects(upstreamHash, branch.hash) : [],
        ]);
        return { incoming, outgoing };
    }

    async getTags(): Promise<GitTag[]> {
        const format = "%(refname:short)\t%(objectname:short)";
        const result = await this.executor.run(["tag", "--list", `--format=${format}`]);
        return result
            .trim()
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
                const [name, hash = ""] = line.split("\t");
                return { name, hash };
            })
            .filter((tag) => !!tag.name)
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    private historyRefs(branch?: string, showAllRefs = false): string[] {
        if (branch) return [branch];
        // Keep tool checkpoints out of normal history, including detached HEAD.
        // Ignore a missing HEAD so repositories without commits return no rows.
        return showAllRefs ? ["--all"] : ["--branches", "--remotes", "--tags", "--ignore-missing", "HEAD"];
    }

    async getHistoryAuthors(branch?: string, showAllRefs = false): Promise<string[]> {
        // Group by the same raw identity as the log, even when .mailmap is present.
        const result = await this.executor.run([
            "shortlog", "-s", "--group=format:%an <%ae>", ...this.historyRefs(branch, showAllRefs), "--",
        ]);
        return result.split("\n").map(row => row.replace(/^\s*\d+\t/, "").trim()).filter(Boolean);
    }

    async getLog(
        maxCount: number = 500,
        branch?: string,
        filterText?: string,
        skip: number = 0,
        showAllRefs: boolean = false,
        filters: HistoryFilters = {},
    ): Promise<Commit[]> {
        const format =
            ["%H", "%h", "%s", "%an", "%ae", "%cI", "%P", "%D"].join(FIELD_SEP) + RECORD_SEP;

        const args = ["log", "--date-order", `--max-count=${maxCount}`, `--pretty=format:${format}`];
        if (skip > 0) {
            args.push(`--skip=${skip}`);
        }

        args.push(...this.historyRefs(branch, showAllRefs));

        let authors = filters.authors;
        if (authors === "me") {
            // Resolve in this checkout, not in the extension process or the first workspace folder.
            const identity = await this.executor.run(["var", "GIT_AUTHOR_IDENT"]);
            const email = identity.match(/<[^<>]+>/)?.[0];
            if (!email) throw new Error("Git has no author email configured for this repository.");
            authors = [email];
        }
        for (const author of authors ?? []) args.push(`--author=${author}`);
        if (filterText) args.push(`--grep=${filterText}`, "-i");
        if (filterText || authors?.length) args.push("--fixed-strings");

        const date = filters.date;
        if (typeof date === "string") {
            const since = { "24h": "24 hours", "7d": "7 days", "30d": "30 days", "1y": "1 year" }[date];
            args.push(`--since-as-filter=${since} ago`);
        } else if (date) {
            // Bound local calendar days inclusively, including days with a DST transition.
            if (date.from) args.push(`--since-as-filter=${date.from}T00:00:00`);
            if (date.to) args.push(`--until=${date.to}T23:59:59`);
        }
        if (filters.path) args.push("--", `:(top,literal)${assertGitRelativePath(filters.path)}`);

        return this.parseCommitLog(await this.executor.run(args));
    }

    async getChildHashes(hash: string, branch?: string, showAllRefs = false): Promise<string[]> {
        const refs = this.historyRefs(branch, showAllRefs);
        const output = await this.executor.run(["rev-list", "--parents", "--ancestry-path", ...refs, `^${hash}`, "--"]);
        return output.split("\n").flatMap(line => {
            const [child, ...parents] = line.split(" ");
            return parents.includes(hash) ? [child] : [];
        });
    }

    async findCommitsByHashPrefix(
        hashPrefix: string,
        maxCount: number = 500,
        branch?: string,
        showAllRefs: boolean = false,
        filters: HistoryFilters = {},
    ): Promise<Commit[]> {
        const normalizedPrefix = hashPrefix.trim().toLowerCase();
        if (!normalizedPrefix) return [];

        const pageSize = Math.max(100, Math.min(maxCount, 500));
        const matches: Commit[] = [];
        let skip = 0;

        while (matches.length < maxCount) {
            const page = await this.getLog(pageSize, branch, undefined, skip, showAllRefs, filters);
            if (page.length === 0) break;

            for (const commit of page) {
                if (
                    commit.hash.toLowerCase().startsWith(normalizedPrefix) ||
                    commit.shortHash.toLowerCase().startsWith(normalizedPrefix)
                ) {
                    matches.push(commit);
                    if (matches.length >= maxCount) break;
                }
            }

            if (page.length < pageSize) break;
            skip += page.length;
        }

        return matches.slice(0, maxCount);
    }

    private parseCommitLog(result: string): Commit[] {
        const commits: Commit[] = [];

        for (const record of result.split(RECORD_SEP)) {
            const trimmed = record.trim();
            if (!trimmed) continue;

            const parts = trimmed.split(FIELD_SEP);
            if (parts.length < 7) continue;

            commits.push({
                repoId: this.repoMetadata?.repoId ?? ".",
                repoRoot: this.repoMetadata?.repoRoot ?? "",
                hash: parts[0],
                shortHash: parts[1],
                message: parts[2],
                author: parts[3],
                email: parts[4],
                date: parts[5],
                parentHashes: parts[6] ? parts[6].split(" ").filter(Boolean) : [],
                refs: parts[7]
                    ? parts[7]
                          .split(",")
                          .map((r) => r.trim())
                          .filter(Boolean)
                    : [],
            });
        }
        return commits;
    }

    async getUnpushedCommitHashes(): Promise<string[]> {
        try {
            // Commits reachable from local branches but not from any remote-tracking ref.
            // This works even when the current branch has no upstream configured.
            const out = await this.executor.run(["rev-list", "--branches", "--not", "--remotes"]);
            return out
                .trim()
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean);
        } catch {
            return [];
        }
    }

    async getCommitDetail(hash: string): Promise<CommitDetail> {
        const format = ["%H", "%h", "%s", "%b", "%an", "%ae", "%aI", "%P", "%D"].join(FIELD_SEP);

        const info = await this.executor.run(["show", `--format=${format}`, "--no-patch", hash]);
        const parts = info.trim().split(FIELD_SEP);

        const filesByPath = new Map<string, CommitFile>();
        const upsertFile = (path: string, status: CommitFile["status"]): CommitFile => {
            const existing = filesByPath.get(path);
            if (existing) {
                // Prefer more specific status if we already inserted a fallback.
                if (existing.status === "M" && status !== "M") {
                    const updated = { ...existing, status };
                    filesByPath.set(path, updated);
                    return updated;
                }
                return existing;
            }
            const created: CommitFile = {
                path,
                status,
                additions: 0,
                deletions: 0,
            };
            filesByPath.set(path, created);
            return created;
        };

        const nameStatus = await this.executor.run([
            "diff-tree",
            "--no-commit-id",
            "-r",
            "-m",
            "--name-status",
            hash,
        ]);

        for (const line of nameStatus.trim().split("\n")) {
            if (!line.trim()) continue;
            const cols = line.split("\t");
            if (cols.length >= 2) {
                const rawCode = cols[0].charAt(0);
                const status: CommitFile["status"] = mapCommitFileStatus(rawCode);
                const isRenameOrCopy = status === "R" || status === "C";
                const filePath = normalizeGitOutputPath(
                    isRenameOrCopy && cols.length >= 3 ? cols[2] : cols[cols.length - 1],
                );
                if (!filePath) continue;
                upsertFile(filePath, status);
            }
        }

        try {
            const numstat = await this.executor.run([
                "diff-tree",
                "--no-commit-id",
                "-r",
                "-m",
                "--numstat",
                hash,
            ]);
            for (const line of numstat.trim().split("\n")) {
                if (!line.trim()) continue;
                const cols = line.split("\t");
                if (cols.length < 3) continue;
                const add = cols[0];
                const del = cols[1];
                const filePath = normalizeGitOutputPath(cols[cols.length - 1]);
                if (!filePath) continue;
                const file = upsertFile(filePath, "M");
                const parsedAdd = add === "-" ? 0 : parseInt(add);
                const parsedDel = del === "-" ? 0 : parseInt(del);
                const newAdd = Math.max(file.additions, Number.isNaN(parsedAdd) ? 0 : parsedAdd);
                const newDel = Math.max(file.deletions, Number.isNaN(parsedDel) ? 0 : parsedDel);
                if (newAdd !== file.additions || newDel !== file.deletions) {
                    const updated = { ...file, additions: newAdd, deletions: newDel };
                    filesByPath.set(filePath, updated);
                }
            }
        } catch (err) {
            logGitOpsWarning("Failed to get commit numstat", err, { notifyUser: true });
        }

        return {
            repoId: this.repoMetadata?.repoId ?? ".",
            repoRoot: this.repoMetadata?.repoRoot ?? "",
            hash: parts[0] || hash,
            shortHash: parts[1] || hash.slice(0, 7),
            message: parts[2] || "",
            body: parts[3] || "",
            author: parts[4] || "",
            email: parts[5] || "",
            date: parts[6] || "",
            parentHashes: parts[7] ? parts[7].split(" ").filter(Boolean) : [],
            refs: parts[8]
                ? parts[8]
                      .split(",")
                      .map((r) => r.trim())
                      .filter(Boolean)
                : [],
            containingBranches: await this.getContainingBranches(hash),
            files: Array.from(filesByPath.values()),
        };
    }

    private async getContainingBranches(hash: string): Promise<string[] | undefined> {
        try {
            const output = await this.executor.run([
                "for-each-ref",
                `--contains=${hash}`,
                "--format=%(HEAD)\t%(refname:short)\t%(refname)",
                "refs/heads",
                "refs/remotes",
            ]);

            const currentLocals: string[] = [];
            const localBranches: string[] = [];
            const remoteBranches: string[] = [];
            let includeHead = false;

            for (const line of output.trim().split("\n")) {
                if (!line.trim()) continue;
                const [headMarker = "", shortName = "", refName = ""] = line.split("\t");
                if (!shortName || refName.endsWith("/HEAD")) continue;
                const isRemote = refName.startsWith("refs/remotes/");

                if (!isRemote && headMarker === "*") {
                    includeHead = true;
                    currentLocals.push(shortName);
                    continue;
                }

                if (isRemote) {
                    remoteBranches.push(shortName);
                } else {
                    localBranches.push(shortName);
                }
            }

            currentLocals.sort((a, b) => a.localeCompare(b));
            localBranches.sort((a, b) => a.localeCompare(b));
            remoteBranches.sort((a, b) => a.localeCompare(b));

            const branches = [
                ...(includeHead ? ["HEAD"] : []),
                ...currentLocals,
                ...localBranches,
                ...remoteBranches,
            ];
            return branches.length > 0 ? branches : undefined;
        } catch (err) {
            logGitOpsWarning("Failed to get containing branches", err);
            return undefined;
        }
    }

    // --- Working tree operations ---

    async getStatus(): Promise<WorkingFile[]> {
        const result = await this.executor.run(["status", "--porcelain=v1", "-z", "-uall"]);
        const files: WorkingFile[] = [];
        const entries = result.split("\0");
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (!entry) continue;
            if (entry.length < 4) continue;

            const index = entry.charAt(0);
            const worktree = entry.charAt(1);
            const hasStaged = index !== " " && index !== "?";
            const hasUnstaged = worktree !== " ";

            const stagedStatus = mapStatusCode(index);
            const unstagedStatus = mapStatusCode(worktree);

            const path = entry.slice(3);
            if (!path) continue;

            const isRenameOrCopy =
                index === "R" || index === "C" || worktree === "R" || worktree === "C";
            let renamedFrom: string | undefined;
            if (isRenameOrCopy && i + 1 < entries.length) {
                // In porcelain -z output, rename/copy emits an extra NUL-terminated source path.
                const source = entries[++i];
                if (index === "R" || worktree === "R") renamedFrom = source;
            }

            const addStatus = (status: WorkingFile["status"] | null, staged: boolean) => {
                if (status) files.push({
                    repoId: this.repoMetadata?.repoId ?? ".",
                    repoRoot: this.repoMetadata?.repoRoot ?? "",
                    path,
                    ...(renamedFrom ? { renamedFrom } : {}),
                    status,
                    staged,
                    additions: 0,
                    deletions: 0,
                });
            };
            if (hasStaged) addStatus(stagedStatus, true);
            if (hasUnstaged) addStatus(unstagedStatus, false);
        }

        // Build keyed lookups for O(1) numstat matching (both value and index)
        const filesByKey = new Map<string, WorkingFile>();
        const filesIndexByKey = new Map<string, number>();
        for (let i = 0; i < files.length; i++) {
            const key = `${files[i].path}:${files[i].staged}`;
            filesByKey.set(key, files[i]);
            filesIndexByKey.set(key, i);
        }

        const applyNumstat = (output: string, staged: boolean, label: string): void => {
            try {
                for (const line of output.trim().split("\n")) {
                    if (!line.trim()) continue;
                    const cols = line.split("\t");
                    if (cols.length < 3) continue;
                    const add = cols[0];
                    const del = cols[1];
                    const filePath = normalizeGitOutputPath(cols[cols.length - 1]);
                    if (!filePath) continue;
                    const parsedAdd = add === "-" ? 0 : parseInt(add);
                    const parsedDel = del === "-" ? 0 : parseInt(del);
                    const key = `${filePath}:${staged}`;
                    const file = filesByKey.get(key);
                    if (file) {
                        const updated = {
                            ...file,
                            additions: Number.isNaN(parsedAdd) ? 0 : parsedAdd,
                            deletions: Number.isNaN(parsedDel) ? 0 : parsedDel,
                        };
                        filesByKey.set(key, updated);
                        const idx = filesIndexByKey.get(key);
                        if (idx !== undefined) files[idx] = updated;
                    }
                }
            } catch (err) {
                logGitOpsWarning(`Failed to get ${label} numstat`, err, { notifyUser: true });
            }
        };

        // Fetch unstaged and staged numstat in parallel
        const [unstagedStat, stagedStat] = await Promise.all([
            this.executor.run(["diff", "--numstat"]).catch((err) => {
                logGitOpsWarning("Failed to get unstaged numstat", err, { notifyUser: true });
                return "";
            }),
            this.executor.run(["diff", "--cached", "--numstat"]).catch((err) => {
                logGitOpsWarning("Failed to get staged numstat", err, { notifyUser: true });
                return "";
            }),
        ]);

        applyNumstat(unstagedStat, false, "unstaged");
        applyNumstat(stagedStat, true, "staged");

        return files;
    }

    async getBranchComparisonFiles(
        ref: string,
        target: ProjectComparisonTarget,
    ): Promise<ProjectComparisonFile[]> {
        const trimmedRef = ref.trim();
        if (!trimmedRef) return [];

        const files = new Map<string, ProjectComparisonFile>();
        const upsertFile = (
            filePath: string,
            status: ProjectComparisonFile["status"],
            oldPath?: string,
        ): ProjectComparisonFile => {
            const existing = files.get(filePath);
            if (existing) {
                const updated = {
                    ...existing,
                    status,
                    oldPath: oldPath ?? existing.oldPath,
                };
                files.set(filePath, updated);
                return updated;
            }

            const created: ProjectComparisonFile = {
                repoId: this.repoMetadata?.repoId ?? ".",
                repoRoot: this.repoMetadata?.repoRoot ?? "",
                path: filePath,
                oldPath,
                status,
                additions: 0,
                deletions: 0,
            };
            files.set(filePath, created);
            return created;
        };

        const diffRefs =
            target.kind === "current-branch" ? [trimmedRef, target.ref ?? "HEAD", "--"] : [trimmedRef, "--"];
        const nameStatus = await this.executor.run([
            "diff",
            "--name-status",
            "--find-renames",
            ...diffRefs,
        ]);

        for (const line of nameStatus.trim().split("\n")) {
            if (!line.trim()) continue;
            const cols = line.split("\t");
            if (cols.length < 2) continue;

            const status = mapProjectComparisonStatus(cols[0].charAt(0));
            if (!status) continue;

            const isRenameOrCopy = status === "R" || status === "C";
            const filePath = normalizeGitOutputPath(
                isRenameOrCopy && cols.length >= 3 ? cols[2] : cols[cols.length - 1],
            );
            if (!filePath) continue;
            const oldPath =
                isRenameOrCopy && cols.length >= 3 ? normalizeGitOutputPath(cols[1]) : undefined;
            upsertFile(filePath, status, oldPath);
        }

        try {
            const numstat = await this.executor.run([
                "diff",
                "--numstat",
                "--find-renames",
                ...diffRefs,
            ]);
            const changedPaths = new Set<string>();
            for (const line of numstat.trim().split("\n")) {
                if (!line.trim()) continue;
                const cols = line.split("\t");
                if (cols.length < 3) continue;

                const rawPath = cols.slice(2).join("\t");
                changedPaths.add(normalizeGitOutputPath(rawPath));
                const filePath = normalizeNumstatPath(rawPath);
                const file = files.get(filePath);
                if (!file) continue;
                changedPaths.add(filePath);

                const parsedAdd = cols[0] === "-" ? 0 : parseInt(cols[0]);
                const parsedDel = cols[1] === "-" ? 0 : parseInt(cols[1]);
                files.set(filePath, {
                    ...file,
                    additions: Number.isNaN(parsedAdd) ? 0 : parsedAdd,
                    deletions: Number.isNaN(parsedDel) ? 0 : parsedDel,
                });
            }
            if (target.kind === "working-tree") {
                // Name-status can report stat-only changes after content is restored.
                // Numstat checks content and still includes binary and mode-only changes.
                for (const [filePath, file] of files) {
                    if (file.status === "M" && !changedPaths.has(filePath)) {
                        files.delete(filePath);
                    }
                }
            }
        } catch (err) {
            logGitOpsWarning("Failed to get branch comparison numstat", err, { notifyUser: true });
        }

        if (target.kind === "working-tree") {
            const untracked = await this.executor.run([
                "ls-files",
                "--others",
                "--exclude-standard",
                "-z",
            ]);
            for (const rawPath of untracked.split("\0")) {
                if (!rawPath) continue;
                const filePath = rawPath;
                const existing = files.get(filePath);
                if (!existing) {
                    upsertFile(filePath, "A");
                } else if (existing.status === "D") {
                    files.set(filePath, {
                        ...existing,
                        status: "M",
                        oldPath: undefined,
                        additions: 0,
                        deletions: 0,
                    });
                }
            }
        }

        return Array.from(files.values()).sort((a, b) => a.path.localeCompare(b.path));
    }

    async getBlame(filePath: string, snapshot?: { contents: string; signal?: AbortSignal }): Promise<GitBlameLine[]> {
        const args = [
            "blame",
            "--line-porcelain",
            "--date=short",
            ...(snapshot ? ["--contents", "-"] : []),
            "--",
            filePath,
        ];
        const output = snapshot
            ? await this.executor.runWithInput(args, snapshot.contents, snapshot.signal)
            : await this.executor.run(args);
        const blameLines: GitBlameLine[] = [];
        const lines = output.split("\n");

        for (let i = 0; i < lines.length; ) {
            const header = lines[i]?.trim();
            if (!header) {
                i += 1;
                continue;
            }

            const headerMatch = header.match(/^([0-9a-f]{40}|0{40})\s+\d+\s+(\d+)(?:\s+\d+)?$/i);
            if (!headerMatch) {
                i += 1;
                continue;
            }

            const commitHash = headerMatch[1];
            const finalLine = Number.parseInt(headerMatch[2] ?? "0", 10);
            let author = "";
            let authorEmail = "";
            let authorTime = 0;
            let authorTz = "+0000";
            let summary = "";
            i += 1;

            while (i < lines.length && !lines[i].startsWith("\t")) {
                const line = lines[i];
                if (line.startsWith("author ")) {
                    author = line.slice("author ".length).trim();
                } else if (line.startsWith("author-mail ")) {
                    authorEmail = line.slice("author-mail ".length).trim().replace(/^<|>$/g, "");
                } else if (line.startsWith("author-time ")) {
                    authorTime = Number.parseInt(line.slice("author-time ".length).trim(), 10) || 0;
                } else if (line.startsWith("author-tz ")) {
                    authorTz = line.slice("author-tz ".length).trim() || "+0000";
                } else if (line.startsWith("summary ")) {
                    summary = line.slice("summary ".length).trim();
                }
                i += 1;
            }

            if (i < lines.length && lines[i].startsWith("\t")) {
                i += 1;
            }

            const isUncommitted = /^0+$/.test(commitHash);
            blameLines.push({
                line: Math.max(0, finalLine - 1),
                commitHash,
                shortHash: commitHash.slice(0, 8),
                author: author || (isUncommitted ? "Not Committed Yet" : "Unknown"),
                ...(authorEmail ? { authorEmail } : {}),
                date: formatBlameDate(authorTime, authorTz),
                summary,
                isUncommitted,
            });
        }

        return blameLines.sort((a, b) => a.line - b.line);
    }

    async stageFiles(paths: string[]): Promise<void> {
        if (paths.length === 0) return;
        await this.executor.run(["--literal-pathspecs", "add", "--", ...paths]);
    }

    async canAmendHead(): Promise<boolean> {
        // HEAD must exist and be unreachable from every local remote-tracking ref.
        const unpublished = await this.executor.run(["rev-list", "--max-count=1", "--ignore-missing", "HEAD", "--not", "--remotes"]);
        return Boolean(unpublished.trim());
    }

    async commit(message: string, amend: boolean = false, paths?: string[]): Promise<string> {
        if (amend && !(await this.canAmendHead())) {
            throw new Error("Amend requires an unpushed commit. Create a new commit instead.");
        }
        const args = amend && !message ? ["commit", "--no-edit"] : ["commit", "-m", message];
        if (amend) args.push("--amend");
        if (amend && paths?.length === 0) {
            args.push("--only"); // Message-only amend preserves the index.
        } else if (paths && paths.length > 0) {
            args.unshift("--literal-pathspecs");
            args.push("--only", "--", ...paths);
        }
        return this.executor.runWithStderr(args);
    }

    // A rename source is a deletion, even when a new, unchecked file now occupies that path.
    // A path-limited git commit would read its contents from the working tree.
    async commitWithRenameSources(message: string, amend: boolean, paths: string[], sources: string[]): Promise<void> {
        const before = await this.getPushHead();
        const head = before.split("\n")[0];
        const stagedTree = (await this.executor.run(["write-tree"])).trim();
        const dir = await fs.promises.mkdtemp(path.join(tmpdir(), "intelligit-commit-"));
        const index = path.join(dir, "index");
        try {
            const git = (args: string[]) => this.executor.runWithStderr(args, index);
            await git(["read-tree", head]);
            await git(["update-index", "--force-remove", "--", ...sources]);
            await git(["--literal-pathspecs", "restore", "--staged", `--source=${stagedTree}`, "--", ...paths]);
            if (await this.getPushHead() !== before) throw new Error("HEAD changed. Refresh and select the files again.");
            const operation = await this.getConflictOperation();
            if (operation) throw new Error(`Finish the ${operation} in the Merge Conflicts panel.`);
            if (amend && !(await this.canAmendHead())) throw new Error("Amend requires an unpushed commit.");
            await git(["commit", ...(amend ? ["--amend"] : []), ...(amend && !message ? ["--no-edit"] : ["-m", message])]);
        } finally {
            await fs.promises.rm(dir, { recursive: true, force: true });
        }
    }

    async isMergeInProgress(): Promise<boolean> {
        const repoRoot = this.repoMetadata?.repoRoot?.trim();
        if (!repoRoot) return false;
        const mergeHeadPath = path.join(this.resolveGitDir(repoRoot), "MERGE_HEAD");
        try {
            await fs.promises.access(mergeHeadPath);
            return true;
        } catch {
            return false;
        }
    }

    async isRebaseInProgress(): Promise<boolean> {
        const repoRoot = this.repoMetadata?.repoRoot?.trim();
        if (!repoRoot) return false;
        const gitDir = this.resolveGitDir(repoRoot);
        for (const rebaseDir of ["rebase-merge", "rebase-apply"]) {
            try {
                await fs.promises.access(path.join(gitDir, rebaseDir));
                return true;
            } catch {
                // Try the other rebase state directory.
            }
        }
        return false;
    }

    async getConflictOperation(): Promise<"merge" | "rebase" | null> {
        if (await this.isRebaseInProgress()) return "rebase";
        return (await this.isMergeInProgress()) ? "merge" : null;
    }

    async getReplayedCommitHash(): Promise<string | undefined> {
        return this.executor.run(["rev-parse", "--verify", "--short", "REBASE_HEAD"])
            .then(value => value.trim() || undefined, () => undefined);
    }

    async continueRebase(): Promise<string> {
        return this.executor.runWithStderr(["-c", "core.editor=true", "rebase", "--continue"]);
    }

    async abortMerge(): Promise<string> {
        return this.executor.runWithStderr(["merge", "--abort"]);
    }

    async abortRebase(): Promise<string> {
        return this.executor.runWithStderr(["rebase", "--abort"]);
    }

    async getPushBranch(): Promise<string> {
        return (await this.executor.run(["branch", "--show-current"])).trim();
    }

    async push(selectedBranch?: string): Promise<string> {
        const branch = selectedBranch ?? await this.getPushBranch();
        if (!branch) throw new Error("Check out a local branch before pushing.");
        const { remote, destination, setUpstream } = await resolveBranchPush(this.executor, branch);
        const sourceRef = `refs/heads/${branch}`;
        const needsConfirmation = setUpstream || destination !== branch;
        const readTip = async () => (await this.executor.run(["rev-parse", "--verify", sourceRef])).trim();
        const tip = needsConfirmation ? await readTip() : undefined;
        if (setUpstream && !await this.requestSetUpstreamPush(remote, branch)) throw new UpstreamPushDeclinedError();
        if (destination !== branch) {
            const label = "Push to Different Branch";
            const confirmed = await getVsCodeApi()?.window.showWarningMessage(
                `Push '${branch}' to '${remote}/${destination}'?`,
                { modal: true },
                label,
            );
            if (confirmed !== label) throw new UpstreamPushDeclinedError();
        }
        if (needsConfirmation) {
            const current = await resolveBranchPush(this.executor, branch);
            if (current.remote !== remote || current.destination !== destination ||
                current.setUpstream !== setUpstream || await readTip() !== tip) {
                throw new Error("The branch or push destination changed while confirming. Run Push again.");
            }
        }
        return this.executor.runWithStderr([
            "push", ...(setUpstream ? ["--set-upstream"] : []), "--", remote,
            `${sourceRef}:refs/heads/${destination}`,
        ]);
    }

    async commitAndPush(message: string, amend: boolean = false, paths?: string[]): Promise<string> {
        const branch = await this.getPushBranch();
        await this.commit(message, amend, paths);
        if (!branch || await this.getPushBranch() !== branch) {
            throw new Error("Committed locally. Push requires the same local branch to remain checked out.");
        }
        return this.push(branch);
    }

    private async requestSetUpstreamPush(remote: string, branch: string): Promise<boolean> {
        if (this.confirmSetUpstreamPush) {
            return this.confirmSetUpstreamPush(remote, branch);
        }

        const vscode = getVsCodeApi();
        if (!vscode) return false;

        const confirmLabel = "Set Upstream and Push";
        const selection = await vscode.window.showWarningMessage(
            `Branch '${branch}' has no upstream. Set upstream to '${remote}/${branch}' and push?`,
            { modal: true },
            confirmLabel,
        );
        return selection === confirmLabel;
    }

    async getPushHead(): Promise<string> {
        // Include the branch: another branch may point at the same commit.
        return (await this.executor.run(["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"])).trim();
    }

    async getLastCommitMessage(): Promise<string> {
        try {
            return (await this.executor.run(["log", "-1", "--format=%B"])).trim();
        } catch {
            return "";
        }
    }

    async getPendingCommitMessage(): Promise<string> {
        const repoRoot = this.repoMetadata?.repoRoot?.trim();
        if (!repoRoot) return "";
        const mergeMsgPath = path.join(this.resolveGitDir(repoRoot), "MERGE_MSG");
        try {
            return stripGitCommitCommentLines(await fs.promises.readFile(mergeMsgPath, "utf8"));
        } catch {
            return "";
        }
    }

    private async assertRollbackAllowed(): Promise<void> {
        const operation = await this.getConflictOperation();
        if (operation) {
            throw new Error(`A ${operation} is in progress. Use the Merge Conflicts panel to finish or abort it.`);
        }
    }

    async rollbackFiles(paths: string[]): Promise<void> {
        const safePaths = Array.from(new Set(paths.map((filePath) => assertGitRelativePath(filePath))));
        if (safePaths.length === 0) return;

        await this.assertRollbackAllowed();

        // A staged deletion is absent from the index but still tracked in HEAD.
        const [indexPaths, changes] = await Promise.all([
            this.executor.run(["--literal-pathspecs", "ls-files", "--cached", "-z", "--", ...safePaths]),
            // Both sides of a rename are needed, even when only its new name was selected.
            this.executor.run(["diff", "--cached", "--name-status", "--find-renames", "--diff-filter=DR", "-z", "--"]),
        ]);
        const selected = new Set(safePaths);
        const renameSources = new Set<string>();
        const trackedEntries = indexPaths.split("\0");
        const fields = changes.split("\0");
        for (let i = 0; i < fields.length && fields[i];) {
            const status = fields[i++];
            const oldPath = fields[i++];
            trackedEntries.push(oldPath);
            if (status.startsWith("R")) {
                const newPath = fields[i++];
                if (selected.has(newPath) && !selected.has(oldPath)) renameSources.add(oldPath);
            }
        }
        if (renameSources.size) {
            const occupied = await this.executor.run(["--literal-pathspecs", "ls-files", "--others", "-z", "--", ...renameSources]);
            if (occupied) throw new Error(`Cannot restore the original name: ${occupied.split("\0")[0]} already exists. Move it first.`);
            safePaths.push(...renameSources);
        }
        const tracked = new Set<string>();
        for (const entry of trackedEntries) {
            let name = entry;
            while (name && !tracked.has(name)) {
                tracked.add(name);
                name = name.slice(0, Math.max(0, name.lastIndexOf("/")));
            }
        }
        const trackedPaths = safePaths.filter(file => tracked.has(file));
        const untrackedPaths = safePaths.filter(file => !tracked.has(file));
        if (trackedPaths.length) {
            await this.executor.run(["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", "--", ...trackedPaths]);
        }
        if (untrackedPaths.length) {
            await this.executor.run(["--literal-pathspecs", "clean", "-fd", "--", ...untrackedPaths]);
        }
    }

    async rollbackAll(): Promise<void> {
        await this.assertRollbackAllowed();
        await this.executor.run(["reset", "--hard", "HEAD"]);
        // Also clean untracked files
        await this.executor.run(["clean", "-fd"]);
    }

    // --- Shelf operations (implemented via git stash) ---

    async shelveSave(
        paths?: string[],
        message: string = "Shelved changes",
        options: { keepIndex?: boolean } = {},
    ): Promise<string> {
        const args = ["stash", "push", "--include-untracked", "-m", message];
        if (paths?.length) {
            const selected = [...new Set(paths.map(assertGitRelativePath))];
            return saveSelectedStash(this.executor, args, selected, options.keepIndex === true);
        }
        if (options.keepIndex) args.push("--keep-index");
        return this.executor.run(args);
    }

    private async findStash(hash: string): Promise<StashEntry> {
        const matches = (await this.listShelved()).filter(entry => entry.hash === hash);
        if (matches.length !== 1) throw new Error("Stash changed or is no longer available. Refresh the stash list.");
        return matches[0];
    }

    async shelvePop(hash: string): Promise<void> {
        await stashRefFormat(this.executor);
        await this.shelveApply(hash);
        // Other worktrees can update the same stash while applying. Remove by hash.
        try {
            await this.shelveDelete(hash);
        } catch (error) {
            throw new Error(`Stash applied, but removal failed: ${getErrorMessage(error)}`);
        }
    }

    async shelveApply(hash: string): Promise<string> {
        const entry = await this.findStash(hash);
        return this.executor.run(["stash", "apply", "--index", entry.hash]);
    }

    async listShelved(): Promise<StashEntry[]> {
        const result = await this.executor.run(["stash", "list", "--format=%H\t%gd\t%gs\t%aI"]);
        const entries: StashEntry[] = [];
        for (const line of result.trim().split("\n")) {
            if (!line.trim()) continue;
            const [hash, ref, message, date] = line.split("\t");
            const indexMatch = ref.match(/\{(\d+)\}/);
            entries.push({
                index: indexMatch ? parseInt(indexMatch[1]) : entries.length,
                message: message || "",
                date: date || "",
                hash: hash || "",
            });
        }
        return entries;
    }

    async shelveDelete(hash: string): Promise<string> {
        return dropStash(this.executor, hash);
    }

    async getShelvedFiles(index: number, hash?: string): Promise<WorkingFile[]> {
        assertStashIndex(index);
        const ref = hash ?? `stash@{${index}}`;
        const files = new Map<string, WorkingFile>();

        const upsert = (path: string, status: WorkingFile["status"] = "M"): WorkingFile => {
            const existing = files.get(path);
            if (existing) return existing;
            const created: WorkingFile = {
                repoId: this.repoMetadata?.repoId ?? ".",
                repoRoot: this.repoMetadata?.repoRoot ?? "",
                path,
                status,
                staged: false,
                additions: 0,
                deletions: 0,
            };
            files.set(path, created);
            return created;
        };

        try {
            const nameStatus = await this.executor.run([
                "stash",
                "show",
                "--include-untracked",
                "--name-status",
                ref,
            ]);
            for (const line of nameStatus.trim().split("\n")) {
                if (!line.trim()) continue;
                const parts = line.split("\t");
                if (parts.length < 2) continue;
                const code = parts[0].trim();
                const status = mapStatusCode(code[0]) ?? "M";
                const path = normalizeGitOutputPath(
                    code.startsWith("R") || code.startsWith("C")
                        ? (parts[2] ?? parts[1])
                        : parts[1],
                );
                if (!path) continue;
                upsert(path, status);
            }
        } catch (err) {
            logGitOpsWarning(`Failed stash show --name-status for ${ref}`, err);
        }

        try {
            const numstat = await this.executor.run([
                "stash",
                "show",
                "--include-untracked",
                "--numstat",
                ref,
            ]);
            for (const line of numstat.trim().split("\n")) {
                if (!line.trim()) continue;
                const parts = line.split("\t");
                if (parts.length < 3) continue;
                const adds = parts[0] === "-" ? 0 : Number(parts[0]) || 0;
                const dels = parts[1] === "-" ? 0 : Number(parts[1]) || 0;
                const path = normalizeGitOutputPath(parts[2]);
                if (!path) continue;
                const entry = upsert(path);
                const updated = { ...entry, additions: adds, deletions: dels };
                files.set(path, updated);
            }
        } catch (err) {
            logGitOpsWarning(`Failed stash show --numstat for ${ref}`, err);
        }

        return Array.from(files.values()).sort((a, b) => a.path.localeCompare(b.path));
    }

    async getShelvedFilePatch(index: number, filePath: string): Promise<string> {
        assertStashIndex(index);
        const ref = `stash@{${index}}`;
        return this.executor.run(["diff", `${ref}^`, ref, "--", filePath]);
    }

    async getFileHistory(filePath: string, maxCount: number = 50): Promise<string> {
        return this.executor.run([
            "log",
            `--max-count=${maxCount}`,
            "--pretty=format:%h  %<(12,trunc)%an  %<(20)%ai  %s",
            "--follow",
            "--",
            filePath,
        ]);
    }

    async getFileHistoryEntries(
        filePath: string,
        maxCount: number = 30,
    ): Promise<
        Array<{ hash: string; shortHash: string; author: string; date: string; subject: string }>
    > {
        const raw = await this.executor.run([
            "log",
            `--max-count=${maxCount}`,
            "--pretty=format:%H%x09%h%x09%an%x09%aI%x09%s",
            "--follow",
            "--",
            filePath,
        ]);

        return raw
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
                const [hash = "", shortHash = "", author = "", date = "", ...subjectParts] =
                    line.split("\t");
                return {
                    hash,
                    shortHash,
                    author,
                    date,
                    subject: subjectParts.join("\t"),
                };
            })
            .filter((entry) => entry.hash && entry.shortHash);
    }

    async getFileContentAtRef(filePath: string, ref: string): Promise<string> {
        const trimmedRef = ref.trim();
        const trimmedFilePath = filePath.trim();
        if (!trimmedRef) throw new Error("Git ref is empty.");
        if (!trimmedFilePath) throw new Error("File path is empty.");
        if (trimmedRef.startsWith("-")) {
            throw new Error("Git ref must not start with '-'.");
        }
        if (trimmedFilePath.startsWith("-")) {
            throw new Error("File path must not start with '-'.");
        }
        if (/[\0\r\n]/.test(trimmedRef)) {
            throw new Error("Git ref contains invalid control characters.");
        }
        if (/[\0\r\n]/.test(trimmedFilePath)) {
            throw new Error("File path contains invalid control characters.");
        }
        return this.executor.run(["show", `${trimmedRef}:${trimmedFilePath}`]);
    }

    async getConflictedFiles(): Promise<string[]> {
        const out = await this.executor.run(["diff", "--name-only", "--diff-filter=U"]);
        return out
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean);
    }

    async getConflictFilesDetailed(): Promise<MergeConflictFile[]> {
        const result = await this.executor.run(["status", "--porcelain=v1", "-z", "-uall"]);
        const files: MergeConflictFile[] = [];
        const entries = result.split("\0");
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (!entry || entry.length < 4) continue;

            const oursCode = entry.charAt(0);
            const theirsCode = entry.charAt(1);
            const code = `${oursCode}${theirsCode}`;
            const path = entry.slice(3); // porcelain -z already returns the literal path
            if (!path) continue;

            const isRenameOrCopy =
                oursCode === "R" || oursCode === "C" || theirsCode === "R" || theirsCode === "C";
            if (isRenameOrCopy && i + 1 < entries.length) {
                i += 1;
            }

            if (!isUnmergedConflictCode(code)) continue;
            files.push({
                path,
                code,
                ours: mapConflictSideState(oursCode),
                theirs: mapConflictSideState(theirsCode),
            });
        }

        return files.sort((a, b) => a.path.localeCompare(b.path));
    }

    async getConflictFileVersions(
        filePath: string,
    ): Promise<{ base: string; ours: string; theirs: string }> {
        const withTimeout = <T>(promise: Promise<T>, label: string): Promise<T> => {
            return Promise.race([
                promise,
                new Promise<never>((_, reject) =>
                    setTimeout(
                        () => reject(new Error(`Timed out reading ${label} for ${filePath}`)),
                        10_000,
                    ),
                ),
            ]);
        };

        const [base, ours, theirs] = await Promise.all([
            withTimeout(this.executor.run(["show", `:1:${filePath}`]), "base").catch(() => ""),
            withTimeout(this.executor.run(["show", `:2:${filePath}`]), "ours").catch(() => ""),
            withTimeout(this.executor.run(["show", `:3:${filePath}`]), "theirs").catch(() => ""),
        ]);
        return { base, ours, theirs };
    }

    async stageFile(filePath: string): Promise<void> {
        await this.executor.run(["add", "--", filePath]);
    }

    async acceptConflictSide(filePath: string, side: "ours" | "theirs"): Promise<void> {
        const sideArg = side === "ours" ? "--ours" : "--theirs";
        await this.executor.run(["checkout", sideArg, "--", filePath]);
        await this.executor.run(["add", "--", filePath]);
    }

    async deleteFile(filePath: string, force: boolean = false): Promise<void> {
        await this.executor.run(["--literal-pathspecs", "rm", ...(force ? ["-f"] : []), "--", assertGitRelativePath(filePath)]);
    }

    private resolveGitDir(repoRoot: string): string {
        const dotGit = path.join(repoRoot, ".git");
        try {
            const stat = fs.statSync(dotGit);
            if (stat.isFile()) {
                const content = fs.readFileSync(dotGit, "utf8").trim();
                const match = content.match(/^gitdir:\s*(.+)$/);
                if (match) {
                    const gitDir = match[1];
                    return path.isAbsolute(gitDir) ? gitDir : path.resolve(repoRoot, gitDir);
                }
            }
        } catch {
            // Fall through to default
        }
        return dotGit;
    }
}

const VALID_COMMIT_FILE_STATUSES = new Set<CommitFile["status"]>(["A", "M", "D", "R", "C", "T"]);
const VALID_PROJECT_COMPARISON_STATUSES = new Set<ProjectComparisonFile["status"]>([
    "A",
    "M",
    "D",
    "R",
    "C",
    "T",
]);

function mapCommitFileStatus(code: string): CommitFile["status"] {
    if (VALID_COMMIT_FILE_STATUSES.has(code as CommitFile["status"])) {
        return code as CommitFile["status"];
    }
    return "M";
}

function mapProjectComparisonStatus(code: string): ProjectComparisonFile["status"] | null {
    if (VALID_PROJECT_COMPARISON_STATUSES.has(code as ProjectComparisonFile["status"])) {
        return code as ProjectComparisonFile["status"];
    }
    return null;
}

function normalizeNumstatPath(rawPath: string): string {
    const pathText = decodeGitQuotedPath(rawPath.trim());
    const braceRename = pathText.match(/^(.*)\{(.+)\s=>\s(.+)\}(.*)$/);
    if (braceRename) {
        return `${braceRename[1] ?? ""}${braceRename[3] ?? ""}${braceRename[4] ?? ""}`;
    }

    const simpleRename = pathText.match(/^(.+)\s=>\s(.+)$/);
    if (simpleRename) {
        return simpleRename[2] ?? pathText;
    }

    return pathText;
}

function mapStatusCode(code: string): WorkingFile["status"] | null {
    switch (code) {
        case "M":
            return "M";
        case "A":
            return "A";
        case "D":
            return "D";
        case "R":
            return "R";
        case "C":
            return "C";
        case "?":
            return "?";
        case "U":
            return "U";
        case " ":
            return null;
        default:
            return "M";
    }
}

const UNMERGED_CONFLICT_CODES = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

function isUnmergedConflictCode(code: string): boolean {
    return UNMERGED_CONFLICT_CODES.has(code);
}

function mapConflictSideState(code: string): MergeConflictFile["ours"] {
    if (code === "A") return "Added";
    if (code === "D") return "Deleted";
    return "Modified";
}

function formatBlameDate(authorTime: number, authorTz: string): string {
    if (!Number.isFinite(authorTime) || authorTime <= 0) return "";
    const sign = authorTz.startsWith("-") ? -1 : 1;
    const hours = Number.parseInt(authorTz.slice(1, 3), 10) || 0;
    const minutes = Number.parseInt(authorTz.slice(3, 5), 10) || 0;
    const offsetSeconds = sign * (hours * 60 + minutes) * 60;
    const date = new Date((authorTime + offsetSeconds) * 1000);
    return `${date.getUTCFullYear()}/${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
}
