import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { expect, it, vi } from "vitest";
import { worktreeChatSummaries } from "../../src/services/codexWorktree";

const rpc = vi.hoisted(() => ({ list: vi.fn(), request: vi.fn() }));
vi.mock("vscode", () => ({
    env: {}, workspace: { isTrusted: true, getConfiguration: () => ({ get: () => undefined }) },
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
