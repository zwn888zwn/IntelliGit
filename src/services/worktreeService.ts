import { sanitizeWorktreeNamePart } from "../utils/worktreeBranch";
import { readBranchTracking } from "../git/branchTracking";
import type { GitExecutor } from "../git/executor";
import * as fs from "fs/promises";
import type { BigIntStats } from "node:fs";
import { createHash } from "node:crypto";
import { worktreeMarker } from "./worktreeGroups";
import { decodeGitQuotedPath } from "../git/pathEncoding";
import * as path from "path";
import {
    getNodePath,
    parse,
    parseTree,
    printParseErrorCode,
    type Edit,
    type Node,
    type ParseError,
} from "jsonc-parser";
import type { Branch, GitWorktree } from "../types";

export interface WorktreeAddArgsInput {
    targetPath: string;
    fromBranch: string;
    newBranchName?: string;
    track?: boolean;
}

export { resolveRemoteBranchTarget } from "../utils/worktreeBranch";

export { sanitizeWorktreeNamePart };

const WORKTREE_LOCAL_PATHS = [".envrc", ".vscode"] as const;

export function getDefaultWorktreeLocation(repoRoot: string): string {
    return path.dirname(repoRoot);
}

export function getDefaultWorktreeProjectName(repoRoot: string, branchName: string): string {
    return `${path.basename(repoRoot)}-${sanitizeWorktreeNamePart(branchName)}`;
}

export async function copyWorktreeLocalFiles(
    repoRoot: string,
    targetPath: string,
): Promise<void> {
    const targetSettingsPath = path.join(targetPath, ".vscode", "settings.json");
    let targetSettingsExisted = false;
    try {
        await fs.stat(targetSettingsPath);
        targetSettingsExisted = true;
    } catch (error) {
        if (!isNodeError(error) || error.code !== "ENOENT") throw error;
    }

    await Promise.all(
        WORKTREE_LOCAL_PATHS.map(async (relativePath) => {
            const source = path.join(repoRoot, relativePath);
            const target = path.join(targetPath, relativePath);
            try {
                await fs.cp(source, target, {
                    recursive: true,
                    force: false,
                    errorOnExist: false,
                });
            } catch (error) {
                if (isNodeError(error) && error.code === "ENOENT") return;
                throw error;
            }
        }),
    );
    if (!targetSettingsExisted) {
        await rewriteCopiedVsCodeSettings(targetSettingsPath, repoRoot, targetPath);
    }
}

export function getWorktreeWorkspacePath(worktreePath: string): string {
    return `${path.resolve(worktreePath)}.code-workspace`;
}

export async function findWorktreeWorkspacePath(worktreePath: string): Promise<string | null> {
    const workspacePath = getWorktreeWorkspacePath(worktreePath);
    try {
        const stat = await fs.stat(workspacePath);
        if (!stat.isFile()) return null;
        const errors: ParseError[] = [];
        const workspace = parse(await fs.readFile(workspacePath, "utf8"), errors, { allowTrailingComma: true });
        if (errors.length || !Array.isArray(workspace?.folders)) return null;
        // A sibling workspace file can belong to something else, especially after
        // a worktree is removed and recreated. It must actually contain this checkout.
        const realWorktree = await fs.realpath(worktreePath).catch(() => worktreePath);
        for (const folder of workspace.folders) {
            if (typeof folder?.path !== "string" || !folder.path) continue;
            const folderPath = path.resolve(path.dirname(workspacePath), folder.path);
            const realFolder = await fs.realpath(folderPath).catch(() => folderPath);
            const relative = path.relative(realWorktree, realFolder);
            if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
                return workspacePath;
            }
        }
        return null;
    } catch {
        return null;
    }
}

