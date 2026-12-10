import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { expect, it, vi } from "vitest";
import { resumeWorktreeGroupInCodex, startWorktreeCodexChat, worktreeChatSummaries } from "../../src/services/codexWorktree";
import { worktreeGroupsFor, worktreeMarker } from "../../src/services/worktreeGroups";
import { GitExecutor } from "../../src/git/executor";

const rpc = vi.hoisted(() => ({ list: vi.fn(), request: vi.fn(), open: vi.fn(), choose: vi.fn(), info: vi.fn() }));
vi.mock("vscode", () => ({
    env: { openExternal: rpc.open }, Uri: { parse: (uri: string) => uri },
    window: { showQuickPick: rpc.choose, showInformationMessage: rpc.info },
    workspace: { isTrusted: true, getConfiguration: () => ({ get: () => undefined }) },
}));
vi.mock("../../src/services/codexAppServer", async (importOriginal) => ({
    ...await importOriginal<typeof import("../../src/services/codexAppServer")>(),
    resolveCodexCli: async () => "codex",
    checkCodexCapabilities: async () => {},
    CodexAppServer: class { initialize() {} close() {} list = rpc.list; request = rpc.request; },
}));

it("keeps indexed chats when a draft is unloaded or another worktree fails to list", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "intelligit-count-")));
    const linked = path.join(root, "linked");
    const broken = path.join(root, "broken");
    const draft = "01900000-0000-7000-8000-000000000001";
    const id = "01900000-0000-7000-8000-000000000002";
    const key = process.platform === "win32" ? linked.toLowerCase() : linked;
    const markers = path.join(root, "codex-drafts", createHash("sha256").update(key).digest("hex"));
    try {
        await mkdir(linked);
        await mkdir(broken);
        await mkdir(markers, { recursive: true });
        await writeFile(path.join(markers, draft), "");
        rpc.list.mockImplementation(async (_method, { cwd }) => {
            if (cwd === broken) throw new Error("index unavailable");
            return [{ id, cwd, name: "pwd", updatedAt: 1 }];
        });
        rpc.request.mockRejectedValue(new Error("thread/read: thread not loaded: " + draft));
        expect(await worktreeChatSummaries(root, [root, broken, linked])).toEqual({
            [root]: { count: 1, threadId: id, title: "pwd" },
            [linked]: { count: 1, threadId: id, title: "pwd" },
        });
        expect(await readFile(path.join(markers, draft), "utf8")).toBe("");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

it("only counts chats created for the current checkout after a worktree path is reused", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "intelligit-reused-worktree-")));
    const cwd = path.join(root, "linked");
    const old = "01900000-0000-7000-8000-000000000001";
    const recent = "01900000-0000-7000-8000-000000000002";
    try {
        await mkdir(cwd);
        await writeFile(path.join(cwd, ".git"), "gitdir: recreated");
        const now = Math.ceil(Date.now() / 1000);
        rpc.list.mockResolvedValue([
            { id: old, cwd, name: "Previous checkout", updatedAt: now + 100, createdAt: now - 300 },
            { id: recent, cwd, name: "Current checkout", updatedAt: now, createdAt: now },
        ]);
        expect(await worktreeChatSummaries(root, [cwd])).toEqual({
            [cwd]: { count: 1, threadId: recent, title: "Current checkout" },
        });
    } finally {
        await rm(root, { force: true, recursive: true });
    }
});

it("starts a new group chat in the requested member and resumes the existing group from either row", async () => {
    const storage = await realpath(await mkdtemp(path.join(tmpdir(), "intelligit-group-chat-")));
    const roots = ["client", "server"].map(name => path.join(storage, name));
    const [client, server] = roots;
    const projectId = "project";
    const id = "01900000-0000-7000-8000-000000000010";
    const singleId = "01900000-0000-7000-8000-000000000011";
    const otherGroupId = "01900000-0000-7000-8000-000000000012";
    const run = vi.spyOn(GitExecutor.prototype, "run").mockResolvedValue(roots.map(root => `worktree ${root}\0bare\0\0`).join(""));
    try {
        const members = [];
        for (const root of roots) {
            await mkdir(root);
            await writeFile(path.join(root, ".git"), "gitdir: fixture");
            members.push({ name: path.basename(root), path: root, marker: await worktreeMarker(root) });
        }
        const groupDir = path.join(storage, "workspaces", "batch-fixture");
        await mkdir(groupDir, { recursive: true });
        await writeFile(path.join(groupDir, "members.json"), JSON.stringify({ folders: members }));
        const fixtureChat = async (threadId: string, cwd: string, workspaceRoots: string[], updatedAt: number) => {
            const file = path.join(storage, threadId + ".jsonl");
            await writeFile(file, JSON.stringify({ type: "session_meta", payload: { id: threadId, cwd, runtime_workspace_roots: workspaceRoots } }) + "\n");
            return { id: threadId, path: file, cwd, projectId, createdAt: Math.ceil(Date.now() / 1000), updatedAt };
        };
        const thread = await fixtureChat(id, server, roots, 1);
        const single = await fixtureChat(singleId, client, [client], 3);
        const otherGroup = await fixtureChat(otherGroupId, server, [...roots, path.join(storage, "other")], 4);
        rpc.list.mockImplementation(async (method, { cwd } = {}) => method === "project/list"
            ? [{ id: projectId, roots: roots.map(root => ({ path: root })) }]
            : cwd === server ? [otherGroup, thread] : [single]);
        rpc.request.mockImplementation(async (method) => method === "thread/start"
            ? { thread, runtimeWorkspaceRoots: roots } : {});
        rpc.open.mockResolvedValue(true);
        expect(await startWorktreeCodexChat(storage, roots, server)).toBe(id);
        expect(rpc.request).toHaveBeenCalledWith("thread/start", { projectId, cwd: server, runtimeWorkspaceRoots: roots });

        const batches = await worktreeGroupsFor(storage, roots);
        for (const root of roots) {
            rpc.open.mockClear();
            await resumeWorktreeGroupInCodex(storage, batches[root][0]);
            expect(rpc.open.mock.calls).toEqual([["codex://threads/" + id]]);
        }
        expect(rpc.choose).not.toHaveBeenCalled();
    } finally {
        run.mockRestore();
        await rm(storage, { recursive: true, force: true });
    }
});
