import type { GitExecutor } from "./executor";

export async function readBranchTracking(executor: GitExecutor, branch: string) {
    const ref = `refs/heads/${branch}`;
    const fields = "%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(push:remotename)%00%(push:remoteref)";
    const output = await executor.run(["for-each-ref", `--format=${fields}`, ref]);
    const row = output.split("\n").map(line => line.split("\0")).find(([name]) => name === ref);
    if (!row) throw new Error(`Local branch '${branch}' no longer exists.`);
    const [, remote, remoteRef, pushRemote, pushRef] = row;
    if (remote && !remoteRef.startsWith("refs/heads/")) {
        throw new Error(`The upstream of '${branch}' is not a remote branch.`);
    }
    const upstream = remote ? { remote, remoteBranch: remoteRef.slice("refs/heads/".length) } : null;
    return { upstream, pushRemote, pushRef };
}

async function firstPushRemote(executor: GitExecutor, branch: string, preferred: string): Promise<string> {
    if (preferred) return preferred;
    const remotes = (await executor.run(["remote"])).trim().split("\n").filter(Boolean);
    if (!remotes.length) throw new Error(`No remote configured for branch ${branch}.`);
    return remotes.includes("origin") ? "origin" : remotes[0];
}

/** Resolve one destination. Never let a repository-wide push refspec select more branches. */
export async function resolveBranchPush(executor: GitExecutor, branch: string) {
    const { upstream, pushRemote, pushRef } = await readBranchTracking(executor, branch);
    const config = async (key: string) =>
        (await executor.run(["config", "--default", "", "--get", key])).trim();
    const preferred = await config(`branch.${branch}.pushRemote`) || await config("remote.pushDefault");
    const remote = await firstPushRemote(executor, branch, preferred || pushRemote || upstream?.remote || "");
    const headPrefix = "refs/heads/";
    let destination = branch;
    if (remote === pushRemote && pushRef?.startsWith(headPrefix)) {
        destination = pushRef.slice(headPrefix.length);
    } else if (remote === upstream?.remote && upstream.remoteBranch !== branch) {
        const mode = await config("push.default");
        if (mode !== "current" && mode !== "matching") destination = upstream.remoteBranch;
    }
    return { remote, destination, setUpstream: !upstream && destination === branch };
}
