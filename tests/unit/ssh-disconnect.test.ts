import { beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Server, utils } from "ssh2";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type * as VS from "vscode";
import { window } from "vscode";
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
        expect(state.terminals.map((t) => t.name)).toEqual(["我的 1 · b"]);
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
        expect(state.terminals.map((t) => t.name)).toEqual(["我的 1 · fast"]);
        expect(state.terminals[0].show).toHaveBeenCalledTimes(2);
        release();
        await Promise.all([first, repeated]);
        expect(state.terminals.map((t) => t.name)).toEqual(["我的 1 · fast", "我的 1 · slow"]);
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
        const identity = utils.generateKeyPairSync("ed25519");
        const publicKey = utils.parseKey(identity.public);
        if (publicKey instanceof Error || Array.isArray(publicKey)) throw Error("fixture key");
        const hostKey = utils.generateKeyPairSync("ed25519");
        const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
            client
                .on("authentication", (ctx) => {
                    if (
                        ctx.method === "password" &&
                        ctx.username === "fixture" &&
                        ctx.password === "fixture-only"
                    ) {
                        logins++;
                        ctx.accept();
                    } else if (
                        ctx.method === "publickey" &&
                        ctx.username === "fixture" &&
                        ctx.key.data.equals(publicKey.getPublicSSH()) &&
                        (!ctx.signature || publicKey.verify(ctx.blob!, ctx.signature) === true)
                    ) {
                        if (ctx.signature) logins++;
                        ctx.accept();
                    } else ctx.reject(["password", "publickey"]);
                })
                .on("ready", () =>
                    client.on("session", (accept) => {
                        const s = accept();
                        s.on("exec", (ok, no, info) => {
                            if (
                                info.command !== "sh -s" &&
                                info.command !==
                                    diagnosticCommand("tail -n 2 service.log | grep ERROR", dir)
                            )
                                return no();
                            const ch = ok(),
                                child = spawn("/bin/sh", ["-c", info.command], { cwd: dir });
                            if (info.command === "sh -s") {
                                ch.pipe(child.stdin);
                                ch.on("close", () => child.kill());
                                child.stdin.on("error", () => {});
                            }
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
        });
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
                {
                    create: (host, pty) => window.createTerminal({ name: host.name, pty }),
                    ended: vi.fn(),
                },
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
                // Validate the system client on a pinned loopback server, with an isolated key and config.
                await fs.writeFile(path.join(dir, "key"), identity.private, { mode: 0o600 });
                await fs.writeFile(
                    path.join(dir, "known"),
                    `[127.0.0.1]:${a.port} ${hostKey.public}\n`,
                );
                await fs.writeFile(
                    path.join(dir, "my config"),
                    [
                        "Host keys",
                        "HostName 127.0.0.1",
                        "User fixture",
                        "Port " + a.port,
                        "IdentityFile " + path.join(dir, "key"),
                        "IdentitiesOnly yes",
                        "UserKnownHostsFile " + path.join(dir, "known"),
                        "StrictHostKeyChecking yes",
                    ].join("\n") + "\n",
                );
                const keySession = await tool("connect", { host: "keys" });
                expect(
                    (await tool("run", { sessionId: keySession.sessionId, command: "pwd" }))
                        .exitCode,
                ).toBe(0);
                expect(
                    (
                        await tool("run", {
                            sessionId: keySession.sessionId,
                            command: "tail -n 1 service.log",
                            cwd: dir,
                        })
                    ).output,
                ).toBe("ERROR sample\n");
                await expect(
                    tool("run", { sessionId: keySession.sessionId, command: "touch unexpected" }),
                ).rejects.toThrow("支持");
                await tool("disconnect", { sessionId: keySession.sessionId });
                expect(logins).toBe(3);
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

it("shows three personal and two separately controlled Copilot terminals on one host", async () => {
    const { PasswordSession } = await import("../../src/services/ssh/passwordSession");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ssh-owners-"));
    const host: SshHost = {
        name: "demo",
        target: "fixture@localhost",
        group: "",
        auth: "password",
    };
    state.config = path.join(dir, "config");
    state.saved = [host];
    state.inputs.mockResolvedValue("fixture-only");
    const clients: PasswordSession[] = [];
    const auth = vi.spyOn(PasswordSession.prototype, "connect").mockImplementation(async function (
        this: PasswordSession,
    ) {
        clients.push(this);
    });
    const shell = vi
        .spyOn(PasswordSession.prototype, "terminal")
        .mockReturnValue({ onDidWrite: vi.fn(), open() {}, close() {} });
    const killed: PasswordSession[] = [];
    const dispose = vi.spyOn(PasswordSession.prototype, "dispose").mockImplementation(function (
        this: PasswordSession,
    ) {
        killed.push(this);
    });
    const subs: VS.Disposable[] = [];
    registerSsh({ subscriptions: subs } as VS.ExtensionContext);
    const token = {
        isCancellationRequested: false,
        onCancellationRequested: () => ({ dispose() {} }),
    };
    const tool = async (name: string, input: unknown) =>
        JSON.parse(
            (await state.tools.get("intelligit_ssh_" + name).invoke({ input }, token)).content[0]
                .value,
        );
    const tree = state.views.get("intelligit.sshHosts").treeDataProvider;
    try {
        for (let i = 0; i < 3; i++) await state.commands.get("intelligit.ssh.newSession")(host);
        const first = await tool("connect", { host: host.name });
        const second = await tool("connect", { host: host.name });
        expect(first.sessionId).not.toBe(second.sessionId);
        const nodes = tree.getChildren(host);
        expect(nodes.map((n: { label: string }) => n.label)).toEqual([
            "我的 1",
            "我的 2",
            "我的 3",
            "Copilot 1",
            "Copilot 2",
        ]);
        expect(state.terminals).toHaveLength(5);
        expect(nodes[3].terminal.show).not.toHaveBeenCalled();
        await state.commands.get("intelligit.ssh.showSession")(nodes[3]);
        expect(nodes[3].terminal.show).toHaveBeenCalledOnce();
        let transcript = "";
        nodes[3].terminal.creationOptions.pty.onDidWrite((chunk: string) => {
            transcript += chunk;
        });
        let finish!: () => void;
        const gate = new Promise<void>((ok) => {
            finish = ok;
        });
        const diagnose = vi
            .spyOn(clients[3], "diagnose")
            .mockImplementation(async (_input, _cwd, _signal, write) => {
                write?.(Buffer.from("first line\n"));
                await gate;
                return { output: "first line\n", exitCode: 0, truncated: false };
            });
        try {
            const running = tool("run", { sessionId: first.sessionId, command: "pwd" });
            await vi.waitFor(() => expect(transcript).toContain("$ pwd\r\nfirst line\r\n"));
            expect(transcript).not.toContain("退出码");
            finish();
            await running;
            expect(transcript).toContain("退出码 0");
        } finally {
            finish();
            diagnose.mockRestore();
        }
        await tool("disconnect", { sessionId: first.sessionId });
        expect(killed).toEqual([clients[3]]);
        expect(tree.getChildren(host)).toHaveLength(4);
        await state.commands.get("intelligit.ssh.closeSession")(nodes[1]);
        expect(tree.getChildren(host)).toHaveLength(3);
        nodes[4].terminal.dispose();
        await expect(tool("run", { sessionId: second.sessionId, command: "pwd" })).rejects.toThrow(
            "重新连接",
        );
        expect(killed).toEqual([clients[3], clients[1], clients[4]]);
    } finally {
        for (const t of [...state.terminals]) t.dispose();
        for (const sub of subs) sub?.dispose?.();
        auth.mockRestore();
        dispose.mockRestore();
        shell.mockRestore();
        await fs.rm(dir, { recursive: true, force: true });
    }
});
