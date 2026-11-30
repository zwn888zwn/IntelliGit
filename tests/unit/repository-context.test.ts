import * as fs from "fs/promises";
import { describe, expect, it, vi } from "vitest";
import { isPathInsideRepository, RepositoryContextService } from "../../src/services/RepositoryContextService";

vi.mock("fs/promises", () => ({ readdir: vi.fn() }));
vi.mock("../../src/git/discoveryIgnore", () => ({
    DiscoveryIgnore: class {
        async workspaceScope(root: string) { return { root }; }
        async filter(_scope: unknown, dirs: string[]) { return dirs; }
        async dispose() {}
    },
}));
vi.mock("../../src/git/executor", () => ({ GitExecutor: class {} }));
vi.mock("../../src/git/operations", () => ({
    GitOps: class {
        async isRepository() { return true; }
    },
}));

vi.mock("vscode", () => ({
    EventEmitter: class {
        event = vi.fn();
        fire = vi.fn();
    },
    window: {},
    Uri: { file: (value: string) => ({ fsPath: value, path: value }) },
}));

describe("RepositoryContextService path matching", () => {
    it("matches the repository root itself", () => {
        expect(isPathInsideRepository("/workspace/repo", "/workspace/repo")).toBe(true);
    });

    it("matches files inside a repository", () => {
        expect(isPathInsideRepository("/workspace/repo/src/index.ts", "/workspace/repo")).toBe(true);
    });

    it("does not match sibling repositories", () => {
        expect(isPathInsideRepository("/workspace/repo-a/src/index.ts", "/workspace/repo")).toBe(false);
    });

    it("discovers sibling workspace roots and follows folder changes on refresh", async () => {
        const server = "/bundle/scanmath";
        const client = "/bundle/scanmathclient";
        const rpc = "/bundle/scanmathRpcClient";
        let folders = [server, client, rpc];
        vi.mocked(fs.readdir).mockImplementation(async dir => {
            const entries = [{ name: ".git", isDirectory: () => true }];
            if (String(dir) === client) entries.push({ name: "nested", isDirectory: () => true });
            return entries as never;
        });

        const service = new RepositoryContextService(() => folders);
        await service.refreshRepositories();
        expect(new Set(service.listRepositories().map(repo => repo.root))).toEqual(
            new Set([server, client, client + "/nested", rpc]),
        );
        expect(new Set(service.listRepositories().map(repo => repo.info.repoId)).size).toBe(4);
        service.switchRepository(client);
        vi.mocked(fs.readdir).mockClear();
        folders = [client, client + "/nested"];
        await service.refreshRepositories();
        expect(service.listRepositories().map(repo => repo.root)).toEqual(folders);
        expect(service.getCurrentRepository()?.root).toBe(client);
        expect(vi.mocked(fs.readdir).mock.calls.map(([dir]) => dir)).toHaveLength(2);
    });

    it("maps Go files in an overlapping GOPATH src folder to the project repository", async () => {
        const project = "/workspace/Socratic";
        const src = project + "/src";
        const folders = new Map([
            [project, [".git", "src"]],
            [src, ["mathPublic"]],
            [src + "/mathPublic", []],
        ]);
        vi.mocked(fs.readdir).mockClear().mockImplementation(async dir =>
            (folders.get(String(dir)) ?? []).map(name => ({ name, isDirectory: () => true })) as never,
        );
        const service = new RepositoryContextService(() => [project, src]);
        await service.refreshRepositories();
        expect(service.listRepositories().map(repo => repo.root)).toEqual([project]);
        expect(service.getRepositoryForUri({ scheme: "file", fsPath: src + "/mathPublic/const.go" } as never)?.root).toBe(project);
        expect(vi.mocked(fs.readdir).mock.calls.filter(([dir]) => dir === src)).toHaveLength(1);
    });

    it("bounds concurrent discovery while preserving nested repositories and worktrees", async () => {
        const directory = (name: string) => ({ name, isDirectory: () => true });
        const file = (name: string) => ({ name, isDirectory: () => false });
        const repoNames = Array.from({ length: 40 }, (_, index) => `repo-${index}`);
        const tree = new Map([
            ["/workspace", [
                ...repoNames.map(directory),
                directory("node_modules"),
                directory(".hg"),
                directory(".svn"),
                directory("unreadable"),
                file("symlink"),
            ]],
            ...repoNames.map((name, index) => [
                `/workspace/${name}`,
                index === 0
                    ? [directory(".git"), directory("nested")]
                    : [file(".git")],
            ] as const),
            ["/workspace/repo-0/nested", [directory(".git")]],
        ]);
        let activeReads = 0;
        let maxActiveReads = 0;
        vi.mocked(fs.readdir).mockImplementation(async (dir) => {
            activeReads += 1;
            maxActiveReads = Math.max(maxActiveReads, activeReads);
            await new Promise<void>((resolve) => setImmediate(resolve));
            activeReads -= 1;
            const entries = tree.get(String(dir));
            if (!entries) throw new Error("Cannot read directory");
            return entries as never;
        });

        const service = new RepositoryContextService(() => ["/workspace"]);
        await service.refreshRepositories();

        expect(service.listRepositories().map((entry) => entry.root)).toEqual(
            [...repoNames.map((name) => `/workspace/${name}`), "/workspace/repo-0/nested"]
                .sort((left, right) => left.localeCompare(right)),
        );
        expect(maxActiveReads).toBeGreaterThan(1);
        expect(maxActiveReads).toBeLessThanOrEqual(32);
        const visited = vi.mocked(fs.readdir).mock.calls.map(([dir]) => String(dir));
        expect(visited).toContain("/workspace/unreadable");
        expect(visited).not.toContain("/workspace/node_modules");
        expect(visited).not.toContain("/workspace/.hg");
        expect(visited).not.toContain("/workspace/.svn");
        expect(visited).not.toContain("/workspace/repo-0/.git");
        expect(visited).not.toContain("/workspace/symlink");
    });
});
