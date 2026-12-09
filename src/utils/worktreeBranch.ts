import type { Branch, GitWorktree } from "../types";

export function resolveRemoteBranchTarget(branch: Branch) {
    if (!branch.isRemote) return null;
    const name = branch.refName ?? branch.name;
    const remote = branch.remote || name.split("/")[0];
    if (!remote) return null;
    const prefix = `${remote}/`;
    const remoteBranch = name.startsWith(prefix) ? name.slice(prefix.length) : name.split("/").slice(1).join("/");
    if (!remoteBranch) return null;
    return { remote, remoteBranch };
}

/** The default worktree always checks out a local branch. */
export function defaultWorktreeCheckout(branch: Branch, branches: Branch[], worktrees: GitWorktree[]) {
    const remote = resolveRemoteBranchTarget(branch);
    const name = remote?.remoteBranch ?? branch.refName ?? branch.name;
    const existing = branch.isRemote ? branches.find(item => !item.isRemote && (item.refName ?? item.name) === name) : branch;
    const occupied = worktrees.find(tree => tree.branch === name);
    let error: string | undefined;
    if (branch.isRemote && !remote) {
        error = `Cannot resolve remote branch '${branch.name}'.`;
    } else if (occupied) {
        error = `Local branch '${name}' is already checked out at ${occupied.path}. Open that worktree or enable New branch.`;
    } else if (branch.isRemote && existing && existing.upstream !== branch.name) {
        error = `Local branch '${name}' does not track '${branch.name}'. Select the local branch or enable New branch.`;
    }
    return { name, createTrackingBranch: !!remote && !existing, error };
}

export function sanitizeWorktreeNamePart(value: string): string {
    return value.trim().replace(/[^A-Za-z0-9._@-]+/g, "-").replace(/-+/g, "-").replace(/^[.-]+|[.-]+$/g, "") || "worktree";
}
