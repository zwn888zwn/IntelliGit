import * as vscode from "vscode";
import * as path from "node:path";
import { realpath } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { GitExecutor } from "../git/executor";
import { getCodexSelectionSource } from "./diffService";
import type { CodexThread } from "./codexAppServer";

export async function captureCodexReview(editor: vscode.TextEditor) {
    const { document, selections } = editor;
    const source = getCodexSelectionSource(document.uri);
    const diff = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const label: string[] = [];
    if (diff instanceof vscode.TabInputTextDiff) {
        if (diff.original.toString() === document.uri.toString()) label.push("Diff 左侧");
        else if (diff.modified.toString() === document.uri.toString()) label.push("Diff 右侧");
    }
    if (source.ref) label.push(source.ref);
    if (document.isDirty) label.push("编辑器未保存");
    if (source.excerpt) label.push("历史摘录内行号");
    const version = label.length ? " (" + label.join(" · ") + ")" : "";
    // Capture exactly what the reviewer saw before any pickers or Git I/O.
    const excerpts = selections.filter(range => !range.isEmpty).map(range => {
        const start = range.start.line + 1;
        const end = range.end.line + (range.end.character === 0 ? 0 : 1);
        const lines = end > start ? start + "-" + end : String(start);
        return { lines, text: document.getText(range) };
    });
    if (!excerpts.length) throw new Error("请先选中要交给 Codex 的代码。");

    const dir = source.repoRoot ?? path.dirname(source.file);
    const gitRoot = (await new GitExecutor(dir).run(["rev-parse", "--show-toplevel"])).trimEnd();
    const cwd = await realpath(gitRoot);
    const relative = source.repoRoot ? path.relative(source.repoRoot, source.file)
        : path.relative(cwd, path.join(await realpath(dir), path.basename(source.file)));
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
        throw new Error("所选文件不属于这个 Worktree。");
    }
    const file = relative.split(path.sep).join("/");
    const draft = excerpts.map(({ lines, text }) => {
        const fenceLength = (text.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length + 1), 3);
        const fence = "`".repeat(fenceLength);
        return file + ":" + lines + version + "\n" + fence + "\n" + text + (text.endsWith("\n") ? "" : "\n") + fence;
    }).join("\n\n");
    return { cwd, draft };
}

interface ChatItem extends vscode.QuickPickItem { chat?: CodexThread }
export function chooseReviewChat(cwd: string, chats: CodexThread[], canPrefill: boolean) {
    return new Promise<{ chat?: CodexThread; prefill: boolean } | undefined>(resolve => {
        const picker = vscode.window.createQuickPick<ChatItem>();
        picker.title = "Send to Codex · " + path.basename(cwd);
        picker.placeholder = canPrefill
            ? "选择聊天以填入选区（会替换草稿）；要保留草稿，点右侧复制图标"
            : "选择聊天后粘贴选区，再补充修改要求";
        const buttons = canPrefill ? [{ iconPath: new vscode.ThemeIcon("copy"), tooltip: "复制选区并打开聊天，保留草稿" }] : [];
        picker.items = [...chats.map(chat => ({
            label: chat.name?.trim() || chat.preview?.trim() || "Untitled chat",
            description: new Date(chat.updatedAt * 1000).toLocaleString(),
            chat, buttons,
        })), { label: "$(plus) 新建 Codex 会话" }];
        picker.onDidAccept(() => {
            const item = picker.selectedItems[0];
            if (item) resolve({ chat: item.chat, prefill: canPrefill });
            picker.hide();
        });
        picker.onDidTriggerItemButton(({ item }) => {
            resolve({ chat: item.chat, prefill: false });
            picker.hide();
        });
        picker.onDidHide(() => { resolve(undefined); picker.dispose(); });
        picker.show();
    });
}

// VS Code URI serializers may re-encode the query delimiters. Give Launch Services
// the encoded URL as one argument. Keep long selections on the clipboard intact.
export function reviewPromptQuery(draft: string): string | undefined {
    if (process.platform !== "darwin" || draft.length > 8000) return undefined;
    const query = new URLSearchParams({ prompt: draft }).toString();
    return query.length <= 8000 ? query : undefined;
}

export async function openCodexReview(id: string, draft: string, query?: string): Promise<void> {
    const link = "codex://threads/" + id;
    await vscode.env.clipboard.writeText(draft);
    if (query) {
        try {
            await promisify(execFile)("/usr/bin/open", [link + "?" + query]);
            return;
        } catch { /* Open the same chat with the clipboard fallback. */ }
    }
    if (!await vscode.env.openExternal(vscode.Uri.parse(link))) {
        throw new Error("选区已复制，但未能打开 Codex 桌面。");
    }
    vscode.window.setStatusBarMessage("IntelliGit：选区已复制，在 Codex 中粘贴后补充要求。", 8000);
}
