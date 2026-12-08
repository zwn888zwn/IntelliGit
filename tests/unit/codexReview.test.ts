import { mkdtemp, realpath, rm } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import { captureCodexReview, chooseReviewChat, openCodexReview, reviewPromptQuery } from "../../src/services/codexReview";
import type { CodexThread } from "../../src/services/codexAppServer";

const hooks = vi.hoisted(() => ({
    git: vi.fn(), copy: vi.fn(), open: vi.fn(), status: vi.fn(), picker: vi.fn(),
    window: { activeTab: undefined as { input: unknown } | undefined },
}));
vi.mock("../../src/git/executor", () => ({ GitExecutor: class { run = hooks.git; } }));
vi.mock("vscode", () => ({
    window: { tabGroups: { activeTabGroup: hooks.window }, setStatusBarMessage: hooks.status, createQuickPick: hooks.picker },
    TabInputTextDiff: class {}, ThemeIcon: class {},
    env: { clipboard: { writeText: hooks.copy }, openExternal: hooks.open },
    Uri: { parse: (value: string) => value, file: (fsPath: string) => ({ fsPath }) },
}));

describe("Send to Codex review", () => {
    let repo: string;
    beforeEach(async () => {
        repo = await realpath(await mkdtemp(path.join(os.tmpdir(), "intelligit-review-")));
        hooks.git.mockResolvedValue(repo + "\n");
        vi.clearAllMocks();
    });
    afterEach(() => rm(repo, { force: true, recursive: true }));

    it("preserves selected editor text, inclusive line numbers and a historical renamed path", async () => {
        const text = "中文 & # %\n```\n";
        const uri = { scheme: "intelligit-diff", query: new URLSearchParams({ path: "old/solve.go", repoRoot: repo, ref: "HEAD^" }).toString() };
        const editor = { document: { uri, getText: () => text }, selections: [
            { start: { line: 127, character: 3 }, end: { line: 129, character: 0 } },
        ] } as unknown as vscode.TextEditor;
        const { cwd, draft } = await captureCodexReview(editor);
        expect(cwd).toBe(repo);
        expect(draft).toBe("old/solve.go:128-129 (HEAD^)\n````\n" + text + "````");
        if (process.platform === "darwin") expect(new URLSearchParams(reviewPromptQuery(draft)).get("prompt")).toBe(draft);
    });

    it("uses the entire clipboard payload for long selections and opens only the chosen ID", async () => {
        const text = "中文·".repeat(16000);
        expect(reviewPromptQuery(text)).toBeUndefined();
        hooks.open.mockResolvedValue(true);
        await openCodexReview("example-chat", text);
        expect(hooks.copy).toHaveBeenCalledWith(text);
        expect(hooks.open).toHaveBeenCalledWith("codex://threads/example-chat");
    });

    it.each(["accept", "copy", "new", "cancel", "pasteOnly"])("maps picker action %s without sending a turn", async action => {
        let accepted: () => void, hidden: () => void, clicked: (event: { item: object }) => void;
        const picker = {
            items: [] as object[], selectedItems: [] as object[],
            onDidAccept(fn: () => void) { accepted = fn; },
            onDidHide(fn: () => void) { hidden = fn; },
            onDidTriggerItemButton(fn: typeof clicked) { clicked = fn; },
            show() {}, dispose() {}, hide() { hidden(); },
        };
        hooks.picker.mockReturnValue(picker);
        const chat = { id: "chosen", name: "Review" } as CodexThread;
        const result = chooseReviewChat(repo, [chat], action !== "pasteOnly");
        picker.selectedItems = [picker.items[action === "new" ? 1 : 0]];
        if (action === "cancel") hidden!();
        else if (action === "copy") clicked!({ item: picker.items[0] });
        else accepted!();
        expect(await result).toEqual(action === "cancel" ? undefined : {
            chat: action === "new" ? undefined : chat, prefill: action === "accept" || action === "new",
        });
    });
});
