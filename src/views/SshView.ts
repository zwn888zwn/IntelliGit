import * as vscode from "vscode";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { registerCopilotSsh } from "../services/ssh/copilotSsh";
import { syncConfig, validateHosts, type SshHost } from "../services/ssh/hosts";
import {
    configArgs,
    deleteFiles,
    download,
    listDirectory,
    openSsh,
    readRemoteMode,
    sftpArgs,
    upload,
} from "../services/ssh/transport";

import type { PasswordSession } from "../services/ssh/passwordSession";
import { HostCredentials, type HostFields } from "../services/ssh/hostCredentials";
import { buildWebviewShellHtml } from "./webviewHtml";

type Session = { host: SshHost; lifetime: AbortController; password?: PasswordSession };
type Group = { group: string };
type SessionNode = { host: SshHost; terminal: vscode.Terminal; label: string; id: number };
type HostNode = Group | SshHost | SessionNode;
type FileNode = { host: SshHost; path: string; directory: boolean };
const changed = () => new vscode.EventEmitter<void>();
const config = () => vscode.workspace.getConfiguration("intelligit.ssh");
const hosts = () => validateHosts(config().inspect("hosts")?.globalValue ?? []);
function configPath() {
    const custom = vscode.workspace
        .getConfiguration("remote.SSH")
        .inspect<string>("configFile")?.globalValue;
    if (!custom) return path.join(os.homedir(), ".ssh", "config");
    const file = custom.replace(/^~(?=[/\\])/, os.homedir());
    if (!path.isAbsolute(file)) throw new Error("Remote - SSH 配置文件需要使用绝对路径。");
    return file;
}
function matches(a: SshHost | undefined, b: SshHost | undefined) {
    return a?.name === b?.name && a?.target === b?.target && a?.auth === b?.auth;
}
function detail(error: unknown) {
    const e = error as NodeJS.ErrnoException & { stderr?: Buffer };
    return e.code === "ENOENT"
        ? "找不到系统 OpenSSH 客户端，请安装 OpenSSH Client。"
        : e.stderr?.toString().trim() || e.message || String(error);
}