export async function copyWorktreeWorkspaceFile(
    sourceWorkspacePath: string,
    repoRoot: string,
    targetPath: string,
): Promise<string> {
    const sourceText = await fs.readFile(sourceWorkspacePath, "utf8");
    const errors: ParseError[] = [];
    const root = parseTree(sourceText, errors, {
        allowTrailingComma: true,
        disallowComments: false,
    });
    if (!root || errors.length > 0) {
        const detail = errors[0] ? printParseErrorCode(errors[0].error) : "Empty workspace file";
        throw new Error(`Invalid workspace file: ${detail}`);
    }

    const targetWorkspacePath = getWorktreeWorkspacePath(targetPath);
    const edits: Edit[] = [];
    visitWorkspaceValues(root, (node) => {
        const value = node.value;
        if (typeof value !== "string") return;

        const nodePath = getNodePath(node);
        const isFolderPath =
            nodePath.length === 3 &&
            nodePath[0] === "folders" &&
            typeof nodePath[1] === "number" &&
            nodePath[2] === "path";
        const nextValue = isFolderPath
            ? mapWorkspaceFolderPath(
                  value,
                  sourceWorkspacePath,
                  targetWorkspacePath,
                  repoRoot,
                  targetPath,
              )
            : replaceRepositoryPathReferences(value, repoRoot, targetPath);
        if (nextValue === value) return;

        edits.push({
            offset: node.offset,
            length: node.length,
            content: JSON.stringify(nextValue),
        });
    });

    let targetText = sourceText;
    for (const edit of edits.sort((left, right) => right.offset - left.offset)) {
        targetText =
            targetText.slice(0, edit.offset) +
            edit.content +
            targetText.slice(edit.offset + edit.length);
    }
    const marker = await worktreeMarker(targetPath);
    const signature = createHash("sha256").update(marker).update(targetText).digest("hex");
    await fs.writeFile(targetWorkspacePath, `// IntelliGit worktree ${signature}\n${targetText}`, { encoding: "utf8", flag: "wx" });
    return targetWorkspacePath;
}

/** Only remove the unmodified file generated for this exact checkout. */
export async function removeGeneratedWorktreeWorkspace(worktreePath: string, marker: string): Promise<void> {
    const file = getWorktreeWorkspacePath(worktreePath);
    try {
        const info = await fs.lstat(file, { bigint: true });
        if (!info.isFile()) return;
        const text = await fs.readFile(file, "utf8");
        const newline = text.indexOf("\n");
        if (newline === -1) return;
        const signature = createHash("sha256").update(marker).update(text.slice(newline + 1)).digest("hex");
        if (text.slice(0, newline) !== `// IntelliGit worktree ${signature}`) return;
        const current = await fs.lstat(file, { bigint: true });
        if (current.dev === info.dev && current.ino === info.ino && current.ctimeNs === info.ctimeNs) {
            await fs.unlink(file);
        }
    } catch (error) {
        if (!isNodeError(error) || error.code !== "ENOENT") throw error;
    }
}

export function validateWorktreeProjectName(projectName: string): string | null {
    const trimmed = projectName.trim();
    if (!trimmed) return "Project name is required.";
    if (trimmed === "." || trimmed === "..") return "Project name must be a directory name.";
    if (path.isAbsolute(trimmed)) return "Project name must not be an absolute path.";
    if (trimmed.includes("/") || trimmed.includes("\\")) {
        return "Project name must not contain path separators.";
    }
    if (containsControlChars(trimmed)) {
        return "Project name must not contain control characters.";
    }
    return null;
}

export async function resolveAndValidateWorktreeTarget(
    location: string,
    projectName: string,
): Promise<string> {
    const trimmedProjectName = projectName.trim();
    const projectNameError = validateWorktreeProjectName(trimmedProjectName);
    if (projectNameError) throw new Error(projectNameError);
    if (!location.trim()) throw new Error("Location is required.");
    if (!path.isAbsolute(location)) throw new Error("Location must be an absolute path.");

    let locationStat;
    try {
        locationStat = await fs.stat(location);
    } catch {
        throw new Error(`Location does not exist: ${location}`);
    }
    if (!locationStat.isDirectory()) {
        throw new Error(`Location is not a directory: ${location}`);
    }

    const targetPath = path.join(location, trimmedProjectName);
    try {
        await fs.lstat(targetPath);
        throw new Error(`Target directory already exists: ${targetPath}`);
    } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") return targetPath;
        throw error;
    }
}

