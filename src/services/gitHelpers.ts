// Git helper functions extracted from extension.ts.
// Provides branch resolution, hash validation, and commit utilities
// used by multiple command modules.

import * as vscode from "vscode";
import { GitExecutor } from "../git/executor";
import { GitOps } from "../git/operations";
import type { Branch } from "../types";
import { getErrorMessage } from "../utils/errors";
import { EMPTY_TREE_HASH } from "../utils/constants";
import { runWithNotificationProgress } from "../utils/notifications";

export interface MainlineParentPickResult {
    kind: "notMerge" | "cancelled" | "selected";
    parentNumber?: number;
}

export function isValidGitHash(value: string): boolean {
    return /^[0-9a-fA-F]{7,40}$/.test(value);
}

// Characters forbidden anywhere in a git ref name (excluding control chars
// which are checked separately to avoid embedding literal control characters).
const GIT_REF_INVALID_CHARS = /[ ~^:?*[\]\\]/;

/**
 * Check whether a string contains ASCII control characters (0x00-0x1f, 0x7f).
 * These are invalid in git ref names.
 */
function containsControlChars(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
}

/**
 * Validate a branch name against git check-ref-format rules.
 * Pure JS implementation — does not spawn a subprocess.
 *
 * Rules: https://git-scm.com/docs/git-check-ref-format
 */
export function isValidBranchName(value: string): boolean {
    if (!value || value.length > 255) return false;
    if (value.startsWith("-") || value.startsWith(".")) return false;
    if (value.endsWith(".") || value.endsWith("/") || value.endsWith(".lock")) return false;
    if (value.includes("..") || value.includes("//")) return false;
    if (GIT_REF_INVALID_CHARS.test(value)) return false;
    if (containsControlChars(value)) return false;
    // Only the "@{" sequence is forbidden — bare "@" is a valid ref component.
    if (value.includes("@{")) return false;
    // Each component must not start with '.' or end with '.lock'
    const segments = value.split("/");
    if (segments.some((seg) => !seg || seg.startsWith(".") || seg.endsWith(".lock"))) return false;
    return true;
}

/**
 * Validate a tag name against git check-ref-format rules.
 * Pure JS implementation — does not spawn a subprocess.
 */
export function isValidTagName(value: string): boolean {
    return isValidBranchName(value);
}

export function isHashMatch(a: string, b: string): boolean {
    // Use exact equality when both are full-length hashes to avoid
    // prefix collision on large repos.
    if (a.length === 40 && b.length === 40) return a === b;
    return a.startsWith(b) || b.startsWith(a);
}

export function getLocalNameFromRemote(remoteBranchName: string): string {
    return remoteBranchName.split("/").slice(1).join("/");
}

/** Capture both the worktree's commit and its symbolic branch across a dialog. */
export async function readCheckoutHead(executor: GitExecutor): Promise<string> {
    try {
        return await executor.run(["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"]);
    } catch (error) {
        // An unborn branch still has a symbolic HEAD, but no commit.
        const branch = await executor.run(["symbolic-ref", "--quiet", "HEAD"]).catch(() => "");
        if (!branch.trim()) throw error;
        return "unborn\n" + branch;
    }
}

export async function getCheckedOutBranchName(executor: GitExecutor): Promise<string | null> {
    return (await executor.run(["branch", "--show-current"])).trim() || null;
}

export function resolveRemoteDeleteTarget(
    branch: Branch,
): { remote: string; remoteBranch: string } | null {
    if (!branch.isRemote) return null;
    const parts = (branch.refName ?? branch.name).split("/");
    if (parts.length < 2) return null;

    const remote = branch.remote ?? parts[0];
    const remoteBranch = parts.slice(1).join("/");
    if (!remote || !remoteBranch) return null;

    return { remote, remoteBranch };
}

export async function getCommitParentHashes(
    hash: string,
    executor: GitExecutor,
): Promise<string[]> {
    const raw = (await executor.run(["rev-list", "--parents", "-n", "1", hash])).trim();
    const parts = raw.split(/\s+/).filter(Boolean);
    return parts.slice(1);
}

export async function isMergeCommitHash(hash: string, executor: GitExecutor): Promise<boolean> {
    return (await getCommitParentHashes(hash, executor)).length > 1;
}

export async function isCommitUnpushed(hash: string, gitOps: GitOps): Promise<boolean> {
    const unpushed = await gitOps.getUnpushedCommitHashes();
    return unpushed.some((h) => isHashMatch(h, hash));
}

