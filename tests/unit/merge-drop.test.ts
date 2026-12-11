import { execFileSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { createBranchCommands } from "../../src/commands/branchCommands";
import { handleCommitContextAction } from "../../src/commands/commitCommands";
import { GitExecutor } from "../../src/git/executor";
import { GitOps } from "../../src/git/operations";

vi.mock("vscode", () => ({
    window: { showWarningMessage: vi.fn(), showInformationMessage: vi.fn(), showErrorMessage: vi.fn() },
    commands: { executeCommand: vi.fn() },
}));

let root: string;
let executor: GitExecutor;
let gitOps: GitOps;
function git(...args: string[]) {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function commit(file: string, subject: string) {
    writeFileSync(join(root, file), subject + "\n");
    git("add", "--", file);
    git("commit", "-qm", subject);
    return git("rev-parse", "HEAD");
}
beforeEach(() => {
    vi.resetAllMocks();
    root = mkdtempSync(join(tmpdir(), "intelligit-merge-drop-"));
    git("init", "-qb", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "core.hooksPath", join(root, ".git", "empty-hooks"));
    git("config", "commit.gpgsign", "false");
    git("config", "rerere.enabled", "false");
    commit("base", "A");
    executor = new GitExecutor(root);
    gitOps = new GitOps(executor, undefined, { repoId: ".", repoRoot: root });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each([
    "direct", "cancel", "stash", "reapply", "conflict", "untracked collision", "target moved", "local status changed",
])("switches branches with local edits (%s)", async mode => {
    const lines = Array.from({ length: 30 }, (_, i) => "base line " + i);
    const replace = (text: string[], line: number, value: string) => text.map((old, i) => i === line ? value : old);
    const write = (text: string[]) => writeFileSync(join(root, "shared.txt"), text.join("\n") + "\n");
    write(lines);
    git("add", "shared.txt");
    git("commit", "-qm", "test: ✅ Add shared file");
    git("switch", "-qc", "topic");
    const stagedLine = 2;
    const topicLine = mode === "conflict" ? stagedLine : 25;
    if (mode !== "direct" && mode !== "untracked collision") {
        write(replace(lines, topicLine, "target branch edit"));
        git("commit", "-qam", "test: ✅ Change shared file on topic");
    } else {
        commit("added-on-topic.txt", "test: ✅ Add file on topic");
    }
    git("switch", "-q", "main");
    const staged = replace(lines, stagedLine, "staged local edit");
    write(staged);
    git("add", "shared.txt");
    const working = replace(staged, 13, "unstaged local edit");
    write(working);
    const untracked = mode === "untracked collision" ? "added-on-topic.txt" : "untracked.txt";
    writeFileSync(join(root, untracked), "untracked contents\n");

    const repository = { root, executor, gitOps, uri: { fsPath: root } as vscode.Uri,
        info: { root, name: "fixture", repoId: ".", color: "#888" } };
    const openConflictSession = vi.fn();
    const checkout = createBranchCommands({
        requireRepository: () => repository, openConflictSession, refreshConflictUi: vi.fn(), finalizeMergeIfReady: vi.fn(),
    }).find(command => command.id === "intelligit.checkout")!;
    const backup = vi.spyOn(gitOps, "shelveSave");
    const prompt = vi.mocked(vscode.window.showWarningMessage);
    if (mode === "target moved") {
        prompt.mockImplementationOnce(async () => {
            git("branch", "-m", "topic", "renamed-topic");
            return "Stash and Switch" as never;
        });
    } else if (mode === "local status changed") {
        prompt.mockImplementationOnce(async () => {
            writeFileSync(join(root, "added-while-confirming.txt"), "new local edit\n");
            return "Stash and Switch" as never;
        });
    } else if (mode !== "direct" && mode !== "cancel") {
        prompt.mockResolvedValueOnce((mode === "stash" ? "Stash and Switch" : "Switch and Reapply Changes") as never);
    }
    const originalStatus = git("status", "--porcelain");
    await checkout.handler({ branch: { name: "topic", hash: git("rev-parse", "topic"), isRemote: false, isCurrent: false, ahead: 0, behind: 0 } });
    if (mode === "direct") {
        expect(prompt).not.toHaveBeenCalled();
    } else {
        expect(prompt).toHaveBeenNthCalledWith(1, expect.stringContaining("fixture · main → topic"),
            expect.objectContaining({ modal: true, detail: expect.stringContaining(mode === "untracked collision" ? untracked : "shared.txt") }), "Stash and Switch", "Switch and Reapply Changes");
    }
    if (mode === "cancel" || mode === "target moved" || mode === "local status changed") {
        expect(git("branch", "--show-current")).toBe("main");
        expect(readFileSync(join(root, "shared.txt"), "utf8")).toBe(working.join("\n") + "\n");
        expect(git("show", ":shared.txt")).toBe(staged.join("\n"));
        expect(readFileSync(join(root, untracked), "utf8")).toBe("untracked contents\n");
        expect(git("stash", "list")).toBe("");
        expect(backup).toHaveBeenCalledTimes(mode === "target moved" ? 1 : 0);
        expect(openConflictSession).not.toHaveBeenCalled();
        expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
        if (mode === "local status changed") {
            expect(readFileSync(join(root, "added-while-confirming.txt"), "utf8")).toBe("new local edit\n");
            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("changed while confirming"));
        } else {
            expect(git("status", "--porcelain")).toBe(originalStatus);
            expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(mode === "target moved" ? 1 : 0);
        }
        return;
    }
    expect(git("branch", "--show-current")).toBe("topic");
    if (mode === "stash") {
        expect(git("status", "--porcelain")).toBe("");
        expect(git("show", "stash@{0}^2:shared.txt")).toBe(staged.join("\n"));
        expect(git("show", "stash@{0}:shared.txt")).toBe(working.join("\n"));
        expect(git("show", "stash@{0}^3:" + untracked)).toBe("untracked contents");
        expect(openConflictSession).not.toHaveBeenCalled();
        expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(expect.stringContaining("Your changes are in Stash"));
    } else if (mode === "conflict") {
        expect(openConflictSession).toHaveBeenCalledWith({ repository, sourceBranch: "Local changes", targetBranch: "topic" });
        expect(git("show", ":2:shared.txt")).toContain("target branch edit");
        expect(git("show", ":3:shared.txt")).toContain("staged local edit");
        expect(git("show", "stash@{0}^2:shared.txt")).toBe(staged.join("\n"));
        expect(git("show", "stash@{0}:shared.txt")).toBe(working.join("\n"));
        expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    } else if (mode === "untracked collision") {
        expect(openConflictSession).not.toHaveBeenCalled();
        expect(git("show", "stash@{0}^3:" + untracked)).toBe("untracked contents");
        expect(readFileSync(join(root, untracked), "utf8")).toBe("test: ✅ Add file on topic\n");
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Check Stash"));
    } else {
        expect(openConflictSession).not.toHaveBeenCalled();
        const expected = mode === "direct" ? working : replace(working, topicLine, "target branch edit");
        const expectedIndex = mode === "direct" ? staged : replace(staged, topicLine, "target branch edit");
        expect(readFileSync(join(root, "shared.txt"), "utf8")).toBe(expected.join("\n") + "\n");
        expect(git("show", ":shared.txt")).toBe(expectedIndex.join("\n"));
        expect(git("stash", "list")).toBe("");
        expect(backup).toHaveBeenCalledTimes(mode === "direct" ? 0 : 1);
        expect(vscode.window.showInformationMessage).toHaveBeenCalledWith("Checked out topic");
    }
});

it.each([false, true])("reports the actual Merge outcome (conflicting: %s)", async conflicting => {
    git("switch", "-qc", "topic");
    commit(conflicting ? "base" : "feature", "incoming");
    git("switch", "-q", "main");
    const local = commit("base", "local");
    const repository = { root, executor, gitOps, uri: { fsPath: root } as vscode.Uri, info: { root, name: "fixture", repoId: ".", color: "#888" } };
    const openConflictSession = vi.fn();
    const merge = createBranchCommands({
        requireRepository: () => repository, openConflictSession, refreshConflictUi: vi.fn(), finalizeMergeIfReady: vi.fn(),
    }).find(command => command.id === "intelligit.mergeIntoCurrent")!;
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce("Merge" as never);
    await merge.handler({ branch: { name: "topic", hash: git("rev-parse", "topic"), isRemote: false, isCurrent: false, ahead: 0, behind: 0 } });
    if (!conflicting) {
        expect(openConflictSession).not.toHaveBeenCalled();
        expect(vscode.window.showInformationMessage).toHaveBeenCalledWith("Merged topic");
        expect(git("rev-parse", "HEAD^1")).toBe(local);
        expect(git("rev-parse", "HEAD^2")).toBe(git("rev-parse", "topic"));
        return;
    }
    expect(openConflictSession).toHaveBeenCalledWith({ repository, sourceBranch: "topic", targetBranch: "main" });
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(git("rev-parse", "HEAD")).toBe(local);
    expect(git("status", "--porcelain")).toBe("UU base");
});

it("stashes only the selected linked worktree's changes before switching", async () => {
    git("switch", "-qc", "topic");
    commit("base", "target edit");
    git("switch", "-q", "main");
    writeFileSync(join(root, "base"), "older stashed edit\n");
    git("stash", "push", "-m", "Older stash");
    const olderStash = git("rev-parse", "stash@{0}");
    const linked = join(root, "linked-fixture");
    git("worktree", "add", "-qb", "linked", linked);
    writeFileSync(join(root, "base"), "current edit in main worktree\n");
    writeFileSync(join(linked, "base"), "current edit in linked worktree\n");

    const linkedExecutor = new GitExecutor(linked);
    const repository = { root: linked, executor: linkedExecutor, gitOps: new GitOps(linkedExecutor), uri: { fsPath: linked } as vscode.Uri,
        info: { root: linked, name: "linked", repoId: "linked", color: "#888" } };
    const checkout = createBranchCommands({
        requireRepository: () => repository, openConflictSession: vi.fn(), refreshConflictUi: vi.fn(), finalizeMergeIfReady: vi.fn(),
    }).find(command => command.id === "intelligit.checkout")!;
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce("Stash and Switch" as never);
    await checkout.handler({ branch: { name: "topic", hash: git("rev-parse", "topic"), isRemote: false, isCurrent: false, ahead: 0, behind: 0 } });

    expect(git("-C", linked, "branch", "--show-current")).toBe("topic");
    expect(git("-C", linked, "status", "--porcelain")).toBe("");
    expect(git("branch", "--show-current")).toBe("main");
    expect(readFileSync(join(root, "base"), "utf8")).toBe("current edit in main worktree\n");
    expect(git("show", "stash@{0}:base")).toBe("current edit in linked worktree");
    expect(git("rev-parse", "stash@{1}")).toBe(olderStash);
});

function drop(hash: string) {
    return handleCommitContextAction({ action: "dropCommit", hash, executor, gitOps, repoRoot: root,
        refreshAll: vi.fn(), editHistoryMessage: vi.fn() });
}

it.each([false, true])("drops a commit from the checked-out branch (tip: %s)", async atTip => {
    const removed = commit("remove.txt", "B");
    if (!atTip) commit("keep.txt", "C");
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce("Drop" as never);
    await drop(removed);
    expect(git("branch", "--show-current")).toBe("main");
    expect(git("log", "--format=%s", "main")).toBe(atTip ? "A" : "C\nA");
    expect(git("ls-files")).toBe(atTip ? "base" : "base\nkeep.txt");
});

it("keeps both branches intact when checkout changes during confirmation", async () => {
    const head = commit("b", "B");
    vi.mocked(vscode.window.showWarningMessage).mockImplementationOnce(async () => {
        git("switch", "-qc", "other");
        return "Drop" as never;
    });
    await drop(head);
    expect(git("branch", "--show-current")).toBe("other");
    expect(git("rev-parse", "main", "other")).toBe(head + "\n" + head);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
});

function undo(hash: string) {
    return handleCommitContextAction({ action: "undoCommit", hash, executor, gitOps, repoRoot: root,
        refreshAll: vi.fn(), editHistoryMessage: vi.fn() });
}

it("undoes a local suffix without modifying the index or the worktree", async () => {
    const base = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/main", base);
    const target = commit("b", "B");
    const head = commit("c", "C");
    const index = git("write-tree");
    writeFileSync(join(root, "b"), "unstaged edits");
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce("Undo" as never);

    await undo(target);
    expect(git("rev-parse", "HEAD", "ORIG_HEAD")).toBe(base + "\n" + head);
    expect(git("write-tree")).toBe(index);
    expect(git("status", "--porcelain")).toBe("AM b\nA  c");
});

it.each([
    ["Undo", "other branch"], ["Undo", "across a merge"], ["Undo", "already published"],
    ["Drop", "across a merge"],
])("rejects %s Commit %s before prompting", async (action, scenario) => {
    git("switch", "-qc", "topic");
    const topic = commit("topic", "topic");
    git("switch", "-q", "main");
    const main = commit("main", "main");
    const target = scenario === "other branch" ? topic : main;
    if (scenario === "across a merge") git("merge", "--no-ff", "--no-edit", "topic");
    if (scenario === "already published") git("update-ref", "refs/remotes/origin/main", main);
    const head = git("rev-parse", "HEAD");

    if (action === "Undo") await undo(target);
    else await drop(target);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalled();
    expect(git("rev-parse", "HEAD", "topic")).toBe(head + "\n" + topic);
    expect(git("status", "--porcelain")).toBe("");
});

it("keeps a second branch unchanged on Drop Commit when Git rebase.updateRefs is enabled", async () => {
    const removed = commit("b", "B");
    const other = commit("c", "C");
    git("branch", "other");
    commit("d", "D");
    git("config", "rebase.updateRefs", "true");
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce("Drop" as never);

    await drop(removed);
    expect(git("branch", "--show-current")).toBe("main");
    expect(git("log", "--format=%s", "main")).toBe("D\nC\nA");
    expect(git("rev-parse", "other")).toBe(other);
});

it.each(["branch", "HEAD", "remote tracking ref"])("rechecks %s after Undo Commit confirmation", async changed => {
    const target = commit("b", "B");
    let expected = target;
    vi.mocked(vscode.window.showWarningMessage).mockImplementationOnce(async () => {
        if (changed === "branch") git("switch", "-qc", "other");
        if (changed === "HEAD") expected = commit("c", "C");
        if (changed === "remote tracking ref") git("update-ref", "refs/remotes/origin/main", target);
        return "Undo" as never;
    });

    await undo(target);
    expect(git("rev-parse", "HEAD", "main")).toBe(expected + "\n" + expected);
    expect(git("branch", "--show-current")).toBe(changed === "branch" ? "other" : "main");
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalled();
});

it.each(["continue", "abort"])("protects a rebase resolution from rollback until %s", async action => {
    git("switch", "-qc", "topic");
    commit("base", "incoming");
    git("switch", "-q", "main");
    commit("base", "local");
    expect(() => git("rebase", "topic")).toThrow();
    writeFileSync(join(root, "base"), "resolved");
    git("add", "base");
    writeFileSync(join(root, "notes"), "untracked");
    const status = git("status", "--porcelain");
    const index = git("write-tree");

    expect(await gitOps.getConflictOperation()).toBe("rebase");
    await expect(gitOps.rollbackFiles(["base", "notes"])).rejects.toThrow("A rebase is in progress");
    await expect(gitOps.rollbackAll()).rejects.toThrow("A rebase is in progress");
    expect(git("status", "--porcelain")).toBe(status);
    expect(git("write-tree")).toBe(index);

    if (action === "continue") await gitOps.continueRebase();
    else await gitOps.abortRebase();
    expect(git("branch", "--show-current")).toBe("main");
    expect(git("show", "HEAD:base")).toBe(action === "continue" ? "resolved" : "local");
    expect(await gitOps.getConflictOperation()).toBeNull();
});