/** Fast-forward the configured local master before using it as a worktree base. */
export async function syncWorktreeMaster(executor: GitExecutor, worktrees: GitWorktree[]): Promise<string> {
    const { upstream } = await readBranchTracking(executor, "master");
    if (!upstream) throw new Error("Local master has no configured upstream.");
    const mergeRefs = (await executor.run(["config", "--get-all", "branch.master.merge"])).trim();
    const remoteRef = `refs/heads/${upstream.remoteBranch}`;
    if (mergeRefs !== remoteRef) throw new Error("Local master must track exactly one upstream branch.");
    await executor.run(["fetch", "--no-tags", "--", upstream.remote, remoteRef]);
    const tip = (await executor.run(["rev-parse", "--verify", "FETCH_HEAD^{commit}"])).trim();
    if ((await executor.run(["rev-parse", "--verify", "master@{upstream}^{commit}"])).trim() !== tip) {
        throw new Error("The configured upstream does not match the fetched commit.");
    }
    const master = "refs/heads/master";
    const local = (await executor.run(["rev-parse", "--verify", master])).trim();
    if (local !== tip) {
        await executor.run(["merge-base", "--is-ancestor", local, tip]);
        const checkout = worktrees.find(tree => tree.branch === "master" && !tree.bare);
        if (checkout) {
            const head = (await executor.run(["-C", checkout.path, "symbolic-ref", "HEAD"])).trim();
            if (head !== master) throw new Error("The checked-out master worktree changed.");
            await executor.run(["-C", checkout.path, "merge", "--ff-only", "--no-autostash", tip]);
        } else {
            await executor.run(["fetch", "--no-tags", ".", `${tip}:${master}`]);
        }
    }
    if ((await executor.run(["rev-parse", "--verify", master])).trim() !== tip) {
        throw new Error("Local master does not match the fetched upstream commit.");
    }
    return tip;
}

export function buildWorktreeAddArgs({
    targetPath,
    fromBranch,
    newBranchName,
    track,
}: WorktreeAddArgsInput): string[] {
    const trimmedNewBranchName = newBranchName?.trim();
    if (trimmedNewBranchName) {
        if (!isValidBranchName(trimmedNewBranchName)) {
            throw new Error(`Invalid branch name '${trimmedNewBranchName}'.`);
        }
        // A custom branch uses the base commit, but must not inherit its push destination.
        return ["worktree", "add", track ? "--track" : "--no-track", "-b", trimmedNewBranchName, targetPath, fromBranch];
    }
    return ["worktree", "add", targetPath, fromBranch];
}

export function buildWorktreeRemoveArgs(targetPath: string): string[] {
    if (!path.isAbsolute(targetPath)) throw new Error("An absolute worktree path is required.");
    return ["worktree", "remove", targetPath];
}

/** Called only after Git confirms the worktree is no longer registered. */
export async function cleanupRemovedWorktreeDirectory(directory: string, before: BigIntStats | null): Promise<void> {
    for (let attempt = 0; ; attempt++) {
        try {
            const current = await fs.lstat(directory, { bigint: true });
            if (!current.isDirectory() || !before || before.ino !== current.ino ||
                before.dev !== current.dev || before.birthtimeNs !== current.birthtimeNs) {
                throw new Error("The original worktree directory was replaced.");
            }
            await fs.rmdir(directory);
            return;
        } catch (error) {
            if (isNodeError(error) && error.code === "ENOENT") return;
            if (!isNodeError(error) || !["ENOTEMPTY", "EEXIST"].includes(error.code ?? "") || attempt === 2) throw error;
        }

        // Finder may write its metadata again while Git is removing the directory.
        // Never recurse into leftovers or follow a replaced directory symlink.
        try {
            if (!(await fs.lstat(directory)).isDirectory()) throw new Error("The path is no longer a directory.");
            const entries = await fs.readdir(directory, { withFileTypes: true });
            if (entries.length === 0) continue;
            if (entries.length !== 1 || entries[0].name !== ".DS_Store" || !entries[0].isFile()) {
                throw new Error("Other entries remain and were kept.");
            }
            await fs.unlink(path.join(directory, ".DS_Store"));
        } catch (error) {
            if (!isNodeError(error) || error.code !== "ENOENT") throw error;
        }
    }
}

