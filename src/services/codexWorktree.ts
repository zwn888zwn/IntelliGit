import * as vscode from "vscode";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import * as path from "node:path";
import { GitExecutor } from "../git/executor";
import { captureCodexReview, chooseReviewChat, openCodexReview, reviewPromptQuery } from "./codexReview";
import { worktreeGroupsFor, worktreeMarker, type WorktreeGroup } from "./worktreeGroups";
import { parseWorktreeListPorcelain } from "./worktreeService";
import { checkCodexCapabilities, CodexAppServer, CodexProject, CodexThread, isThreadId, resolveCodexCli } from "./codexAppServer";
import type { CodexResumeTarget, WorktreeChatSummary } from "../webviews/react/commitGraphTypes";

function pathKey(file: string): string {
    const normalized = path.normalize(file);
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function draftDirectory(storage: string, cwd: string): string {
    return path.join(storage, "codex-drafts", createHash("sha256").update(pathKey(cwd)).digest("hex"));
}

async function linkedWorktreeIdentity(cwd: string) {
    const file = await lstat(path.join(cwd, ".git")).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
    });
    if (!file?.isFile()) return null;
    return { marker: await worktreeMarker(cwd), createdAtMs: file.birthtimeMs };
}

function identityDrafts(drafts: string, marker: string): string {
    return path.join(drafts, createHash("sha256").update(marker).digest("hex"));
}

function chatTitle(chat: CodexThread): string {
    return chat.name?.trim() || chat.preview?.trim() || "Untitled chat";
}

async function connectCodex(group = false): Promise<CodexAppServer> {
    const file = await resolveCodexCli(vscode.workspace.getConfiguration("intelligit.codex").get<string>("executablePath"));
    await checkCodexCapabilities(file, group);
    const server = new CodexAppServer(file);
    try {
        await server.initialize();
        return server;
    } catch (error) {
        server.close();
        throw error;
    }
}

async function selectProject(server: CodexAppServer, cwd: string, roots = [cwd]): Promise<CodexProject | undefined> {
    const projects = await server.list<CodexProject>("project/list");
    const families = await Promise.all(roots.map(async root => {
        const trees = parseWorktreeListPorcelain(await new GitExecutor(root, true).run(["worktree", "list", "--porcelain", "-z"]));
        const siblings = new Set(await Promise.all(trees.map(async tree => pathKey(await realpath(tree.path).catch(() => tree.path)))));
        if (!siblings.has(pathKey(root))) throw new Error("Select the root of a registered Git worktree: " + root);
        return siblings;
    }));
    const matches = [];
    for (const project of projects) {
        const projectRoots = await Promise.all(project.roots.map(async root => pathKey(await realpath(root.path).catch(() => root.path))));
        const count = families.filter(family => projectRoots.some(root => family.has(root))).length;
        if (count) matches.push({ project, count, exact: projectRoots.includes(pathKey(cwd)) });
    }
    if (!matches.length) throw new Error("Add the main repository to Codex Projects once, then try Open in Codex again.");
    const preferred = roots.length === 1 ? matches.filter(match => match.exact) : matches.filter(match => match.count === roots.length);
    const choices = preferred.length ? preferred : matches;
    if (choices.length === 1 && (roots.length === 1 || choices[0].count === roots.length)) return choices[0].project;
    return (await vscode.window.showQuickPick(choices.map(({ project }) => ({
        label: project.name, description: project.roots.map(root => root.path).join(", "), project,
    })), { title: "Open in Codex · Choose the existing project" }))?.project;
}