export function registerSsh(context: vscode.ExtensionContext) {
    if (vscode.env.remoteName) return;
    const hostChanges = changed(),
        fileChanges = changed();
    const sessions = new Map<vscode.Terminal, Session>();
    const connecting = new Map<string, Promise<vscode.Terminal>>();
    let latestSelection = 0;
    const credentials = new HostCredentials(context.secrets);
    const editors = new Map<string, vscode.WebviewPanel>();
    const terminalFor = (host: SshHost) =>
        [...sessions.keys()].reverse().find((t) => matches(sessions.get(t)?.host, host));
    const directories = new Map<string, string>();
    let active: SshHost | undefined;
    let root = ".";
    let generation = new AbortController();
    let queue: Promise<unknown> = Promise.resolve();
    const serialize = <T>(action: () => Promise<T>) => {
        const next = queue.then(action, action);
        queue = next.catch(() => undefined);
        return next;
    };
    let hadHostSetting = config().inspect("hosts")?.globalValue !== undefined;
    const sync = () =>
        serialize(async () => {
            const original = config().inspect<SshHost[]>("hosts")?.globalValue;
            if (original !== undefined || hadHostSetting) {
                const file = configPath();
                const resolved = await syncConfig(file, hosts());
                const renamed = resolved.filter((h, i) => h.name !== original?.[i]?.name);
                if (
                    renamed.length &&
                    JSON.stringify(config().inspect("hosts")?.globalValue) ===
                        JSON.stringify(original)
                ) {
                    try {
                        await config().update("hosts", resolved, vscode.ConfigurationTarget.Global);
                    } catch (error) {
                        await syncConfig(file, hosts());
                        throw error;
                    }
                    void vscode.window.showInformationMessage(
                        "重名 SSH 主机已保存为 " + renamed.map((h) => h.name).join("、"),
                    );
                }
            }
            hadHostSetting = original !== undefined;
        });
    const terminalNodes = new Map<vscode.Terminal, SessionNode>();
    const numbers = new Map<string, number>();
    let nodeId = 0;
    function nextLabel(host: SshHost, owner: "我的" | "Copilot") {
        const key = owner + ":" + host.name;
        const number = (numbers.get(key) ?? 0) + 1;
        numbers.set(key, number);
        return owner + " " + number;
    }
    function track(host: SshHost, terminal: vscode.Terminal, label: string) {
        terminalNodes.set(terminal, { host, terminal, label, id: ++nodeId });
        hostChanges.fire();
    }
    registerCopilotSsh(context, hosts, configPath, sync, credentials, {
        create(host, pty) {
            const label = nextLabel(host, "Copilot");
            const terminal = vscode.window.createTerminal({
                name: label + " · " + host.name,
                pty,
                isTransient: true,
                iconPath: new vscode.ThemeIcon("copilot"),
                location: vscode.TerminalLocation.Panel,
            });
            track(host, terminal, label);
            return terminal;
        },
        ended(terminal) {
            terminalNodes.delete(terminal);
            hostChanges.fire();
        },
    });
    const hostTree = vscode.window.createTreeView<HostNode>("intelligit.sshHosts", {
        treeDataProvider: {
            onDidChangeTreeData: hostChanges.event,
            getParent(node) {
                if ("terminal" in node) return node.host;
                return "target" in node && node.group ? { group: node.group } : undefined;
            },
            getChildren(node) {
                const saved = hosts().sort((a, b) => a.name.localeCompare(b.name));
                if (node && "terminal" in node) return [];
                if (node && "target" in node)
                    return [...terminalNodes.values()].filter((n) => matches(n.host, node));
                if (node) return saved.filter((host) => host.group === node.group);
                const groups = [...new Set(saved.map((h) => h.group).filter(Boolean))].sort();
                return [...groups.map((group) => ({ group })), ...saved.filter((h) => !h.group)];
            },
            getTreeItem(node) {
                if ("terminal" in node) {
                    const item = new vscode.TreeItem(node.label);
                    item.id = "session:" + node.id;
                    item.contextValue = "intelligitSshSession";
                    item.iconPath = new vscode.ThemeIcon(
                        node.label.startsWith("Copilot") ? "copilot" : "terminal",
                    );
                    item.command = {
                        command: "intelligit.ssh.showSession",
                        title: "显示终端",
                        arguments: [node],
                    };
                    return item;
                }
                if (!("target" in node)) {
                    const item = new vscode.TreeItem(
                        node.group,
                        vscode.TreeItemCollapsibleState.Expanded,
                    );
                    item.id = "group:" + node.group;
                    item.iconPath = new vscode.ThemeIcon("folder");
                    return item;
                }
                const count = [...terminalNodes.values()].filter((n) =>
                    matches(n.host, node),
                ).length;
                const item = new vscode.TreeItem(
                    node.name,
                    count
                        ? vscode.TreeItemCollapsibleState.Expanded
                        : vscode.TreeItemCollapsibleState.None,
                );
                item.id = "host:" + node.name;
                item.description = count ? node.target + " · " + count + " 个会话" : node.target;
                item.tooltip = node.name + " · " + node.target;
                item.contextValue = terminalFor(node)
                    ? "intelligitSshHostConnected"
                    : "intelligitSshHost";
                item.iconPath = new vscode.ThemeIcon(
                    "remote",
                    matches(node, active) ? new vscode.ThemeColor("terminal.ansiGreen") : undefined,
                );
                if (!count)
                    item.command = {
                        command: "intelligit.ssh.connect",
                        title: "连接",
                        arguments: [node],
                    };
                return item;
            },
        },
    });

    const fileTree = vscode.window.createTreeView<FileNode>("intelligit.sshFiles", {
        canSelectMany: true,
        dragAndDropController: {
            dragMimeTypes: [],
            dropMimeTypes: ["text/uri-list"],
            async handleDrop(node, data) {
                const text = await data.get("text/uri-list")?.asString();
                if (!text) return;
                const files = text
                    .split(/\r?\n/)
                    .filter((line) => line && !line.startsWith("#"))
                    .map((line) => vscode.Uri.parse(line));
                if (files.length === 0) return;
                try {
                    await transfer(node, true, files);
                } catch (error) {
                    if ((error as Error).name !== "AbortError")
                        void vscode.window.showErrorMessage(detail(error));
                }
            },
        },
        treeDataProvider: {
            onDidChangeTreeData: fileChanges.event,
            async getChildren(node) {
                const host = active,
                    signal = generation.signal;
                if (!host || (node && (!node.directory || !matches(node.host, host)))) return [];
                try {
                    const terminal = terminalFor(host);
                    const session = terminal && sessions.get(terminal);
                    if (!session) return [];
                    const directory = node?.path ?? root;
                    const listing = session.password
                        ? await session.password.list(directory, signal)
                        : await listDirectory(configPath(), host.name, directory, signal);
                    if (signal.aborted) return [];
                    if (!node) {
                        root = listing.directory;
                        directories.set(host.name, root);
                        fileTree.description = host.name + " · " + root;
                        fileTree.message = listing.entries.length ? undefined : "目录为空";
                    }
                    return listing.entries.map((entry) => ({
                        host,
                        path: path.posix.join(listing.directory, entry.name),
                        directory: entry.directory,
                    }));
                } catch (error) {
                    if (!signal.aborted) {
                        const message = detail(error);
                        if (node) void vscode.window.showErrorMessage(message);
                        else
                            fileTree.message =
                                host.auth === "password"
                                    ? message
                                    : message +
                                      "\n确认终端已完成主机指纹验证并可用密钥登录后，点击刷新。";
                    }
                    return [];
                }
            },
            getTreeItem(node) {
                const item = new vscode.TreeItem(
                    path.posix.basename(node.path),
                    node.directory
                        ? vscode.TreeItemCollapsibleState.Collapsed
                        : vscode.TreeItemCollapsibleState.None,
                );
                item.id = node.host.name + ":" + node.path;
                item.tooltip = node.path;
                item.contextValue = node.directory ? "intelligitSshDirectory" : "intelligitSshFile";
                item.resourceUri = vscode.Uri.from({ scheme: "intelligit-ssh", path: node.path });
                item.iconPath = node.directory ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File;
                return item;
            },
        },
    });
    function refreshFiles() {
        generation.abort();
        generation = new AbortController();
        fileTree.description = active ? active.name + " · " + root : undefined;
        fileTree.message = undefined;
        fileChanges.fire();
    }
    function select(host?: SshHost) {
        if (matches(host, active)) return;
        active = host;
        void vscode.commands.executeCommand("setContext", "intelligit.sshActive", !!host);
        root = (host && directories.get(host.name)) || ".";
        hostChanges.fire();
        refreshFiles();
    }
    function requireHost(node: SshHost | undefined) {
        const current = hosts().find((h) => matches(h, node));
        if (!current) throw new Error("请选择一个已保存的主机。");
        return current;
    }
    function createTerminal(session: Session, parent?: vscode.Terminal) {
        const host = requireHost(session.host);
        const label = nextLabel(host, "我的");
        const options = {
            name: label + " · " + host.name,
            iconPath: new vscode.ThemeIcon("remote"),
            location: parent ? { parentTerminal: parent } : vscode.TerminalLocation.Panel,
        };
        const terminal = session.password
            ? vscode.window.createTerminal({ ...options, pty: session.password.terminal() })
            : vscode.window.createTerminal({
                  ...options,
                  shellPath: openSsh("ssh"),
                  shellArgs: [...configArgs(configPath()), "--", host.name],
                  cwd: os.homedir(),
              });
        sessions.set(terminal, session);
        track(host, terminal, label);
        return terminal;
    }
    async function openSession(host: SshHost, parent?: vscode.Terminal) {
        // Only config reads/writes share the global queue. User prompts and network I/O do not.
        await sync();
        requireHost(host);
        const session: Session = { host, lifetime: new AbortController() };
        try {
            if (host.auth === "password") {
                const password = await credentials.read(host);
                requireHost(host);
                const { PasswordSession } = await import("../services/ssh/passwordSession");
                session.password = new PasswordSession();
                await session.password.connect(host, password, context.globalState);
                requireHost(host);
                await credentials.rememberLogin(host, password);
            }
            return createTerminal(session, parent);
        } catch (error) {
            session.password?.dispose();
            throw error;
        }
    }
    async function connect(node: SshHost, split = false) {
        const host = requireHost(node);
        const selection = ++latestSelection;
        let terminal = terminalFor(host);
        if (!terminal) {
            const key = JSON.stringify([host.name, host.target, host.auth]);
            let pending = connecting.get(key);
            if (!pending) {
                pending = openSession(
                    host,
                    split ? vscode.window.activeTerminal : undefined,
                ).finally(() => connecting.delete(key));
                connecting.set(key, pending);
                split = false; // The first terminal already opens in the requested location.
            }
            terminal = await pending;
        }
        const session = sessions.get(terminal);
        if (!session) return;
        if (split) terminal = createTerminal(session, terminal);
        if (selection === latestSelection) {
            select(host);
            terminal.show();
        }
    }
    function forgetTerminal(terminal: vscode.Terminal) {
        const session = sessions.get(terminal);
        if (terminalNodes.delete(terminal)) hostChanges.fire();
        if (!session) return;
        sessions.delete(terminal);
        if ([...sessions.values()].includes(session)) return;
        session.lifetime.abort();
        session.password?.dispose();
        if (matches(active, session.host)) {
            const foreground = vscode.window.activeTerminal;
            select(
                terminalFor(session.host)
                    ? session.host
                    : foreground && sessions.get(foreground)?.host,
            );
        } else hostChanges.fire();
    }
    function disconnect(host: SshHost) {
        for (const [terminal, session] of sessions) {
            if (matches(host, session.host)) {
                forgetTerminal(terminal);
                terminal.dispose();
            }
        }
    }
    function edit(previous?: SshHost) {
        const key = previous?.name ?? "";
        const open = editors.get(key);
        if (open) {
            open.reveal();
            return;
        }
        const dist = vscode.Uri.joinPath(context.extensionUri, "dist");
        const panel = vscode.window.createWebviewPanel(
            "intelligit.sshHostEditor",
            previous ? "编辑 SSH · " + previous.name : "添加 SSH 主机",
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [dist] },
        );
        editors.set(key, panel);
        panel.onDidDispose(() => editors.delete(key));
        let saving = false;
        panel.webview.onDidReceiveMessage(async (message) => {
            if (message.type === "cancel") {
                panel.dispose();
                return;
            }
            if (message.type === "ready") {
                await panel.webview.postMessage({
                    type: "init",
                    editing: !!previous,
                    saved: !!(previous?.encryptedPassword || previous?.localPasswordId),
                    groups: [
                        ...new Set(
                            hosts()
                                .map((h) => h.group)
                                .filter(Boolean),
                        ),
                    ],
                    fields: {
                        name: key,
                        target: previous?.target ?? "",
                        group: previous?.group ?? "",
                        auth: previous?.auth ?? "system",
                        storage: previous?.encryptedPassword
                            ? "sync"
                            : previous?.localPasswordId
                              ? "local"
                              : "ask",
                        password: "",
                    },
                });
                return;
            }
            if (message.type !== "save" || saving) return;
            saving = true;
            try {
                const next = await credentials.prepare(
                    message.fields as HostFields,
                    previous,
                    hosts(),
                );
                try {
                    await update(previous, next);
                } catch (error) {
                    await credentials.retire(next, previous);
                    throw error;
                }
                await credentials.retire(previous, next);
                panel.dispose();
            } catch (error) {
                await panel.webview.postMessage({
                    type: "error",
                    text:
                        error instanceof vscode.CancellationError ? "已取消保存。" : detail(error),
                });
            } finally {
                saving = false;
            }
        });
        panel.webview.html = buildWebviewShellHtml({
            extensionUri: context.extensionUri,
            webview: panel.webview,
            title: panel.title,
            scriptFile: "webview-ssh-host.js",
            styleFiles: ["webview-ssh-host.css"],
        });
    }
    async function update(previous?: SshHost, next?: SshHost) {
        await serialize(async () => {
            const current = hosts();
            if (
                previous &&
                !current.some(
                    (h) =>
                        matches(h, previous) &&
                        h.group === previous.group &&
                        h.encryptedPassword === previous.encryptedPassword &&
                        h.localPasswordId === previous.localPasswordId,
                )
            )
                throw new Error("主机已变更，请重新选择。");
            const saved = current.filter((h) => h.name !== previous?.name);
            if (next) saved.push(next);
            const file = configPath();
            const resolved = await syncConfig(file, saved);
            try {
                if (JSON.stringify(hosts()) !== JSON.stringify(current)) {
                    throw new Error("主机列表刚被更新，请重试。");
                }
                await config().update("hosts", resolved, vscode.ConfigurationTarget.Global);
                if (next && resolved.at(-1)?.name !== next.name) {
                    void vscode.window.showInformationMessage(
                        "重名 SSH 主机已保存为 " + resolved.at(-1)!.name,
                    );
                }
            } catch (error) {
                await syncConfig(file, hosts());
                throw error;
            }
        });
    }
    async function transfer(node: FileNode | undefined, isUpload: boolean, dropped?: vscode.Uri[]) {
        const host = requireHost(active);
        const terminal = terminalFor(host);
        const session = terminal && sessions.get(terminal);
        if (!session) return;
        if (node && !matches(node.host, host)) throw new Error("当前主机已切换。");
        const directory = node
            ? node.directory
                ? node.path
                : path.posix.dirname(node.path)
            : root;
        if (!isUpload && (!node || node.directory)) return;
        if (!directory.startsWith("/")) throw new Error("请先刷新远程目录。");
        const destination = isUpload
            ? undefined
            : await vscode.window.showSaveDialog({
                  saveLabel: "下载",
                  defaultUri: vscode.Uri.file(
                      path.join(
                          os.homedir(),
                          path.posix.basename(node!.path).replace(/[\\:]/g, "_"),
                      ),
                  ),
              });
        const files = isUpload
            ? (dropped ??
              (await vscode.window.showOpenDialog({
                  canSelectMany: true,
                  canSelectFiles: true,
                  canSelectFolders: false,
                  openLabel: "上传",
              })))
            : undefined;
        if (!(files?.length || destination)) return;
        const file = configPath();
        await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: host.name, cancellable: true },
            async (progress, token) => {
                const abort = new AbortController();
                const cancel = token.onCancellationRequested(() => abort.abort());
                const signal = AbortSignal.any([abort.signal, session.lifetime.signal]);
                try {
                    signal.throwIfAborted();
                    requireHost(host);
                    const args = sftpArgs(file, host.name);
                    if (destination && node) {
                        if (destination.scheme !== "file") throw new Error("请选择本机目录。");
                        progress.report({ message: "下载 " + node.path });
                        if (session.password)
                            await session.password.download(node.path, destination.fsPath, signal);
                        else await download(args, node.path, destination.fsPath, signal);
                    } else if (files) {
                        const listing = session.password
                            ? await session.password.list(directory, signal)
                            : await listDirectory(file, host.name, directory, signal);
                        for (const uri of files) {
                            signal.throwIfAborted();
                            if (uri.scheme !== "file") throw new Error("请选择本机文件。");
                            if (!(await fs.stat(uri.fsPath)).isFile())
                                throw new Error("请选择普通文件上传。");
                            const basename = path.basename(uri.fsPath);
                            const remote = path.posix.join(directory, basename);
                            const existing = listing.entries.find((e) => e.name === basename);
                            if (existing?.directory) throw new Error("目标是目录：" + remote);
                            if (
                                existing &&
                                (await vscode.window.showWarningMessage(
                                    `覆盖 ${host.name} 上的 ${remote}？`,
                                    { modal: true },
                                    "覆盖",
                                )) !== "覆盖"
                            )
                                continue;
                            progress.report({ message: "上传 " + basename });
                            requireHost(host);
                            signal.throwIfAborted();
                            if (session.password)
                                await session.password.upload(
                                    uri.fsPath,
                                    remote,
                                    !!existing,
                                    signal,
                                );
                            else {
                                const mode = existing
                                    ? await readRemoteMode(file, host.name, remote, signal)
                                    : undefined;
                                await upload(args, uri.fsPath, remote, mode, signal);
                            }
                        }
                    }
                } finally {
                    cancel.dispose();
                    if (matches(active, host) && isUpload) refreshFiles();
                }
            },
        );
    }
    async function deleteSelected(clicked?: FileNode, selection?: readonly FileNode[]) {
        if (!clicked) return;
        const host = requireHost(active);
        const terminal = terminalFor(host);
        const session = terminal && sessions.get(terminal);
        if (!session) return;
        const selected = selection ?? fileTree.selection;
        const nodes = selected.some((n) => matches(n.host, clicked.host) && n.path === clicked.path)
            ? selected
            : [clicked];
        if (
            nodes.some(
                (n) =>
                    !matches(n.host, host) ||
                    n.directory ||
                    !path.posix.isAbsolute(n.path) ||
                    n.path === "/" ||
                    path.posix.normalize(n.path) !== n.path,
            )
        ) {
            throw new Error("请选择同一主机下的文件。");
        }
        const paths = [...new Set(nodes.map((n) => n.path))];
        const configFile = configPath();
        const choice = await vscode.window.showWarningMessage(
            `从 ${host.name} 删除 ${paths.length} 个文件？`,
            {
                modal: true,
                detail: `${host.target}\n${paths.map((file) => JSON.stringify(file)).join("\n")}\n\n此操作无法撤销。`,
            },
            "删除",
        );
        if (choice !== "删除") return;
        requireHost(host);
        if (
            !matches(active, host) ||
            session.lifetime.signal.aborted ||
            configFile !== configPath()
        ) {
            throw new Error("连接已变更，请重新选择文件。");
        }
        try {
            if (session.password)
                await session.password.deleteFiles(paths, session.lifetime.signal);
            else await deleteFiles(sftpArgs(configFile, host.name), paths, session.lifetime.signal);
        } catch (error) {
            throw new Error("批量删除中断，请检查远程文件列表。 " + detail(error), {
                cause: error,
            });
        } finally {
            if (matches(active, host)) refreshFiles();
        }
    }
    function command<Args extends unknown[]>(id: string, run: (...args: Args) => unknown) {
        return vscode.commands.registerCommand("intelligit.ssh." + id, async (...args: Args) => {
            try {
                await run(...args);
            } catch (error) {
                if ((error as Error).name !== "AbortError")
                    void vscode.window.showErrorMessage(detail(error));
            }
        });
    }
    context.subscriptions.push(
        hostChanges,
        fileChanges,
        hostTree,
        fileTree,
        {
            dispose: () => {
                generation.abort();
                for (const session of new Set(sessions.values())) {
                    session.lifetime.abort();
                    session.password?.dispose();
                }
                for (const editor of editors.values()) editor.dispose();
            },
        },
        command("add", () => edit()),
        command("edit", (node: SshHost) => edit(requireHost(node))),
        command("remove", async (node: SshHost) => {
            const host = requireHost(node);
            if (
                (await vscode.window.showWarningMessage(
                    `从同步主机列表移除 ${host.name}？`,
                    { modal: true },
                    "移除",
                )) === "移除"
            ) {
                await update(host);
                await credentials.retire(host);
            }
        }),
        command("connect", (node: SshHost) => connect(node)),
        command("showSession", (node: SessionNode) => {
            if (terminalNodes.get(node.terminal) === node) node.terminal.show();
        }),
        command("closeSession", (node: SessionNode) => {
            if (terminalNodes.get(node.terminal) === node) node.terminal.dispose();
        }),
        command("newSession", async (node: SshHost) => {
            const selection = ++latestSelection;
            const terminal = await openSession(requireHost(node));
            if (selection === latestSelection) {
                select(node);
                terminal.show();
            }
        }),
        command("split", (node: SshHost) => connect(node, true)),
        command("disconnect", (host: SshHost) => disconnect(host)),
        command("refresh", refreshFiles),
        command("up", () => {
            if (root.startsWith("/")) {
                root = path.posix.dirname(root);
                refreshFiles();
            }
        }),
        command("goto", async () => {
            const host = requireHost(active);
            const input = await vscode.window.showInputBox({
                title: host.name + " · 转到目录",
                value: root,
                validateInput: (s) =>
                    s.startsWith("/") || s === "." ? undefined : "请输入绝对路径或 .",
            });
            if (input && matches(host, active)) {
                root = input;
                refreshFiles();
            }
        }),
        command("upload", (node?: FileNode) => transfer(node, true)),
        command("deleteFiles", deleteSelected),
        command("download", (node: FileNode) => transfer(node, false)),
        vscode.window.onDidChangeActiveTerminal((t) => {
            const host = t && sessions.get(t)?.host;
            if (host) {
                const current = hosts().find((h) => matches(host, h));
                select(current);
                if (current && hostTree.visible)
                    void hostTree
                        .reveal(current, { select: true, focus: false })
                        .then(undefined, () => {});
            }
        }),
        vscode.window.onDidCloseTerminal(forgetTerminal),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (
                !e.affectsConfiguration("intelligit.ssh.hosts") &&
                !e.affectsConfiguration("remote.SSH.configFile")
            )
                return;
            void sync()
                .then(() => {
                    if (active && !hosts().some((h) => matches(h, active))) select(undefined);
                    hostChanges.fire();
                })
                .catch((error) => vscode.window.showErrorMessage(detail(error)));
        }),
    );
    void sync().catch((error) => vscode.window.showErrorMessage(detail(error)));
}
