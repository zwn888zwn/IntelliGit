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
import { registerSsh } from "../../src/views/SshView";

const state = vi.hoisted(() => ({
    saved: [] as SshHost[],
    config: "",
    commands: new Map(),
    views: new Map(),
    terminals: [] as VS.Terminal[],
    closed: undefined as undefined | ((t: VS.Terminal) => void),
    inputs: vi.fn(),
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
            showWarningMessage: async () => "已核对，信任",
            CancellationError: class extends Error {},
            createTerminal: (opts: VS.ExtensionTerminalOptions) => {
                const terminal = {
                    name: opts.name,
                    creationOptions: opts,
                    show: () => {},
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
    state.views.clear();
    state.terminals = [];
    state.inputs.mockReset();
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
            expect(logins).toBe(1);
            pty.close();
        } finally {
            session.dispose();
            server.close();
            await fs.rm(dir, { recursive: true, force: true });
        }
    },
);