/** Capture the identity seen by the Worktrees dialog along with each Git entry. */
export async function listGitWorktrees(executor: GitExecutor): Promise<GitWorktree[]> {
    const entries = parseWorktreeListPorcelain(await executor.run(["worktree", "list", "--porcelain", "-z"]));
    return Promise.all(entries.map(async tree => {
        const marker = await worktreeMarker(tree.path).catch(() => undefined);
        return marker ? { ...tree, marker } : tree;
    }));
}

export function parseWorktreeListPorcelain(output: string): GitWorktree[] {
    const entries: GitWorktree[] = [];
    let current: GitWorktree | null = null;

    const pushCurrent = (): void => {
        if (current) entries.push(current);
        current = null;
    };

    const nulDelimited = output.includes("\0");
    for (const line of nulDelimited ? output.split("\0") : output.split(/\r?\n/)) {
        if (!line) {
            pushCurrent();
            continue;
        }
        if (line.startsWith("worktree ")) {
            pushCurrent();
            const location = line.slice("worktree ".length);
            current = { path: nulDelimited ? location : decodeGitQuotedPath(location), detached: false };
            continue;
        }
        if (!current) continue;
        if (line.startsWith("HEAD ")) {
            current.head = line.slice("HEAD ".length);
            continue;
        }
        if (line.startsWith("branch ")) {
            current.branch = normalizeWorktreeBranchRef(line.slice("branch ".length));
            current.detached = false;
            continue;
        }
        if (line === "detached") {
            current.detached = true;
            continue;
        }
        if (line === "bare") {
            current.bare = true;
            continue;
        }
        if (line.startsWith("prunable")) {
            current.prunable = line.slice("prunable".length).trim() || "true";
        }
    }

    pushCurrent();
    return entries;
}

export function isLocalBranchCheckedOut(branch: Branch, worktrees: GitWorktree[]): boolean {
    if (branch.isRemote) return false;
    return !!findWorktreeForBranch(branch, worktrees);
}

export function findWorktreeForBranch(
    branch: Branch,
    worktrees: GitWorktree[],
): GitWorktree | null {
    if (branch.isRemote) return null;
    return worktrees.find((worktree) => worktree.branch === (branch.refName ?? branch.name)) ?? null;
}

export function isCurrentWorktreePath(repoRoot: string, worktreePath: string): boolean {
    return normalizePath(repoRoot) === normalizePath(worktreePath);
}

function normalizeWorktreeBranchRef(ref: string): string {
    if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
    if (ref.startsWith("refs/remotes/")) return ref.slice("refs/remotes/".length);
    return ref;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
    return typeof error === "object" && error !== null && "code" in error;
}

function isValidBranchName(value: string): boolean {
    if (!value || value.length > 255) return false;
    if (value.startsWith("-") || value.startsWith(".")) return false;
    if (value.endsWith(".") || value.endsWith("/") || value.endsWith(".lock")) return false;
    if (value.includes("..") || value.includes("//")) return false;
    if (/[ ~^:?*[\]\\]/.test(value)) return false;
    if (containsControlChars(value)) return false;
    if (value.includes("@{")) return false;
    return value
        .split("/")
        .every((segment) => segment && !segment.startsWith(".") && !segment.endsWith(".lock"));
}