async function chatsForWorktree(server: CodexAppServer, cwd: string, drafts: string): Promise<CodexThread[]> {
    const identity = await linkedWorktreeIdentity(cwd);
    const scopedDrafts = identity ? identityDrafts(drafts, identity.marker) : drafts;
    const listed = await server.list<CodexThread>("thread/list", { cwd, archived: false, sortKey: "updated_at", modelProviders: [], useStateDbOnly: true });
    const byId = new Map<string, CodexThread>();
    const matchesDirectory = (thread: CodexThread) =>
        isThreadId(thread.id) && typeof thread.cwd === "string" && pathKey(thread.cwd) === pathKey(cwd);
    const belongsToCheckout = async (thread: CodexThread, file?: string) => {
        if (!matchesDirectory(thread)) return false;
        if (!identity) return true;
        if (typeof thread.createdAt === "number") {
            if (thread.createdAt * 1000 >= identity.createdAtMs) return true;
            if (thread.createdAt * 1000 + 1000 <= identity.createdAtMs) return false;
        }
        // A rollout file or legacy draft records sub-second creation time.
        const source = file ?? thread.path;
        if (!source || !path.isAbsolute(source)) return false;
        return lstat(source).then(stat => stat.isFile() && stat.birthtimeMs >= identity.createdAtMs, () => false);
    };
    const indexed = new Map(listed.filter(matchesDirectory).map(thread => [thread.id, thread]));
    for (const thread of indexed.values()) {
        if (await belongsToCheckout(thread)) byId.set(thread.id, thread);
    }
    // Codex omits empty chats from thread/list until their first turn.
    // Separate ID markers survive extension restarts and simultaneous windows.
    const draftDirs = identity ? [scopedDrafts, drafts] : [drafts];
    for (const dir of draftDirs) {
        const ids = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return [];
            throw error;
        });
        for (const id of ids.filter(isThreadId)) {
            const file = path.join(dir, id);
            const scoped = !!identity && dir === scopedDrafts;
            try {
                const thread = indexed.get(id) ?? (await server.request<{ thread: CodexThread }>("thread/read", { threadId: id })).thread;
                if (thread.id === id && matchesDirectory(thread) && thread.path &&
                    !thread.path.split(/[\\/]/).includes("archived_sessions") &&
                    (scoped || await belongsToCheckout(thread, file))) {
                    byId.set(id, thread);
                    if (!indexed.has(id) || scoped) continue;
                }
            } catch (error) {
                if (!/not found|no rollout/i.test(String(error))) {
                    if (!/thread not loaded/i.test(String(error))) console.warn("IntelliGit could not read Codex draft", id, error);
                    continue;
                }
            }
            await rm(file, { force: true });
        }
    }
    if ((await linkedWorktreeIdentity(cwd))?.marker !== identity?.marker) {
        throw new Error("The worktree changed while loading Codex chats.");
    }
    return Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
}

export async function worktreeChatSummaries(storage: string, paths: string[]): Promise<Record<string, WorktreeChatSummary>> {
    const summaries: Record<string, WorktreeChatSummary> = {};
    if (!paths.length || !vscode.workspace.isTrusted || vscode.env.remoteName) return summaries;
    const server = await connectCodex();
    try {
        for (const location of new Set(paths)) {
            const cwd = await realpath(location).catch(() => undefined);
            if (!cwd) continue;
            try {
                const chats = await chatsForWorktree(server, cwd, draftDirectory(storage, cwd));
                if (chats.length) {
                    const latest = chats[0];
                    summaries[location] = { count: chats.length, threadId: latest.id, title: chatTitle(latest) };
                }
            } catch (error) {
                console.warn("IntelliGit could not list Codex chats for worktree", cwd, error);
            }
        }
        return summaries;
    } finally {
        server.close();
    }
}

async function createProjectChat(server: CodexAppServer, cwd: string, drafts: string, groupRoots?: string[]): Promise<CodexThread | undefined> {
    const identity = await linkedWorktreeIdentity(cwd);
    const groupMarkers = groupRoots && await Promise.all(groupRoots.map(worktreeMarker));
    const project = await selectProject(server, cwd, groupRoots);
    if (!project) return undefined;
    if ((await linkedWorktreeIdentity(cwd))?.marker !== identity?.marker) throw new Error("The selected worktree changed.");
    if (groupRoots && groupMarkers && (await Promise.all(groupRoots.map(worktreeMarker))).some((marker, index) => marker !== groupMarkers[index])) {
        throw new Error("A worktree in the group changed. Reopen Worktrees and try again.");
    }
    const scopedDrafts = identity ? identityDrafts(drafts, identity.marker) : drafts;
    await mkdir(scopedDrafts, { recursive: true });
    const { thread, runtimeWorkspaceRoots } = await server.request<{ thread: CodexThread; runtimeWorkspaceRoots?: string[] }>("thread/start", {
        cwd, projectId: project.id, ...(groupRoots && { runtimeWorkspaceRoots: groupRoots }),
    });
    if (groupRoots && (!Array.isArray(runtimeWorkspaceRoots) || runtimeWorkspaceRoots.length !== groupRoots.length ||
        !groupRoots.every(root => runtimeWorkspaceRoots.some(actual => pathKey(actual) === pathKey(root))))) {
        throw new Error("Codex did not confirm every worktree in the group. Update the Codex desktop app and try again.");
    }
    if (!isThreadId(thread.id) || pathKey(thread.cwd) !== pathKey(cwd) || thread.projectId !== project.id) {
        throw new Error("Codex returned a different worktree or project. Opening the chat was cancelled.");
    }
    // Persist the empty draft in its existing section. Setting a title here
    // would override Codex's first-message title with the checkout name.
    await server.request("thread/section/move", { threadId: thread.id, sectionId: thread.section?.id ?? null });
    await writeFile(path.join(scopedDrafts, thread.id), "");
    return thread;
}

