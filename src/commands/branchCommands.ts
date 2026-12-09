// Branch action command handlers extracted from extension.ts.
// Each handler corresponds to a right-click action on a branch
// in the branch column: checkout, rebase, merge, push, delete, etc.

import * as vscode from "vscode";
import { readBranchTracking } from "../git/branchTracking";
import { UpstreamPushDeclinedError } from "../git/operations";
import type { RepositoryEntry } from "../services/RepositoryContextService";
import type { Branch } from "../types";
import { getErrorMessage, isBranchNotFullyMergedError } from "../utils/errors";
import { runWithNotificationProgress } from "../utils/notifications";
import { showPushSuccessWithRequestLink } from "../utils/pushMergeRequest";
import {
    checkoutBranch,
    getCheckedOutBranchName,
    getLocalBranchMergeStatusForDelete,
    isValidBranchName,
    readCheckoutHead,
    resolveRemoteDeleteTarget,
    showDeletedBranchActions,
} from "../services/gitHelpers";

export interface BranchCommandDeps {
    requireRepository: (root?: string) => RepositoryEntry;
    openConflictSession: (labels?: {
        repository?: RepositoryEntry;
        sourceBranch?: string;
        targetBranch?: string;
    }) => Promise<void>;
    refreshConflictUi: () => Promise<void>;
    finalizeMergeIfReady: (repository: RepositoryEntry) => Promise<boolean>;
}

export interface BranchCommandItem { branch?: Branch; repoRoot?: string }

export interface BranchCommandEntry {
    id: string;
    handler: (item: BranchCommandItem) => Promise<void>;
}

/** Returns false when the merge must be finished in the conflicts panel. */
export async function mergeBranchIntoCurrent(
    repository: RepositoryEntry,
    sourceBranch: string,
    targetBranch: string | undefined,
    openConflictSession: BranchCommandDeps["openConflictSession"],
): Promise<boolean> {
    try {
        // Git can write conflicts entirely to stdout and still exit with status 1.
        await repository.executor.runWithStderr(["merge", sourceBranch]);
        if (!(await repository.gitOps.isMergeInProgress())) return true;
    } catch (error) {
        if (!(await repository.gitOps.getConflictFilesDetailed()).length) throw error;
    }
    await openConflictSession({ repository, sourceBranch, targetBranch });
    return false;
}

export async function updateBranchFromUpstream(
    repository: RepositoryEntry,
    branch: Branch,
    tracked: { remote: string; remoteBranch: string },
    openConflictSession: BranchCommandDeps["openConflictSession"],
    refreshConflictUi: BranchCommandDeps["refreshConflictUi"],
): Promise<boolean> {
    const { executor, gitOps } = repository;
    const name = branch.refName ?? branch.name;
    const currentBranch = () => getCheckedOutBranchName(executor);
    const isCurrent = await currentBranch() === name;
    const upstreamRef = `refs/heads/${tracked.remoteBranch}`;
    await executor.run([
        "fetch", tracked.remote,
        isCurrent ? upstreamRef : `${upstreamRef}:refs/heads/${name}`,
        "--recurse-submodules=no", "--progress", "--prune",
    ]);
    if (!isCurrent) return true;

    if (await currentBranch() !== name) throw new Error("The checked-out branch changed. Run Update again.");
    const incoming = (await executor.run(["rev-parse", "--verify", "FETCH_HEAD"])).trim();
    let head: string;
    let ahead: number;
    let behind: number;
    try {
        await executor.runWithStderr(["merge", "--ff-only", incoming]);
        return true;
    } catch (ffError) {
        if (await gitOps.isMergeInProgress() || await gitOps.isRebaseInProgress()) throw ffError;
        head = (await executor.run(["rev-parse", "HEAD"])).trim();
        const counts = await executor.run(["rev-list", "--left-right", "--count", `${head}...${incoming}`]);
        [ahead, behind] = counts.trim().split(/\s+/).map(Number);
        if (!(ahead > 0 && behind > 0)) throw ffError;
    }

    const upstream = `${tracked.remote}/${tracked.remoteBranch}`;
    const choice = await vscode.window.showQuickPick([
        { label: "Merge", description: "Keep your local commits and create a merge commit" },
        { label: "Rebase", description: "Replay your local commits onto the incoming changes" },
    ], { title: `${repository.info.name} · Update ${name} from ${upstream} · ${ahead} outgoing, ${behind} incoming` });
    if (!choice) return false;
    if (await currentBranch() !== name || (await executor.run(["rev-parse", "HEAD"])).trim() !== head) {
        throw new Error("The branch or commit changed. Run Update again.");
    }
    try {
        // Merge can report conflicts only on stdout. Honor its exit code.
        await executor.runWithStderr(choice.label === "Merge"
            ? ["merge", "--no-ff", "-m", `Merge branch '${upstream}' into '${name}'`, incoming]
            : ["rebase", "--autostash", incoming]);
    } catch (err) {
        const conflicts = await gitOps.getConflictFilesDetailed();
        if (!conflicts.length) throw err;
        await openConflictSession({ repository, sourceBranch: upstream, targetBranch: name });
        await refreshConflictUi();
        vscode.window.showWarningMessage(
            `Update produced ${conflicts.length} unresolved conflict file${conflicts.length === 1 ? "" : "s"}. Opened Conflicts session.`,
        );
        return false;
    }
    return true;
}

