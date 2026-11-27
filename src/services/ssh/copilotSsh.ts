import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import type { SshHost } from "./hosts";
import type { HostCredentials } from "./hostCredentials";
import type { PasswordSession } from "./passwordSession";
import { SystemDiagnosticSession } from "./systemDiagnosticSession";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";

type AgentConnection = {
    host: SshHost;
    client: PasswordSession | SystemDiagnosticSession;
    terminal: vscode.Terminal;
    write: (text: string) => void;
    busy: boolean;
    timer: ReturnType<typeof setTimeout>;
};
const idleMs = 10 * 60 * 1000;
const result = (value: unknown) =>
    new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(value))]);

export function registerCopilotSsh(
    context: vscode.ExtensionContext,
    savedHosts: () => SshHost[],
    configPath: () => string,
    sync: () => Promise<void>,
    credentials: HostCredentials,
    view: {
        create(host: SshHost, pty: vscode.Pseudoterminal): vscode.Terminal;
        ended(terminal: vscode.Terminal): void;
    },
) {
    if (!vscode.lm?.registerTool) return;
    const connections = new Map<string, AgentConnection>();
    let disposed = false;
    const check = (token: vscode.CancellationToken) => {
        if (disposed || token.isCancellationRequested) throw new vscode.CancellationError();
        if (!vscode.workspace.isTrusted) throw new Error("请先信任工作区。");
    };
    const find = (alias: string) => {
        const found = savedHosts().find((h) => h.name === alias);
        if (!found) throw new Error("未找到该主机别名，请先查看 IntelliGit 主机列表。");
        return found;
    };
    const close = (id: string) => {
        const entry = connections.get(id);
        if (!entry) return;
        connections.delete(id);
        clearTimeout(entry.timer);
        entry.client.dispose();
        entry.write("\r\n[已断开]\r\n");
        view.ended(entry.terminal);
    };
    context.subscriptions.push({
        dispose: () => {
            disposed = true;
            for (const id of connections.keys()) close(id);
        },
    });
    context.subscriptions.push(
        vscode.lm.registerTool("intelligit_ssh_hosts", {
            invoke(_options, token) {
                check(token);
                return result(
                    savedHosts().map((h) => ({
                        host: h.name,
                        group: h.group,
                        auth: h.auth ?? "system",
                    })),
                );
            },
        }),
        vscode.lm.registerTool<{ host: string }>("intelligit_ssh_connect", {
            prepareInvocation({ input }) {
                const host = find(input.host);
                return {
                    invocationMessage: "连接 SSH · " + host.name,
                    confirmationMessages: {
                        title: "允许 Copilot 连接 " + host.name + "？",
                        message: `在独立终端连接 ${host.target} 并运行只读诊断。`,
                    },
                };
            },
            async invoke({ input }, token) {
                check(token);
                await sync();
                const host = find(input.host);
                check(token);
                const sessionId = randomUUID();
                const ended = () => close(sessionId);
                const client =
                    host.auth === "password"
                        ? new (await import("./passwordSession")).PasswordSession()
                        : new SystemDiagnosticSession(configPath(), host.name, ended);
                const output = new vscode.EventEmitter<string>();
                let opened = false,
                    backlog = "";
                const write = (text: string) => {
                    if (opened) output.fire(text);
                    else backlog = (backlog + text).slice(-65536);
                };
                const pty: vscode.Pseudoterminal = {
                    onDidWrite: output.event,
                    open() {
                        opened = true;
                        output.fire(backlog);
                        backlog = "";
                    },
                    close() {
                        ended();
                        output.dispose();
                    },
                };
                let terminal: vscode.Terminal;
                try {
                    check(token);
                    terminal = view.create(host, pty);
                } catch (error) {
                    client.dispose();
                    output.dispose();
                    throw error;
                }
                connections.set(sessionId, {
                    host,
                    client,
                    terminal,
                    write,
                    busy: false,
                    timer: setTimeout(ended, idleMs),
                });
                const cancel = token.onCancellationRequested(ended);
                try {
                    check(token);
                    if (client instanceof SystemDiagnosticSession) {
                        await client.diagnose(
                            "pwd",
                            undefined,
                            new AbortController().signal,
                            () => {},
                        );
                    } else {
                        const password = await credentials.read(host);
                        check(token);
                        if (
                            !connections.has(sessionId) ||
                            JSON.stringify(find(input.host)) !== JSON.stringify(host)
                        )
                            throw new Error("主机或会话已变更，请重新连接。");
                        await client.connect(host, password, context.globalState, ended);
                        await credentials.rememberLogin(host, password);
                    }
                    check(token);
                    if (!connections.has(sessionId)) throw new Error("SSH 会话已断开。");
                    write("[已连接] " + host.name + "\r\n");
                    return result({
                        host: host.name,
                        transport: "intelligit",
                        sessionId,
                        next: "Run diagnostics with sshRun using this sessionId so the user sees live output. Finish with sshDisconnect.",
                    });
                } catch (error) {
                    write(
                        stripVTControlCharacters(String(error)).replace(/\p{Cc}/gu, " ") + "\r\n",
                    );
                    ended();
                    throw error;
                } finally {
                    cancel.dispose();
                }
            },
        }),
        vscode.lm.registerTool<{ sessionId: string; command: string; cwd?: string }>(
            "intelligit_ssh_run",
            {
                prepareInvocation({ input }) {
                    const host = connections.get(input.sessionId)?.host.name;
                    return { invocationMessage: `${host ?? "SSH"} · ${input.command}` };
                },
                async invoke({ input }, token) {
                    check(token);
                    const entry = connections.get(input.sessionId);
                    if (!entry) throw new Error("诊断会话已关闭或过期，请重新连接。");
                    const current = savedHosts().find((h) => h.name === entry.host.name);
                    if (
                        current?.target !== entry.host.target ||
                        current?.auth !== entry.host.auth
                    ) {
                        close(input.sessionId);
                        throw new Error("主机配置已变更，请重新连接。");
                    }
                    if (entry.busy) throw new Error("此会话正在执行命令。");
                    entry.busy = true;
                    entry.timer.refresh();
                    const abort = new AbortController();
                    const cancel = token.onCancellationRequested(() => abort.abort());
                    const decoder = new StringDecoder("utf8");
                    const print = (text: string) =>
                        entry.write(
                            stripVTControlCharacters(text)
                                .replace(/[^\P{Cc}\n\t]/gu, "")
                                .replace(/\n/g, "\r\n"),
                        );
                    try {
                        check(token);
                        print("$ " + input.command + "\n");
                        const run = await entry.client.diagnose(
                            input.command,
                            input.cwd,
                            abort.signal,
                            (bytes) => print(decoder.write(bytes)),
                        );
                        print(decoder.end());
                        entry.write(
                            run.truncated
                                ? "\r\n[输出已截断]\r\n"
                                : `\r\n[退出码 ${run.exitCode ?? "未知"}]\r\n`,
                        );
                        return result({ host: entry.host.name, ...run });
                    } catch (error) {
                        print(String(error) + "\n");
                        throw error;
                    } finally {
                        entry.busy = false;
                        cancel.dispose();
                    }
                },
            },
        ),
        vscode.lm.registerTool<{ sessionId: string }>("intelligit_ssh_disconnect", {
            invoke({ input }, token) {
                check(token);
                close(input.sessionId);
                return result({ closed: true });
            },
        }),
    );
}