export async function startWorktreeCodexChat(storage: string, paths: string[], primary: string): Promise<string | undefined> {
    if (!vscode.workspace.isTrusted || vscode.env.remoteName) throw new Error("Choose a trusted local workspace.");
    const roots = await Promise.all(paths.map(location => realpath(location)));
    const cwd = await realpath(primary);
    const rootKeys = new Set(roots.map(pathKey));
    if (!rootKeys.has(pathKey(cwd)) || rootKeys.size !== roots.length) {
        throw new Error("Choose distinct worktrees and a primary directory in the group.");
    }
    const groupRoots = roots.length > 1 ? roots : undefined;
    const server = await connectCodex(!!groupRoots);
    try {
        return (await createProjectChat(server, cwd, draftDirectory(storage, cwd), groupRoots))?.id;
    } finally {
        server.close();
    }
}

export async function openCodexChat(id: string): Promise<void> {
    if (!isThreadId(id) || !await vscode.env.openExternal(vscode.Uri.parse("codex://threads/" + id))) {
        throw new Error("Could not open Codex desktop. Open it and try again.");
    }
}

async function matchesWorktreeGroup(thread: CodexThread, roots: Set<string>): Promise<boolean> {
    if (!thread.path || !path.isAbsolute(thread.path)) return false;
    const info = await lstat(thread.path).catch(() => undefined);
    if (!info?.isFile()) return false;
    // The chat API lists its cwd but does not return runtime workspace roots on read.
    // Codex records the original roots in the first rollout line, including older group chats.
    const stream = createReadStream(thread.path, { encoding: "utf8", end: 1024 * 1024 - 1 });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    try {
        for await (const line of lines) {
            const { type, payload } = JSON.parse(line);
            const savedRoots = payload?.runtime_workspace_roots;
            return type === "session_meta" && payload.id === thread.id && Array.isArray(savedRoots) &&
                savedRoots.every(root => typeof root === "string" && path.isAbsolute(root)) &&
                new Set(savedRoots.map(pathKey)).size === roots.size &&
                savedRoots.every(root => roots.has(pathKey(root)));
        }
        return false;
    } catch {
        return false;
    } finally {
        lines.close();
        stream.destroy();
    }
}

export async function resumeWorktreeGroupInCodex(storage: string, group: WorktreeGroup): Promise<void> {
    if (!vscode.workspace.isTrusted || vscode.env.remoteName) throw new Error("Choose a trusted local workspace.");
    const roots = await Promise.all(group.roots.map(location => realpath(location)));
    const keys = new Set(roots.map(pathKey));
    const server = await connectCodex();
    try {
        const matches: CodexThread[] = [];
        for (const cwd of roots) {
            const chats = await chatsForWorktree(server, cwd, draftDirectory(storage, cwd));
            for (const chat of chats) if (await matchesWorktreeGroup(chat, keys)) matches.push(chat);
        }
        matches.sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
        if (!matches.length) {
            void vscode.window.showInformationMessage("No Codex chats for this worktree group.");
            return;
        }
        const chosen = matches.length === 1 ? matches[0] : (await vscode.window.showQuickPick(matches.map(chat => ({
            label: chatTitle(chat),
            description: path.basename(chat.cwd),
            detail: new Date(chat.updatedAt * 1000).toLocaleString(),
            chat,
        })), { title: "Resume group in Codex · " + group.names.join(" + ") }))?.chat;
        if (!chosen) return;
        const available = await worktreeGroupsFor(storage, [group.roots[0]]);
        if (!available[group.roots[0]]?.some(entry => entry.id === group.id)) {
            throw new Error("The worktree group changed. Reopen Worktrees and try again.");
        }
        const latest = (await chatsForWorktree(server, chosen.cwd, draftDirectory(storage, chosen.cwd)))
            .find(chat => chat.id === chosen.id);
        if (!latest || !await matchesWorktreeGroup(latest, keys)) throw new Error("This chat is no longer available in the worktree group.");
        await openCodexChat(latest.id);
    } finally {
        server.close();
    }
}