export function createBranchCommands(deps: BranchCommandDeps): BranchCommandEntry[] {
    const {
        openConflictSession,
        refreshConflictUi,
        finalizeMergeIfReady,
    } = deps;

    const continueExistingMergeIfNeeded = async (repository: RepositoryEntry, sourceBranch: string, targetBranch?: string): Promise<boolean> => {
        const { gitOps } = repository;
        if (!(await gitOps.isMergeInProgress())) return false;

        const conflicts = await gitOps.getConflictFilesDetailed();
        if (conflicts.length > 0) {
            await openConflictSession({
                repository, sourceBranch, targetBranch,
            });
            await refreshConflictUi();
            vscode.window.showWarningMessage(
                `Merge is already in progress with ${conflicts.length} unresolved conflict file${conflicts.length === 1 ? "" : "s"}. Opened Conflicts session.`,
            );
            return true;
        }

        if (await finalizeMergeIfReady(repository)) return true;

        await refreshConflictUi();
        vscode.window.showWarningMessage(
            "Merge is already in progress. Resolve or commit the current merge before starting another merge.",
        );
        return true;
    };

    const commands: { id: string; handler: (item: BranchCommandItem, repository: RepositoryEntry) => Promise<void> }[] = [
        {
            id: "intelligit.checkout",
            handler: async (item, repository) => {
                const { executor, gitOps } = repository;
                const branch = item.branch;
                if (!branch) return;
                try {
                    const checkedOut = await checkoutBranch(branch, branch.isRemote ? await gitOps.getBranches() : [], executor);
                    vscode.window.showInformationMessage(`Checked out ${checkedOut}`);
                    await vscode.commands.executeCommand("intelligit.refresh");
                } catch (err) {
                    const msg = getErrorMessage(err);
                    vscode.window.showErrorMessage(`Checkout failed: ${msg}`);
                }
            },
        },
        {
            id: "intelligit.newBranchFrom",
            handler: async (item, repository) => {
                const { executor } = repository;
                const branch = item.branch;
                if (!branch) return;
                const base = branch.name;
                const baseRef = `refs/${branch.isRemote ? "remotes" : "heads"}/${branch.refName ?? base}`;
                const newName = await vscode.window.showInputBox({
                    prompt: `New branch from ${base}`,
                    value: base,
                    valueSelection: [0, base.length],
                    placeHolder: "branch-name",
                });
                if (!newName) return;
                if (!isValidBranchName(newName)) {
                    vscode.window.showErrorMessage(
                        `Invalid branch name '${newName}'. Names must contain only alphanumeric characters, dots, dashes, underscores, or slashes, and must not start with a dash.`,
                    );
                    return;
                }
                try {
                    await executor.run(["checkout", "--no-track", "-b", newName, baseRef]);
                    vscode.window.showInformationMessage(`Created and checked out ${newName}`);
                    await vscode.commands.executeCommand("intelligit.refresh");
                } catch (err) {
                    const msg = getErrorMessage(err);
                    vscode.window.showErrorMessage(`Failed to create branch: ${msg}`);
                }
            },
        },
        {
            id: "intelligit.checkoutAndRebase",
            handler: async (item, repository) => {
                const { executor, gitOps } = repository;
                const branch = item.branch;
                if (!branch) return;
                const onto = await getCheckedOutBranchName(executor);
                if (!onto) {
                    vscode.window.showErrorMessage("No current branch found.");
                    return;
                }
                try {
                    const checkedOut = await checkoutBranch(branch, branch.isRemote ? await gitOps.getBranches() : [], executor);
                    if (checkedOut === onto) {
                        vscode.window.showInformationMessage(
                            `${checkedOut} is already the current branch.`,
                        );
                        return;
                    }
                    await executor.run(["rebase", onto]);
                    vscode.window.showInformationMessage(
                        `Checked out ${checkedOut} and rebased onto ${onto}`,
                    );
                    await vscode.commands.executeCommand("intelligit.refresh");
                } catch (err) {
                    const msg = getErrorMessage(err);
                    vscode.window.showErrorMessage(`Checkout and rebase failed: ${msg}`);
                }
            },
        },
        {
            id: "intelligit.rebaseCurrentOnto",
            handler: async (item, repository) => {
                const { executor } = repository;
                const name = item.branch?.name;
                if (!name) return;
                const head = await readCheckoutHead(executor);
                const confirm = await vscode.window.showWarningMessage(
                    `Rebase current branch onto ${name}?`,
                    { modal: true },
                    "Rebase",
                );
                if (confirm !== "Rebase") return;
                try {
                    if (await readCheckoutHead(executor) !== head) {
                        throw new Error("The checked-out branch or commit changed. Run Rebase again.");
                    }
                    await executor.run(["rebase", name]);
                    vscode.window.showInformationMessage(`Rebased onto ${name}`);
                    await vscode.commands.executeCommand("intelligit.refresh");
                } catch (err) {
                    const msg = getErrorMessage(err);
                    vscode.window.showErrorMessage(`Rebase failed: ${msg}`);
                }
            },
        },
        {
            id: "intelligit.mergeIntoCurrent",
            handler: async (item, repository) => {
                const name = item.branch?.name;
                if (!name) return;
                try {
                    const { executor } = repository;
                    const head = await readCheckoutHead(executor);
                    const target = await getCheckedOutBranchName(executor);
                    if (await continueExistingMergeIfNeeded(repository, name, target || undefined)) return;
                    const confirm = await vscode.window.showWarningMessage(
                        `Merge ${name} into ${target || "HEAD"}?`, { modal: true }, "Merge",
                    );
                    if (confirm !== "Merge") return;
                    if (await readCheckoutHead(executor) !== head) {
                        throw new Error("The checked-out branch or commit changed. Run Merge again.");
                    }
                    if (!await mergeBranchIntoCurrent(repository, name, target || undefined, openConflictSession)) {
                        await refreshConflictUi();
                        return;
                    }
                    vscode.window.showInformationMessage(`Merged ${name}`);
                    await vscode.commands.executeCommand("intelligit.refresh");
                } catch (err) {
                    const msg = getErrorMessage(err);
                    vscode.window.showErrorMessage(`Merge failed: ${msg}`);
                }
            },
        },
        {
            id: "intelligit.updateBranch",
            handler: async (item, repository) => {
                const branch = item.branch;
                if (!branch || branch.isRemote) return;
                const name = branch.refName ?? branch.name;
                try {
                    const { upstream } = await readBranchTracking(repository.executor, name);
                    if (!upstream) throw new Error(`No tracked remote branch configured for '${name}'.`);
                    const updated = await runWithNotificationProgress(`Updating ${name}...`, () =>
                        updateBranchFromUpstream(repository, branch, upstream, openConflictSession, refreshConflictUi),
                    );
                    if (!updated) return;
                    vscode.window.showInformationMessage(`Updated ${name}`);
                    await vscode.commands.executeCommand("intelligit.refresh");
                } catch (err) {
                    const msg = getErrorMessage(err);
                    vscode.window.showErrorMessage(`Update failed: ${msg}`);
                }
            },
        },
        {
            id: "intelligit.pushBranch",
            handler: async (item, repository) => {
                const branch = item.branch;
                if (!branch || branch.isRemote) return;
                try {
                    const pushOutput = await runWithNotificationProgress(`Pushing ${branch.name}...`, () =>
                        repository.gitOps.push(branch.refName ?? branch.name),
                    );
                    await showPushSuccessWithRequestLink(`Pushed ${branch.name}`, pushOutput);
                    await vscode.commands.executeCommand("intelligit.refresh");
                } catch (err) {
                    if (err instanceof UpstreamPushDeclinedError) return;
                    const msg = getErrorMessage(err);
                    vscode.window.showErrorMessage(`Push failed: ${msg}`);
                }
            },
        },
        {
            id: "intelligit.renameBranch",
            handler: async (item, repository) => {
                const { executor } = repository;
                const name = item.branch?.refName ?? item.branch?.name;
                if (!name) return;
                const newName = await vscode.window.showInputBox({
                    prompt: `Rename ${name} to`,
                    value: name,
                });
                if (!newName || newName === name) return;
                if (!isValidBranchName(newName)) {
                    vscode.window.showErrorMessage(
                        `Invalid branch name '${newName}'. Names must contain only alphanumeric characters, dots, dashes, underscores, or slashes, and must not start with a dash.`,
                    );
                    return;
                }
                try {
                    await executor.run(["branch", "-m", name, newName]);
                    vscode.window.showInformationMessage(`Renamed ${name} to ${newName}`);
                    await vscode.commands.executeCommand("intelligit.refresh");
                } catch (err) {
                    const msg = getErrorMessage(err);
                    vscode.window.showErrorMessage(`Rename failed: ${msg}`);
                }
            },
        },
        {
            id: "intelligit.deleteBranch",
            handler: async (item, repository) => {
                const { executor } = repository;
                const branch = item.branch;
                if (!branch) return;
                const name = branch.refName ?? branch.name;
                if (!name) return;
                const isRemote = !!branch.isRemote;
                const checkedOutBranch = isRemote
                    ? null
                    : await getCheckedOutBranchName(executor);

                if (!isRemote && checkedOutBranch && checkedOutBranch === name) {
                    await vscode.window.showWarningMessage(
                        `Cannot delete '${name}' because it is currently checked out. Switch to another branch and try again.`,
                        { modal: true },
                        "OK",
                    );
                    return;
                }

                const readTip = async () => (await executor.run(["rev-parse", "--verify", `refs/heads/${name}`])).trim();
                const originalTip = isRemote ? null : await readTip();
                const assertSameTip = async () => {
                    if (await readTip() !== originalTip) throw new Error(`Branch '${name}' changed. Run Delete again.`);
                };

                let confirmLabel = "Delete";
                let confirmMessage = `Delete branch ${name}?`;
                if (!isRemote) {
                    const mergeStatus = await getLocalBranchMergeStatusForDelete(
                        name,
                        checkedOutBranch,
                        executor,
                    );
                    if (!mergeStatus.merged) {
                        const targetLabel =
                            mergeStatus.target === "HEAD"
                                ? "the current branch"
                                : `'${mergeStatus.target}'`;
                        confirmLabel = "Delete Anyway";
                        confirmMessage =
                            `Branch ${name} has unmerged commits relative to ${targetLabel}. Delete anyway?\n` +
                            `This may permanently lose commits not reachable from ${targetLabel}.`;
                    }
                }

                const confirm = await vscode.window.showWarningMessage(
                    confirmMessage,
                    { modal: true },
                    confirmLabel,
                );
                if (confirm !== confirmLabel) return;
                // Capture configured tracking while the branch still exists. A shortened
                // display ref can carry a disambiguating prefix or a slash in the remote name.
                const upstream = !isRemote && branch.upstream
                    ? (await readBranchTracking(executor, name)).upstream
                    : null;
                const tracked = upstream?.remote === "." ? null : upstream;
                try {
                    if (isRemote) {
                        const target = resolveRemoteDeleteTarget(branch);
                        if (!target) {
                            vscode.window.showErrorMessage(
                                `Delete failed: unable to determine remote target for '${name}'.`,
                            );
                            return;
                        }
                        await runWithNotificationProgress(
                            `Deleting remote branch ${target.remote}/${target.remoteBranch}...`,
                            async () => {
                                await executor.run([
                                    "push",
                                    "--delete",
                                    "--",
                                    target.remote,
                                    `refs/heads/${target.remoteBranch}`,
                                ]);
                            },
                        );
                        vscode.window.showInformationMessage(
                            `Deleted ${target.remote}/${target.remoteBranch}`,
                        );
                        await vscode.commands.executeCommand("intelligit.refresh");
                    } else {
                        await assertSameTip();
                        const forceDelete = confirmLabel === "Delete Anyway";
                        await executor.run(["branch", forceDelete ? "-D" : "-d", name]);
                        await vscode.commands.executeCommand("intelligit.refresh");
                        await showDeletedBranchActions({ ...branch, hash: originalTip ?? branch.hash }, executor, tracked);
                    }
                } catch (err) {
                    if (!isRemote && isBranchNotFullyMergedError(err)) {
                        const forceConfirm = await vscode.window.showWarningMessage(
                            `Branch '${name}' has unmerged commits. Do you still want to delete it?\nThis may permanently lose commits not reachable from the current branch.`,
                            { modal: true },
                            "Delete Anyway",
                        );
                        if (forceConfirm !== "Delete Anyway") return;
                        try {
                            await assertSameTip();
                            await executor.run(["branch", "-D", name]);
                            await vscode.commands.executeCommand("intelligit.refresh");
                            await showDeletedBranchActions({ ...branch, hash: originalTip ?? branch.hash }, executor, tracked);
                        } catch (forceErr) {
                            const msg = getErrorMessage(forceErr);
                            vscode.window.showErrorMessage(`Delete failed: ${msg}`);
                        }
                        return;
                    }
                    const msg = getErrorMessage(err);
                    vscode.window.showErrorMessage(`Delete failed: ${msg}`);
                }
            },
        },
    ];
    return commands.map(({ id, handler }) => ({
        id,
        async handler(item) {
            if (!item.branch) return;
            try {
                await handler(item, deps.requireRepository(item.repoRoot));
            } catch (error) {
                vscode.window.showErrorMessage(getErrorMessage(error));
            }
        },
    }));
}
