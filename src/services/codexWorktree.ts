import * as vscode from "vscode";
import { mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import * as path from "node:path";
import { GitExecutor } from "../git/executor";
import { captureCodexReview, chooseReviewChat, openCodexReview, reviewPromptQuery } from "./codexReview";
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

function chatTitle(chat: CodexThread): string {
    return chat.name?.trim() || chat.preview?.trim() || "Untitled chat";
}

async function connectCodex(): Promise<CodexAppServer> {
    const file = await resolveCodexCli(vscode.workspace.getConfiguration("intelligit.codex").get<string>("executablePath"));
    await checkCodexCapabilities(file);
    const server = new CodexAppServer(file);
    try {
        await server.initialize();
        return server;
    } catch (error) {
        server.close();
        throw error;
    }
}

async function selectProject(server: CodexAppServer, cwd: string): Promise<CodexProject | undefined> {
    const projects = await server.list<CodexProject>("project/list");
    const trees = parseWorktreeListPorcelain(await new GitExecutor(cwd).run(["worktree", "list", "--porcelain"]));
    const siblings = new Set(await Promise.all(trees.map(async tree => pathKey(await realpath(tree.path).catch(() => tree.path)))));
    if (!siblings.has(pathKey(cwd))) throw new Error("Select the root of a Git worktree.");
    const matches = [];
    for (const project of projects) {
        const roots = await Promise.all(project.roots.map(async root => pathKey(await realpath(root.path).catch(() => root.path))));
        if (roots.some(root => siblings.has(root))) matches.push({ project, exact: roots.includes(pathKey(cwd)) });
    }
    if (!matches.length) throw new Error("Add the main repository to Codex Projects once, then try Open in Codex again.");
    const exact = matches.filter(match => match.exact);
    const choices = exact.length ? exact : matches;
    if (choices.length === 1) return choices[0].project;
    return (await vscode.window.showQuickPick(choices.map(({ project }) => ({
        label: project.name, description: project.roots.map(root => root.path).join(", "), project,
    })), { title: "Open in Codex · Choose the existing project" }))?.project;
}

async function chatsForWorktree(server: CodexAppServer, cwd: string, drafts: string): Promise<CodexThread[]> {
    const listed = await server.list<CodexThread>("thread/list", { cwd, archived: false, sortKey: "updated_at", modelProviders: [], useStateDbOnly: true });
    const byId = new Map(listed.filter(t => isThreadId(t.id) && pathKey(t.cwd) === pathKey(cwd)).map(t => [t.id, t]));
    // Codex omits empty chats from thread/list until their first turn.
    // Separate ID markers survive extension restarts and simultaneous windows.
    const ids = await readdir(drafts).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
    });
    for (const id of ids.filter(isThreadId)) {
        const marker = path.join(drafts, id);
        if (!byId.has(id)) {
            try {
                const { thread } = await server.request<{ thread: CodexThread }>("thread/read", { threadId: id });
                if (thread.id === id && pathKey(thread.cwd) === pathKey(cwd) && thread.path
                    && !thread.path.split(/[\\/]/).includes("archived_sessions")) {
                    byId.set(id, thread);
                    continue;
                }
            } catch (error) {
                if (!/not found|no rollout/i.test(String(error))) {
                    // Unloaded drafts can become readable again. Keep their marker and
                    // continue with the other chats, including the indexed results.
                    if (!/thread not loaded/i.test(String(error))) {
                        console.warn("IntelliGit could not read Codex draft", id, error);
                    }
                    continue;
                }
            }
        }
        await rm(marker, { force: true });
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

async function createProjectChat(server: CodexAppServer, cwd: string, drafts: string): Promise<CodexThread | undefined> {
    const project = await selectProject(server, cwd);
    if (!project) return undefined;
    await mkdir(drafts, { recursive: true });
    const { thread } = await server.request<{ thread: CodexThread }>("thread/start", { cwd, projectId: project.id });
    if (!isThreadId(thread.id) || pathKey(thread.cwd) !== pathKey(cwd) || thread.projectId !== project.id) {
        throw new Error("Codex returned a different worktree or project. Opening the chat was cancelled.");
    }
    // Persist the empty draft in its existing section. Setting a title here
    // would override Codex's first-message title with the checkout name.
    await server.request("thread/section/move", { threadId: thread.id, sectionId: thread.section?.id ?? null });
    await writeFile(path.join(drafts, thread.id), "");
    return thread;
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
                        thread = selected.chat;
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
