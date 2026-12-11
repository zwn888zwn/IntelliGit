// @vitest-environment jsdom

import React, { act, useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Branch, Commit, RepositoryContextInfo } from "../../src/types";
import { BranchColumn } from "../../src/webviews/react/BranchColumn";
import { CommitList } from "../../src/webviews/react/CommitList";
import { BranchPopupOverlay } from "../../src/webviews/react/branch-column/components/BranchPopupOverlay";
import { WorktreesDialog } from "../../src/webviews/react/branch-column/components/WorktreesDialog";
import { CommitRow } from "../../src/webviews/react/commit-list/CommitRow";
import { useDragResize } from "../../src/webviews/react/commit-panel/hooks/useDragResize";
import { ContextMenu } from "../../src/webviews/react/shared/components/ContextMenu";
import { flush, initReactDomTestEnvironment, mount, unmount } from "./utils/reactDomTestUtils";

const mockVscodeApi = vi.hoisted(() => ({
    postMessage: vi.fn(),
    getState: vi.fn((): unknown => undefined),
    setState: vi.fn(),
}));

vi.mock("../../src/webviews/react/shared/vscodeApi", () => ({
    getVsCodeApi: () => mockVscodeApi,
}));

initReactDomTestEnvironment();

describe("low coverage components", () => {
    it("WorktreesDialog creates worktrees for the selected repository", async () => {
        const onCreate = vi.fn();
        const onOpen = vi.fn();
        const onDelete = vi.fn();
        const repositories: RepositoryContextInfo[] = [
            {
                repoId: "server",
                name: "xndmwaterServer",
                root: "/repos/xndmwaterServer",
                color: "#00bcd4",
            },
            {
                repoId: "web",
                name: "xnmdwaterWeb",
                root: "/repos/xnmdwaterWeb",
                color: "#4caf50",
            },
        ];

        const { root, container } = mount(
            <WorktreesDialog
                repository={repositories[0]}
                repositories={repositories}
                allRepositories={true}
                repositoryCount={repositories.length}
                items={[
                    {
                        repoRoot: repositories[0].root,
                        repositoryName: repositories[0].name,
                        repositoryRoot: repositories[0].root,
                        repositoryColor: repositories[0].color,
                        worktree: {
                            path: repositories[0].root,
                            branch: "main",
                            detached: false,
                        },
                    },
                    {
                        repoRoot: repositories[1].root,
                        repositoryName: repositories[1].name,
                        repositoryRoot: repositories[1].root,
                        repositoryColor: repositories[1].color,
                        worktree: {
                            path: "/repos/xnmdwaterWeb-feature",
                            marker: "checkout-identity",
                            branch: "feature/demo",
                            detached: false,
                        },
                    },
                ]}
                onCreate={onCreate}
                onOpen={onOpen}
                onDelete={onDelete}
                onClose={vi.fn()}
            />,
        );

        const repoSelect = document.querySelector(
            'select[aria-label="Filter worktrees by repository"]',
        ) as HTMLSelectElement;
        expect(repoSelect).toBeTruthy();
        expect(document.body.textContent).toContain("2 repositories");
        expect(document.body.textContent).toContain("xnmdwaterWeb");

        const newWorktreeButton = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "New Worktrees...",
        ) as HTMLButtonElement;
        expect(newWorktreeButton).toBeTruthy();
        expect(repoSelect.value).toBe("");
        expect(document.querySelectorAll('[role="row"]')).toHaveLength(2);
        act(() => { newWorktreeButton.click(); });
        expect(onCreate).toHaveBeenLastCalledWith(undefined);

        act(() => {
            repoSelect.value = repositories[1].root;
            repoSelect.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await flush();

        expect(document.querySelectorAll('[role="row"]')).toHaveLength(1);
        expect(document.querySelector('[role="row"]')?.textContent).toContain("/repos/xnmdwaterWeb-feature");
        expect(newWorktreeButton.textContent?.trim()).toBe("New Worktree...");

        act(() => {
            newWorktreeButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onCreate).toHaveBeenCalledWith(repositories[1].root);

        const webRow = Array.from(document.querySelectorAll('[role="row"]')).find((row) =>
            row.textContent?.includes("/repos/xnmdwaterWeb-feature"),
        ) as HTMLElement;
        expect(webRow).toBeTruthy();
        expect(webRow.querySelector('[data-worktree-field="branch"]')?.textContent).toBe("feature/demo");
        expect(webRow.querySelector('[data-worktree-field="path"]')?.textContent).toBe("/repos/xnmdwaterWeb-feature");

        const rowButtons = Array.from(webRow.querySelectorAll("button"));
        act(() => {
            rowButtons
                .find((button) => button.textContent?.trim() === "Open")
                ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onOpen).toHaveBeenCalledWith({
            repoRoot: repositories[1].root, path: "/repos/xnmdwaterWeb-feature", marker: "checkout-identity",
        });

        act(() => {
            rowButtons
                .find((button) => button.textContent?.trim() === "Delete...")
                ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await flush();
        const deleteButton = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Delete Worktree",
        ) as HTMLButtonElement;
        act(() => {
            deleteButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onDelete).toHaveBeenCalledWith(
            repositories[1].root,
            "/repos/xnmdwaterWeb-feature",
            "checkout-identity",
        );

        unmount(root, container);
    });

    it("WorktreesDialog navigates, filters, and opens the selected worktree", async () => {
        const onOpen = vi.fn();
        const repositories: RepositoryContextInfo[] = [
            {
                repoId: "alpha",
                name: "Alpha",
                root: "/repos/alpha",
                color: "#00bcd4",
            },
            {
                repoId: "beta",
                name: "Beta",
                root: "/repos/beta",
                color: "#4caf50",
            },
        ];
        const items = [
            {
                repoRoot: "/repos/alpha",
                repositoryName: "Alpha",
                repositoryRoot: "/repos/alpha",
                worktree: {
                    path: "/repos/alpha",
                    branch: "main",
                    detached: false,
                },
            },
            {
                repoRoot: "/repos/alpha",
                repositoryName: "Alpha",
                repositoryRoot: "/repos/alpha",
                worktree: {
                    path: "/repos/alpha-feature",
                    branch: "feature/ui",
                    detached: false,
                },
            },
            {
                repoRoot: "/repos/beta",
                repositoryName: "Beta",
                repositoryRoot: "/repos/beta",
                worktree: {
                    path: "/repos/beta-release",
                    branch: "release/2026",
                    detached: false,
                },
            },
        ];
        const { root, container } = mount(
            <WorktreesDialog
                repository={repositories[0]}
                repositories={repositories}
                allRepositories={true}
                repositoryCount={repositories.length}
                items={items}
                onOpen={onOpen}
                onDelete={vi.fn()}
                onClose={vi.fn()}
            />,
        );

        const searchInput = document.querySelector(
            'input[aria-label="Search worktrees"]',
        ) as HTMLInputElement;
        const rows = () => Array.from(document.querySelectorAll('[role="row"]')) as HTMLElement[];
        expect(document.querySelector('[role="grid"][aria-label="Worktree list"]')).toBeTruthy();
        expect(rows()[0].getAttribute("aria-selected")).toBe("true");

        expect(rows()[0].querySelector('[aria-label="Current worktree"] svg')).toBeTruthy();
        expect(rows()[1].querySelector('[aria-label="Current worktree"]')).toBeNull();
        const req = mockVscodeApi.postMessage.mock.calls.map(([message]) => message).reverse()
            .find(message => message.type === "getWorktreeChats");
        const threadId = "00000000-0000-0000-0000-000000000123";
        const summaries = { "/repos/beta-release": { count: 2, threadId, title: "Fix export" } };
        const reply = (requestId: number) => window.dispatchEvent(new MessageEvent("message", {
            data: { type: "worktreeChats", requestId, summaries },
        }));
        act(() => { reply(req.requestId - 1); });
        expect(document.querySelector('[title="Fix export"]')).toBeNull();
        act(() => { reply(req.requestId); });
        expect(rows()[0].querySelector('[title="Fix export"]')).toBeNull();
        const chatRow = rows().find(row => row.textContent?.includes("/repos/beta-release"))!;
        act(() => { chatRow.querySelector<HTMLButtonElement>('[title="Fix export"]')!.click(); });
        expect(onOpen).toHaveBeenLastCalledWith({
            repoRoot: "/repos/beta", path: "/repos/beta-release", codexAction: "resumeCodex", resumeTarget: { threadId },
        });
        act(() => { chatRow.querySelector<HTMLButtonElement>('[aria-label="Choose from 2 Codex chats"]')!.click(); });
        expect(onOpen).toHaveBeenLastCalledWith({
            repoRoot: "/repos/beta", path: "/repos/beta-release", codexAction: "resumeCodex", resumeTarget: "picker",
        });

        act(() => {
            searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        });
        await flush();
        act(() => {
            searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        });
        await flush();
        act(() => {
            searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        expect(onOpen).toHaveBeenCalledWith({ repoRoot: "/repos/beta", path: "/repos/beta-release" });

        onOpen.mockClear();
        act(() => {
            const valueSetter = Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                "value",
            )?.set;
            valueSetter?.call(searchInput, "bEtA RELEASE /repos/beta-release");
            searchInput.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await flush();
        expect(rows()).toHaveLength(1);
        expect(rows()[0].getAttribute("aria-selected")).toBe("true");
        for (const [label, action] of [["Open in Codex", "openInCodex"], ["Resume Codex", "resumeCodex"]]) {
            act(() => { rows()[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
            const dialog = document.querySelector('section[aria-label="Worktrees"]')!;
            // Same stacking context as the dialog, outside its overflow clipping.
            expect(document.querySelector('[role="menu"]')?.parentElement).toBe(dialog.parentElement);
            const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
                .find(element => element.textContent === label);
            expect(item).toBeDefined();
            act(() => { item!.click(); });
            expect(onOpen).toHaveBeenLastCalledWith({
                repoRoot: "/repos/beta", path: "/repos/beta-release", codexAction: action,
            });
        }
        act(() => {
            searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        expect(onOpen).toHaveBeenCalledWith({ repoRoot: "/repos/beta", path: "/repos/beta-release" });

        onOpen.mockClear();
        act(() => {
            const valueSetter = Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                "value",
            )?.set;
            valueSetter?.call(searchInput, "does-not-exist");
            searchInput.dispatchEvent(new Event("input", { bubbles: true }));
            searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        await flush();
        expect(rows()).toHaveLength(0);
        expect(onOpen).not.toHaveBeenCalled();

        unmount(root, container);
    });

    it("WorktreesDialog falls back to the first remaining row after a selected row is removed", async () => {
        const onOpen = vi.fn();
        const repository: RepositoryContextInfo = {
            repoId: "alpha",
            name: "Alpha",
            root: "/repos/alpha",
            color: "#00bcd4",
        };
        const firstItem = {
            repoRoot: repository.root,
            repositoryName: repository.name,
            repositoryRoot: repository.root,
            worktree: { path: repository.root, branch: "main", detached: false },
        };
        const selectedItem = {
            repoRoot: repository.root,
            repositoryName: repository.name,
            repositoryRoot: repository.root,
            worktree: { path: "/repos/alpha-feature", branch: "feature/ui", detached: false },
        };
        const { root, container } = mount(
            <WorktreesDialog
                repository={repository}
                items={[firstItem, selectedItem]}
                onOpen={onOpen}
                onDelete={vi.fn()}
                onClose={vi.fn()}
            />,
        );
        const searchInput = document.querySelector(
            'input[aria-label="Search worktrees"]',
        ) as HTMLInputElement;
        act(() => {
            searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        });
        await flush();
        expect(Array.from(document.querySelectorAll('[role="row"]'))[1].getAttribute("aria-selected")).toBe(
            "true",
        );

        act(() => {
            root.render(
                <WorktreesDialog
                    repository={repository}
                    items={[firstItem]}
                    onOpen={onOpen}
                    onDelete={vi.fn()}
                    onClose={vi.fn()}
                />,
            );
        });
        await flush();
        const remainingRow = document.querySelector('[role="row"]') as HTMLElement;
        expect(remainingRow.getAttribute("aria-selected")).toBe("true");
        act(() => {
            searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        expect(onOpen).toHaveBeenCalledWith({ repoRoot: repository.root, path: repository.root });

        unmount(root, container);
    });

    it("BranchPopupOverlay opens repository submenus with repository branch state", async () => {
        const repositories: RepositoryContextInfo[] = [
            {
                repoId: "pic",
                name: "PicMath",
                root: "/repos/PicMath",
                color: "#ff5722",
            },
            {
                repoId: "ios",
                name: "IosLatex",
                root: "/repos/IosLatex",
                color: "#8bc34a",
            },
        ];
        const currentBranches: Branch[] = [
            {
                name: "pic-current",
                hash: "abc1234",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
        ];
        const iosBranches: Branch[] = [
            {
                name: "ios-current",
                hash: "def5678",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
            {
                name: "ios-other",
                hash: "9876def",
                isRemote: false,
                isCurrent: false,
                ahead: 0,
                behind: 0,
            },
        ];
        const onOpenBranchMenu = vi.fn();
        const { root, container } = mount(
            <BranchPopupOverlay
                branches={currentBranches}
                repositories={repositories}
                repository={repositories[0]}
                repositoryBranches={{
                    [repositories[0].root]: currentBranches,
                    [repositories[1].root]: iosBranches,
                }}
                repositoryTags={{
                    [repositories[0].root]: [],
                    [repositories[1].root]: [],
                }}
                onTopAction={vi.fn()}
                onOpenBranchMenu={onOpenBranchMenu}
                onClose={vi.fn()}
            />,
        );

        const iosRow = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.includes("IosLatex"),
        ) as HTMLElement;
        expect(iosRow).toBeTruthy();

        act(() => {
            iosRow.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
        });
        await flush();
        expect(document.body.textContent).not.toContain("Recent Branches in IosLatex");

        act(() => {
            iosRow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await flush();

        expect(document.body.textContent).toContain("Recent Branches in IosLatex");
        expect(document.body.textContent).toContain("pic-current");
        expect(document.body.textContent).toContain("ios-current");
        expect(document.body.textContent).toContain("ios-other");

        const iosCurrent = Array.from(document.querySelectorAll("button")).filter(
            (button) => button.textContent?.includes("ios-current"),
        ).at(-1) as HTMLElement;
        expect(iosCurrent.getAttribute("data-selected")).toBe("true");

        const iosOther = Array.from(document.querySelectorAll("button")).filter(
            (button) => button.textContent?.includes("ios-other"),
        ).at(-1) as HTMLElement;
        act(() => {
            iosOther.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        });
        await flush();
        expect(iosCurrent.getAttribute("data-selected")).toBe("false");
        expect(iosOther.getAttribute("data-selected")).toBe("true");

        const iosBranch = Array.from(document.querySelectorAll("button")).filter(
            (button) => button.textContent?.includes("ios-current"),
        ).at(-1) as HTMLElement;
        act(() => {
            iosBranch.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onOpenBranchMenu).toHaveBeenCalledWith(
            iosBranches[0],
            "/repos/IosLatex",
            expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
        );

        unmount(root, container);
    });

    it("BranchColumn opens branch actions from multi-repository popup submenus", async () => {
        const repositories: RepositoryContextInfo[] = [
            {
                repoId: "pic",
                name: "PicMath",
                root: "/repos/PicMath",
                color: "#ff5722",
            },
            {
                repoId: "ios",
                name: "IosLatex",
                root: "/repos/IosLatex",
                color: "#8bc34a",
            },
        ];
        const picBranches: Branch[] = [
            {
                name: "pic-current",
                hash: "abc1234",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
        ];
        const iosBranches: Branch[] = [
            {
                name: "ios-current",
                hash: "def5678",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
        ];
        const onBranchAction = vi.fn();
        const { root, container } = mount(
            <BranchColumn
                branches={picBranches}
                repositories={repositories}
                repository={repositories[0]}
                repositoryBranches={{
                    [repositories[0].root]: picBranches,
                    [repositories[1].root]: iosBranches,
                }}
                repositoryTags={{
                    [repositories[0].root]: [],
                    [repositories[1].root]: [],
                }}
                selectedBranch={null}
                openPopupRequest={{ seq: 1 }}
                onSelectBranch={vi.fn()}
                onBranchAction={onBranchAction}
            />,
        );
        await flush();

        const iosRow = Array.from(
            document.querySelectorAll(".intelligit-branch-popup-row"),
        ).find((button) => button.textContent?.includes("IosLatex")) as HTMLElement;
        act(() => {
            iosRow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await flush();

        const iosCurrent = Array.from(document.querySelectorAll("button"))
            .filter((button) => button.textContent?.includes("ios-current"))
            .at(-1) as HTMLElement;
        act(() => {
            iosCurrent.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await flush();

        expect(document.body.textContent).toContain("Recent Branches in IosLatex");
        const pushItem = Array.from(document.querySelectorAll(".intelligit-context-item")).find(
            (item) => item.textContent?.includes("Push"),
        ) as HTMLElement;
        expect(pushItem).toBeTruthy();
        act(() => {
            pushItem.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onBranchAction).toHaveBeenCalledWith(
            "pushBranch",
            "ios-current",
            "/repos/IosLatex",
            undefined,
        );

        unmount(root, container);
    });

    it("BranchColumn switches repositories and collapses the compact project list", () => {
        const repositories: RepositoryContextInfo[] = [
            {
                repoId: "pic",
                name: "PicMath",
                root: "/repos/PicMath",
                color: "#ff5722",
            },
            {
                repoId: "ios",
                name: "IosLatex",
                root: "/repos/IosLatex",
                color: "#8bc34a",
            },
        ];
        const picBranches: Branch[] = [
            {
                name: "pic-current",
                hash: "abc1234",
                isRemote: false,
                isCurrent: true,
                ahead: 1,
                behind: 2,
            },
        ];
        const iosBranches: Branch[] = [
            {
                name: "ios-current",
                hash: "def5678",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
        ];
        const onBranchPopupAction = vi.fn();
        const onBranchAction = vi.fn();
        const onOpenWorktree = vi.fn();
        const { root, container } = mount(
            <BranchColumn
                branches={picBranches}
                repositories={repositories}
                repository={repositories[0]}
                repositoryBranches={{
                    [repositories[0].root]: picBranches,
                    [repositories[1].root]: iosBranches,
                }}
                selectedBranch={null}
                onSelectBranch={vi.fn()}
                onOpenWorktree={onOpenWorktree}
                onBranchAction={onBranchAction}
                onBranchPopupAction={onBranchPopupAction}
            />,
        );

        const picRow = container.querySelector(
            'button[aria-label="Switch to repository PicMath"]',
        ) as HTMLButtonElement;
        const iosRow = container.querySelector(
            'button[aria-label="Switch to repository IosLatex"]',
        ) as HTMLButtonElement;
        expect(picRow.dataset.selected).toBe("true");
        expect(picRow.getAttribute("aria-current")).toBe("true");
        expect(iosRow.dataset.selected).toBe("false");
        expect(iosRow.getAttribute("aria-current")).toBeNull();
        expect(picRow.textContent).toContain("PicMath");
        expect(picRow.title).toContain("Branch: pic-current");
        expect(picRow.querySelector(".branch-track-push")?.textContent).toBe("⬆1");
        expect(picRow.querySelector(".branch-track-pull")?.textContent).toBe("⬇2");
        expect(iosRow.textContent).toContain("IosLatex");
        expect(iosRow.title).toContain("/repos/IosLatex\nBranch: ios-current");
        expect(iosRow.querySelector(".branch-track-push")).toBeNull();
        expect(iosRow.querySelector(".branch-track-pull")).toBeNull();

        act(() => {
            picRow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(picRow.getAttribute("aria-current")).toBe("true");
        expect(container.textContent).toContain("HEAD");
        expect(onBranchPopupAction).toHaveBeenCalledWith("switchRepository", "/repos/PicMath");
        onBranchPopupAction.mockClear();

        act(() => {
            iosRow.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 120,
                    clientY: 40,
                }),
            );
        });
        const newBranchItem = Array.from(
            document.querySelectorAll(".intelligit-context-item"),
        ).find((item) => item.textContent?.includes("New Branch from 'ios-current'"));
        expect(newBranchItem).toBeTruthy();
        const pushItem = Array.from(document.querySelectorAll(".intelligit-context-item")).find(
            (item) => item.textContent?.includes("Push"),
        ) as HTMLElement;
        act(() => {
            pushItem.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onBranchAction).toHaveBeenCalledWith(
            "pushBranch",
            "ios-current",
            "/repos/IosLatex",
            undefined,
        );

        for (const [label, action] of [["Open in Codex", "openInCodex"], ["Resume Codex", "resumeCodex"]]) {
            act(() => { iosRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
            const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
                .find(element => element.textContent === label);
            act(() => { item!.click(); });
            expect(onOpenWorktree).toHaveBeenLastCalledWith({ repoRoot: "/repos/IosLatex", path: "/repos/IosLatex", codexAction: action });
            expect(onBranchPopupAction).not.toHaveBeenCalled();
        }

        act(() => {
            iosRow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onBranchPopupAction).toHaveBeenCalledTimes(1);
        expect(onBranchPopupAction).toHaveBeenCalledWith(
            "switchRepository",
            "/repos/IosLatex",
        );

        act(() => {
            container.querySelector<HTMLButtonElement>('[aria-label="Collapse projects"]')!.click();
        });
        expect(container.querySelector('[aria-label="Repositories"]')).toBeNull();
        expect(container.querySelector('[aria-label="Search branches"]')).toBeTruthy();
        expect(container.querySelector('[aria-label="Expand projects"]')?.textContent).toContain("PicMath");
        act(() => {
            container.querySelector<HTMLButtonElement>('[aria-label="Expand projects"]')!.click();
        });
        expect(container.querySelector('[aria-label="Repositories"]')).toBeTruthy();

        unmount(root, container);
    });

    it("BranchColumn keeps the repository switcher hidden for one repository", () => {
        const repository: RepositoryContextInfo = {
            repoId: "pic",
            name: "PicMath",
            root: "/repos/PicMath",
            color: "#ff5722",
        };
        const onOpenWorktree = vi.fn();
        const { root, container } = mount(
            <BranchColumn
                branches={[]}
                repositories={[repository]}
                repository={repository}
                selectedBranch={null}
                onSelectBranch={vi.fn()}
                onOpenWorktree={onOpenWorktree}
                onBranchAction={vi.fn()}
            />,
        );

        expect(container.querySelector('[aria-label="Repositories"]')).toBeNull();

        act(() => { container.querySelector<HTMLButtonElement>('[aria-label="Repository actions"]')!.click(); });
        const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
            .find(element => element.textContent === "Open in Codex");
        act(() => { item!.click(); });
        expect(onOpenWorktree).toHaveBeenCalledWith({ repoRoot: repository.root, path: repository.root, codexAction: "openInCodex" });

        unmount(root, container);
    });

    it("BranchColumn shows update and push actions for common local branches", async () => {
        const repositories: RepositoryContextInfo[] = [
            {
                repoId: "pic",
                name: "PicMath",
                root: "/repos/PicMath",
                color: "#ff5722",
            },
            {
                repoId: "ios",
                name: "IosLatex",
                root: "/repos/IosLatex",
                color: "#8bc34a",
            },
        ];
        const commonBranches: Branch[] = [
            {
                name: "main",
                upstream: "origin/main",
                hash: "abc1234",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
            {
                name: "origin/main",
                hash: "abc1234",
                isRemote: true,
                isCurrent: false,
                remote: "origin",
                ahead: 0,
                behind: 0,
            },
        ];
        const onBranchAction = vi.fn();
        const { root, container } = mount(
            <BranchColumn
                branches={commonBranches}
                repositories={repositories}
                repository={repositories[0]}
                repositoryBranches={{
                    [repositories[0].root]: commonBranches,
                    [repositories[1].root]: commonBranches,
                }}
                repositoryTags={{
                    [repositories[0].root]: [],
                    [repositories[1].root]: [],
                }}
                selectedBranch={null}
                openPopupRequest={{ seq: 1 }}
                onSelectBranch={vi.fn()}
                onBranchAction={onBranchAction}
            />,
        );
        await flush();

        const commonLocalTitle = Array.from(document.querySelectorAll("button")).find((button) =>
            button.textContent?.includes("Common Local Branches"),
        ) as HTMLElement;
        expect(commonLocalTitle).toBeTruthy();
        act(() => {
            commonLocalTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await flush();

        const commonMain = Array.from(document.querySelectorAll("button")).find(
            (button) => (button as HTMLButtonElement).title === "main\norigin/main",
        ) as HTMLElement;
        expect(commonMain).toBeTruthy();
        act(() => {
            commonMain.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await flush();

        const updateItem = Array.from(document.querySelectorAll(".intelligit-context-item")).find(
            (item) => item.textContent?.includes("Update"),
        ) as HTMLElement;
        const pushItem = Array.from(document.querySelectorAll(".intelligit-context-item")).find(
            (item) => item.textContent?.includes("Push"),
        ) as HTMLElement;
        expect(updateItem).toBeTruthy();
        expect(pushItem).toBeTruthy();
        act(() => {
            pushItem.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onBranchAction).toHaveBeenCalledWith(
            "pushBranch",
            "main",
            "/repos/PicMath",
            true,
        );

        unmount(root, container);
    });

    it("BranchPopupOverlay recent branches prefer local branches before remote branches", async () => {
        const repository: RepositoryContextInfo = {
            repoId: "repo",
            name: "Repo",
            root: "/repos/Repo",
            color: "#ff5722",
        };
        const branches: Branch[] = [
            {
                name: "origin/recent-remote",
                hash: "r1",
                isRemote: true,
                isCurrent: false,
                ahead: 0,
                behind: 0,
            },
            {
                name: "recent-local",
                hash: "l1",
                isRemote: false,
                isCurrent: false,
                ahead: 0,
                behind: 0,
            },
            {
                name: "older-local",
                hash: "l2",
                isRemote: false,
                isCurrent: false,
                ahead: 0,
                behind: 0,
            },
        ];

        const { root, container } = mount(
            <BranchPopupOverlay
                branches={branches}
                repositories={[repository]}
                repository={repository}
                repositoryBranches={{ [repository.root]: branches }}
                repositoryTags={{ [repository.root]: [] }}
                onTopAction={vi.fn()}
                onOpenBranchMenu={vi.fn()}
                onClose={vi.fn()}
            />,
        );

        const text = document.body.textContent ?? "";
        const recentLocalIndex = text.indexOf("recent-local");
        const olderLocalIndex = text.indexOf("older-local");
        const remoteIndex = text.indexOf("origin/recent-remote");

        expect(recentLocalIndex).toBeGreaterThan(-1);
        expect(olderLocalIndex).toBeGreaterThan(-1);
        expect(remoteIndex).toBeGreaterThan(-1);
        expect(recentLocalIndex).toBeLessThan(remoteIndex);
        expect(olderLocalIndex).toBeLessThan(remoteIndex);

        unmount(root, container);
    });

    it("BranchPopupOverlay keeps left labels prioritized over trailing gray text", () => {
        const repository: RepositoryContextInfo = {
            repoId: "repo",
            name: "Repo",
            root: "/repos/Repo",
            color: "#ff5722",
        };
        const branches: Branch[] = [
            {
                name: "wip_ios_135_zwn",
                upstream: "origin/wip_ios_135_zwn_with_a_long_remote_name",
                hash: "abc1234",
                isRemote: false,
                isCurrent: true,
                ahead: 3,
                behind: 0,
            },
        ];

        const { root, container } = mount(
            <BranchPopupOverlay
                branches={branches}
                repositories={[repository]}
                repository={repository}
                repositoryBranches={{ [repository.root]: branches }}
                repositoryTags={{ [repository.root]: [] }}
                onTopAction={vi.fn()}
                onOpenBranchMenu={vi.fn()}
                onClose={vi.fn()}
            />,
        );

        const branchRow = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.includes("wip_ios_135_zwn"),
        ) as HTMLButtonElement;
        expect(branchRow).toBeTruthy();
        expect(branchRow.title).toBe(
            "wip_ios_135_zwn\norigin/wip_ios_135_zwn_with_a_long_remote_name",
        );

        const spans = Array.from(branchRow.querySelectorAll("span"));
        const labelSpan = spans.find((span) => span.textContent?.includes("wip_ios_135_zwn")) as HTMLSpanElement;
        const upstreamSpan = spans.find((span) =>
            span.textContent?.includes("origin/wip_ios_135_zwn_with_a_long_remote_name"),
        ) as HTMLSpanElement;

        expect(labelSpan.style.flex).toBe("0 0 auto");
        expect(upstreamSpan.style.maxWidth).toBe("100%");

        unmount(root, container);
    });

    it("useDragResize updates and clamps height", () => {
        const onResize = vi.fn();
        function Harness(): React.ReactElement {
            const ref = useRef<HTMLDivElement>(null);
            const { height, onMouseDown } = useDragResize(120, 80, ref, {
                maxReservedHeight: 50,
                onResize,
            });
            return (
                <div ref={ref} data-host="1">
                    <span data-height>{height}</span>
                    <div data-handle="1" onMouseDown={onMouseDown} />
                </div>
            );
        }

        const { root, container } = mount(<Harness />);
        const host = container.querySelector("[data-host='1']") as HTMLDivElement;
        Object.defineProperty(host, "clientHeight", { value: 400, configurable: true });

        const handle = container.querySelector("[data-handle='1']") as HTMLElement;
        act(() => {
            handle.dispatchEvent(
                new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientY: 300 }),
            );
            document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientY: 200 }));
            document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        });
        expect(onResize).toHaveBeenCalled();

        act(() => {
            handle.dispatchEvent(
                new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientY: 300 }),
            );
            document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientY: 800 }));
            document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        });
        const heightText = container.querySelector("[data-height]")?.textContent ?? "";
        expect(Number(heightText)).toBeGreaterThanOrEqual(80);

        unmount(root, container);
    });

    it("CommitRow renders compact ref count and handles row events", () => {
        const onSelect = vi.fn();
        const onContextMenu = vi.fn();
        const commit: Commit = {
            hash: "a1b2c3d4",
            shortHash: "a1b2c3d4",
            message: "feat: row coverage",
            author: "Mahesh",
            email: "m@example.com",
            date: "2026-02-19T00:00:00Z",
            parentHashes: ["p1"],
            refs: ["HEAD -> main", "tag:v1.0.0", "origin/main", "feature/demo"],
        };

        const { root, container } = mount(
            <CommitRow
                commit={commit}
                rowLeftOffset={16}
                messageIndent={84}
                isSelected={false}
                isUnpushed={true}
                laneColor="#00ff00"
                onSelect={onSelect}
                onContextMenu={onContextMenu}
            />,
        );

        const branchCount = container.querySelector(
            'span[aria-label*="Branches (3):"][aria-label*="main"][aria-label*="origin/main"][aria-label*="feature/demo"]',
        );
        expect(branchCount).toBeTruthy();
        expect(container.textContent).not.toContain("v1.0.0");
        expect(container.querySelector('[data-ref-kind="tag"]')).toBeTruthy();
        const messageCell = container.querySelector(
            'span[title*="feat: row coverage"]',
        ) as HTMLElement;
        expect(messageCell).toBeTruthy();
        const compactRefCell = container.querySelector(
            'span[title*="Branches: HEAD -> main"]',
        ) as HTMLElement;
        expect(compactRefCell?.getAttribute("title")).toContain("Branches: HEAD -> main");

        const row = container.querySelector("div") as HTMLDivElement;
        act(() => {
            row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            row.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 20,
                    clientY: 20,
                }),
            );
        });
        expect(onSelect).toHaveBeenCalledWith("a1b2c3d4", expect.objectContaining({ type: "click" }));
        expect(onContextMenu).toHaveBeenCalled();

        act(() => {
            root.render(
                <CommitRow
                    commit={commit}
                    rowLeftOffset={16}
                    messageIndent={84}
                    isSelected={true}
                    isUnpushed={false}
                    laneColor="#00ff00"
                    onSelect={onSelect}
                    onContextMenu={onContextMenu}
                />,
            );
        });

        unmount(root, container);
    });

    it.each([
        { hasBranches: false, tags: ["v2.0.2"], inlineLabel: "v2.0.2" },
        { hasBranches: true, tags: ["v2.0.2"], inlineLabel: "main & origin/main" },
        { hasBranches: false, tags: ["release/v1.0.0", "web-game/color-cards/v1.0.0", "production"], inlineLabel: "" },
        { hasBranches: true, tags: ["release/v1.0.0", "web-game/color-cards/v1.0.0", "production"], inlineLabel: "main & origin/main" },
    ])(
        "CommitRow labels tags inline as '$inlineLabel' and lists all tags on hover ($tags)",
        async ({ hasBranches, tags, inlineLabel }) => {
            const { root, container } = mount(
                <CommitRow
                    commit={{
                        repoId: ".",
                        repoRoot: "/repo",
                        hash: "abc123",
                        shortHash: "abc123",
                        message: "Tagged commit",
                        author: "Author",
                        email: "author@example.com",
                        date: "2026-09-09T00:00:00Z",
                        parentHashes: [],
                        refs: [
                            ...(hasBranches ? ["HEAD -> main", "origin/main"] : []),
                            ...tags.map((tag) => `tag:${tag}`),
                        ],
                    }}
                    rowLeftOffset={0}
                    messageIndent={0}
                    isSelected={false}
                    isUnpushed={false}
                    onSelect={vi.fn()}
                    onContextMenu={vi.fn()}
                />,
            );
            expect(container.querySelectorAll('[data-ref-kind="tag"]')).toHaveLength(1);
            expect(container.querySelectorAll('[data-ref-kind="tag"] svg')).toHaveLength(tags.length);
            expect(container.textContent).not.toContain("+1");
            const indicator = container.querySelector('[aria-label^="Branches ("]') as HTMLElement;
            expect(indicator.textContent).toBe(inlineLabel);
            act(() => indicator.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 420)); });
            const tooltip = document.querySelector('[role="tooltip"]') as HTMLElement;
            expect(tooltip.querySelector('[data-ref-kind="tag"]')?.textContent).toBe(tags.join("\n"));
            expect(tooltip.querySelectorAll('[data-ref-kind="tag"] svg')).toHaveLength(tags.length);
            expect(tooltip.querySelector('[data-ref-kind="head"]') !== null).toBe(hasBranches);
            unmount(root, container);
        },
    );

    it.each(["top-left", "bottom-right", "tall"])(
        "CommitRow keeps grouped ref tooltip visible at %s",
        (placement) => {
            vi.useFakeTimers();
            const anchorTop = placement === "bottom-right" ? window.innerHeight - 24 : 2;
            const anchorLeft = placement === "bottom-right" ? window.innerWidth - 42 : 2;
            const tooltipHeight = placement === "tall" ? window.innerHeight + 100 : 140;
            const rectMock = vi
                .spyOn(HTMLElement.prototype, "getBoundingClientRect")
                .mockImplementation(function () {
                    return this.getAttribute("role") === "tooltip"
                        ? new DOMRect(0, 0, 260, tooltipHeight)
                        : new DOMRect(anchorLeft, anchorTop, 40, 16);
                });
            try {
                const { root, container } = mount(
                    <CommitRow
                        commit={{
                            repoId: ".",
                            repoRoot: "/repo",
                            hash: "abc123",
                            shortHash: "abc123",
                            message: "Commit with refs",
                            author: "Author",
                            email: "author@example.com",
                            date: "2026-09-09T00:00:00Z",
                            parentHashes: [],
                            refs: ["HEAD -> main", "feature/demo", "backup/main", "tag:v1.0.0"],
                            graphRefs: [
                                { name: "main", type: "head" },
                                { name: "main", type: "local" },
                                { name: "feature/demo", type: "local" },
                                { name: "backup/main", type: "remote" },
                                { name: "v1.0.0", type: "tag" },
                            ],
                        }}
                        rowLeftOffset={0}
                        messageIndent={0}
                        isSelected={false}
                        isUnpushed={false}
                        onSelect={vi.fn()}
                        onContextMenu={vi.fn()}
                    />,
                );
                const indicator = container.querySelector(
                    '[aria-label^="Branches ("]',
                ) as HTMLElement;
                expect(indicator.querySelectorAll("[data-ref-kind]")).toHaveLength(4);
                expect(indicator.querySelectorAll("svg")).toHaveLength(5);
                expect(indicator.querySelectorAll('[data-ref-kind="local"] svg')).toHaveLength(2);
                const rowIcons = Array.from(indicator.querySelectorAll("svg"));
                expect(
                    rowIcons[rowIcons.length - 1].closest("[data-ref-kind]")?.getAttribute("data-ref-kind"),
                ).toBe("head");
                for (const icon of rowIcons) {
                    expect(icon.style.transform).toBe("scaleX(-1)");
                }
                expect((rowIcons[0].parentElement as HTMLElement).style.width).toBe("6px");
                expect((rowIcons[rowIcons.length - 1].parentElement as HTMLElement).style.width).toBe(
                    "13px",
                );
                act(() => indicator.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
                act(() => vi.advanceTimersByTime(400));

                const tooltip = document.querySelector('[role="tooltip"]') as HTMLElement;
                expect(tooltip).toBeTruthy();
                expect(container.contains(tooltip)).toBe(false);
                expect(tooltip.querySelector('[data-ref-kind="head"]')?.textContent).toBe("HEAD");
                expect(tooltip.querySelector('[data-ref-kind="local"]')?.textContent).toBe(
                    "main\nfeature/demo",
                );
                expect(tooltip.querySelector('[data-ref-kind="remote"]')?.textContent).toBe(
                    "backup/main",
                );
                expect(tooltip.querySelector('[data-ref-kind="tag"]')?.textContent).toBe("v1.0.0");
                expect(tooltip.querySelectorAll('[data-ref-kind="local"] svg')).toHaveLength(2);
                const localIcons = tooltip.querySelectorAll<SVGElement>('[data-ref-kind="local"] svg');
                expect(localIcons[0].style.transform).toBe("scaleX(-1)");
                expect((localIcons[0].parentElement as HTMLElement).style.width).toBe("7px");
                expect((localIcons[1].parentElement as HTMLElement).style.width).toBe("14px");
                const colors = Array.from(tooltip.querySelectorAll("svg")).map((icon) =>
                    icon.getAttribute("color"),
                );
                expect(new Set(colors).size).toBe(4);
                expect(Number.parseFloat(tooltip.style.left)).toBeGreaterThanOrEqual(8);
                expect(Number.parseFloat(tooltip.style.left) + 260).toBeLessThanOrEqual(
                    window.innerWidth - 8,
                );
                expect(Number.parseFloat(tooltip.style.top)).toBeGreaterThanOrEqual(8);
                expect(
                    Number.parseFloat(tooltip.style.top) +
                    Math.min(tooltipHeight, Number.parseFloat(tooltip.style.maxHeight)),
                ).toBeLessThanOrEqual(window.innerHeight - 8);
                if (placement === "bottom-right") {
                    expect(Number.parseFloat(tooltip.style.top) + tooltipHeight).toBeLessThan(anchorTop);
                } else {
                    expect(Number.parseFloat(tooltip.style.top)).toBeGreaterThan(anchorTop + 16);
                }

                act(() => {
                    indicator.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
                    tooltip.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
                    vi.advanceTimersByTime(150);
                });
                expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
                act(() => {
                    tooltip.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
                    vi.advanceTimersByTime(150);
                });
                expect(document.querySelector('[role="tooltip"]')).toBeNull();
                unmount(root, container);
            } finally {
                rectMock.mockRestore();
                vi.useRealTimers();
            }
        },
    );

    it("ContextMenu supports keyboard activation and escape close", () => {
        const onSelect = vi.fn();
        const onClose = vi.fn();
        const { root, container } = mount(
            <ContextMenu
                x={6}
                y={6}
                onSelect={onSelect}
                onClose={onClose}
                items={[
                    { label: "Open", action: "open" },
                    { label: "Submenu", action: "submenu", submenu: true },
                ]}
            />,
        );

        const item = Array.from(document.querySelectorAll(".intelligit-context-item")).find((el) =>
            el.textContent?.includes("Open"),
        ) as HTMLElement;
        act(() => {
            item.dispatchEvent(
                new KeyboardEvent("keydown", {
                    bubbles: true,
                    key: "Enter",
                }),
            );
        });
        expect(onSelect).toHaveBeenCalledWith("open");

        act(() => {
            document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
        });
        expect(onClose).toHaveBeenCalled();

        unmount(root, container);
    });

    it("BranchColumn handles remote expansion, filtering, and context actions", async () => {
        const branches: Branch[] = [
            {
                name: "main",
                hash: "feed1234",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
            {
                name: "feature/demo",
                hash: "a1b2c3d4",
                isRemote: false,
                isCurrent: false,
                ahead: 1,
                behind: 0,
            },
            {
                name: "origin/feature/demo",
                hash: "a1b2c3d4",
                isRemote: true,
                isCurrent: false,
                remote: "origin",
                ahead: 0,
                behind: 0,
            },
        ];
        const onBranchAction = vi.fn();
        const { root, container } = mount(
            <BranchColumn
                branches={branches}
                selectedBranch={null}
                onSelectBranch={vi.fn()}
                onBranchAction={onBranchAction}
            />,
        );
        const localHeader = Array.from(container.querySelectorAll("div")).find(
            (el) => el.textContent?.trim() === "Local",
        ) as HTMLElement;
        act(() => {
            localHeader.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            localHeader.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const remoteFolderHeader = Array.from(container.querySelectorAll("div")).find(
            (el) => el.textContent?.trim() === "origin",
        ) as HTMLElement;
        act(() => {
            remoteFolderHeader.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const headRow = Array.from(container.querySelectorAll(".branch-row")).find((row) =>
            row.getAttribute("aria-label")?.endsWith("(HEAD)"),
        ) as HTMLElement;
        // Force the no-icon fallback path so anchor math uses rowRect.left + 20.
        Object.defineProperty(headRow, "querySelector", {
            value: () => null,
            configurable: true,
        });
        act(() => {
            headRow.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 10,
                    clientY: 10,
                }),
            );
        });
        const rename = Array.from(document.querySelectorAll(".intelligit-context-item")).find(
            (el) => el.textContent?.includes("Rename"),
        ) as HTMLElement;
        act(() => {
            rename.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onBranchAction).toHaveBeenCalledWith("renameBranch", "main", undefined, undefined);

        const searchInput = container.querySelector(
            'input[placeholder="Search branches"]',
        ) as HTMLInputElement;
        act(() => {
            // React-controlled inputs in jsdom need the native value setter + input/change events.
            const valueSetter = Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                "value",
            )?.set;
            valueSetter?.call(searchInput, "zzz-no-match");
            searchInput.dispatchEvent(new Event("input", { bubbles: true }));
            searchInput.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await flush();
        expect(container.textContent).toContain("No matching branches");

        unmount(root, container);
    });

    it("BranchColumn searches and reveals tags and exposes practical tree tools", async () => {
        const repository: RepositoryContextInfo = {
            repoId: "repo-a",
            name: "repo-a",
            root: "/repo-a",
            color: "#4caf50",
        };
        const onSelectBranch = vi.fn();
        const onBranchPopupAction = vi.fn();
        const { root, container } = mount(
            <BranchColumn
                branches={[
                    {
                        name: "main",
                        hash: "feed1234",
                        isRemote: false,
                        isCurrent: true,
                        ahead: 0,
                        behind: 0,
                    },
                ]}
                repository={repository}
                repositories={[repository]}
                repositoryTags={{
                    [repository.root]: [{ name: "release/v1.2.0", hash: "abc1234" }],
                }}
                selectedBranch={null}
                onSelectBranch={onSelectBranch}
                onBranchAction={vi.fn()}
                onBranchPopupAction={onBranchPopupAction}
            />,
        );

        expect(container.querySelector('[aria-label="Branch tools"]')).toBeTruthy();
        expect(container.textContent).toContain("Tags");
        expect(container.textContent).not.toContain("release/v1.2.0");

        const searchInput = container.querySelector(
            'input[placeholder="Search branches"]',
        ) as HTMLInputElement;
        act(() => {
            const valueSetter = Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                "value",
            )?.set;
            valueSetter?.call(searchInput, "v1.2");
            searchInput.dispatchEvent(new Event("input", { bubbles: true }));
            searchInput.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await flush();

        const tagRow = container.querySelector(
            '[aria-label="Reveal tag release/v1.2.0"]',
        ) as HTMLElement;
        expect(tagRow).toBeTruthy();
        expect(container.textContent).not.toContain("No matching branches or tags");
        act(() => {
            tagRow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onSelectBranch).toHaveBeenCalledWith(null, "abc1234");

        const collapseAll = container.querySelector('[aria-label="Collapse all"]') as HTMLElement;
        const expandAll = container.querySelector('[aria-label="Expand all"]') as HTMLElement;
        act(() => {
            collapseAll.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.querySelector('[aria-label="Reveal tag release/v1.2.0"]')).toBeNull();
        act(() => {
            expandAll.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            (container.querySelector('[aria-label="Worktrees"]') as HTMLElement).dispatchEvent(
                new MouseEvent("click", { bubbles: true }),
            );
        });
        expect(container.querySelector('[aria-label="Reveal tag release/v1.2.0"]')).toBeTruthy();
        expect(onBranchPopupAction).toHaveBeenCalledWith("worktrees", repository.root);

        unmount(root, container);
    });

    it("BranchColumn expands folders for search results and selected branches", async () => {
        const branches: Branch[] = [
            {
                name: "main",
                hash: "feed1234",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
            {
                name: "codex/web-page-domain-redirect",
                hash: "a1b2c3d4",
                isRemote: false,
                isCurrent: false,
                ahead: 0,
                behind: 0,
            },
            {
                name: "origin/codex/web-page-domain-redirect",
                hash: "a1b2c3d4",
                isRemote: true,
                isCurrent: false,
                remote: "origin",
                ahead: 0,
                behind: 0,
            },
        ];
        const { root, container } = mount(
            <BranchColumn
                branches={branches}
                selectedBranch={null}
                onSelectBranch={vi.fn()}
                onBranchAction={vi.fn()}
            />,
        );

        expect(container.textContent).not.toContain("web-page-domain-redirect");
        const searchInput = container.querySelector(
            'input[placeholder="Search branches"]',
        ) as HTMLInputElement;
        act(() => {
            const valueSetter = Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                "value",
            )?.set;
            valueSetter?.call(searchInput, "domain");
            searchInput.dispatchEvent(new Event("input", { bubbles: true }));
            searchInput.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await flush();

        expect(
            Array.from(container.querySelectorAll(".branch-row")).filter((row) =>
                row.textContent?.includes("web-page-domain-redirect"),
            ),
        ).toHaveLength(2);

        unmount(root, container);

        const selected = mount(
            <BranchColumn
                branches={branches}
                selectedBranch={null}
                onSelectBranch={vi.fn()}
                onBranchAction={vi.fn()}
            />,
        );
        act(() => {
            selected.root.render(
                <BranchColumn
                    branches={branches}
                    selectedBranch="origin/codex/web-page-domain-redirect"
                    onSelectBranch={vi.fn()}
                    onBranchAction={vi.fn()}
                />,
            );
        });
        await flush();
        expect(selected.container.querySelector(".branch-row.selected")?.textContent).toContain(
            "web-page-domain-redirect",
        );

        unmount(selected.root, selected.container);
    });

    it("BranchColumn persists and restores expansion/filter state", async () => {
        mockVscodeApi.getState.mockReturnValue({
            branchColumn: {
                branchFilter: "main",
                expandedSections: ["local"],
                expandedFolders: [],
            },
        });

        try {
            const branches: Branch[] = [
                {
                    name: "main",
                    hash: "feed1234",
                    isRemote: false,
                    isCurrent: true,
                    ahead: 0,
                    behind: 0,
                },
                {
                    name: "origin/main",
                    hash: "feed1234",
                    isRemote: true,
                    isCurrent: false,
                    remote: "origin",
                    ahead: 0,
                    behind: 0,
                },
            ];
            const { root, container } = mount(
                <BranchColumn
                    branches={branches}
                    selectedBranch={null}
                    onSelectBranch={vi.fn()}
                    onBranchAction={vi.fn()}
                />,
            );
            await flush();

            const searchInput = container.querySelector(
                'input[placeholder="Search branches"]',
            ) as HTMLInputElement;
            expect(searchInput.value).toBe("main");
            expect(mockVscodeApi.setState).toHaveBeenCalledWith(
                expect.objectContaining({
                    branchColumn: expect.objectContaining({
                        branchFilter: "main",
                    }),
                }),
            );

            unmount(root, container);
        } finally {
            mockVscodeApi.getState.mockReturnValue(undefined);
            mockVscodeApi.setState.mockClear();
        }
    });

    it("only loads tracking subjects after hover and caps a large incoming preview", async () => {
        const local: Branch = { name: "topic", upstream: "origin/base", hash: "abc1234", isCurrent: true, isRemote: false, ahead: 1, behind: 48 };
        const { root, container } = mount(
            <BranchColumn branches={[local]} repository={{ name: "r", root: "/r", repoId: ".", color: "blue" }}
                selectedBranch={null} onSelectBranch={vi.fn()} onBranchAction={vi.fn()} />,
        );
        const badge = container.querySelector("[data-branch-tooltip]")!;
        const request = expect.objectContaining({ type: "getTrackingPreview", repoRoot: "/r", branchName: "topic" });
        mockVscodeApi.postMessage.mockClear();
        vi.useFakeTimers();
        try {
            const enter = () => act(() => badge.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
            const leave = () => act(() => badge.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })));
            enter();
            leave();
            await act(() => vi.advanceTimersByTimeAsync(500));
            expect(mockVscodeApi.postMessage).not.toHaveBeenCalled();
            enter();
            await act(() => vi.advanceTimersByTimeAsync(500));
            expect(mockVscodeApi.postMessage).toHaveBeenCalledWith(request);
            const { requestId } = mockVscodeApi.postMessage.mock.lastCall![0];
            const reply = (id: number) => act(() => window.dispatchEvent(new MessageEvent("message", { data: {
                type: "trackingPreview", requestId: id, preview: { incoming: ["third", "second", "first"], outgoing: ["my change"] },
            } })));
            reply(requestId - 1);
            expect(document.querySelector('[role="tooltip"]')?.textContent).not.toContain("third");
            reply(requestId);
            const tooltip = document.querySelector('[role="tooltip"]')!;
            expect(tooltip.textContent).toContain("Incoming · 48thirdsecondfirst+45 more");
            expect(tooltip.textContent).toContain("Outgoing · 1my change");
            expect(tooltip.textContent).toContain("Merge or Rebase");
            leave();
            expect(document.querySelector('[role="tooltip"]')).toBeNull();
        } finally {
            vi.useRealTimers();
            unmount(root, container);
        }
    });

    it("BranchColumn shows ahead/behind counts with push/pull colors", () => {
        const branches: Branch[] = [
            {
                name: "main",
                hash: "feed1234",
                isRemote: false,
                isCurrent: true,
                upstream: "origin/main",
                ahead: 1,
                behind: 4,
            },
            {
                name: "feature-demo",
                hash: "a1b2c3d4",
                isRemote: false,
                isCurrent: false,
                upstream: "origin/feature-demo",
                ahead: 2,
                behind: 3,
            },
        ];
        const { root, container } = mount(
            <BranchColumn
                branches={[
                    ...branches,
                    ...branches.map((branch) => ({
                        ...branch,
                        name: `origin/${branch.name}`,
                        isRemote: true,
                        isCurrent: false,
                        ahead: 0,
                        behind: 0,
                    })),
                ]}
                selectedBranch={null}
                onSelectBranch={vi.fn()}
                onBranchAction={vi.fn()}
            />,
        );

        const branchRow = Array.from(container.querySelectorAll(".branch-row")).find((row) =>
            row.textContent?.includes("feature-demo"),
        ) as HTMLElement;
        expect(branchRow).toBeTruthy();

        const push = branchRow.querySelector(".branch-track-push") as HTMLElement;
        const pull = branchRow.querySelector(".branch-track-pull") as HTMLElement;
        expect(push?.textContent).toBe("\u2B062");
        expect(pull?.textContent).toBe("\u2B073");
        expect(push?.style.color).toBe(
            "var(--vscode-gitDecoration-addedResourceForeground, #73c991)",
        );
        expect(pull?.style.color).toBe(
            "var(--vscode-gitDecoration-deletedResourceForeground, #c74e39)",
        );
        const badge = branchRow.querySelector("[data-branch-tooltip]") as HTMLElement;
        expect(badge?.getAttribute("data-branch-tooltip")).toBe(
            "3 incoming commits and 2 outgoing commits",
        );

        const headRow = Array.from(container.querySelectorAll(".branch-row")).find(
            (row) => row.textContent?.includes("HEAD"),
        ) as HTMLElement;
        expect(headRow.querySelector(".branch-track-push")?.textContent).toBe("\u2B061");
        expect(headRow.querySelector(".branch-track-pull")?.textContent).toBe("\u2B074");

        unmount(root, container);
    });

    it.each([
        ["main", "origin/main", false],
        ["main", "backup/main", false],
        ["main", "origin/feature/main", true],
        ["feature/demo", "origin/feature/demo", false],
        ["feature/demo", "origin/demo", true],
        ["main", undefined, true],
    ] as const)(
        "BranchColumn marks %s as unpublished with remote %s: %s",
        (name, remoteName, unpublished) => {
            const branches: Branch[] = [
                {
                    name,
                    hash: "feed1234",
                    isRemote: false,
                    isCurrent: true,
                    ahead: 0,
                    behind: 0,
                },
                {
                    name: "tracked-feature",
                    hash: "a1b2c3d4",
                    isRemote: false,
                    isCurrent: false,
                    upstream: "origin/tracked-feature",
                    ahead: 0,
                    behind: 0,
                },
            ];
            if (remoteName) {
                branches.push({
                    name: remoteName,
                    hash: "different-remote-tip",
                    isRemote: true,
                    isCurrent: false,
                    remote: remoteName.split("/")[0],
                    ahead: 0,
                    behind: 0,
                });
            }
            const { root, container } = mount(
                <BranchColumn
                    branches={branches}
                    selectedBranch={name}
                    onSelectBranch={vi.fn()}
                    onBranchAction={vi.fn()}
                />,
            );

            const headRow = Array.from(container.querySelectorAll(".branch-row")).find(
                (row) => row.getAttribute("aria-label")?.endsWith("(HEAD)"),
            ) as HTMLElement;
            const localRow = container.querySelector(".branch-row.selected") as HTMLElement;
            const trackedRow = Array.from(container.querySelectorAll(".branch-row")).find(
                (row) => row.textContent?.trim() === "tracked-feature",
            ) as HTMLElement;

            expect(!!headRow.querySelector(".branch-unpublished")).toBe(unpublished);
            expect(!!localRow.querySelector(".branch-unpublished")).toBe(unpublished);
            // A configured upstream does not hide the icon if the remote branch is absent.
            expect(trackedRow.querySelector(".branch-unpublished")).toBeTruthy();
            expect(
                headRow.querySelector("[data-branch-tooltip]")?.getAttribute("data-branch-tooltip"),
            ).toBe(
                unpublished ? "No remote branch with the same name. Push… to publish." : undefined,
            );
            if (remoteName) {
                act(() => {
                    const remoteHeader = Array.from(
                        container.querySelectorAll("[role='button']"),
                    ).find(
                        (row) => row.textContent?.trim() === remoteName.split("/")[0],
                    ) as HTMLElement;
                    remoteHeader.click();
                });
                expect(container.querySelectorAll(".branch-unpublished")).toHaveLength(
                    unpublished ? 3 : 1,
                );
            }

            unmount(root, container);
        },
    );

    it("CommitList triggers context action and load-more", () => {
        const onCommitAction = vi.fn();
        const onLoadMore = vi.fn();
        const commits: Commit[] = [
            {
                hash: "aa11bb22",
                shortHash: "aa11bb22",
                message: "feat: commit list coverage",
                author: "Mahesh",
                email: "m@example.com",
                date: "2026-02-19T00:00:00Z",
                parentHashes: ["p1"],
                refs: [],
                repoId: "repo-a",
                repoRoot: "/repo-a",
            },
        ];
        const { root, container } = mount(
            <CommitList
                commits={commits}
                repositories={[
                    {
                        root: "/repo-a",
                        name: "repo-a",
                        relativePath: "repo-a",
                        repoId: "repo-a",
                        color: "#4CAF50",
                    },
                ]}
                repository={{
                    root: "/repo-a",
                    name: "repo-a",
                    relativePath: "repo-a",
                    repoId: "repo-a",
                    color: "#4CAF50",
                }}
                selectedHash={null}
                filterText=""
                hasMore={true}
                unpushedHashes={new Set(["aa11bb22"])}
                selectedBranch="main"
                repoRailExpanded={false}
                onToggleRepoRail={vi.fn()}
                onSelectCommit={vi.fn()}
                onFilterText={vi.fn()}
                onLoadMore={onLoadMore}
                onCommitAction={onCommitAction}
            />,
        );

        const row = Array.from(container.querySelectorAll("div")).find(
            (el) =>
                (el as HTMLDivElement).style.cursor === "pointer" &&
                el.textContent?.includes("feat: commit list coverage"),
        ) as HTMLElement;
        expect(container.querySelector('[aria-label="Expand repository rail"]')).toBeNull();
        act(() => {
            row.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 120,
                    clientY: 40,
                }),
            );
        });
        const action = Array.from(document.querySelectorAll(".intelligit-context-item")).find(
            (el) => el.textContent?.includes("Copy Revision Number"),
        ) as HTMLElement;
        act(() => {
            action.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(onCommitAction).toHaveBeenCalledWith("copyRevision", "aa11bb22", undefined);

        const viewport = container.querySelector(
            '[data-testid="commit-list-viewport"]',
        ) as HTMLDivElement;
        Object.defineProperty(viewport, "clientHeight", { value: 240, configurable: true });
        Object.defineProperty(viewport, "scrollHeight", { value: 300, configurable: true });
        Object.defineProperty(viewport, "scrollTop", { value: 90, configurable: true });
        act(() => {
            viewport.dispatchEvent(new Event("scroll", { bubbles: true }));
        });
        expect(onLoadMore).toHaveBeenCalled();

        unmount(root, container);
    });
});
