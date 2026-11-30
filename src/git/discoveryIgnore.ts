import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type IgnoreScope = { root: string; gitDir?: string };

// Git requires a repository even to evaluate ignore rules in a plain container
// folder. Share one temporary empty index-less repository for those folders.
export class DiscoveryIgnore {
    private emptyRepository?: Promise<string>;

    async workspaceScope(root: string): Promise<IgnoreScope> {
        try {
            await exec("git", ["rev-parse", "--show-toplevel"], { cwd: root });
            return { root };
        } catch {
            this.emptyRepository ??= this.createEmptyRepository();
            return { root, gitDir: await this.emptyRepository };
        }
    }

    private async createEmptyRepository(): Promise<string> {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-discovery-"));
        try {
            await exec("git", ["init", "--bare", "--quiet", "--template=", dir]);
            return dir;
        } catch (error) {
            await fs.rm(dir, { recursive: true, force: true });
            throw error;
        }
    }

    async dispose() {
        const dir = await this.emptyRepository?.catch(() => undefined);
        if (dir) await fs.rm(dir, { recursive: true, force: true });
    }

    async filter(scope: IgnoreScope, directories: string[]): Promise<string[]> {
        const args = scope.gitDir ? ["--git-dir", scope.gitDir, "--work-tree", scope.root] : [];
        args.push("check-ignore", "--no-index", "-z", "--stdin");
        const paths = directories.map(dir => "./" + path.relative(scope.root, dir).split(path.sep).join("/"));
        const input = paths.join("\0") + "\0";
        const ignored = await new Promise<Set<string>>((resolve, reject) => {
            const child = execFile("git", args, {
                cwd: scope.root, encoding: "utf8", maxBuffer: Buffer.byteLength(input) + 65536,
            }, (error, stdout) => {
                // check-ignore exits 1 when none of the paths match.
                if (error && error.code !== 1) reject(error);
                else resolve(new Set(stdout.split("\0")));
            });
            child.stdin?.on("error", () => {}); // An early Git exit is reported by execFile.
            child.stdin?.end(input);
        });
        return directories.filter((_, i) => !ignored.has(paths[i]));
    }
}