export function registerCodexWorktree(context: vscode.ExtensionContext): void {
    context.subscriptions.push(vscode.commands.registerCommand("intelligit.sendToCodex", async (target?: vscode.Uri) => {
        let server: CodexAppServer | undefined;
        try {
            if (!vscode.workspace.isTrusted || vscode.env.remoteName) throw new Error("请在受信任的本地工作区发送选区。");
            const editor = vscode.window.activeTextEditor;
            if (!editor || (target instanceof vscode.Uri && editor.document.uri.toString() !== target.toString())) {
                throw new Error("请在要发送的编辑器或 Diff 一侧选中代码。");
            }
            const { cwd, draft } = await captureCodexReview(editor);
            server = await connectCodex();
            const drafts = draftDirectory(context.globalStorageUri.fsPath, cwd);
            const chats = await chatsForWorktree(server, cwd, drafts);
            const query = reviewPromptQuery(draft);
            const selected = await chooseReviewChat(cwd, chats, !!query);
            if (!selected) return;
            let thread = selected.chat;
            if (thread) {
                // A chat can move or be archived while the picker is open.
                const chosenId = thread.id;
                thread = (await chatsForWorktree(server, cwd, drafts)).find(chat => chat.id === chosenId);
                if (!thread) throw new Error("所选聊天已移出此 Worktree 或已归档。");
            } else {
                thread = await createProjectChat(server, cwd, drafts);
                if (!thread) return;
            }
            await openCodexReview(thread.id, draft, selected.prefill ? query : undefined);
            return thread.id;
        } catch (error) {
            void vscode.window.showErrorMessage("IntelliGit: " + (error instanceof Error ? error.message : String(error)));
        } finally {
            server?.close();
        }
    }));
    for (const command of ["openInCodex", "resumeCodex"] as const) {
        context.subscriptions.push(vscode.commands.registerCommand("intelligit." + command, async (target?: vscode.SourceControl | vscode.Uri, resumeTarget?: CodexResumeTarget) => {
            let server: CodexAppServer | undefined;
            try {
                const uri = target instanceof vscode.Uri ? target : target?.rootUri;
                if (!vscode.workspace.isTrusted || vscode.env.remoteName || uri?.scheme !== "file") {
                    throw new Error("Choose a Git repository or worktree in a trusted local VS Code window.");
                }
                const cwd = await realpath(uri.fsPath);
                server = await connectCodex();
                const drafts = draftDirectory(context.globalStorageUri.fsPath, cwd);
                let thread: CodexThread | undefined;
                if (command === "resumeCodex") {
                    const chats = await chatsForWorktree(server, cwd, drafts);
                    if (resumeTarget && resumeTarget !== "picker") {
                        thread = chats.find(chat => chat.id === resumeTarget.threadId);
                        if (!thread) throw new Error("This chat is no longer available in the selected worktree.");
                    } else if (chats.length > 1 || (chats.length > 0 && resumeTarget === "picker")) {
                        const selected = await vscode.window.showQuickPick(chats.map(chat => ({
                            label: chatTitle(chat),
                            description: new Date(chat.updatedAt * 1000).toLocaleString(),
                            detail: chat.id, chat,
                        })), { title: "Resume Codex · " + path.basename(cwd), placeHolder: "Choose a chat (most recent first)" });
                        if (!selected) return;
                        thread = (await chatsForWorktree(server, cwd, drafts)).find(chat => chat.id === selected.chat.id);
                        if (!thread) throw new Error("This chat is no longer available in the selected worktree.");
                    } else if (chats.length === 1) {
                        thread = chats[0];
                    } else if (!await vscode.window.showInformationMessage("No Codex chats for this worktree.", "Open in Codex")) return;
                }
                if (!thread) {
                    thread = await createProjectChat(server, cwd, drafts);
                    if (!thread) return;
                }
                const opened = await vscode.env.openExternal(vscode.Uri.parse("codex://threads/" + thread.id));
                if (!opened) throw new Error("Could not open Codex desktop. Install or open it, then use Resume Codex.");
                return thread.id;
            } catch (error) {
                console.warn("IntelliGit Codex", command, error);
                void vscode.window.showErrorMessage("IntelliGit: " + (error instanceof Error ? error.message : String(error)));
            } finally {
                server?.close();
            }
        }));
    }
}
