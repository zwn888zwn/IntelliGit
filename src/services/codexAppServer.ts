import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const exec = promisify(execFile);
let checkedBinary = "";
let supportsGroupRoots = false;

// npm's Windows launcher is a .cmd shim. Launch its native executable directly.
export function windowsCodexExecutables(dir: string, arch: string): string[] {
    const join = path.win32.join;
    const candidates = [join(dir, "codex.exe")];
    if (arch !== "arm64" && arch !== "x64") return candidates;
    const target = (arch === "arm64" ? "aarch64" : "x86_64") + "-pc-windows-msvc";
    const packages = join(dir, "node_modules", "@openai");
    const cli = join(packages, "codex");
    const platformPackage = "codex-win32-" + arch;
    for (const root of [join(cli, "node_modules", "@openai", platformPackage), join(packages, platformPackage), cli]) {
        for (const layout of ["bin", "codex"]) candidates.push(join(root, "vendor", target, layout, "codex.exe"));
    }
    return candidates;
}

export async function resolveCodexCli(configured?: string): Promise<string> {
    const candidates: string[] = [];
    if (configured) {
        if (!path.isAbsolute(configured)) throw new Error("Choose an absolute Codex CLI executable path.");
        candidates.push(configured);
    } else {
        if (process.platform === "darwin") {
            for (const dir of ["/Applications", path.join(homedir(), "Applications")]) {
                for (const app of ["ChatGPT.app", "Codex.app"]) {
                    const resources = path.join(dir, app, "Contents", "Resources");
                    candidates.push(path.join(resources, "codex-cli/CodexCLI.app/Contents/MacOS/codex"), path.join(resources, "codex"));
                }
            }
        }
        for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(p => path.isAbsolute(p))) {
            if (process.platform === "win32") candidates.push(...windowsCodexExecutables(dir, process.arch));
            else candidates.push(path.join(dir, "codex"));
        }
    }
    for (const file of candidates) {
        if (process.platform === "win32" && path.extname(file).toLowerCase() !== ".exe") continue;
        try {
            await access(file, constants.X_OK);
            if ((await stat(file)).isFile()) return file;
        } catch { /* Try the next installation. */ }
    }
    throw new Error("Codex CLI was not found. Set IntelliGit › Codex: Executable Path to the installed CLI.");
}

// Older servers silently ignore unknown fields. Check the installed binary before starting any chat.
export async function checkCodexCapabilities(file: string, group = false): Promise<void> {
    const key = file + ":" + (await stat(file)).mtimeMs;
    const unsupportedGroup = "This Codex CLI does not support multiple worktree roots. Update Codex to open the whole group.";
    if (checkedBinary === key) {
        if (group && !supportsGroupRoots) throw new Error(unsupportedGroup);
        return;
    }
    const dir = await mkdtemp(path.join(tmpdir(), "intelligit-codex-"));
    try {
        await exec(file, ["app-server", "generate-json-schema", "--experimental", "--out", dir], { cwd: dir, timeout: 15000, windowsHide: true });
        let groupRoots = false;
        for (const [schema, fields] of [
            ["ProjectListParams", ["cursor"]],
            ["ThreadSectionMoveParams", ["threadId", "sectionId"]],
            ["ThreadStartParams", ["projectId", "cwd"]],
            ["ThreadListParams", ["cwd", "archived", "useStateDbOnly"]],
        ] as const) {
            const spec = JSON.parse(await readFile(path.join(dir, "v2", schema + ".json"), "utf8"));
            if (schema === "ThreadStartParams") groupRoots = !!spec.properties?.runtimeWorkspaceRoots;
            if (!fields.every(field => spec.properties?.[field])) throw new Error(schema);
        }
        checkedBinary = key;
        supportsGroupRoots = groupRoots;
    } catch {
        throw new Error("This Codex CLI does not expose the project-aware chat protocol. Update Codex or select its bundled CLI in IntelliGit settings.");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
    if (group && !supportsGroupRoots) throw new Error(unsupportedGroup);
}

export interface CodexProject { id: string; name: string; roots: { path: string }[] }
export interface CodexThread { id: string; projectId: string | null; cwd: string; createdAt?: number; updatedAt: number; section?: { id: string } | null; name?: string; preview?: string; path?: string }

export const isThreadId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

// A short-lived, sequential stdio client. No model turns are sent by IntelliGit.
export class CodexAppServer {
    private readonly child;
    private readonly lines;
    private sequence = 0;
    private failure?: Error;

    constructor(file: string) {
        this.child = spawn(file, ["app-server", "--listen", "stdio://"], {
            cwd: homedir(), windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
        });
        this.lines = createInterface({ input: this.child.stdout })[Symbol.asyncIterator]();
        this.child.on("error", error => { this.failure = error; });
        this.child.stdin.on("error", error => { this.failure = error; });
    }

    async initialize(): Promise<void> {
        await this.request("initialize", { clientInfo: { name: "intelligit", version: "1" }, capabilities: { experimentalApi: true } });
        this.child.stdin.write('{"jsonrpc":"2.0","method":"initialized"}\n');
    }

    async request<T>(method: string, params: object): Promise<T> {
        const id = ++this.sequence;
        const timer = setTimeout(() => {
            this.failure = new Error("Codex timed out on " + method);
            this.close();
        }, 20000);
        try {
            if (this.failure) throw this.failure;
            this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
            for (;;) {
                const { value, done } = await this.lines.next();
                if (done) throw this.failure ?? new Error("Codex exited during " + method);
                const msg = JSON.parse(value);
                if (msg.method || msg.id !== id) continue;
                if (msg.error) throw new Error(method + ": " + msg.error.message);
                return msg.result as T;
            }
        } finally {
            clearTimeout(timer);
        }
    }

    async list<T>(method: "project/list" | "thread/list", params: object = {}): Promise<T[]> {
        const entries: T[] = [];
        const cursors = new Set<string>();
        let cursor: string | null = null;
        do {
            const page: { data: T[]; nextCursor: string | null } = await this.request(method, { ...params, limit: 100, cursor });
            if (!Array.isArray(page.data)) throw new Error("Unexpected Codex response to " + method);
            entries.push(...page.data);
            cursor = page.nextCursor;
            if (cursor && cursors.has(cursor)) throw new Error("Codex returned a repeated page for " + method);
            if (cursor) cursors.add(cursor);
        } while (cursor);
        return entries;
    }

    close(): void {
        this.child.stdin.end();
        this.child.kill();
    }
}
