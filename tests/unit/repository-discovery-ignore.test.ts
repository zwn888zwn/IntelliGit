import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { expect, it, vi } from "vitest";
import { RepositoryContextService } from "../../src/services/RepositoryContextService";

vi.mock("fs/promises", async (load) => {
    const real = await load<typeof fs>();
    return { ...real, readdir: vi.fn(real.readdir) };
});
vi.mock("vscode", () => ({
    EventEmitter: class { fire() {} },
    window: {},
    Uri: { file: (fsPath: string) => ({ fsPath, scheme: "file" }) },
}));

it("opens explicit roots first and prunes ignored directories before reading them", async () => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-pruning-"));
    const base = path.join(temp, "workspace");
    const init = async (name: string) => {
        const root = path.join(base, name);
        await fs.mkdir(root, { recursive: true });
        execFileSync("git", ["init", "-q", "--template=", root]);
        return root;
    };
    const { readdir } = await import("fs/promises");
    try {
        vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(temp, "gitconfig"));
        const excludes = path.join(temp, "global ignores");
        await fs.writeFile(excludes, ".lab/\n");
        execFileSync("git", ["config", "--global", "core.excludesFile", excludes]);
        const project = await init("project");
        const explicit = await init("project/output/explicit");
        const keep = await init("project/modules/keep lines");
        const nested = await init("project/modules/keep lines/child");
        await init("project/modules/ignored");
        await init("project/.lab/hidden");
        await init("project/output/hidden");
        await init("project/local-only/hidden");
        await init("project/modules/keep lines/cache/hidden");
        await init("container-ignored/hidden");
        await fs.writeFile(path.join(base, ".gitignore"), "container-ignored/\n");
        await fs.writeFile(path.join(project, ".gitignore"), "output/\n");
        await fs.writeFile(path.join(project, "modules/.gitignore"), "*\n!keep lines/\n");
        await fs.writeFile(path.join(keep, ".gitignore"), "cache/\n");
        await fs.mkdir(path.join(project, ".git/info"), {recursive: true});
        await fs.writeFile(path.join(project, ".git/info/exclude"), "local-only/\n");
        const service = new RepositoryContextService(() => [base, explicit]);
        expect(await service.initialize()).toBe(true);
        expect(service.listRepositories().map(entry => entry.root)).toEqual([explicit]);
        expect(readdir).not.toHaveBeenCalled();
        await service.refreshRepositories();
        expect(service.listRepositories().map(entry => entry.root).sort()).toEqual(
            [project, explicit, keep, nested].sort(),
        );
        const visited = vi.mocked(readdir).mock.calls.map(([dir]) => dir);
        for (const ignored of ["container-ignored", "project/.lab", "project/output",
            "project/modules/ignored", "project/local-only", "project/modules/keep lines/cache"]) {
            expect(visited).not.toContain(path.join(base, ignored));
        }
    } finally {
        vi.unstubAllEnvs();
        await fs.rm(temp, {recursive: true, force: true});
    }
});
