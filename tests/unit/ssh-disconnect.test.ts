import { beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Server, utils } from "ssh2";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type * as VS from "vscode";
import type { SshHost } from "../../src/services/ssh/hosts";
import { diagnosticCommand } from "../../src/services/ssh/diagnosticCommand";
import { registerCopilotSsh } from "../../src/services/ssh/copilotSsh";
import { HostCredentials } from "../../src/services/ssh/hostCredentials";
import { registerSsh } from "../../src/views/SshView";

const state = vi.hoisted(() => ({
    saved: [] as SshHost[],
    config: "",
    commands: new Map(),
    tools: new Map(),
    views: new Map(),
    terminals: [] as VS.Terminal[],
    closed: undefined as undefined | ((t: VS.Terminal) => void),
    inputs: vi.fn(),
    trust: vi.fn(async (..._args: unknown[]) => "已核对，信任"),
}));
vi.mock("vscode", () => {
    class Emitter {
        private bus = new EventEmitter();
        event = (f: () => void) => {
            this.bus.on("event", f);
            return { dispose: () => this.bus.off("event", f) };
        };
        fire = (v?: unknown) => {
            this.bus.emit("event", v);
        };
        dispose = () => this.bus.removeAllListeners();
    }
    return {
        lm: {
            registerTool: (name: string, tool: unknown) => {
                state.tools.set(name, tool);
                return { dispose: () => state.tools.delete(name) };
            },
        },
        LanguageModelTextPart: class {
            constructor(public value: string) {}
        },
        LanguageModelToolResult: class {
            constructor(public content: unknown[]) {}
        },
        EventEmitter: Emitter,
        TerminalLocation: { Panel: 1 },
        TreeItem: class {},
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        ThemeIcon: class {},
        ThemeColor: class {},
        env: {},
        commands: {
            registerCommand: (id: string, fn: unknown) => {
                state.commands.set(id, fn);
                return {};
            },
            executeCommand: vi.fn(),
        },
        workspace: {
            isTrusted: true,
            onDidChangeConfiguration: vi.fn(),
            getConfiguration: (section: string) => ({
                inspect: () => ({
                    globalValue: section === "intelligit.ssh" ? state.saved : state.config,
                }),
            }),
        },
        window: {
            createTreeView: (id: string, opts: unknown) => {
                state.views.set(id, opts);
                return { visible: false };
            },
            onDidChangeActiveTerminal: vi.fn(),
            onDidCloseTerminal: (f: typeof state.closed) => {
                state.closed = f;
                return {};
            },
            showInputBox: state.inputs,
            showErrorMessage: vi.fn(),
            showWarningMessage: state.trust,
            CancellationError: class extends Error {},
            createTerminal: (opts: VS.ExtensionTerminalOptions) => {
                const terminal = {
                    name: opts.name,
                    creationOptions: opts,
                    show: vi.fn(),
                    dispose: () => {
                        opts.pty?.close();
                        state.terminals = state.terminals.filter((t) => t !== terminal);
                        state.closed?.(terminal);
                    },
                } as VS.Terminal;
                state.terminals.push(terminal);
                opts.pty?.open({ columns: 80, rows: 24 });
                return terminal;
            },
        },
    };
});
beforeEach(() => {
    state.saved = [];
    state.commands.clear();
    state.tools.clear();
    state.views.clear();
    state.terminals = [];
    state.inputs.mockReset();
    state.trust.mockClear();
});
it("keeps split siblings alive, clears the last host and disconnects only the chosen host", async () => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "ssh-close-"));
    state.config = path.join(temp, "config");
    const a = { name: "a", target: "127.0.0.1", group: "" },
        b = { ...a, name: "b" };
    state.saved = [a, b];
    registerSsh({ subscriptions: [] } as unknown as VS.ExtensionContext);
    try {
        const run = (id: string, h: SshHost) => state.commands.get("intelligit.ssh." + id)(h);
        const tree = state.views.get("intelligit.sshHosts").treeDataProvider;
        await run("connect", a);
        await run("split", a);
        await run("connect", b);
        state.terminals[0].dispose();
        expect(tree.getTreeItem(a).contextValue).toBe("intelligitSshHostConnected");
        await run("disconnect", a);
        expect(state.terminals.map((t) => t.name)).toEqual(["b"]);
        expect(tree.getTreeItem(a).contextValue).toBe("intelligitSshHost");
        state.terminals[0].dispose();
        expect(await state.views.get("intelligit.sshFiles").treeDataProvider.getChildren()).toEqual(
            [],
        );
    } finally {
        await fs.rm(temp, { recursive: true, force: true });
    }
});

