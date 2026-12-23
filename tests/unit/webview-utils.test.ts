import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Branch, Commit, GitWorktree } from "../../src/types";
import { getAllRepositoriesBranchMenuItems } from "../../src/webviews/react/BranchColumn";
import { renderHighlightedLabel } from "../../src/webviews/react/branch-column/highlight";
import { getBranchMenuItems } from "../../src/webviews/react/branch-column/menu";
import { buildPrefixTree, buildRemoteGroups } from "../../src/webviews/react/branch-column/treeModel";
import {
    BRANCH_ACTION_VALUES,
    COMMIT_ACTION_VALUES,
    isBranchAction,
    isCommitAction,
} from "../../src/webviews/react/commitGraphTypes";
import { getCommitMenuItems } from "../../src/webviews/react/commit-list/commitMenu";
import { buildFileTree, collectDirPaths, countFiles } from "../../src/webviews/react/shared/fileTree";
import { isTestFilePath } from "../../src/webviews/react/shared/utils";

function makeBranch(overrides: Partial<Branch> = {}): Branch {
    return {
        name: "main",
        hash: "abc1234",
        isRemote: false,
        isCurrent: false,
        ahead: 0,
        behind: 0,
        ...overrides,
    };
}

function makeCommit(overrides: Partial<Commit> = {}): Commit {
    return {
        hash: "abcdef1234567890",
        shortHash: "abcdef1",
        message: "feat: message",
        author: "Mahesh",
        email: "mahesh@example.com",
        date: "2026-02-19T00:00:00Z",
        parentHashes: ["1234abcd"],
        refs: [],
        ...overrides,
    };
}

describe("branch menu", () => {
    it("builds current-branch menu without delete and with push/rename actions", () => {
        const items = getBranchMenuItems(makeBranch({ isCurrent: true, name: "main" }), "main", {
            checkedOutWorktree: { path: "/repo", branch: "main", detached: false },
        });
        const actions = items.filter((item) => !item.separator).map((item) => item.action);
        expect(actions).toContain("newBranchFrom");
        expect(actions).toContain("newWorktreeFrom");
        expect(actions.indexOf("newWorktreeFrom")).toBe(actions.indexOf("newBranchFrom") + 1);
        expect(actions).toContain("updateBranch");
        expect(actions).toContain("pushBranch");
        expect(actions).toContain("renameBranch");
        expect(actions).not.toContain("deleteBranch");
        expect(actions).not.toContain("openWorktree");
        expect(items[0].action).toBe("newBranchFrom");
    });

    it("builds non-current local branch menu with worktree action next to new branch", () => {
        const items = getBranchMenuItems(makeBranch({ name: "feature/demo" }), "main");
        const actions = items.filter((item) => !item.separator).map((item) => item.action);
        expect(actions).toContain("newBranchFrom");
        expect(actions).toContain("newWorktreeFrom");
        expect(actions.indexOf("newWorktreeFrom")).toBe(actions.indexOf("newBranchFrom") + 1);
    });

    it("replaces checkout-only actions with open worktree for checked-out local branches", () => {
        const checkedOutWorktree: GitWorktree = {
            path: "/repo-feature",
            branch: "feature/demo",
            detached: false,
        };
        const items = getBranchMenuItems(makeBranch({ name: "feature/demo" }), "main", {
            checkedOutWorktree,
        });
        const actions = items.filter((item) => !item.separator).map((item) => item.action);
        expect(actions[0]).toBe("openWorktree");
        expect(actions).toContain("newWorktreeFrom");
        expect(actions).not.toContain("checkout");
        expect(actions).not.toContain("checkoutAndRebase");
        expect(actions).not.toContain("updateBranch");
    });

    it("builds remote-branch menu with delete and without rename/push", () => {
        const items = getBranchMenuItems(
            makeBranch({ name: "origin/feature/test", isRemote: true }),
            "main",
        );
        const actions = items.filter((item) => !item.separator).map((item) => item.action);
        expect(actions).toContain("newWorktreeFrom");
        expect(actions).toContain("deleteBranch");
        expect(actions).not.toContain("pushBranch");
        expect(actions).not.toContain("renameBranch");
    });

    it("trims long branch names in menu labels", () => {
        const veryLong = "feature/super-long-branch-name-that-should-be-trimmed-in-menu";
        const items = getBranchMenuItems(makeBranch({ name: veryLong }), "main");
        const newBranchFrom = items.find((item) => item.action === "newBranchFrom");
        expect(newBranchFrom?.label).not.toContain(veryLong);
        const untrimmedLabel = `New Branch from '${veryLong}'...`;
        expect((newBranchFrom?.label ?? "").length).toBeLessThan(untrimmedLabel.length);
    });

    it("keeps update and push in all-repositories local branch menus", () => {
        const items = getAllRepositoriesBranchMenuItems(makeBranch({ name: "feature/demo" }), "main");
        const actions = items.filter((item) => !item.separator).map((item) => item.action);
        expect(actions).toContain("checkout");
        expect(actions).toContain("updateBranch");
        expect(actions).toContain("pushBranch");
        expect(actions).not.toContain("openWorktree");
        expect(actions).not.toContain("newWorktreeFrom");
    });

    it("omits local-only push/update actions from all-repositories remote branch menus", () => {
        const items = getAllRepositoriesBranchMenuItems(
            makeBranch({ name: "origin/feature/demo", isRemote: true, remote: "origin" }),
            "main",
        );
        const actions = items.filter((item) => !item.separator).map((item) => item.action);
        expect(actions).toContain("checkout");
        expect(actions).not.toContain("updateBranch");
        expect(actions).not.toContain("pushBranch");
        expect(actions).not.toContain("openWorktree");
        expect(actions).not.toContain("newWorktreeFrom");
    });
});

