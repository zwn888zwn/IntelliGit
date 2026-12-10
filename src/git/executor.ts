import { execFile, spawn } from "child_process";
import simpleGit, { SimpleGit } from "simple-git";

export class GitExecutor {
    private readonly git: SimpleGit;

    constructor(private readonly repoRoot: string, private readonly checkoutRootOnly = false) {
        this.git = simpleGit(repoRoot, { maxConcurrentProcesses: 6 });
    }

    private scopeToCheckout(args: string[]): string[] {
        if (!this.checkoutRootOnly) return args;
        // Git normally searches parent directories after a linked checkout loses
        // its .git file. An explicit target makes a stale checkout fail instead.
        const checkout = ["--git-dir=.git", "--work-tree=."];
        return args[0] === "-C"
            ? [...args.slice(0, 2), ...checkout, ...args.slice(2)]
            : [...checkout, ...args];
    }

    async run(args: string[]): Promise<string> {
        // Background reads must not contend with merge/stage for the index lock.
        if (args[0] === "status") {
            args = ["--no-optional-locks", ...args];
        } else if (args[0] === "diff") {
            args = ["-c", "diff.autoRefreshIndex=false", ...args];
        }
        return this.git.raw(["-c", "core.quotepath=false", ...this.scopeToCheckout(args)]);
    }

    async runWithStderr(args: string[], indexFile?: string, env?: NodeJS.ProcessEnv): Promise<string> {
        const gitArgs = ["-c", "core.quotepath=false", ...this.scopeToCheckout(args)];
        return new Promise((resolve, reject) => {
            const child = spawn("git", gitArgs, {
                cwd: this.repoRoot,
                ...(indexFile || env ? { env: { ...process.env, ...env, ...(indexFile && { GIT_INDEX_FILE: indexFile }) } } : {}),
            });
            let stdout = "";
            let stderr = "";

            child.stdout?.setEncoding("utf8");
            child.stderr?.setEncoding("utf8");
            child.stdout?.on("data", (chunk: string | Buffer) => {
                stdout += chunk.toString();
            });
            child.stderr?.on("data", (chunk: string | Buffer) => {
                stderr += chunk.toString();
            });
            child.on("error", reject);
            child.on("close", (code) => {
                const output = `${stdout}${stderr}`;
                if (code === 0) {
                    resolve(output);
                    return;
                }
                reject(new Error(output.trim() || `Git command failed with exit code ${code}`));
            });
        });
    }

    /** Run the precondition after Git locks the ref and before it commits the deletion. */
    async deleteRefIf(ref: string, expected: string, verify: () => Promise<void>): Promise<void> {
        const child = spawn("git", this.scopeToCheckout(["update-ref", "--no-deref", "--stdin"]), { cwd: this.repoRoot });
        let output = "";
        let errors = "";
        child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
        child.stderr.setEncoding("utf8").on("data", chunk => { errors += chunk; });
        child.stdin.on("error", () => {});
        const finished = new Promise<void>((resolve, reject) => {
            child.once("error", reject);
            child.once("close", code => {
                if (code === 0) resolve();
                else reject(new Error(errors.trim() || `Git reference transaction failed (${code})`));
            });
        });
        const prepared = new Promise<void>((resolve, reject) => {
            const onData = () => {
                if (/^prepare: ok\r?$/m.test(output)) {
                    child.stdout.off("data", onData);
                    resolve();
                }
            };
            child.stdout.on("data", onData);
            void finished.then(() => reject(new Error("Git closed before preparing the reference transaction.")), reject);
        });
        const timer = setTimeout(() => child.kill(), 5000);
        try {
            child.stdin.write(`start\ndelete ${ref} ${expected}\nprepare\n`);
            await prepared;
            try {
                await verify();
            } catch (error) {
                child.stdin.end("abort\n");
                await finished.catch(() => {});
                throw error;
            }
            child.stdin.end("commit\n");
            await finished;
        } catch (error) {
            if (!child.stdin.writableEnded) child.stdin.end();
            await finished.catch(() => {});
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }

    /** Build a commit from an existing tree without reading or modifying the index. */
    writeCommit(tree: string, parent: string | undefined, message: string,
        author: { name: string; email: string; date: string }, sign: boolean): Promise<string> {
        const args = ["-c", "i18n.commitEncoding=UTF-8", "commit-tree", tree];
        if (parent) args.push("-p", parent);
        if (sign) args.push("-S");
        args.push("-F", "-");
        return new Promise((resolve, reject) => {
            const child = execFile("git", this.scopeToCheckout(args), {
                cwd: this.repoRoot, encoding: "utf8",
                env: { ...process.env, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_AUTHOR_DATE: author.date },
            }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
            child.stdin?.on("error", reject);
            child.stdin?.end(message.endsWith("\n") ? message : message + "\n");
        });
    }

    /** Read against an editor snapshot without saving it or changing the index. */
    runWithInput(args: string[], input: string, signal?: AbortSignal): Promise<string> {
        return new Promise((resolve, reject) => {
            const child = execFile("git", ["-c", "core.quotepath=false", ...this.scopeToCheckout(args)], {
                cwd: this.repoRoot, encoding: "utf8", timeout: 5000,
                maxBuffer: 32 * 1024 * 1024, signal,
            }, (error, stdout) => error ? reject(error) : resolve(stdout));
            // Git can reject an untracked path before consuming stdin.
            child.stdin?.on("error", () => {});
            child.stdin?.end(input);
        });
    }
}