it("connects and focuses other hosts while one authentication is pending", async () => {
    const { PasswordSession } = await import("../../src/services/ssh/passwordSession");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const auth = vi.spyOn(PasswordSession.prototype, "connect").mockReturnValue(gate);
    const shell = vi.spyOn(PasswordSession.prototype, "terminal").mockReturnValue({
        onDidWrite: vi.fn(),
        open: vi.fn(),
        close: vi.fn(),
    });
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ssh-parallel-"));
    state.config = path.join(dir, "config");
    const slow: SshHost = { name: "slow", target: "one.example", group: "", auth: "password" };
    const fast: SshHost = { name: "fast", target: "two.example", group: "" };
    state.saved = [slow, fast];
    state.inputs.mockResolvedValue("test-only");
    registerSsh({ subscriptions: [] } as unknown as VS.ExtensionContext);
    const connect = state.commands.get("intelligit.ssh.connect");
    const first = connect(slow);
    let repeated: Promise<void> | undefined;
    try {
        await vi.waitFor(() => expect(auth).toHaveBeenCalledTimes(1));
        repeated = connect(slow);
        await connect(fast);
        await connect(fast);
        expect(state.terminals.map((t) => t.name)).toEqual(["fast"]);
        expect(state.terminals[0].show).toHaveBeenCalledTimes(2);
        release();
        await Promise.all([first, repeated]);
        expect(state.terminals.map((t) => t.name)).toEqual(["fast", "slow"]);
        expect(state.terminals[1].show).not.toHaveBeenCalled();
        expect(auth).toHaveBeenCalledTimes(1);
    } finally {
        release();
        await Promise.allSettled([first, repeated]);
        for (const t of [...state.terminals]) t.dispose();
        auth.mockRestore();
        shell.mockRestore();
        await fs.rm(dir, { recursive: true, force: true });
    }
});

it("confirms the clicked selection once and never deletes a cancelled or mixed selection", async () => {
    const transport = await import("../../src/services/ssh/transport");
    const remove = vi.spyOn(transport, "deleteFiles").mockResolvedValue(undefined);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ssh-selection-"));
    state.config = path.join(dir, "config");
    const host = { name: "test", target: "test.example", group: "" };
    state.saved = [host];
    registerSsh({ subscriptions: [] } as unknown as VS.ExtensionContext);
    try {
        await state.commands.get("intelligit.ssh.connect")(host);
        expect(state.views.get("intelligit.sshFiles").canSelectMany).toBe(true);
        const files = Array.from({ length: 10 }, (_, i) => ({
            host,
            path: `/logs/${i}`,
            directory: false,
        }));
        const run = state.commands.get("intelligit.ssh.deleteFiles");
        await run(files[2], files); // Default mock response is not the delete button.
        expect(remove).not.toHaveBeenCalled();
        state.trust.mockResolvedValueOnce("删除");
        await run(files[2], files);
        expect(state.trust).toHaveBeenLastCalledWith(
            "从 test 删除 10 个文件？",
            expect.objectContaining({ modal: true, detail: expect.stringContaining("/logs/9") }),
            "删除",
        );
        expect(remove).toHaveBeenLastCalledWith(
            expect.any(Array),
            files.map((f) => f.path),
            expect.any(AbortSignal),
        );
        await run(files[2], [...files, { ...files[0], directory: true }]);
        expect(remove).toHaveBeenCalledTimes(1);
        state.trust.mockResolvedValueOnce("删除");
        await run(files[0], [files[1]]);
        expect(remove).toHaveBeenLastCalledWith(
            expect.any(Array),
            [files[0].path],
            expect.any(AbortSignal),
        );
    } finally {
        remove.mockRestore();
        await fs.rm(dir, { recursive: true, force: true });
    }
});