describe("tree model", () => {
    it("builds a prefix tree with folders and leaf branches", () => {
        const tree = buildPrefixTree([
            makeBranch({ name: "main" }),
            makeBranch({ name: "feature/ui/list" }),
            makeBranch({ name: "feature/api" }),
        ]);

        expect(tree.some((node) => node.branch?.name === "main")).toBe(true);
        const featureFolder = tree.find((node) => node.label === "feature");
        expect(featureFolder).toBeTruthy();
        expect(featureFolder?.children.length).toBeGreaterThan(0);
    });

    it("groups remotes and strips the matching group remote prefix", () => {
        const groups = buildRemoteGroups([
            makeBranch({ name: "origin/feature/a", isRemote: true, remote: "origin" }),
            makeBranch({ name: "upstream/main", isRemote: true, remote: "upstream" }),
        ]);

        expect(groups.has("origin")).toBe(true);
        expect(groups.has("upstream")).toBe(true);
        const originTree = groups.get("origin")?.tree ?? [];
        expect(originTree[0]?.label).toBe("feature");
    });

    it("falls back to stripping first segment when remote metadata differs from name", () => {
        const groups = buildRemoteGroups([
            makeBranch({ name: "origin/feature/x", isRemote: true, remote: "upstream" }),
        ]);
        const upstreamTree = groups.get("upstream")?.tree ?? [];
        expect(upstreamTree[0]?.label).toBe("feature");
    });
});

describe("highlight rendering", () => {
    it("returns plain label when search needle is empty", () => {
        expect(renderHighlightedLabel("feature/main", "")).toBe("feature/main");
    });

    it("highlights case-insensitive matches and escapes regex characters", () => {
        const node = React.createElement(
            React.Fragment,
            null,
            renderHighlightedLabel("feature/right+click", "RIGHT+"),
        );
        const html = renderToStaticMarkup(node);
        expect(html).toContain("<mark");
        expect(html.toLowerCase()).toContain("right+");
    });
});

describe("commit menu", () => {
    it("disables history-rewrite actions for pushed merge commits", () => {
        const mergeCommit = makeCommit({ parentHashes: ["a", "b"] });
        const items = getCommitMenuItems(mergeCommit, false);
        const pushUpToHere = items.find((item) => item.action === "pushAllUpToHere");
        const undo = items.find((item) => item.action === "undoCommit");
        const edit = items.find((item) => item.action === "editCommitMessage");
        const drop = items.find((item) => item.action === "dropCommit");
        const rebase = items.find((item) => item.action === "interactiveRebaseFromHere");
        expect(pushUpToHere?.disabled).toBe(true);
        expect(undo?.disabled).toBe(true);
        expect(edit?.disabled).toBe(true);
        expect(drop?.disabled).toBe(true);
        expect(rebase?.disabled).toBe(true);
    });

    it("enables actions for unpushed non-merge commits", () => {
        const items = getCommitMenuItems(makeCommit({ parentHashes: ["parent"] }), true);
        const disabledActions = items
            .filter((item) => !item.separator && item.disabled)
            .map((item) => item.action);
        expect(disabledActions).toEqual(["openInBrowser"]);
    });

    it("keeps checkout revision action in commit menu", () => {
        const items = getCommitMenuItems(makeCommit(), true);
        const checkoutRevision = items.find((item) => item.action === "checkoutRevision");
        const pushUpToHere = items.find((item) => item.action === "pushAllUpToHere");
        expect(checkoutRevision).toBeDefined();
        expect(pushUpToHere).toBeDefined();
        expect(items.some((item) => item.action === "checkoutMain")).toBe(false);
    });
});

