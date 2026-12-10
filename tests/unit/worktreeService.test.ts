import { defaultWorktreeCheckout } from "../../src/utils/worktreeBranch";
import { execFileSync } from "child_process";
import { GitOps } from "../../src/git/operations";
import { GitExecutor } from "../../src/git/executor";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { describe, expect, it } from "vitest";
import type { Branch } from "../../src/types";
import { cleanupBatchWorkspaces, worktreeMarker } from "../../src/services/worktreeGroups";
import {
    syncWorktreeMaster,
    buildWorktreeAddArgs,
    buildWorktreeRemoveArgs,
    copyWorktreeLocalFiles,
    findWorktreeForBranch,
    getDefaultWorktreeLocation,
    getDefaultWorktreeProjectName,
    isLocalBranchCheckedOut,
    isCurrentWorktreePath,
    parseWorktreeListPorcelain,
    resolveAndValidateWorktreeTarget,
    resolveRemoteBranchTarget,
    sanitizeWorktreeNamePart,
    validateWorktreeProjectName,
} from "../../src/services/worktreeService";

function branch(overrides: Partial<Branch> = {}): Branch {
    return {
        name: "main",
        hash: "abc1234",
        isRemote: false,
        isCurrent: false,
        ahead: 0,
        behind: 0,
        ...overrides,
    };
}