function containsControlChars(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
}

function visitWorkspaceValues(node: Node, visitor: (node: Node) => void): void {
    const isPropertyKey =
        node.parent?.type === "property" && node.parent.children?.[0] === node;
    if (!isPropertyKey) visitor(node);
    node.children?.forEach((child) => visitWorkspaceValues(child, visitor));
}

function mapWorkspaceFolderPath(
    folderPath: string,
    sourceWorkspacePath: string,
    targetWorkspacePath: string,
    repoRoot: string,
    targetPath: string,
): string {
    const sourceFolderPath = path.isAbsolute(folderPath)
        ? path.resolve(folderPath)
        : path.resolve(path.dirname(sourceWorkspacePath), folderPath);
    const relativeToRepo = path.relative(path.resolve(repoRoot), sourceFolderPath);
    const insideRepo = relativeToRepo !== ".." && !relativeToRepo.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativeToRepo);
    const mappedFolderPath = insideRepo ? path.join(path.resolve(targetPath), relativeToRepo) : sourceFolderPath;
    if (path.isAbsolute(folderPath)) return mappedFolderPath;

    const relativeToWorkspace = path.relative(path.dirname(targetWorkspacePath), mappedFolderPath);
    return (relativeToWorkspace || ".").replace(/\\/g, "/");
}

function replaceRepositoryPathReferences(
    value: string,
    repoRoot: string,
    targetPath: string,
): string {
    const resolvedRepoRoot = path.resolve(repoRoot);
    const resolvedTargetPath = path.resolve(targetPath);
    const escapedRepoRoot = JSON.stringify(resolvedRepoRoot).slice(1, -1);
    const escapedTargetPath = JSON.stringify(resolvedTargetPath).slice(1, -1);
    const variants = new Map<string, string>([
        [resolvedRepoRoot, resolvedTargetPath],
        [resolvedRepoRoot.replace(/\\/g, "/"), resolvedTargetPath.replace(/\\/g, "/")],
        [escapedRepoRoot, escapedTargetPath],
    ]);

    let result = value;
    for (const [source, target] of variants) {
        result = replacePathReference(result, source, target);
    }
    return result;
}

async function rewriteCopiedVsCodeSettings(
    settingsPath: string,
    repoRoot: string,
    targetPath: string,
): Promise<void> {
    try {
        if (!(await fs.lstat(path.dirname(settingsPath))).isDirectory()) return;
        if (!(await fs.lstat(settingsPath)).isFile()) return;
        const sourceText = await fs.readFile(settingsPath, "utf8");
        const targetText = replaceRepositoryPathReferences(sourceText, repoRoot, targetPath);
        if (targetText !== sourceText) await fs.writeFile(settingsPath, targetText, "utf8");
    } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") return;
        throw error;
    }
}

function replacePathReference(value: string, source: string, target: string): string {
    const compareValue = process.platform === "win32" ? value.toLowerCase() : value;
    const compareSource = process.platform === "win32" ? source.toLowerCase() : source;
    let result = "";
    let cursor = 0;

    while (cursor < value.length) {
        const index = compareValue.indexOf(compareSource, cursor);
        if (index < 0) break;
        const previous = value[index - 1];
        const next = value[index + source.length];
        const hasStartBoundary =
            previous === undefined ||
            previous === "/" ||
            previous === "\\" ||
            /[\s=:;,([{'"}]/.test(previous);
        const hasEndBoundary =
            next === undefined || next === "/" || next === "\\" || next === ":" || next === ";";
        if (!hasStartBoundary || !hasEndBoundary) {
            result += value.slice(cursor, index + source.length);
            cursor = index + source.length;
            continue;
        }
        result += value.slice(cursor, index) + target;
        cursor = index + source.length;
    }

    return cursor === 0 ? value : result + value.slice(cursor);
}

function normalizePath(value: string): string {
    const normalized = path.resolve(value);
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
