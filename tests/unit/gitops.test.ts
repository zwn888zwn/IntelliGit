import { describe, it, expect, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { GitOps, UpstreamPushDeclinedError } from "../../src/git/operations";
import { GitExecutor } from "../../src/git/executor";

function createMockExecutor(responses: Record<string, string> = {}): GitExecutor {
    const run = vi.fn(async (args: string[]) => {
        const key = args.join(" ");
        for (const [pattern, response] of Object.entries(responses)) {
            if (key.includes(pattern)) return response;
        }
        return "";
    });
    return { run, runWithStderr: run } as unknown as GitExecutor;
}

describe("GitOps", () => {
    describe("isRepository", () => {
        it("returns true when rev-parse succeeds", async () => {
            const executor = createMockExecutor({ "rev-parse": "true" });
            const ops = new GitOps(executor);
            expect(await ops.isRepository()).toBe(true);
        });

        it("returns false when rev-parse throws", async () => {
            const executor = {
                run: vi.fn(async () => {
                    throw new Error("not a repo");
                }),
            } as unknown as GitExecutor;
            const ops = new GitOps(executor);
            expect(await ops.isRepository()).toBe(false);
        });
    });

    describe("getBranches", () => {
        it("parses local and remote branches", async () => {
            const output = [
                "refs/heads/main\tmain\tabc1234\torigin/main\tahead 2\t*",
                "refs/heads/feature\tfeature\tdef5678\torigin/feature\t\t ",
                "refs/remotes/origin/main\torigin/main\tabc1234\t\t\t ",
            ].join("\n");

            const executor = createMockExecutor({ branch: output });
            const ops = new GitOps(executor);
            const branches = await ops.getBranches();

            expect(branches).toHaveLength(3);

            expect(branches[0].name).toBe("main");
            expect(branches[0].isCurrent).toBe(true);
            expect(branches[0].ahead).toBe(2);
            expect(branches[0].isRemote).toBe(false);
            expect(branches[0].remote).toBe("origin");
            expect(branches[0].upstream).toBe("origin/main");

            expect(branches[1].name).toBe("feature");
            expect(branches[1].isCurrent).toBe(false);

            expect(branches[2].name).toBe("origin/main");
            expect(branches[2].isRemote).toBe(true);
            expect(branches[2].remote).toBe("origin");
        });

        it("skips symbolic HEAD refs", async () => {
            const output = "refs/remotes/origin/HEAD\torigin\tabc1234\t\t\t \n";
            const executor = createMockExecutor({ branch: output });
            const ops = new GitOps(executor);
            const branches = await ops.getBranches();
            expect(branches).toHaveLength(0);
        });

        it("parses behind count", async () => {
            const output = "refs/heads/main\tmain\tabc1234\torigin/main\tbehind 3\t*\n";
            const executor = createMockExecutor({ branch: output });
            const ops = new GitOps(executor);
            const branches = await ops.getBranches();
            expect(branches[0].behind).toBe(3);
            expect(branches[0].ahead).toBe(0);
        });

        it("requests branches sorted by latest committer date", async () => {
            const executor = createMockExecutor({ branch: "" });
            const ops = new GitOps(executor);

            await ops.getBranches();

            expect(executor.run).toHaveBeenCalledWith(
                expect.arrayContaining(["branch", "-a", "--sort=-committerdate"]),
            );
        });
    });

    describe("getBranchComparisonFiles", () => {
        it("drops restored files after refresh while preserving changes without line stats", async () => {
            const repoRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-diff-"));
            const executor = new GitExecutor(repoRoot);
            const ops = new GitOps(executor);
            const restoredPath = path.join(repoRoot, "restored.ts");
            try {
                await executor.run(["init", "-q"]);
                await executor.run(["config", "core.filemode", "true"]);
                await fs.promises.writeFile(restoredPath, "original\n");
                await fs.promises.writeFile(path.join(repoRoot, "binary => data.dat"), Buffer.from([0, 1]));
                await fs.promises.writeFile(path.join(repoRoot, "mode.sh"), "echo hello\n");
                await fs.promises.writeFile(path.join(repoRoot, "empty.txt"), "");
                await executor.run(["add", "."]);
                await executor.run([
                    "-c", "user.name=Test", "-c", "user.email=test@example.com",
                    "-c", "commit.gpgsign=false",
                    "commit", "-qm", "chore: 🔧 Create diff regression fixture",
                ]);
                await fs.promises.writeFile(restoredPath, "changed\n");
                expect(await ops.getBranchComparisonFiles("HEAD", {
                    kind: "working-tree", label: "Working Tree",
                })).toEqual([expect.objectContaining({ path: "restored.ts", status: "M" })]);

                await fs.promises.writeFile(restoredPath, "original\n");
                const modifiedTime = new Date(Date.now() + 2000);
                await fs.promises.utimes(restoredPath, modifiedTime, modifiedTime);
                await fs.promises.writeFile(path.join(repoRoot, "binary => data.dat"), Buffer.from([0, 2]));
                await fs.promises.chmod(path.join(repoRoot, "mode.sh"), 0o755);
                await executor.run(["mv", "empty.txt", "renamed.txt"]);

                for (let refresh = 0; refresh < 2; refresh++) {
                    const files = await ops.getBranchComparisonFiles("HEAD", {
                        kind: "working-tree", label: "Working Tree",
                    });
                    expect(files.map((file) => [file.path, file.status])).toEqual([
                        ["binary => data.dat", "M"],
                        ["mode.sh", "M"],
                        ["renamed.txt", "R"],
                    ]);
                    expect(files.every((file) => file.additions === 0 && file.deletions === 0)).toBe(true);
                }
            } finally {
                await fs.promises.rm(repoRoot, { recursive: true, force: true });
            }
        });

        it("parses branch diff files with stats", async () => {
            const executor = createMockExecutor({
                "diff --name-status --find-renames feature --": [
                    "M\tsrc/changed.ts",
                    "A\tsrc/added.ts",
                    "D\tsrc/deleted.ts",
                    "R100\tsrc/old.ts\tsrc/new.ts",
                ].join("\n"),
                "diff --numstat --find-renames feature --": [
                    "3\t1\tsrc/changed.ts",
                    "5\t0\tsrc/added.ts",
                    "0\t7\tsrc/deleted.ts",
                    "2\t2\tsrc/{old.ts => new.ts}",
                ].join("\n"),
            });
            const ops = new GitOps(executor, undefined, {
                repoId: ".",
                repoRoot: "/repo",
            });

            const files = await ops.getBranchComparisonFiles("feature", {
                kind: "working-tree",
                label: "Working Tree",
            });

            expect(files).toEqual([
                {
                    repoId: ".",
                    repoRoot: "/repo",
                    path: "src/added.ts",
                    oldPath: undefined,
                    status: "A",
                    additions: 5,
                    deletions: 0,
                },
                {
                    repoId: ".",
                    repoRoot: "/repo",
                    path: "src/changed.ts",
                    oldPath: undefined,
                    status: "M",
                    additions: 3,
                    deletions: 1,
                },
                {
                    repoId: ".",
                    repoRoot: "/repo",
                    path: "src/deleted.ts",
                    oldPath: undefined,
                    status: "D",
                    additions: 0,
                    deletions: 7,
                },
                {
                    repoId: ".",
                    repoRoot: "/repo",
                    path: "src/new.ts",
                    oldPath: "src/old.ts",
                    status: "R",
                    additions: 2,
                    deletions: 2,
                },
            ]);
        });

        it("returns an empty list for an empty branch diff", async () => {
            const executor = createMockExecutor({
                "diff --name-status --find-renames main --": "",
                "diff --numstat --find-renames main --": "",
            });
            const ops = new GitOps(executor);

            await expect(
                ops.getBranchComparisonFiles("main", {
                    kind: "working-tree",
                    label: "Working Tree",
                }),
            ).resolves.toEqual([]);
        });

        it("decodes git quoted paths in branch comparisons", async () => {
            const quotedPath = '"docs/\\346\\226\\260\\346\\226\\207\\344\\273\\266.txt"';
            const executor = createMockExecutor({
                "diff --name-status --find-renames feature --": `A\t${quotedPath}\n`,
                "diff --numstat --find-renames feature --": `4\t0\t${quotedPath}\n`,
            });
            const ops = new GitOps(executor);

            await expect(
                ops.getBranchComparisonFiles("feature", {
                    kind: "working-tree",
                    label: "Working Tree",
                }),
            ).resolves.toEqual([
                {
                    repoId: ".",
                    repoRoot: "",
                    path: "docs/新文件.txt",
                    oldPath: undefined,
                    status: "A",
                    additions: 4,
                    deletions: 0,
                },
            ]);
        });

        it("compares the selected ref with HEAD without inspecting the working tree", async () => {
            const run = vi.fn(async (args: string[]) => {
                if (
                    args.join("\0") ===
                    ["diff", "--name-status", "--find-renames", "feature", "HEAD", "--"].join(
                        "\0",
                    )
                ) {
                    return "M\tsrc/changed.ts\n";
                }
                if (
                    args.join("\0") ===
                    ["diff", "--numstat", "--find-renames", "feature", "HEAD", "--"].join(
                        "\0",
                    )
                ) {
                    return "2\t1\tsrc/changed.ts\n";
                }
                throw new Error(`Unexpected args: ${args.join(" ")}`);
            });
            const ops = new GitOps({ run } as unknown as GitExecutor);

            await expect(
                ops.getBranchComparisonFiles("feature", {
                    kind: "current-branch",
                    label: "Current Branch",
                }),
            ).resolves.toEqual([
                expect.objectContaining({
                    path: "src/changed.ts",
                    status: "M",
                    additions: 2,
                    deletions: 1,
                }),
            ]);
            expect(run.mock.calls.map(([args]) => args)).toEqual([
                ["diff", "--name-status", "--find-renames", "feature", "HEAD", "--"],
                ["diff", "--numstat", "--find-renames", "feature", "HEAD", "--"],
            ]);
            expect(run).not.toHaveBeenCalledWith(
                expect.arrayContaining(["ls-files"]),
            );
        });

        it("adds NUL-delimited untracked paths and reconciles deleted collisions", async () => {
            const run = vi.fn(async (args: string[]) => {
                if (args[0] === "diff" && args[1] === "--name-status") {
                    return "D\tsrc/recreated.ts\nM\tsrc/tracked.ts\n";
                }
                if (args[0] === "diff" && args[1] === "--numstat") {
                    return "0\t9\tsrc/recreated.ts\n3\t1\tsrc/tracked.ts\n";
                }
                if (args[0] === "ls-files") {
                    return 'src/new file.ts\0src/line\nbreak.ts\0"src/quoted.ts"\0src/recreated.ts\0';
                }
                throw new Error(`Unexpected args: ${args.join(" ")}`);
            });
            const ops = new GitOps({ run } as unknown as GitExecutor);

            const files = await ops.getBranchComparisonFiles("feature", {
                kind: "working-tree",
                label: "Working Tree",
            });
            const byPath = new Map(files.map((file) => [file.path, file]));

            expect(byPath.get("src/new file.ts")).toEqual(
                expect.objectContaining({ status: "A", additions: 0, deletions: 0 }),
            );
            expect(byPath.get("src/line\nbreak.ts")).toEqual(
                expect.objectContaining({ status: "A", additions: 0, deletions: 0 }),
            );
            expect(byPath.get('"src/quoted.ts"')).toEqual(
                expect.objectContaining({ status: "A", additions: 0, deletions: 0 }),
            );
            expect(byPath.get("src/recreated.ts")).toEqual(
                expect.objectContaining({
                    status: "M",
                    oldPath: undefined,
                    additions: 0,
                    deletions: 0,
                }),
            );
            expect(byPath.get("src/tracked.ts")).toEqual(
                expect.objectContaining({ status: "M", additions: 3, deletions: 1 }),
            );
            expect(run).toHaveBeenCalledWith([
                "ls-files",
                "--others",
                "--exclude-standard",
                "-z",
            ]);
            expect(
                run.mock.calls.filter(([args]) => args[0] === "ls-files"),
            ).toHaveLength(1);
        });
    });

    it("finds direct children across forks and merges within the selected refs", async () => {
        const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-children-"));
        const executor = new GitExecutor(root);
        const ops = new GitOps(executor);
        try {
            await executor.run(["init", "-q", "-b", "main"]);
            const tree = (await executor.run(["write-tree"])).trim();
            const commit = async (name: string, ...parents: string[]) => (await executor.run([
                "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false",
                "commit-tree", tree, "-m", name, ...parents.flatMap(hash => ["-p", hash]),
            ])).trim();
            const base = await commit("base");
            const left = await commit("left", base);
            const right = await commit("right", base);
            const merge = await commit("merge", left, right);
            const hidden = await commit("hidden", base);
            await executor.run(["update-ref", "refs/heads/main", merge]);
            await executor.run(["update-ref", "refs/heads/topic", left]);
            await executor.run(["update-ref", "refs/agents/test", hidden]);
            expect((await ops.getChildHashes(base)).sort()).toEqual([left, right].sort());
            expect(await ops.getChildHashes(base, "topic")).toEqual([left]);
            expect(await ops.getChildHashes(base, undefined, true)).toContain(hidden);
            expect(await ops.getChildHashes(right)).toEqual([merge]);
            expect(await ops.getChildHashes(merge)).toEqual([]);
        } finally {
            await fs.promises.rm(root, { recursive: true, force: true });
        }
    });

    it("filters real history by raw author, local committer date, literal path, message and hash before pagination", async () => {
        const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-filter-"));
        const executor = new GitExecutor(root);
        const ops = new GitOps(executor);
        try {
            await executor.run(["init", "-q", "-b", "main"]);
            await executor.run(["config", "user.email", "me@example.test"]);
            await executor.run(["config", "user.name", "Me"]);
            const file = "src/foo[1].go";
            await fs.promises.mkdir(path.join(root, "src"));
            const other = "Other (dev) <dev+test@example.test>";
            const save = async (day: string, message: string, target = file, author = "Me <me@example.test>") => {
                await fs.promises.writeFile(path.join(root, target), message);
                await executor.run(["--literal-pathspecs", "add", "--", target]);
                await executor.runWithStderr(["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false",
                    "commit", "-qm", message, "--author=" + author], undefined, { GIT_COMMITTER_DATE: day });
            };
            await save("2025-03-07T23:59:59", "fix: before");
            await save("2025-03-08T00:00:00", "fix: first");
            await save("2025-03-08T01:00:00", "fix: different author", file, other);
            await save("2025-03-08T02:00:00", "fix: different path", "src/foo1.go");
            await save("2025-03-08T23:59:59", "fix: last");
            await save("2025-03-09T00:00:00", "fix: tomorrow");
            expect((await ops.getHistoryAuthors()).sort()).toEqual(["Me <me@example.test>", other]);
            const date = { from: "2025-03-08", to: "2025-03-08" };
            const filters = { authors: "me" as const, date, path: file };
            const rows = await ops.getLog(10, "main", "FIX", 0, false, filters);
            expect(rows.map(c => c.message)).toEqual(["fix: last", "fix: first"]);
            expect(await ops.getLog(1, "main", "fix", 1, false, filters)).toEqual(rows.slice(1));
            expect(await ops.findCommitsByHashPrefix(rows[0].shortHash, 10, undefined, false, filters)).toEqual(rows.slice(0, 1));
            expect(await ops.findCommitsByHashPrefix(rows[0].shortHash, 10, undefined, false, { authors: [other] })).toEqual([]);
            expect(await ops.getLog(10, undefined, "first", 0, false, { authors: [other] })).toEqual([]);
            expect(await ops.getLog(10, undefined, undefined, 0, false, { authors: [other], date })).toHaveLength(1);
            expect(await ops.getLog(10, undefined, undefined, 0, false, {
                authors: [other, "Me <me@example.test>"], date, path: "src",
            })).toHaveLength(4);
            await expect(ops.getLog(10, undefined, undefined, 0, false, { path: "../outside" })).rejects.toThrow();
        } finally {
            await fs.promises.rm(root, { recursive: true, force: true });
        }
    });

    describe("getLog", () => {
        it("limits history to normal refs by default and includes checkpoints only when enabled", async () => {
            const repoRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-log-"));
            const executor = new GitExecutor(repoRoot);
            const ops = new GitOps(executor);
            try {
                await executor.run(["init", "-q"]);
                await executor.run(["symbolic-ref", "HEAD", "refs/heads/main"]);
                expect(await ops.getLog()).toEqual([]);
                await executor.run(["config", "user.name", "Test"]);
                await executor.run(["config", "user.email", "test@example.com"]);
                const tree = (await executor.run(["write-tree"])).trim();
                const createCommit = async (message: string) => (await executor.run([
                    "-c", "commit.gpgsign=false", "commit-tree", tree, "-m", message,
                ])).trim();
                const refs = [
                    ["refs/heads/main", "local"],
                    ["refs/remotes/origin/feature", "remote"],
                    ["refs/tags/release", "tag"],
                    ["refs/agents/session/checkpoints/turn/0", "checkpoint"],
                    ["refs/codex/snapshots/test", "snapshot"],
                    ["refs/stash", "stash"],
                ];
                const hashes = new Map<string, string>();
                for (const [ref, message] of refs) {
                    const hash = await createCommit(message);
                    hashes.set(message, hash);
                    await executor.run(["update-ref", ref, hash]);
                }
                const detached = await createCommit("detached");
                await executor.run(["checkout", "--detach", detached]);

                const normal = await ops.getLog();
                expect(normal.map((commit) => commit.message).sort()).toEqual([
                    "detached", "local", "remote", "tag",
                ]);
                const all = await ops.getLog(100, undefined, undefined, 0, true);
                expect(all.map((commit) => commit.message).sort()).toEqual([
                    "checkpoint", "detached", "local", "remote", "snapshot", "stash", "tag",
                ]);
                for (const showAllRefs of [false, true]) {
                    const expected = showAllRefs ? all : normal;
                    const paged = [
                        ...await ops.getLog(2, undefined, undefined, 0, showAllRefs),
                        ...await ops.getLog(100, undefined, undefined, 2, showAllRefs),
                    ];
                    expect(paged.map((commit) => commit.hash)).toEqual(expected.map((commit) => commit.hash));
                    expect(await ops.getLog(100, undefined, "checkpoint", 0, showAllRefs))
                        .toHaveLength(showAllRefs ? 1 : 0);
                    expect(await ops.findCommitsByHashPrefix(hashes.get("checkpoint")!, 100, undefined, showAllRefs))
                        .toHaveLength(showAllRefs ? 1 : 0);
                    expect((await ops.getLog(100, "main", undefined, 0, showAllRefs)).map((commit) => commit.message))
                        .toEqual(["local"]);
                }
            } finally {
                await fs.promises.rm(repoRoot, { recursive: true, force: true });
            }
        });

        const FIELD_SEP = "<<|>>";
        const RECORD_SEP = "<<||>>";

        function makeCommitRecord(
            hash: string,
            shortHash: string,
            message: string,
            author: string,
            email: string,
            date: string,
            parents: string,
            refs: string,
        ): string {
            return (
                [hash, shortHash, message, author, email, date, parents, refs].join(FIELD_SEP) +
                RECORD_SEP
            );
        }

        it("parses commit records", async () => {
            const output = makeCommitRecord(
                "abc123full",
                "abc123",
                "Initial commit",
                "John",
                "john@test.com",
                "2024-01-01T00:00:00Z",
                "",
                "HEAD -> main",
            );
            const executor = createMockExecutor({ log: output });
            const ops = new GitOps(executor);
            const commits = await ops.getLog();

            expect(commits).toHaveLength(1);
            expect(commits[0].hash).toBe("abc123full");
            expect(commits[0].shortHash).toBe("abc123");
            expect(commits[0].message).toBe("Initial commit");
            expect(commits[0].author).toBe("John");
            expect(commits[0].parentHashes).toEqual([]);
            expect(commits[0].refs).toContain("HEAD -> main");
        });

        it("parses parent hashes", async () => {
            const output = makeCommitRecord(
                "abc123",
                "abc",
                "Merge",
                "A",
                "a@b.com",
                "2024-01-01T00:00:00Z",
                "parent1 parent2",
                "",
            );
            const executor = createMockExecutor({ log: output });
            const ops = new GitOps(executor);
            const commits = await ops.getLog();
            expect(commits[0].parentHashes).toEqual(["parent1", "parent2"]);
        });

        it("passes branch filter argument", async () => {
            const executor = createMockExecutor({ log: "" });
            const ops = new GitOps(executor);
            await ops.getLog(100, "feature");

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0][0];
            expect(call).toContain("--date-order");
            expect(call).toContain("feature");
            expect(call).not.toContain("--all");
        });

        it("requests date order for graphable commit history", async () => {
            const executor = createMockExecutor({ log: "" });
            const ops = new GitOps(executor);
            await ops.getLog();

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0][0];
            expect(call).toContain("--date-order");
        });

        it("passes filter text argument", async () => {
            const executor = createMockExecutor({ log: "" });
            const ops = new GitOps(executor);
            await ops.getLog(100, undefined, "fix bug");

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0][0];
            expect(call).toContain("--grep=fix bug");
            expect(call).toContain("-i");
        });

        it("passes skip argument for pagination", async () => {
            const executor = createMockExecutor({ log: "" });
            const ops = new GitOps(executor);
            await ops.getLog(100, undefined, undefined, 200);

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0][0];
            expect(call).toContain("--skip=200");
        });

        it("finds commits by full or short hash prefix without grep", async () => {
            const pageOne = [
                makeCommitRecord(
                    "1111111111111111111111111111111111111111",
                    "1111111",
                    "first",
                    "John",
                    "john@test.com",
                    "2024-01-03T00:00:00Z",
                    "",
                    "",
                ),
                makeCommitRecord(
                    "55d744b97d4feabbdd775a90f168b8770d9714e6",
                    "55d744b",
                    "target",
                    "John",
                    "john@test.com",
                    "2024-01-02T00:00:00Z",
                    "",
                    "",
                ),
            ];
            const run = vi.fn().mockResolvedValue(pageOne.join(""));
            const executor = { run } as unknown as GitExecutor;
            const ops = new GitOps(executor);

            const fullMatches = await ops.findCommitsByHashPrefix("55d744b97d4f", 10);
            const shortMatches = await ops.findCommitsByHashPrefix("55d744b", 10);

            expect(fullMatches.map((commit) => commit.hash)).toEqual(["55d744b97d4feabbdd775a90f168b8770d9714e6"]);
            expect(shortMatches.map((commit) => commit.hash)).toEqual([
                "55d744b97d4feabbdd775a90f168b8770d9714e6",
            ]);

            const firstCallArgs = run.mock.calls[0][0] as string[];
            expect(firstCallArgs).not.toContain("--fixed-strings");
            expect(firstCallArgs.some((arg: string) => arg.startsWith("--grep="))).toBe(false);
        });
    });

    describe("getCommitDetail", () => {
        const FIELD_SEP = "<<|>>";

        it("parses commit detail with files", async () => {
            const showOutput = [
                "abc123full",
                "abc123",
                "Fix bug",
                "Body text",
                "John",
                "john@test.com",
                "2024-01-01T00:00:00Z",
                "parent1",
                "HEAD -> main",
            ].join(FIELD_SEP);

            const nameStatusOutput = "M\tsrc/foo.ts\nA\tsrc/bar.ts\n";
            const numstatOutput = "10\t2\tsrc/foo.ts\n5\t0\tsrc/bar.ts\n";
            const containingBranchesOutput = [
                "*\tmain\trefs/heads/main",
                " \tfeature/demo\trefs/heads/feature/demo",
                " \torigin/feature/demo\trefs/remotes/origin/feature/demo",
                " \torigin/main\trefs/remotes/origin/main",
            ].join("\n");

            const executor = {
                run: vi.fn(async (args: string[]) => {
                    if (args[0] === "show") return showOutput;
                    if (args.includes("--name-status")) return nameStatusOutput;
                    if (args.includes("--numstat")) return numstatOutput;
                    if (args[0] === "for-each-ref") return containingBranchesOutput;
                    return "";
                }),
            } as unknown as GitExecutor;

            const ops = new GitOps(executor);
            const detail = await ops.getCommitDetail("abc123full");

            expect(detail.hash).toBe("abc123full");
            expect(detail.message).toBe("Fix bug");
            expect(detail.body).toBe("Body text");
            expect(detail.files).toHaveLength(2);
            expect(detail.files[0].path).toBe("src/foo.ts");
            expect(detail.files[0].status).toBe("M");
            expect(detail.files[0].additions).toBe(10);
            expect(detail.files[0].deletions).toBe(2);
            expect(detail.files[1].path).toBe("src/bar.ts");
            expect(detail.files[1].status).toBe("A");
            expect(detail.files[1].additions).toBe(5);
            expect(detail.containingBranches).toEqual([
                "HEAD",
                "main",
                "feature/demo",
                "origin/feature/demo",
                "origin/main",
            ]);
        });

        it("decodes git quoted non-ASCII commit file paths and stats", async () => {
            const showOutput = [
                "abc123full",
                "abc123",
                "Fix Chinese path",
                "",
                "John",
                "john@test.com",
                "2024-01-01T00:00:00Z",
                "parent1",
                "",
            ].join(FIELD_SEP);
            const quotedPath = '"docs/\\346\\226\\260\\346\\226\\207\\344\\273\\266.txt"';

            const executor = {
                run: vi.fn(async (args: string[]) => {
                    if (args[0] === "show") return showOutput;
                    if (args.includes("--name-status")) return `A\t${quotedPath}\n`;
                    if (args.includes("--numstat")) return `12\t0\t${quotedPath}\n`;
                    if (args[0] === "for-each-ref") return "";
                    return "";
                }),
            } as unknown as GitExecutor;

            const ops = new GitOps(executor);
            const detail = await ops.getCommitDetail("abc123full");

            expect(detail.files).toEqual([
                {
                    path: "docs/新文件.txt",
                    status: "A",
                    additions: 12,
                    deletions: 0,
                },
            ]);
        });
    });

    describe("getStatus", () => {
        it("parses porcelain status output", async () => {
            const statusOutput = " M src/foo.ts\0?? src/new.ts\0A  src/added.ts\0";
            const diffStatOutput = "3\t1\tsrc/foo.ts\n";
            const stagedStatOutput = "5\t0\tsrc/added.ts\n";

            const executor = {
                run: vi.fn(async (args: string[]) => {
                    if (args.includes("--porcelain=v1")) return statusOutput;
                    if (args.includes("--cached")) return stagedStatOutput;
                    if (args[0] === "diff" && args.includes("--numstat")) return diffStatOutput;
                    return "";
                }),
            } as unknown as GitExecutor;

            const ops = new GitOps(executor);
            const files = await ops.getStatus();

            const unstaged = files.filter((f) => !f.staged);
            const staged = files.filter((f) => f.staged);

            expect(unstaged.some((f) => f.path === "src/foo.ts" && f.status === "M")).toBe(true);
            expect(unstaged.some((f) => f.path === "src/new.ts" && f.status === "?")).toBe(true);
            expect(staged.some((f) => f.path === "src/added.ts" && f.status === "A")).toBe(true);
        });

        it("decodes git quoted paths in working tree stats", async () => {
            const quotedPath = '"docs/\\346\\226\\260\\346\\226\\207\\344\\273\\266.txt"';
            const statusOutput = " M docs/新文件.txt\0";
            const diffStatOutput = `7\t1\t${quotedPath}\n`;

            const executor = {
                run: vi.fn(async (args: string[]) => {
                    if (args.includes("--porcelain=v1")) return statusOutput;
                    if (args[0] === "diff" && args.includes("--numstat")) return diffStatOutput;
                    return "";
                }),
            } as unknown as GitExecutor;

            const ops = new GitOps(executor);
            const files = await ops.getStatus();

            expect(files).toEqual([
                {
                    repoId: ".",
                    repoRoot: "",
                    path: "docs/新文件.txt",
                    status: "M",
                    staged: false,
                    additions: 7,
                    deletions: 1,
                },
            ]);
        });

        it.each(["MM", "AM"])("retains both versions of externally staged files (%s)", async code => {
            const statusOutput = code + " src/both.ts\0";

            const executor = {
                run: vi.fn(async (args: string[]) => {
                    if (args.includes("--porcelain=v1")) return statusOutput;
                    return "";
                }),
            } as unknown as GitExecutor;

            const ops = new GitOps(executor);
            const files = await ops.getStatus();

            const bothEntries = files.filter((f) => f.path === "src/both.ts");
            expect(bothEntries).toHaveLength(2);
            expect(bothEntries.some((f) => f.staged)).toBe(true);
            expect(bothEntries.some((f) => !f.staged)).toBe(true);
        });

        it("parses rename entries from porcelain -z output", async () => {
            const statusOutput = "R  src/new-name.ts\0src/old-name.ts\0";
            const stagedStatOutput = "1\t0\tsrc/new-name.ts\n";

            const executor = {
                run: vi.fn(async (args: string[]) => {
                    if (args.includes("--porcelain=v1")) return statusOutput;
                    if (args.includes("--cached")) return stagedStatOutput;
                    return "";
                }),
            } as unknown as GitExecutor;

            const ops = new GitOps(executor);
            const files = await ops.getStatus();

            expect(files).toHaveLength(1);
            expect(files[0].path).toBe("src/new-name.ts");
            expect(files[0].status).toBe("R");
            expect(files[0].staged).toBe(true);
        });
    });

    describe("getBlame", () => {
        it("parses porcelain blame output into line records", async () => {
            const output = [
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 2",
                "author Alice",
                "author-time 1711065600",
                "author-tz +0800",
                "filename src/a.ts",
                "\tfirst line",
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2 2",
                "author Alice",
                "author-time 1711065600",
                "author-tz +0800",
                "filename src/a.ts",
                "\tsecond line",
                "0000000000000000000000000000000000000000 3 3 1",
                "author Not Committed Yet",
                "author-time 1711152000",
                "author-tz +0800",
                "filename src/a.ts",
                "\tthird line",
            ].join("\n");
            const executor = createMockExecutor({ "blame --line-porcelain": output });
            const ops = new GitOps(executor);

            const blame = await ops.getBlame("src/a.ts");

            expect(blame).toEqual([
                {
                    line: 0,
                    commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    shortHash: "aaaaaaaa",
                    author: "Alice",
                    date: "2024/3/22",
                    summary: "",
                    isUncommitted: false,
                },
                {
                    line: 1,
                    commitHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    shortHash: "aaaaaaaa",
                    author: "Alice",
                    date: "2024/3/22",
                    summary: "",
                    isUncommitted: false,
                },
                {
                    line: 2,
                    commitHash: "0000000000000000000000000000000000000000",
                    shortHash: "00000000",
                    author: "Not Committed Yet",
                    date: "2024/3/23",
                    summary: "",
                    isUncommitted: true,
                },
            ]);
        });

        it("captures blame summary for hover details", async () => {
            const output = [
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 1",
                "author Alice",
                "author-time 1711065600",
                "author-tz +0800",
                "summary Fix hover message",
                "filename src/a.ts",
                "\tfirst line",
            ].join("\n");
            const executor = createMockExecutor({ "blame --line-porcelain": output });
            const ops = new GitOps(executor);

            const [line] = await ops.getBlame("src/a.ts");
            expect(line?.summary).toBe("Fix hover message");
        });
    });

    describe("stageFiles", () => {
        it("calls git add with paths", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);
            await ops.stageFiles(["src/a.ts", "src/b.ts"]);

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0][0];
            expect(call).toEqual(["--literal-pathspecs", "add", "--", "src/a.ts", "src/b.ts"]);
        });

        it("skips empty paths array", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);
            await ops.stageFiles([]);
            expect(executor.run).not.toHaveBeenCalled();
        });
    });

    describe("commit", () => {
        it("calls git commit with message", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);
            await ops.commit("test message");

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0][0];
            expect(call).toEqual(["commit", "-m", "test message"]);
        });

        it("includes --amend for an unpublished HEAD", async () => {
            const executor = createMockExecutor({ "rev-list": "abc123" });
            const ops = new GitOps(executor);
            await ops.commit("amend message", true);

            expect(executor.run).toHaveBeenCalledWith(["commit", "-m", "amend message", "--amend"]);
        });

        it("limits commit to selected paths when provided", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);
            await ops.commit("selected message", false, ["src/a.ts", "src/b.ts"]);

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0][0];
            expect(call).toEqual([
                "--literal-pathspecs",
                "commit",
                "-m",
                "selected message",
                "--only",
                "--",
                "src/a.ts",
                "src/b.ts",
            ]);
        });

        it("never widens a path-limited commit to include the whole merge", async () => {
            const repoRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-merge-"));
            await fs.promises.mkdir(path.join(repoRoot, ".git"));
            await fs.promises.writeFile(path.join(repoRoot, ".git", "MERGE_HEAD"), "abc123\n");
            const executor = createMockExecutor({});
            const ops = new GitOps(executor, undefined, { repoRoot });

            await ops.commit("merge message", false, ["src/a.ts", "src/b.ts"]);

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0][0];
            expect(call).toEqual(["--literal-pathspecs", "commit", "-m", "merge message", "--only", "--", "src/a.ts", "src/b.ts"]);
        });
    });

    describe("push", () => {
        it("requires confirmation before pushing to a differently named branch", async () => {
            const executor = createMockExecutor({ "for-each-ref": ["refs/heads/fix", "origin", "refs/heads/team/review", ""].join("\0") });
            await expect(new GitOps(executor).push("fix")).rejects.toBeInstanceOf(UpstreamPushDeclinedError);
            expect(executor.runWithStderr).not.toHaveBeenCalledWith(expect.arrayContaining(["push"]));
        });

        it.each([undefined, "main"])("pushes only the selected branch to a separately configured remote (%s)", async selected => {
            const executor = createMockExecutor({
                "branch --show-current": "main",
                "for-each-ref": ["refs/heads/main", "upstream", "refs/heads/main", ""].join("\0"),
                "branch.main.pushRemote": "fork",
            });
            await new GitOps(executor).push(selected);
            expect(executor.runWithStderr).toHaveBeenLastCalledWith(["push", "--", "fork", "refs/heads/main:refs/heads/main"]);
        });

        it("confirms the exact first push target before writing even with autoSetupRemote enabled", async () => {
            const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-branch-push-"));
            try {
                const executor = new GitExecutor(root);
                const git = (args: string[]) => executor.runWithStderr(args);
                await git(["init", "-qb", "fix"]);
                await git(["config", "core.hooksPath", path.join(root, ".git", "empty-hooks")]);
                await git(["config", "push.autoSetupRemote", "true"]);
                const commit = (subject: string) => git(["-c", "commit.gpgsign=false", "-c", "user.email=test@example.invalid",
                    "-c", "user.name=Test", "commit", "--allow-empty", "-qm", subject]);
                await commit("A");
                const before = (await git(["rev-parse", "HEAD"])).trim();
                const remote = path.join(root, ".git", "test-remote");
                await git(["init", "-q", "--bare", remote]);
                await git(["remote", "add", "origin", remote]);
                await git(["push", "origin", "HEAD:refs/heads/team/fix"]);
                await commit("B");
                const confirm = vi.fn(async () => false);
                const ops = new GitOps(executor, confirm);
                await expect(ops.push()).rejects.toBeInstanceOf(UpstreamPushDeclinedError);
                expect(confirm).toHaveBeenCalledWith("origin", "fix");
                expect((await git(["--git-dir", remote, "for-each-ref", "--format=%(refname:short)"])).trim()).toBe("team/fix");
                confirm.mockImplementationOnce(async () => {
                    await commit("test: ✅ Advance the branch while push confirmation is open");
                    return true;
                });
                await expect(ops.push()).rejects.toThrow("changed while confirming");
                expect((await git(["--git-dir", remote, "for-each-ref", "--format=%(refname:short)"])).trim()).toBe("team/fix");
                confirm.mockResolvedValue(true);
                await ops.push();
                expect((await git(["rev-parse", "--abbrev-ref", "@{upstream}"])).trim()).toBe("origin/fix");
                await commit("C");
                await ops.push();
                expect(confirm).toHaveBeenCalledTimes(3);
                expect((await git(["--git-dir", remote, "rev-parse", "refs/heads/fix"])).trim()).toBe((await git(["rev-parse", "HEAD"])).trim());
                expect((await git(["--git-dir", remote, "rev-parse", "refs/heads/team/fix"])).trim()).toBe(before);
            } finally {
                await fs.promises.rm(root, { recursive: true, force: true });
            }
        });
    });

    it("pushes a linked checkout to its fork without updating another matching branch", async () => {
        const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-fork-push-"));
        try {
            const repo = await fs.promises.mkdtemp(path.join(root, "repo-"));
            const base = new GitExecutor(repo);
            await base.run(["init", "-qb", "main"]);
            await base.run(["config", "core.hooksPath", path.join(root, "empty-hooks")]);
            const commit = (executor: GitExecutor, subject: string) => executor.run([
                "-c", "commit.gpgsign=false", "-c", "user.email=test@example.invalid", "-c", "user.name=Test",
                "commit", "--allow-empty", "-qm", subject,
            ]);
            await commit(base, "base");
            const fork = path.join(root, "fork");
            const origin = path.join(root, "origin");
            for (const [remote, directory] of [["fork", fork], ["origin", origin]]) {
                await base.run(["init", "--bare", "-q", directory]);
                await base.run(["remote", "add", remote, directory]);
                await base.run(["push", remote, "HEAD:refs/heads/main", "HEAD:refs/heads/topic"]);
            }
            await base.run(["config", "push.default", "matching"]);
            const location = path.join(root, "topic");
            await base.run(["worktree", "add", "--track", "-b", "topic", location, "origin/topic"]);
            const linked = new GitExecutor(location, true);
            await linked.run(["config", "branch.topic.pushRemote", "fork"]);
            const original = (await base.run(["rev-parse", "HEAD"])).trim();
            await commit(base, "unrelated update");
            for (const branch of [undefined, "topic"]) {
                await commit(linked, "topic update");
                await new GitOps(linked).push(branch);
                expect((await base.run(["--git-dir", fork, "rev-parse", "refs/heads/topic"])).trim())
                    .toBe((await linked.run(["rev-parse", "HEAD"])).trim());
                expect((await base.run(["--git-dir", fork, "rev-parse", "refs/heads/main"])).trim()).toBe(original);
                expect((await base.run(["--git-dir", origin, "rev-parse", "refs/heads/topic"])).trim()).toBe(original);
                expect((await linked.run(["rev-parse", "--abbrev-ref", "@{upstream}"])).trim()).toBe("origin/topic");
            }
            await linked.run(["config", "--unset", "branch.topic.pushRemote"]);
            await linked.run(["branch", "--set-upstream-to", "origin/main"]);
            for (const mode of ["current", "matching"]) {
                await linked.run(["config", "push.default", mode]);
                await commit(linked, "test: ✅ Advance checkout with a differently named upstream");
                await new GitOps(linked).push();
                expect((await base.run(["--git-dir", origin, "rev-parse", "refs/heads/topic"])).trim())
                    .toBe((await linked.run(["rev-parse", "HEAD"])).trim());
                expect((await base.run(["--git-dir", origin, "rev-parse", "refs/heads/main"])).trim()).toBe(original);
            }
            const published = (await linked.run(["rev-parse", "HEAD"])).trim();
            await linked.run(["config", "push.default", "upstream"]);
            await commit(linked, "test: ✅ Keep cross-branch push pending confirmation");
            await expect(new GitOps(linked).push()).rejects.toBeInstanceOf(UpstreamPushDeclinedError);
            expect((await base.run(["--git-dir", origin, "rev-parse", "refs/heads/topic"])).trim()).toBe(published);
            expect((await base.run(["--git-dir", origin, "rev-parse", "refs/heads/main"])).trim()).toBe(original);
        } finally {
            await fs.promises.rm(root, { recursive: true, force: true });
        }
    });

    describe("commitAndPush", () => {
        it("calls commit then push", async () => {
            const executor = createMockExecutor({ "branch --show-current": "main", "for-each-ref": "refs/heads/main\0origin\0refs/heads/main\0" });
            const ops = new GitOps(executor);
            await ops.commitAndPush("msg");

            const calls = (executor.run as ReturnType<typeof vi.fn>).mock.calls;
            expect(calls[0][0]).toEqual(["branch", "--show-current"]);
            expect(calls[1][0]).toEqual(["commit", "-m", "msg"]);
            expect(calls.at(-1)?.[0]).toEqual(["push", "--", "origin", "refs/heads/main:refs/heads/main"]);
        });

        it("passes selected paths through to commit before push", async () => {
            const executor = createMockExecutor({ "branch --show-current": "main", "for-each-ref": "refs/heads/main\0origin\0refs/heads/main\0" });
            const ops = new GitOps(executor);
            await ops.commitAndPush("msg", false, ["src/a.ts"]);

            const calls = (executor.run as ReturnType<typeof vi.fn>).mock.calls;
            expect(calls[0][0]).toEqual(["branch", "--show-current"]);
            expect(calls[1][0]).toEqual(["--literal-pathspecs", "commit", "-m", "msg", "--only", "--", "src/a.ts"]);
            expect(calls.at(-1)?.[0]).toEqual(["push", "--", "origin", "refs/heads/main:refs/heads/main"]);
        });
    });

    describe("getPendingCommitMessage", () => {
        it("strips git comment lines from merge messages", async () => {
            const repoRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-msg-"));
            await fs.promises.mkdir(path.join(repoRoot, ".git"));
            await fs.promises.writeFile(
                path.join(repoRoot, ".git", "MERGE_MSG"),
                [
                    "Merge branch 'master' into alpha",
                    "",
                    "# Conflicts:",
                    "#\twebProj/deployGin.go",
                    "",
                ].join("\n"),
            );
            const ops = new GitOps(createMockExecutor({}), undefined, { repoRoot });

            await expect(ops.getPendingCommitMessage()).resolves.toBe(
                "Merge branch 'master' into alpha",
            );
        });
    });

    describe("getLastCommitMessage", () => {
        it("returns last commit message", async () => {
            const executor = createMockExecutor({ log: "Previous commit message\n" });
            const ops = new GitOps(executor);
            const msg = await ops.getLastCommitMessage();
            expect(msg).toBe("Previous commit message");
        });

        it("returns empty string on error", async () => {
            const executor = {
                run: vi.fn(async () => {
                    throw new Error("no commits");
                }),
            } as unknown as GitExecutor;
            const ops = new GitOps(executor);
            const msg = await ops.getLastCommitMessage();
            expect(msg).toBe("");
        });
    });

    describe("rollbackFiles", () => {
        it("restores staged deletions and cleans only the selected untracked files", async () => {
            const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-rollback-"));
            try {
                const git = new GitExecutor(root);
                await git.run(["init", "-q"]);
                for (const name of ["file[1]", "file1", "modified"]) await fs.promises.writeFile(path.join(root, name), "base");
                await git.run(["add", "."]);
                await git.run(["config", "core.hooksPath", path.join(root, ".git", "no-hooks")]);
                await git.run(["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", "commit", "-qm", "base"]);
                await git.run(["--literal-pathspecs", "rm", "--", "file[1]", "file1"]);
                await fs.promises.writeFile(path.join(root, "modified"), "edits");
                await fs.promises.writeFile(path.join(root, "new"), "untracked");
                await new GitOps(git).rollbackFiles(["file[1]", "new", "modified"]);
                expect(await fs.promises.readFile(path.join(root, "file[1]"), "utf8")).toBe("base");
                expect(await fs.promises.readFile(path.join(root, "modified"), "utf8")).toBe("base");
                expect((await git.run(["status", "--short"])).trim()).toBe("D  file1");
            } finally {
                await fs.promises.rm(root, { recursive: true, force: true });
            }
        });

        it("rolls back both names and preserves a file recreated at the original path", async () => {
            const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-rename-"));
            const git = new GitExecutor(root);
            const ops = new GitOps(git, undefined, { repoRoot: root });
            try {
                await git.run(["init", "-q"]);
                await git.run(["config", "core.hooksPath", path.join(root, ".git", "no-hooks")]);
                await fs.promises.writeFile(path.join(root, "original.go"), "original");
                await git.run(["add", "."]);
                await git.run(["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", "commit", "-qm", "base"]);
                await git.run(["mv", "original.go", "renamed.go"]);
                await fs.promises.writeFile(path.join(root, "original.go"), "independent work");
                await expect(ops.rollbackFiles(["renamed.go"])).rejects.toThrow("original.go already exists");
                expect(await fs.promises.readFile(path.join(root, "original.go"), "utf8")).toBe("independent work");
                await fs.promises.rename(path.join(root, "original.go"), path.join(root, "saved.go"));
                await ops.rollbackFiles(["renamed.go"]);
                expect(await fs.promises.readFile(path.join(root, "original.go"), "utf8")).toBe("original");
                expect((await git.run(["status", "--short"])).trim()).toBe("?? saved.go");
            } finally {
                await fs.promises.rm(root, { recursive: true, force: true });
            }
        });

        it("skips empty paths array", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);
            await ops.rollbackFiles([]);
            expect(executor.run).not.toHaveBeenCalled();
        });
    });

    describe("rollbackAll", () => {
        it("calls reset --hard HEAD and clean -fd", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);
            await ops.rollbackAll();

            const calls = (executor.run as ReturnType<typeof vi.fn>).mock.calls;
            expect(calls[0][0]).toEqual(["reset", "--hard", "HEAD"]);
            expect(calls[1][0]).toEqual(["clean", "-fd"]);
        });
    });

    describe("merge conflict helpers", () => {
        it("returns conflicted files from diff-filter=U output", async () => {
            const executor = createMockExecutor({
                "diff --name-only --diff-filter=U": "src/a.ts\nsrc/b.ts\n\n",
            });
            const ops = new GitOps(executor);
            await expect(ops.getConflictedFiles()).resolves.toEqual(["src/a.ts", "src/b.ts"]);
        });

        it("returns detailed conflict file metadata from porcelain status", async () => {
            const statusOutput = "UU src/a.ts\0DU src/b.ts\0UA src/c.ts\0 M src/ok.ts\0";
            const executor = {
                run: vi.fn(async (args: string[]) => {
                    if (args.includes("--porcelain=v1")) return statusOutput;
                    return "";
                }),
            } as unknown as GitExecutor;
            const ops = new GitOps(executor);

            await expect(ops.getConflictFilesDetailed()).resolves.toEqual([
                { path: "src/a.ts", code: "UU", ours: "Modified", theirs: "Modified" },
                { path: "src/b.ts", code: "DU", ours: "Deleted", theirs: "Modified" },
                { path: "src/c.ts", code: "UA", ours: "Modified", theirs: "Added" },
            ]);
        });

        it("acceptConflictSide checks out chosen side and stages file", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);

            await ops.acceptConflictSide("src/conflicted.ts", "ours");
            await ops.acceptConflictSide("src/conflicted.ts", "theirs");

            const calls = (executor.run as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
            expect(calls).toContainEqual(["checkout", "--ours", "--", "src/conflicted.ts"]);
            expect(calls).toContainEqual(["checkout", "--theirs", "--", "src/conflicted.ts"]);
            expect(
                calls.filter((args) => args.join(" ") === "add -- src/conflicted.ts"),
            ).toHaveLength(2);
        });

        it("aborts an in-progress merge", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);

            await ops.abortMerge();

            expect(executor.run).toHaveBeenCalledWith(["merge", "--abort"]);
        });
    });

    describe("shelveSave", () => {
        it("calls git stash push with message", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);
            await ops.shelveSave(undefined, "my stash");

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0][0];
            expect(call).toEqual(["stash", "push", "--include-untracked", "-m", "my stash"]);
        });

        it("rejects paths outside the worktree before running Git", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);
            await expect(ops.shelveSave(["../outside.txt"])).rejects.toThrow();
            expect(executor.run).not.toHaveBeenCalled();
        });

        it("keeps the index when stashing the whole worktree", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);
            await ops.shelveSave(undefined, "keep staged", { keepIndex: true });

            const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
            expect(call).toEqual(["stash", "push", "--include-untracked", "-m", "keep staged", "--keep-index"]);
        });
    });

    it.each([false, true])("stashes only selected files and preserves unrelated staged files (keepIndex=%s)", async (keepIndex) => {
        const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-stash-literal-"));
        try {
            const git = new GitExecutor(root);
            await git.run(["init", "-qb", "main"]);
            await git.run(["config", "core.hooksPath", path.join(root, "empty-hooks")]);
            for (const file of ["note[1].txt", "note1.txt", '"quoted.txt"', "quoted.txt"]) {
                await fs.promises.writeFile(path.join(root, file), "base\n");
            }
            await git.run(["add", "--all"]);
            await git.run(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "-qm", "test: ✅ Initialize file operation fixture"]);
            await git.run(["config", "user.name", "Fixture"]);
            await git.run(["config", "user.email", "fixture@example.invalid"]);
            const linked = path.join(root, "linked");
            await git.run(["worktree", "add", "-b", "topic", linked]);
            const checkout = new GitExecutor(linked, true);
            if (keepIndex) await checkout.run(["config", "core.splitIndex", "true"]);
            const ops = new GitOps(checkout);
            for (const file of ["note[1].txt", "note1.txt", '"quoted.txt"', "quoted.txt"]) {
                await fs.promises.writeFile(path.join(linked, file), "changed\n");
            }
            expect((await ops.getStatus()).map(file => file.path)).toEqual(expect.arrayContaining(['"quoted.txt"', "quoted.txt"]));
            await checkout.run(["--literal-pathspecs", "add", "--", "note1.txt", "note[1].txt"]);
            await fs.promises.writeFile(path.join(linked, "note[1].txt"), "working change\n");
            await fs.promises.writeFile(path.join(linked, "new.txt"), "untracked change\n");
            await ops.shelveSave(["note[1].txt", "new.txt"], "selected", { keepIndex });
            expect((await checkout.run(["stash", "show", "--include-untracked", "--name-only"])).trim().split("\n").sort())
                .toEqual(["new.txt", "note[1].txt"]);
            expect(await checkout.run(["show", "stash@{0}:note[1].txt"])).toBe("working change\n");
            expect(await checkout.run(["show", "stash@{0}^2:note[1].txt"])).toBe("changed\n");
            expect(await checkout.run(["show", "stash@{0}^2:note1.txt"])).toBe("base\n");
            expect((await checkout.run(["diff", "--cached", "--name-only"])).trim().split("\n").sort())
                .toEqual(keepIndex ? ["note1.txt", "note[1].txt"] : ["note1.txt"]);
            expect(await fs.promises.readFile(path.join(linked, "note[1].txt"), "utf8")).toBe(keepIndex ? "changed\n" : "base\n");
            await expect(fs.promises.stat(path.join(linked, "new.txt"))).rejects.toMatchObject({ code: "ENOENT" });
            expect(await fs.promises.readFile(path.join(linked, "note1.txt"), "utf8")).toBe("changed\n");
            await ops.deleteFile('"quoted.txt"', true);
            await expect(fs.promises.stat(path.join(linked, '"quoted.txt"'))).rejects.toThrow();
            expect(await fs.promises.readFile(path.join(linked, "quoted.txt"), "utf8")).toBe("changed\n");
            await ops.deleteFile("note[1].txt", true);
            expect(await fs.promises.readFile(path.join(linked, "note1.txt"), "utf8")).toBe("changed\n");
            expect(await fs.promises.readFile(path.join(root, "note[1].txt"), "utf8")).toBe("base\n");

            const baseBlob = (await checkout.run(["rev-parse", "HEAD:note1.txt"])).trim();
            const changedBlob = (await checkout.run(["rev-parse", ":note1.txt"])).trim();
            await checkout.runWithInput(["update-index", "--index-info"], `0 ${"0".repeat(baseBlob.length)}\tnote1.txt\n` +
                `100644 ${baseBlob} 1\tnote1.txt\n100644 ${baseBlob} 2\tnote1.txt\n100644 ${changedBlob} 3\tnote1.txt\n`);
            const conflict = await checkout.run(["ls-files", "--unmerged"]);
            expect(conflict).toContain("note1.txt");
            await fs.promises.writeFile(path.join(linked, "note[1].txt"), "another edit\n");
            await expect(ops.shelveSave(["note[1].txt"])).rejects.toThrow("Resolve merge conflicts");
            expect(await checkout.run(["ls-files", "--unmerged"])).toBe(conflict);
            expect(await ops.listShelved()).toHaveLength(1);
            expect(await fs.promises.readFile(path.join(linked, "note[1].txt"), "utf8")).toBe("another edit\n");
        } finally {
            await fs.promises.rm(root, { recursive: true, force: true });
        }
    });

    for (const format of ["files", "reftable"]) it(`updates the selected shared stash by identity with ${format} refs`, async ({ skip }) => {
        const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "intelligit-stash-"));
        try {
            const git = new GitExecutor(root);
            if (format === "reftable") {
                try {
                    await git.run(["init", "-q", "--ref-format=reftable"]);
                } catch (error) {
                    if (!/unknown option [`']?ref-format/.test(String(error))) throw error;
                    skip();
                    return;
                }
            } else {
                await git.run(["init", "-q"]);
            }
            await git.run(["config", "user.name", "Test"]);
            await git.run(["config", "user.email", "test@example.org"]);
            await git.run(["config", "commit.gpgSign", "false"]);
            await git.run(["config", "core.hooksPath", path.join(root, ".git", "no-hooks")]);
            const file = path.join(root, "file");
            await fs.promises.writeFile(file, "base");
            await git.run(["add", "file"]);
            await git.run(["commit", "-qm", "base"]);
            const ops = new GitOps(git);
            const linked = path.join(root, "linked");
            await git.run(["worktree", "add", "-b", "linked", linked]);
            const checkout = new GitExecutor(linked, true);
            const linkedOps = new GitOps(checkout);
            const save = async (value: string) => {
                await fs.promises.writeFile(file, value);
                await ops.shelveSave(undefined, value);
                return (await ops.listShelved())[0].hash;
            };
            const first = await save("first");
            const second = await save("second");
            const third = await save("third");
            const linkedFile = path.join(linked, "file");
            await linkedOps.shelveApply(first);
            expect(await fs.promises.readFile(linkedFile, "utf8")).toBe("first");
            await checkout.run(["restore", "file"]);
            await linkedOps.shelvePop(first);
            expect(await fs.promises.readFile(linkedFile, "utf8")).toBe("first");
            expect(await fs.promises.readFile(file, "utf8")).toBe("base");
            await ops.shelveDelete(second);
            await expect(ops.shelveDelete(first)).rejects.toThrow("no longer available");
            expect((await ops.listShelved()).map(entry => entry.hash)).toEqual([third]);
            await fs.promises.writeFile(file, "conflicting edits");
            await expect(ops.shelvePop(third)).rejects.toThrow();
            expect((await ops.listShelved())[0].hash).toBe(third);
            await git.run(["restore", "file"]);
            const latest = await save("latest");
            await ops.shelveDelete(latest);
            expect((await ops.listShelved()).map(entry => entry.hash)).toEqual([third]);
            expect((await git.run(["rev-parse", "--verify", "refs/stash"])).trim()).toBe(third);

            const abort = new Error("cancel fixture ref transaction");
            await expect(git.deleteRefIf("refs/stash", third, async () => {
                await expect(linkedOps.shelveDelete(third)).rejects.toThrow("Another Git operation");
                throw abort;
            })).rejects.toThrow(abort);
            expect((await ops.listShelved()).map(entry => entry.hash)).toEqual([third]);
            await git.run(["pack-refs", "--all"]);
            await linkedOps.shelveDelete(third);
            expect(await ops.listShelved()).toEqual([]);
            await expect(git.run(["rev-parse", "--verify", "refs/stash"])).rejects.toThrow();
            expect((await checkout.run(["branch", "--show-current"])).trim()).toBe("linked");
            expect((await checkout.run(["rev-parse", "HEAD"])).trim()).toBe((await git.run(["rev-parse", "HEAD"])).trim());
        } finally {
            await fs.promises.rm(root, { recursive: true, force: true });
        }
    });

    describe("listShelved", () => {
        it("parses stash list output", async () => {
            const output = [
                "aaa111\tstash@{0}\tOn main: WIP\t2024-01-15T10:30:00Z",
                "bbb222\tstash@{1}\tOn main: Feature work\t2024-01-14T09:00:00Z",
            ].join("\n");

            const executor = createMockExecutor({ stash: output });
            const ops = new GitOps(executor);
            const stashes = await ops.listShelved();

            expect(stashes).toHaveLength(2);
            expect(stashes[0].index).toBe(0);
            expect(stashes[0].message).toBe("On main: WIP");
            expect(stashes[0].hash).toBe("aaa111");
            expect(stashes[1].index).toBe(1);
            expect(stashes[1].message).toBe("On main: Feature work");
        });

        it("distinguishes an unreadable stash list from an empty one", async () => {
            const executor = {
                run: vi.fn(async () => {
                    throw new Error("no stashes");
                }),
            } as unknown as GitExecutor;
            const ops = new GitOps(executor);
            await expect(ops.listShelved()).rejects.toThrow("no stashes");
        });
    });

    describe("getUnpushedCommitHashes", () => {
        it("returns hash list when rev-list succeeds", async () => {
            const executor = createMockExecutor({
                "rev-list --branches --not --remotes": "a1b2c3d4\nfeed1234\n",
            });
            const ops = new GitOps(executor);
            await expect(ops.getUnpushedCommitHashes()).resolves.toEqual(["a1b2c3d4", "feed1234"]);
        });

        it("returns empty array when rev-list fails", async () => {
            const executor = {
                run: vi.fn(async () => {
                    throw new Error("rev-list failed");
                }),
            } as unknown as GitExecutor;
            const ops = new GitOps(executor);
            await expect(ops.getUnpushedCommitHashes()).resolves.toEqual([]);
        });
    });

    describe("shelved files helpers", () => {
        it("parses shelved file status and numstat", async () => {
            const executor = {
                run: vi.fn(async (args: string[]) => {
                    if (
                        args.join(" ") ===
                        "stash show --include-untracked --name-status stash@{1}"
                    ) {
                        return "M\tsrc/a.ts\nR100\tsrc/old.ts\tsrc/new.ts\nA\tsrc/new-file.ts\n";
                    }
                    if (
                        args.join(" ") ===
                        "stash show --include-untracked --numstat stash@{1}"
                    ) {
                        return "3\t1\tsrc/a.ts\n2\t0\tsrc/new.ts\n4\t0\tsrc/new-file.ts\n";
                    }
                    return "";
                }),
            } as unknown as GitExecutor;
            const ops = new GitOps(executor);
            const files = await ops.getShelvedFiles(1);

            expect(files).toEqual([
                {
                    repoId: ".",
                    repoRoot: "",
                    path: "src/a.ts",
                    status: "M",
                    staged: false,
                    additions: 3,
                    deletions: 1,
                },
                {
                    repoId: ".",
                    repoRoot: "",
                    path: "src/new-file.ts",
                    status: "A",
                    staged: false,
                    additions: 4,
                    deletions: 0,
                },
                {
                    repoId: ".",
                    repoRoot: "",
                    path: "src/new.ts",
                    status: "R",
                    staged: false,
                    additions: 2,
                    deletions: 0,
                },
            ]);
            expect((executor.run as ReturnType<typeof vi.fn>).mock.calls).toContainEqual([
                ["stash", "show", "--include-untracked", "--name-status", "stash@{1}"],
            ]);
            expect((executor.run as ReturnType<typeof vi.fn>).mock.calls).toContainEqual([
                ["stash", "show", "--include-untracked", "--numstat", "stash@{1}"],
            ]);
        });

        it("returns partial/empty results when stash show commands fail", async () => {
            const executor = {
                run: vi.fn(async () => {
                    throw new Error("stash show failed");
                }),
            } as unknown as GitExecutor;
            const ops = new GitOps(executor);
            await expect(ops.getShelvedFiles(0)).resolves.toEqual([]);
        });

        it("returns shelved patch with expected git args", async () => {
            const executor = createMockExecutor({
                "diff stash@{0}^ stash@{0} -- src/a.ts": "diff --git a/src/a.ts b/src/a.ts",
            });
            const ops = new GitOps(executor);

            await expect(ops.getShelvedFilePatch(0, "src/a.ts")).resolves.toContain("diff --git");
            expect((executor.run as ReturnType<typeof vi.fn>).mock.calls).toContainEqual([
                ["diff", "stash@{0}^", "stash@{0}", "--", "src/a.ts"],
            ]);
        });

        it("decodes git quoted paths in shelved files", async () => {
            const quotedPath = '"docs/\\346\\226\\260\\346\\226\\207\\344\\273\\266.txt"';
            const executor = {
                run: vi.fn(async (args: string[]) => {
                    if (
                        args.join(" ") ===
                        "stash show --include-untracked --name-status stash@{0}"
                    ) {
                        return `A\t${quotedPath}\n`;
                    }
                    if (
                        args.join(" ") ===
                        "stash show --include-untracked --numstat stash@{0}"
                    ) {
                        return `2\t0\t${quotedPath}\n`;
                    }
                    return "";
                }),
            } as unknown as GitExecutor;
            const ops = new GitOps(executor);

            await expect(ops.getShelvedFiles(0)).resolves.toEqual([
                {
                    repoId: ".",
                    repoRoot: "",
                    path: "docs/新文件.txt",
                    status: "A",
                    staged: false,
                    additions: 2,
                    deletions: 0,
                },
            ]);
        });

        it("returns file history with expected git args", async () => {
            const executor = createMockExecutor({
                "log --max-count=25": "a1b2c3  author  date  msg",
            });
            const ops = new GitOps(executor);

            await expect(ops.getFileHistory("src/a.ts", 25)).resolves.toContain("a1b2c3");
            expect((executor.run as ReturnType<typeof vi.fn>).mock.calls).toContainEqual([
                [
                    "log",
                    "--max-count=25",
                    "--pretty=format:%h  %<(12,trunc)%an  %<(20)%ai  %s",
                    "--follow",
                    "--",
                    "src/a.ts",
                ],
            ]);
        });

        it("honors force flag when deleting files", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);

            await ops.deleteFile("src/a.ts");
            await ops.deleteFile("src/b.ts", true);

            const calls = (executor.run as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
            expect(calls).toContainEqual(["--literal-pathspecs", "rm", "--", "src/a.ts"]);
            expect(calls).toContainEqual(["--literal-pathspecs", "rm", "-f", "--", "src/b.ts"]);
        });

        it("rejects invalid stash indexes", async () => {
            const executor = createMockExecutor({});
            const ops = new GitOps(executor);

            await expect(ops.getShelvedFiles(-1)).rejects.toThrow("Invalid stash index");
            await expect(ops.getShelvedFilePatch(-1, "x")).rejects.toThrow("Invalid stash index");
        });
    });

    describe("getLog --fixed-strings (SEC-M2)", () => {
        it("includes --fixed-strings when filterText is provided", async () => {
            const run = vi.fn(async () => "");
            const executor = { run } as unknown as GitExecutor;
            const ops = new GitOps(executor);

            await ops.getLog(10, undefined, "search(term");

            const args = run.mock.calls[0][0] as string[];
            expect(args).toContain("--fixed-strings");
            expect(args.some((a: string) => a.startsWith("--grep="))).toBe(true);
        });

        it("does not include --fixed-strings when no filterText", async () => {
            const run = vi.fn(async () => "");
            const executor = { run } as unknown as GitExecutor;
            const ops = new GitOps(executor);

            await ops.getLog(10);

            const args = run.mock.calls[0][0] as string[];
            expect(args).not.toContain("--fixed-strings");
        });

        it("passes filterText as literal string (no regex interpretation)", async () => {
            const run = vi.fn(async () => "");
            const executor = { run } as unknown as GitExecutor;
            const ops = new GitOps(executor);

            // Regex metacharacters that would cause ReDoS without --fixed-strings
            await ops.getLog(10, undefined, "(a+)+$");

            const args = run.mock.calls[0][0] as string[];
            expect(args).toContain("--fixed-strings");
            expect(args).toContain("--grep=(a+)+$");
        });
    });
});