const sftpBinary = ["/usr/libexec/sftp-server", "/usr/lib/openssh/sftp-server"].find(existsSync);
it.skipIf(!sftpBinary)(
    "opens a password shell and transfers bytes on one authenticated SSH connection",
    async () => {
        const { PasswordSession } = await import("../../src/services/ssh/passwordSession");
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ssh-pw-wire-")),
            session = new PasswordSession();
        let logins = 0;
        const server = new Server(
            { hostKeys: [utils.generateKeyPairSync("ed25519").private] },
            (client) => {
                client
                    .on("authentication", (ctx) => {
                        if (
                            ctx.method === "password" &&
                            ctx.username === "fixture" &&
                            ctx.password === "fixture-only"
                        ) {
                            logins++;
                            ctx.accept();
                        } else ctx.reject(["password"]);
                    })
                    .on("ready", () =>
                        client.on("session", (accept) => {
                            const s = accept();
                            s.on("exec", (ok, no, info) => {
                                if (
                                    info.command !==
                                    diagnosticCommand("tail -n 2 service.log | grep ERROR", dir)
                                )
                                    return no();
                                const ch = ok(),
                                    child = spawn("/bin/sh", ["-c", info.command], { cwd: dir });
                                child.stdout.pipe(ch, { end: false });
                                child.stderr.pipe(ch.stderr, { end: false });
                                child.on("close", (code) => {
                                    ch.exit(code ?? 1);
                                    ch.end();
                                });
                            });
                            s.on("pty", (ok) => ok?.()).on("shell", (ok) => {
                                const stream = ok();
                                stream.write("test-shell");
                                stream.on("data", (data: Buffer) => stream.write(data));
                            });
                            s.on("subsystem", (ok, no, info) => {
                                if (info.name !== "sftp") return no();
                                const ch = ok(),
                                    child = spawn(sftpBinary!, [], {
                                        cwd: dir,
                                        stdio: ["pipe", "pipe", "ignore"],
                                    });
                                ch.pipe(child.stdin);
                                child.stdout.pipe(ch);
                                ch.on("close", () => child.kill());
                                child.stdin.on("error", () => {});
                            });
                        }),
                    )
                    .on("error", () => {});
            },
        );
        try {
            await new Promise<void>((resolve, reject) => {
                server.on("error", reject);
                server.listen(0, "127.0.0.1", resolve);
            });
            const a = server.address() as { port: number };
            await session.connect(
                { name: "test", target: "fixture@127.0.0.1:" + a.port, group: "" },
                "fixture-only",
                { get: () => undefined, update: async () => {} } as unknown as VS.Memento,
            );
            expect(state.trust).toHaveBeenCalledWith(
                expect.stringContaining("SHA256:"),
                "已核对，信任",
            );
            const pty = session.terminal(),
                greeting = new Promise<void>((ok) =>
                    pty.onDidWrite((s) => {
                        if (s.includes("test-shell")) ok();
                    }),
                );
            pty.open({ columns: 80, rows: 24 });
            await greeting;
            const signal = new AbortController().signal,
                local = path.join(dir, "source"),
                remote = path.join(dir, "remote"),
                dest = path.join(dir, "out");
            await fs.writeFile(local, Buffer.from([0, 255, 31]));
            await session.upload(local, remote, false, signal);
            expect((await session.list(dir, signal)).entries.map((x) => x.name)).toContain(
                "remote",
            );
            await session.download(remote, dest, signal);
            expect(await fs.readFile(dest)).toEqual(await fs.readFile(local));
            await fs.writeFile(local, "updated script");
            for (const mode of [0o755, 0o640]) {
                await fs.chmod(remote, mode);
                await session.upload(local, remote, true, signal);
                expect((await fs.stat(remote)).mode & 0o777).toBe(mode);
                expect(await fs.readFile(remote, "utf8")).toBe("updated script");
            }
            const link = path.join(dir, "script-link");
            await fs.symlink(remote, link);
            await expect(session.upload(local, link, true, signal)).rejects.toThrow();
            expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
            await session.deleteFiles([remote, link, dest], signal);
            expect(await fs.readdir(dir)).toEqual(["source"]);
            expect(logins).toBe(1);
            // Run the four registered Copilot tools against the same server while the manual shell remains open.
            const passwordHost: SshHost = {
                name: "fixture",
                target: "fixture@127.0.0.1:" + a.port,
                group: "Test",
                auth: "password",
                localPasswordId: "10000000-0000-4000-8000-000000000001",
            };
            const context = {
                subscriptions: [] as VS.Disposable[],
                globalState: { get: () => undefined, update: async () => {} },
            };
            const creds = new HostCredentials({
                get: async () => "fixture-only",
            } as unknown as VS.SecretStorage);
            registerCopilotSsh(
                context as unknown as VS.ExtensionContext,
                () => [passwordHost, { name: "keys", target: "example.invalid", group: "" }],
                () => path.join(dir, "my config"),
                async () => {},
                creds,
            );
            const token = {
                isCancellationRequested: false,
                onCancellationRequested: () => ({ dispose: () => {} }),
            };
            const tool = async (name: string, input: unknown) => {
                const result = await state.tools
                    .get("intelligit_ssh_" + name)
                    .invoke({ input }, token);
                return JSON.parse(result.content[0].value);
            };
            try {
                expect(await tool("hosts", {})).toEqual([
                    { host: "fixture", group: "Test", auth: "password" },
                    { host: "keys", group: "", auth: "system" },
                ]);
                expect((await tool("connect", { host: "keys" })).args).toEqual([
                    "-F",
                    path.join(dir, "my config"),
                    "-tt",
                    "--",
                    "keys",
                ]);
                const { sessionId } = await tool("connect", { host: "fixture" });
                await fs.writeFile(
                    path.join(dir, "service.log"),
                    "ERROR older\nOK\nERROR sample\n",
                );
                const run = await tool("run", {
                    sessionId,
                    command: "tail -n 2 service.log | grep ERROR",
                    cwd: dir,
                });
                expect(run).toEqual({
                    host: "fixture",
                    exitCode: 0,
                    output: "ERROR sample\n",
                    truncated: false,
                });
                expect(state.inputs).not.toHaveBeenCalled();
                expect(await tool("disconnect", { sessionId })).toEqual({ closed: true });
                await expect(tool("run", { sessionId, command: "pwd" })).rejects.toThrow(
                    "重新连接",
                );
                expect(
                    (await session.list(dir, signal)).entries.some((e) => e.name === "service.log"),
                ).toBe(true);
                expect(logins).toBe(2);
            } finally {
                for (const sub of context.subscriptions) sub.dispose();
            }
            pty.close();
        } finally {
            session.dispose();
            server.close();
            await fs.rm(dir, { recursive: true, force: true });
        }
    },
);
