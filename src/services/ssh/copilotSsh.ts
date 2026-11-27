import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import type { SshHost } from "./hosts";
import type { HostCredentials } from "./hostCredentials";
import type { PasswordSession } from "./passwordSession";
import { configArgs } from "./transport";

type AgentConnection = {
    host: SshHost;
    client: PasswordSession;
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
                return host.auth === "password"
                    ? {
                          invocationMessage: "连接 SSH · " + host.name,
                          confirmationMessages: {
                              title: "允许 Copilot 连接 " + host.name + "？",
                              message: `使用 IntelliGit 凭据登录 ${host.target} 并运行只读诊断。`,
                          },
                      }
                    : { invocationMessage: "读取系统 SSH 连接参数 · " + host.name };
            },
            async invoke({ input }, token) {
                check(token);
                await sync();
                const host = find(input.host);
                check(token);
                if (host.auth !== "password") {
                    return result({
                        host: host.name,
                        transport: "systemOpenSSH",
                        executable: "ssh",
                        args: [...configArgs(configPath()), "-tt", "--", host.name],
                        next: "Start this SSH command using your native terminal tool in async mode. Use its terminal ID for input and output. Send exit when done.",
                    });
                }
                const { PasswordSession } = await import("./passwordSession");
                const client = new PasswordSession();
                const cancel = token.onCancellationRequested(() => client.dispose());
                try {
                    const password = await credentials.read(host);
                    check(token);
                    if (JSON.stringify(find(input.host)) !== JSON.stringify(host))
                        throw new Error("主机配置已变更，请重新连接。");
                    await client.connect(host, password, context.globalState);
                    check(token);
                    await credentials.rememberLogin(host, password);
                    check(token);
                    const sessionId = randomUUID();
                    connections.set(sessionId, {
                        host,
                        client,
                        timer: setTimeout(() => close(sessionId), idleMs),
                    });
                    return result({ host: host.name, transport: "intelligit", sessionId });
                } catch (error) {
                    client.dispose();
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
                    if (current?.target !== entry.host.target || current?.auth !== "password") {
                        close(input.sessionId);
                        throw new Error("主机配置已变更，请重新连接。");
                    }
                    entry.timer.refresh();
                    const abort = new AbortController();
                    const cancel = token.onCancellationRequested(() => abort.abort());
                    try {
                        const run = await entry.client.diagnose(
                            input.command,
                            input.cwd,
                            abort.signal,
                        );
                        return result({ host: entry.host.name, ...run });
                    } finally {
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