describe("commit graph action typing guards", () => {
    it("accepts all known branch and commit actions", () => {
        for (const action of BRANCH_ACTION_VALUES) {
            expect(isBranchAction(action)).toBe(true);
        }
        for (const action of COMMIT_ACTION_VALUES) {
            expect(isCommitAction(action)).toBe(true);
        }
    });

    it("rejects unknown actions", () => {
        expect(isBranchAction("unknown")).toBe(false);
        expect(isCommitAction("unknown")).toBe(false);
    });
});

describe("shared file tree helpers", () => {
    const files = [
        { path: "src/index.ts", status: "M", staged: false, additions: 1, deletions: 0 },
        { path: "src/utils/math.ts", status: "A", staged: false, additions: 3, deletions: 0 },
        { path: "README.md", status: "M", staged: false, additions: 0, deletions: 1 },
    ];

    it("builds nested folder/file structure", () => {
        const tree = buildFileTree(files);
        expect(tree.some((entry) => entry.type === "folder" && entry.name === "src")).toBe(true);
        expect(tree.some((entry) => entry.type === "file" && entry.file.path === "README.md")).toBe(
            true,
        );
    });

    it("handles root-level files without creating folder entries", () => {
        const rootOnly = [
            { path: "README.md", status: "M", staged: false, additions: 1, deletions: 0 },
            { path: "LICENSE", status: "A", staged: false, additions: 1, deletions: 0 },
        ];
        const tree = buildFileTree(rootOnly);
        expect(tree.every((entry) => entry.type === "file")).toBe(true);
        expect(collectDirPaths(tree)).toEqual([]);
        expect(countFiles(tree)).toBe(2);
    });

    it("collects directory paths recursively with accumulator support", () => {
        const tree = buildFileTree(files);
        const acc: string[] = ["existing"];
        const dirs = collectDirPaths(tree, acc);
        expect(dirs).toBe(acc);
        expect(dirs).toContain("existing");
        expect(dirs).toContain("src");
        expect(dirs).toContain("src/utils");
    });

    it("counts file leaves correctly", () => {
        const tree = buildFileTree(files);
        expect(countFiles(tree)).toBe(3);
    });

    it("compacts single-child directory chains without direct files", () => {
        const compactTree = buildFileTree([
            {
                path: "yudao-module-mall/yudao-module-trade/src/main/java/cn/iocoder/App.java",
                status: "M",
                staged: false,
                additions: 1,
                deletions: 0,
            },
            {
                path: "yudao-module-mall/yudao-module-trade/src/main/java/cn/iocoder/service/Order.java",
                status: "M",
                staged: false,
                additions: 1,
                deletions: 0,
            },
        ]);

        expect(compactTree).toHaveLength(1);
        expect(compactTree[0]).toMatchObject({
            type: "folder",
            name: "yudao-module-mall/yudao-module-trade/src/main/java/cn/iocoder",
            path: "yudao-module-mall/yudao-module-trade/src/main/java/cn/iocoder",
        });
        expect(collectDirPaths(compactTree)).toEqual([
            "yudao-module-mall/yudao-module-trade/src/main/java/cn/iocoder",
            "yudao-module-mall/yudao-module-trade/src/main/java/cn/iocoder/service",
        ]);
        expect(countFiles(compactTree)).toBe(2);
    });
});

describe("shared path helpers", () => {
    it("detects common test file names", () => {
        expect(isTestFilePath("Admin/click_sta_client_version_test.go")).toBe(true);
        expect(isTestFilePath("src/button.test.tsx")).toBe(true);
        expect(isTestFilePath("src/button.spec.ts")).toBe(true);
        expect(isTestFilePath("tests/api_test.py")).toBe(true);
        expect(isTestFilePath("tests/test_api.py")).toBe(true);
        expect(isTestFilePath("src/tree_token_sta.go")).toBe(false);
        expect(isTestFilePath("src/contest_rules.ts")).toBe(false);
    });
});