describe("worktreeService", () => {
    it.each(["legacy", "edited", "concurrent"])("cleans generated batch workspaces without losing unrelated files (%s)", async mode => {
        const storage = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-batch-cleanup-"));
        const directory = path.join(storage, "workspaces", "batch-fixture");
        const workspace = path.join(directory, "worktrees-feature.code-workspace");
        const records = path.join(directory, "members.json");
        try {
            const members = [];
            for (const name of ["client", "server"]) {
                const checkout = path.join(storage, name);
                await fs.mkdir(checkout);
                await fs.writeFile(path.join(checkout, ".git"), "gitdir: fixture");
                members.push({ name, path: checkout, marker: await worktreeMarker(checkout) });
            }
            await fs.mkdir(directory, { recursive: true });
            const folders = members.map(({ name, path }) => ({ name, path }));
            const contents = JSON.stringify({ folders, ...(mode === "edited" && { settings: { "editor.tabSize": 4 } }) }, null, 2) + "\n";
            await fs.writeFile(workspace, contents);
            if (mode !== "legacy") await fs.writeFile(records, JSON.stringify({ folders: members }));
            const cleanup = (member: typeof members[number]) => cleanupBatchWorkspaces(storage, member.path, member.marker);
            const [client, server] = members;
            await fs.rm(client.path, { recursive: true });
            if (mode === "concurrent") {
                await fs.rm(server.path, { recursive: true });
                await Promise.all([cleanup(client), cleanup(server)]);
            } else {
                await cleanup(client);
                if (mode === "legacy") {
                    expect(JSON.parse(await fs.readFile(workspace, "utf8")).folders).toEqual([folders[1]]);
                } else {
                    expect(await fs.readFile(workspace, "utf8")).toBe(contents);
                }
                await fs.rm(server.path, { recursive: true });
                await cleanup(server);
            }
            if (mode === "edited") {
                expect(await fs.readFile(workspace, "utf8")).toBe(contents);
                await expect(fs.stat(records)).rejects.toMatchObject({ code: "ENOENT" });
            } else {
                await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
            }
        } finally {
            await fs.rm(storage, { recursive: true, force: true });
        }
    });

    it("fast-forwards checked-out and unchecked-out master, and refuses local divergence", async () => {
        const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-master-"));
        const upstream = path.join(tmp, "upstream");
        const repo = path.join(tmp, "repo");
        const git = (cwd: string, ...args: string[]) => execFileSync("git", [
            "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", "-c", "user.name=Test",
            "-c", "user.email=test@example.test", ...args,
        ], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
        try {
            git(tmp, "init", "-b", "master", upstream);
            git(upstream, "commit", "--allow-empty", "-m", "base");
            git(tmp, "clone", upstream, repo);
            const executor = new GitExecutor(repo, true);
            const worktrees = () => parseWorktreeListPorcelain(git(repo, "worktree", "list", "--porcelain"));
            for (const checkedOut of [true, false]) {
                if (!checkedOut) git(repo, "switch", "-c", "other");
                git(upstream, "commit", "--allow-empty", "-m", "advance upstream");
                const tip = git(upstream, "rev-parse", "HEAD");
                expect(await syncWorktreeMaster(executor, worktrees())).toBe(tip);
                expect(git(repo, "rev-parse", "master")).toBe(tip);
            }
            git(repo, "switch", "master");
            git(repo, "commit", "--allow-empty", "-m", "local commit");
            const local = git(repo, "rev-parse", "master");
            await expect(syncWorktreeMaster(executor, worktrees())).rejects.toThrow();
            expect(git(repo, "rev-parse", "master")).toBe(local);
        } finally {
            await fs.rm(tmp, { recursive: true, force: true });
        }
    });

    it("attaches a remote worktree to a tracking branch even with auto tracking disabled", async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-track-"));
        const source = path.join(dir, "source"), repo = path.join(dir, "clone"), target = path.join(dir, "tree");
        const git = (cwd: string, ...args: string[]) => execFileSync("git", [
            "-c", "user.name=Fixture", "-c", "user.email=test@example.test", "-c", "commit.gpgSign=false",
            ...args,
        ], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
        try {
            git(dir, "init", "-b", "main", source);
            git(source, "commit", "--allow-empty", "-m", "test(worktree): ✅ Create fixture");
            git(source, "branch", "feature/demo");
            git(dir, "clone", source, repo);
            git(repo, "config", "branch.autoSetupMerge", "false");
            const remote = branch({name: "origin/feature/demo", isRemote: true, remote: "origin"});
            const checkout = defaultWorktreeCheckout(remote, [remote], []);
            git(repo, ...buildWorktreeAddArgs({ targetPath: target, fromBranch: "refs/remotes/" + remote.name,
                newBranchName: checkout.name, track: checkout.createTrackingBranch }));
            expect(git(target, "symbolic-ref", "--short", "HEAD")).toBe("feature/demo");
            expect(git(target, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe(remote.name);
            const local = branch({name: "feature/demo", upstream: remote.name});
            expect(defaultWorktreeCheckout(remote, [local, remote], [])).toMatchObject({createTrackingBranch: false, error: undefined});
            expect(defaultWorktreeCheckout(remote, [local, remote], parseWorktreeListPorcelain(git(repo, "worktree", "list", "--porcelain"))).error).toContain("already checked out");
            expect(defaultWorktreeCheckout(remote, [{...local, upstream: "other/feature/demo"}], []).error).toContain("does not track");
        } finally { await fs.rm(dir, { recursive: true, force: true }); }
    });

    it("publishes a custom worktree branch under its own name without updating its remote base", async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-worktree-push-"));
        const remote = path.join(dir, "source"), repo = path.join(dir, "clone"), tree = path.join(dir, "linked");
        const git = (cwd: string, ...args: string[]) => execFileSync("git", [
            "-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgSign=false", ...args,
        ], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
        try {
            git(dir, "init", "-b", "main", remote);
            git(remote, "commit", "--allow-empty", "-m", "test(worktrees): ✅ Initialize remote fixture");
            const base = git(remote, "rev-parse", "HEAD");
            git(remote, "branch", "codex/demo");
            git(dir, "clone", remote, repo);
            git(repo, "config", "branch.autoSetupMerge", "true");
            const name = "codex/demo-zwn";
            git(repo, ...buildWorktreeAddArgs({ targetPath: tree, fromBranch: "refs/remotes/origin/codex/demo", newBranchName: name }));
            expect(git(tree, "for-each-ref", "--format=%(upstream)", "refs/heads/" + name)).toBe("");
            expect(git(tree, "rev-parse", "HEAD")).toBe(base);
            git(tree, "commit", "--allow-empty", "-m", "test(worktrees): ✅ Advance linked checkout");
            const prompts: string[] = [];
            const ops = new GitOps(new GitExecutor(tree), async (remoteName, branchName) => {
                prompts.push(remoteName + "/" + branchName);
                return true;
            });
            await ops.push();
            expect(prompts).toEqual(["origin/" + name]);
            expect(git(tree, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/" + name);
            expect(git(remote, "rev-parse", "refs/heads/" + name)).toBe(git(tree, "rev-parse", "HEAD"));
            expect(git(remote, "rev-parse", "refs/heads/codex/demo")).toBe(base);
        } finally {
            await fs.rm(dir, { recursive: true, force: true });
        }
    });

    it("attaches the local branch even with a same-named tag and rejects commands after its .git file disappears", async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-checkout-target-"));
        try {
            const git = new GitExecutor(root);
            await git.run(["init", "-qb", "main"]);
            await git.run(["config", "core.hooksPath", path.join(root, "empty-hooks")]);
            const commit = (message: string) => git.run([
                "-c", "commit.gpgsign=false", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                "commit", "--allow-empty", "-qm", message,
            ]);
            await commit("test: ✅ Initialize checkout fixture");
            await git.run(["tag", "topic"]);
            await commit("test: ✅ Give the branch a different commit from the tag");
            await git.run(["branch", "topic"]);
            const repository = new GitExecutor(root, true);
            const branches = await new GitOps(repository).getBranches();
            const selected = branches.find(candidate => candidate.refName === "topic")!;
            expect(selected.name).toBe("heads/topic");
            const checkout = defaultWorktreeCheckout(selected, branches, []);
            const destination = path.join(root, "linked");
            await repository.run(buildWorktreeAddArgs({ targetPath: destination, fromBranch: checkout.name }));
            const linked = new GitExecutor(destination, true);
            expect((await linked.run(["symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/topic");
            expect((await linked.run(["rev-parse", "HEAD"])).trim())
                .toBe((await repository.run(["rev-parse", "refs/heads/topic"])).trim());
            expect((await repository.run(["-C", destination, "symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/topic");
            await fs.rename(path.join(destination, ".git"), path.join(root, ".removed-git-pointer"));
            await expect(linked.run(["branch", "--show-current"])).rejects.toThrow();
            await expect(linked.runWithStderr(["branch", "should-not-be-created"])).rejects.toThrow();
            await expect(repository.run(["-C", destination, "branch", "--show-current"])).rejects.toThrow();
            expect((await repository.run(["branch", "--list", "should-not-be-created"])).trim()).toBe("");
        } finally {
            await fs.rm(root, { recursive: true, force: true });
        }
    });

    it("builds IDEA-style default location and project names", () => {
        expect(getDefaultWorktreeLocation("/Users/me/project/IntelliGit")).toBe(
            "/Users/me/project",
        );
        expect(getDefaultWorktreeProjectName("/Users/me/project/IntelliGit", "feature/demo")).toBe(
            "IntelliGit-feature-demo",
        );
        expect(sanitizeWorktreeNamePart("../bad/name")).toBe("bad-name");
    });

    it("validates project names and target directories", async () => {
        expect(validateWorktreeProjectName("")).toBeTruthy();
        expect(validateWorktreeProjectName(".")).toBeTruthy();
        expect(validateWorktreeProjectName("bad/name")).toBeTruthy();
        expect(validateWorktreeProjectName("good-name")).toBeNull();

        const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-worktree-"));
        const target = await resolveAndValidateWorktreeTarget(parent, "new-worktree");
        expect(target).toBe(path.join(parent, "new-worktree"));

        await fs.mkdir(target);
        await expect(resolveAndValidateWorktreeTarget(parent, "new-worktree")).rejects.toThrow(
            "already exists",
        );
    });

    it("copies local worktree files without overwriting checked out files", async () => {
        const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-worktree-copy-"));
        const repoRoot = path.join(parent, "repo");
        const target = path.join(parent, "target");
        await fs.mkdir(path.join(repoRoot, ".vscode"), { recursive: true });
        await fs.mkdir(path.join(target, ".vscode"), { recursive: true });
        await fs.writeFile(path.join(repoRoot, ".envrc"), "export TOKEN=local\n");
        await fs.writeFile(path.join(repoRoot, ".vscode", "settings.json"), "local settings\n");
        await fs.writeFile(path.join(repoRoot, ".vscode", "extensions.json"), "local extensions\n");
        await fs.writeFile(path.join(target, ".vscode", "extensions.json"), "tracked extensions\n");

        await copyWorktreeLocalFiles(repoRoot, target);

        await expect(fs.readFile(path.join(target, ".envrc"), "utf8")).resolves.toBe(
            "export TOKEN=local\n",
        );
        await expect(
            fs.readFile(path.join(target, ".vscode", "settings.json"), "utf8"),
        ).resolves.toBe("local settings\n");
        await expect(
            fs.readFile(path.join(target, ".vscode", "extensions.json"), "utf8"),
        ).resolves.toBe("tracked extensions\n");
    });

    it("compares a linked checkout against committed history and against its own HEAD", async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-linked-compare-"));
        try {
            const git = new GitExecutor(root);
            const commit = (executor: GitExecutor, message: string) => executor.run([
                "-c", "commit.gpgsign=false",
                "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", message,
            ]);
            await git.run(["init", "-qb", "main"]);
            await git.run(["config", "core.hooksPath", path.join(root, "empty-hooks")]);
            await fs.writeFile(path.join(root, "file"), "base\n");
            await git.run(["add", "file"]);
            await commit(git, "base");
            const target = path.join(root, "linked");
            await git.run(["worktree", "add", "-b", "topic", target]);
            const linked = new GitExecutor(target);
            await fs.writeFile(path.join(target, "file"), "linked checkout\n");
            await linked.run(["add", "file"]);
            await commit(linked, "change in worktree");
            const ops = new GitOps(linked);
            expect(await ops.getBranchComparisonFiles("main", { kind: "current-branch", label: "topic" })).toEqual([
                expect.objectContaining({ path: "file", status: "M", additions: 1, deletions: 1 }),
            ]);
            expect(await ops.getBranchComparisonFiles("topic", { kind: "working-tree", label: "Working Tree" })).toEqual([]);
            await fs.writeFile(path.join(target, "file"), "unsaved to Git\n");
            expect(await ops.getBranchComparisonFiles("topic", { kind: "working-tree", label: "Working Tree" })).toEqual([
                expect.objectContaining({ path: "file", status: "M" }),
            ]);
        } finally {
            await fs.rm(root, { recursive: true, force: true });
        }
    });

    it("preserves whitespace, newlines, and quote characters in NUL-delimited worktree paths", () => {
        const location = '/path/with "quotes"\nand a trailing space ';
        expect(parseWorktreeListPorcelain([`worktree ${location}`, "HEAD abc1234", "detached", "", ""].join("\0")))
            .toEqual([{ path: location, head: "abc1234", detached: true }]);
        expect(buildWorktreeRemoveArgs(location)).toEqual(["worktree", "remove", location]);
    });

    it("parses worktree porcelain output and detects checked out local branches", () => {
        const worktrees = parseWorktreeListPorcelain(
            [
                "worktree /repo",
                "HEAD abc123",
                "branch refs/heads/main",
                "",
                "worktree /repo-feature",
                "HEAD def456",
                "branch refs/heads/feature/demo",
                "",
                "worktree /detached",
                "HEAD feed00",
                "detached",
            ].join("\n"),
        );

        expect(worktrees).toEqual([
            { path: "/repo", head: "abc123", branch: "main", detached: false },
            { path: "/repo-feature", head: "def456", branch: "feature/demo", detached: false },
            { path: "/detached", head: "feed00", detached: true },
        ]);
        expect(findWorktreeForBranch(branch({ name: "feature/demo" }), worktrees)).toEqual({
            path: "/repo-feature",
            head: "def456",
            branch: "feature/demo",
            detached: false,
        });
        expect(isLocalBranchCheckedOut(branch({ name: "main" }), worktrees)).toBe(true);
        expect(isLocalBranchCheckedOut(branch({ name: "origin/main", isRemote: true }), worktrees)).toBe(
            false,
        );
    });

    it("builds git worktree args and remote fetch targets", () => {
        expect(
            buildWorktreeAddArgs({
                targetPath: "/repo-main",
                fromBranch: "main",
            }),
        ).toEqual(["worktree", "add", "/repo-main", "main"]);
        expect(
            buildWorktreeAddArgs({
                targetPath: "/repo-feature",
                fromBranch: "origin/main",
                newBranchName: "feature/new",
            }),
        ).toEqual(["worktree", "add", "--no-track", "-b", "feature/new", "/repo-feature", "origin/main"]);
        expect(buildWorktreeRemoveArgs("/repo-feature")).toEqual([
            "worktree",
            "remove",
            "/repo-feature",
        ]);
        expect(() => buildWorktreeRemoveArgs("")).toThrow("absolute worktree path is required");
        expect(() =>
            buildWorktreeAddArgs({
                targetPath: "/repo-feature",
                fromBranch: "main",
                newBranchName: "-bad",
            }),
        ).toThrow("Invalid branch name");
        expect(resolveRemoteBranchTarget(branch({ name: "origin/main", isRemote: true, remote: "origin" }))).toEqual({
            remote: "origin",
            remoteBranch: "main",
        });
    });

    it("detects the current worktree path", () => {
        const root = path.join(os.tmpdir(), "intelligit-current-worktree");
        expect(isCurrentWorktreePath(root, path.join(root, "."))).toBe(true);
        expect(isCurrentWorktreePath(root, path.join(root, "child"))).toBe(false);
    });
});