export async function pickMainlineParent(
    hash: string,
    actionLabel: string,
    executor: GitExecutor,
    knownParents?: string[],
): Promise<MainlineParentPickResult> {
    const parents = knownParents ?? (await getCommitParentHashes(hash, executor));
    if (parents.length <= 1) return { kind: "notMerge" };

    const pick = await vscode.window.showQuickPick(
        parents.map((parent, idx) => ({
            label: `Parent ${idx + 1} (${parent.slice(0, 8)})`,
            detail:
                idx === 0
                    ? "Usually the target branch side of the merge."
                    : "Alternate merge parent.",
            parentNumber: idx + 1,
        })),
        {
            title: `${actionLabel}: select mainline parent`,
            placeHolder: "Pick the parent number to use with -m",
        },
    );

    if (!pick) return { kind: "cancelled" };
    return { kind: "selected", parentNumber: pick.parentNumber };
}

export async function checkoutBranch(
    branch: Branch,
    currentBranches: Branch[],
    executor: GitExecutor,
): Promise<string> {
    const { name, remoteRef } = getBranchCheckoutTarget(branch, currentBranches);
    await executor.run(remoteRef ? ["checkout", "--track", remoteRef] : ["checkout", name]);
    return name;
}

export function getBranchCheckoutTarget(branch: Branch, branches: Branch[]): { name: string; remoteRef?: string } {
    const ref = branch.refName ?? branch.name;
    if (!branch.isRemote) return { name: ref };
    const name = getLocalNameFromRemote(ref);
    const existing = branches.some(item => !item.isRemote && (item.refName ?? item.name) === name);
    return existing ? { name } : { name, remoteRef: branch.refName ? `refs/remotes/${ref}` : ref };
}

export async function buildCommitFilePatch(
    commitHash: string,
    filePath: string,
    actionLabel: string,
    executor: GitExecutor,
): Promise<string | null> {
    const parents = await getCommitParentHashes(commitHash, executor);

    let baseRef: string;
    if (parents.length > 1) {
        const result = await pickMainlineParent(commitHash, actionLabel, executor, parents);
        if (result.kind === "cancelled") return null;
        baseRef = `${commitHash}^${result.parentNumber}`;
    } else {
        baseRef = parents.length === 0 ? EMPTY_TREE_HASH : parents[0];
    }

    return executor.run([
        "diff",
        "--binary",
        "--full-index",
        "--no-color",
        baseRef,
        commitHash,
        "--",
        filePath,
    ]);
}

export async function getLocalBranchMergeStatusForDelete(
    branchName: string,
    currentBranchName: string | null,
    executor: GitExecutor,
): Promise<{ merged: boolean; target: string }> {
    const target = currentBranchName?.trim() || "HEAD";
    try {
        await executor.run(["merge-base", "--is-ancestor", `refs/heads/${branchName}`, "HEAD"]);
        return { merged: true, target };
    } catch {
        return { merged: false, target };
    }
}

export async function showDeletedBranchActions(
    branch: Branch,
    executor: GitExecutor,
    tracked: { remote: string; remoteBranch: string } | null,
): Promise<void> {
    const restoreLabel = "Restore";
    const deleteTrackedLabel = "Delete Tracked Branch";
    const buttons = tracked ? [restoreLabel, deleteTrackedLabel] : [restoreLabel];
    const action = await vscode.window.showInformationMessage(
        `Deleted: ${branch.name}`,
        ...buttons,
    );

    if (action === restoreLabel) {
        if (!isValidGitHash(branch.hash)) {
            vscode.window.showErrorMessage(
                `Cannot restore '${branch.name}': missing or invalid commit hash.`,
            );
            return;
        }
        try {
            await executor.run(["branch", branch.refName ?? branch.name, branch.hash]);
            vscode.window.showInformationMessage(`Restored ${branch.name}`);
            await vscode.commands.executeCommand("intelligit.refresh");
        } catch (error) {
            const msg = getErrorMessage(error);
            vscode.window.showErrorMessage(`Restore failed: ${msg}`);
        }
        return;
    }

    if (action === deleteTrackedLabel && tracked) {
        const confirm = await vscode.window.showWarningMessage(
            `Delete tracked branch '${tracked.remote}/${tracked.remoteBranch}'?`,
            { modal: true },
            deleteTrackedLabel,
        );
        if (confirm !== deleteTrackedLabel) return;

        try {
            await runWithNotificationProgress(
                `Deleting tracked branch ${tracked.remote}/${tracked.remoteBranch}...`,
                async () => {
                    await executor.run(["push", "--delete", "--", tracked.remote, `refs/heads/${tracked.remoteBranch}`]);
                },
            );
            vscode.window.showInformationMessage(
                `Deleted tracked branch ${tracked.remote}/${tracked.remoteBranch}`,
            );
            await vscode.commands.executeCommand("intelligit.refresh");
        } catch (error) {
            const msg = getErrorMessage(error);
            vscode.window.showErrorMessage(`Delete tracked branch failed: ${msg}`);
        }
    }
}
