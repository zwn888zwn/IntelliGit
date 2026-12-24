// @vitest-environment jsdom

import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { flush } from "./utils/reactDomTestUtils";

const mountedAppRoots = vi.hoisted(
    () => new Set<{ root: { unmount: () => void }; container: Element | DocumentFragment }>(),
);
const scrollIntoViewMock = vi.fn();

vi.mock("react-dom/client", async (importOriginal) => {
    const actual = await importOriginal<typeof import("react-dom/client")>();
    return {
        ...actual,
        createRoot: (
            container: Element | DocumentFragment,
            options?: Parameters<typeof actual.createRoot>[1],
        ) => {
            const root = actual.createRoot(container, options);
            mountedAppRoots.add({ root, container });
            return root;
        },
    };
});

interface MockVsCodeApi {
    postMessage: ReturnType<typeof vi.fn>;
    getState: ReturnType<typeof vi.fn>;
    setState: ReturnType<typeof vi.fn>;
}

function createRootHost(): HTMLDivElement {
    const root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);
    return root;
}

function fireClick(el: Element | null): void {
    if (!el) {
        throw new Error("expected button to exist for click");
    }
    act(() => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
}

function fireKey(el: Element | null, key: string): void {
    if (!el) {
        throw new Error(`expected element to exist for ${key} key`);
    }
    act(() => {
        el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
}

function fireInput(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    act(() => {
        const prototype =
            el instanceof HTMLTextAreaElement
                ? HTMLTextAreaElement.prototype
                : HTMLInputElement.prototype;
        const valueSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
        if (valueSetter) valueSetter.call(el, value);
        else el.value = value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
    });
}

function installVsCodeMock(initialState: Record<string, unknown> = {}): MockVsCodeApi {
    const api: MockVsCodeApi = {
        postMessage: vi.fn(),
        getState: vi.fn(() => initialState),
        setState: vi.fn(),
    };
    Object.defineProperty(globalThis, "acquireVsCodeApi", {
        configurable: true,
        value: vi.fn(() => api),
    });
    return api;
}

beforeAll(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
        value: true,
        configurable: true,
    });
    Object.defineProperty(window, "matchMedia", {
        value: vi.fn().mockImplementation((query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        })),
        configurable: true,
    });

    class ResizeObserverMock {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
    }
    Object.defineProperty(globalThis, "ResizeObserver", {
        value: ResizeObserverMock,
        configurable: true,
    });
    Object.defineProperty(Element.prototype, "scrollIntoView", {
        value: scrollIntoViewMock,
        configurable: true,
    });

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
        return {
            setTransform: vi.fn(),
            clearRect: vi.fn(),
            beginPath: vi.fn(),
            arc: vi.fn(),
            fill: vi.fn(),
            stroke: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            bezierCurveTo: vi.fn(),
            set lineCap(_: string) {},
            set lineWidth(_: number) {},
            set strokeStyle(_: string) {},
            set fillStyle(_: string) {},
        } as unknown as CanvasRenderingContext2D;
    });
});

afterEach(() => {
    act(() => {
        for (const entry of Array.from(mountedAppRoots)) {
            entry.root.unmount();
            mountedAppRoots.delete(entry);
        }
    });
    document.body.innerHTML = "";
    vi.clearAllMocks();
});

describe("CommitPanelApp integration", () => {
    it("disables both commit buttons during a merge and opens the existing merge panel", async () => {
        vi.resetModules();
        const api = installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/commit-panel/CommitPanelApp");
        await flush();
        const repo = { root: "/repo", name: "repo", repoId: ".", color: "#888" };
        const send = (data: unknown) => act(() => window.dispatchEvent(new MessageEvent("message", { data })));
        const update = (conflictSessionRoots: string[]) => send({ type: "update", repositories: [repo], conflictSessionRoots,
            files: [], stashes: [], shelfFiles: [], selectedShelfIndex: null });
        send({ type: "setRepositoryContext", repository: repo });
        update([repo.root]);
        await flush();
        const button = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button:not([role="tab"])'))
            .find(b => b.textContent?.trim() === label)!;
        const rollback = document.querySelector<HTMLButtonElement>('button[aria-label="Rollback"]')!;
        expect(rollback.disabled).toBe(true);
        fireClick(rollback);
        expect(api.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "rollback" }));
        expect(button("Commit").disabled).toBe(true);
        expect(button("Commit and Push...").disabled).toBe(true);
        fireClick(button("Open Merge Conflicts to continue"));
        expect(api.postMessage).toHaveBeenCalledWith({ type: "openMergeSession", repoRoot: repo.root });
        update([]);
        await flush();
        expect(rollback.disabled).toBe(false);
        expect(button("Commit").disabled).toBe(false);
        expect(button("Commit and Push...").disabled).toBe(false);
    });

    it("exits Amend and preserves the ordinary draft when the commit is pushed", async () => {
        vi.resetModules();
        installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/commit-panel/CommitPanelApp");
        await flush();
        const repo = { root: "/repo", name: "repo" };
        const send = (data: unknown) => act(() => window.dispatchEvent(new MessageEvent("message", { data })));
        const update = (amendableRoots: string[]) => send({ type: "update", repositories: [repo], amendableRoots });
        send({ type: "setRepositoryContext", repository: repo });
        update([repo.root]);
        const checkbox = document.querySelector<HTMLInputElement>('[data-testid="amend-checkbox"]')!;
        const message = document.querySelector("textarea")!;
        fireInput(message, "next change");
        fireClick(checkbox);
        send({ type: "amendMessage", repoRoot: repo.root, message: "previous commit" });
        expect(checkbox.checked).toBe(true);
        expect(message.value).toBe("previous commit");
        update([]);
        expect(checkbox.disabled).toBe(true);
        expect(checkbox.checked).toBe(false);
        expect(message.value).toBe("next change");
        update([repo.root]);
        expect(checkbox.disabled).toBe(false);
        expect(checkbox.checked).toBe(false);
    });

    it("restores the commit draft and prunes selections only after repository status arrives", async () => {
        const repo = { root: "/repo", name: "repo" };
        const keys = ["one.go", "removed.go"].map(path => repo.root + "\0" + path);
        let saved: Record<string, unknown> = { checked: keys, groupByDir: false };
        const send = (data: unknown) => act(() => window.dispatchEvent(new MessageEvent("message", { data })));
        async function mount() {
            vi.resetModules();
            const api = installVsCodeMock();
            api.getState.mockImplementation(() => saved);
            api.setState.mockImplementation(next => { saved = next; });
            createRootHost();
            await import("../../src/webviews/react/commit-panel/CommitPanelApp");
            await flush();
            return api;
        }
        const update = (paths: string[]) => send({ type: "update", repositories: [repo],
            files: paths.map(path => ({ repoRoot: repo.root, path, status: "M", staged: false, additions: 1, deletions: 0 })) });
        await mount();
        update(["one.go", "removed.go"]);
        fireInput(document.querySelector("textarea")!, "draft before reload");
        for (const entry of mountedAppRoots) {
            act(() => entry.root.unmount());
            mountedAppRoots.delete(entry);
        }
        document.body.innerHTML = "";
        const api = await mount();
        expect(saved.checked).toEqual(keys);
        expect(document.querySelector("textarea")!.value).toBe("draft before reload");
        update(["one.go"]);
        expect(saved.checked).toEqual([keys[0]]);
        fireClick(Array.from(document.querySelectorAll('button:not([role="tab"])')).find(b => b.textContent?.trim() === "Commit")!);
        expect(api.postMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: "commitSelected", message: "draft before reload", targets: [{ repoRoot: repo.root, path: "one.go" }],
        }));
        const { draftRevision } = api.postMessage.mock.lastCall![0];
        send({ type: "committed", draftRevision, amend: false, message: "" });
        update([]);
        expect(saved.checked).toEqual([]);
        expect(saved.commitDraft).toBe("");
        expect(saved.groupByDir).toBe(false);
    });

    it.each(["", "commit A"])("preserves a draft edited during push when completion would replace it with %j", async completedMessage => {
        vi.resetModules();
        const api = installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/commit-panel/CommitPanelApp");
        await flush();
        const field = document.querySelector("textarea")!;
        fireInput(field, "commit A");
        fireClick(Array.from(document.querySelectorAll("button")).find(button => button.textContent?.trim() === "Commit and Push...")!);
        const request = api.postMessage.mock.lastCall![0];
        expect(request).toMatchObject({ type: "commitSelected", push: true, message: "commit A" });
        fireInput(field, "draft for B");

        act(() => {
            window.dispatchEvent(new MessageEvent("message", { data: {
                type: "committed", draftRevision: request.draftRevision, amend: false, message: completedMessage,
            } }));
        });
        expect(field.value).toBe("draft for B");
        expect(api.setState).toHaveBeenLastCalledWith(expect.objectContaining({ commitDraft: "draft for B" }));
    });

    it("loads a second stash, recovers from a preview error, and applies the selected stash", async () => {
        vi.resetModules();
        const api = installVsCodeMock();
        createRootHost();
        await act(async () => {
            await import("../../src/webviews/react/commit-panel/CommitPanelApp");
        });
        expect(api.postMessage).toHaveBeenCalledWith({ type: "ready" });

        const repository = { repoId: ".", name: "repo", root: "/repo", color: "#4CAF50" };
        const stashes = [
            { index: 0, hash: "first", message: "On main: first stash", date: "" },
            { index: 1, hash: "second", message: "On main: second stash", date: "" },
        ];
        const send = (data: object) => act(() => {
            window.dispatchEvent(new MessageEvent("message", { data }));
        });
        const update = (selectedShelfIndex: number, path: string) => send({
            type: "update", repositories: [repository], files: [], stashes, selectedShelfIndex,
            shelfFiles: [{
                repoId: ".", repoRoot: "/repo", path, status: "M",
                staged: false, additions: 1, deletions: 0,
            }],
        });
        send({ type: "setRepositoryContext", repository });
        update(0, "first.ts");
        fireClick(Array.from(document.querySelectorAll('[role="tab"]')).find(tab => tab.textContent?.includes("Stash"))!);

        const apply = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Apply")!;
        expect(apply.disabled).toBe(false);
        fireClick(apply);
        expect(api.postMessage).toHaveBeenCalledWith({ type: "shelfApply", repoRoot: "/repo", hash: "first" });

        const second = document.querySelector('[title="On main: second stash"]');
        const selection = { repoRoot: "/repo", hash: "second" };
        fireClick(second);
        expect(api.postMessage).toHaveBeenLastCalledWith({ type: "shelfSelect", ...selection });
        expect(document.body.textContent).toContain("Loading...");
        expect(apply.disabled).toBe(true);
        send({ type: "error", message: "Preview failed", shelfSelection: selection });
        expect(document.body.textContent).not.toContain("Loading...");

        fireClick(second);
        expect(document.body.textContent).toContain("Loading...");
        update(1, "second.ts");
        expect(document.body.textContent).toContain("second.ts");
        expect(document.body.textContent).not.toContain("Loading...");
        expect(apply.disabled).toBe(false);
        fireClick(apply);
        expect(api.postMessage).toHaveBeenLastCalledWith({ type: "shelfApply", ...selection });
    });

    it("creates a stash from the toolbar dialog", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock({ checked: [] });
        const rootHost = createRootHost();
        void rootHost;

        await import("../../src/webviews/react/commit-panel/CommitPanelApp");
        await flush();

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setRepositoryContext",
                        repository: {
                            repoId: ".",
                            name: "repo",
                            root: "/repo",
                            color: "#4CAF50",
                        },
                    },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "update",
                        repositories: [
                            {
                                repoId: ".",
                                name: "repo",
                                root: "/repo",
                                color: "#4CAF50",
                            },
                        ],
                        files: [
                            {
                                repoId: ".",
                                repoRoot: "/repo",
                                path: "src/a.ts",
                                status: "M",
                                staged: false,
                                additions: 1,
                                deletions: 0,
                            },
                        ],
                        stashes: [],
                        shelfFiles: [],
                        selectedShelfIndex: null,
                    },
                }),
            );
        });
        await flush();

        expect(Array.from(document.querySelectorAll('[role="tab"]'), tab => tab.textContent)).toEqual(["Commit", "Stash"]);

        fireClick(document.querySelector('button[aria-label="Shelve Changes"]'));
        await flush();

        fireInput(
            document.querySelector('input[placeholder="Shelved changes"]') as HTMLInputElement,
            "111",
        );
        const checkboxes = Array.from(
            document.querySelectorAll('input[type="checkbox"]'),
        ) as HTMLInputElement[];
        fireClick(checkboxes[checkboxes.length - 1]);
        const createButtons = Array.from(document.querySelectorAll("button")).filter(
            (button) => button.textContent?.trim() === "Create Stash",
        );
        fireClick(createButtons[createButtons.length - 1]);

        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "shelveSave",
            repoRoot: "/repo",
            targets: undefined,
            name: "111",
            keepIndex: true,
        });
    });

    it("handles extension messages and commit/shelf interactions", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock({ checked: [] });
        const rootHost = createRootHost();
        void rootHost;

        await import("../../src/webviews/react/commit-panel/CommitPanelApp");
        await flush();
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "ready" });

        act(() => {
            window.dispatchEvent(new MessageEvent("message", {
                data: { type: "setRepositoryContext", repository: { root: "/repo", name: "repo" } },
            }));
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "update",
                        repositories: [{ root: "/repo", name: "repo" }],
                        amendableRoots: ["/repo"],
                        files: [
                            {
                                repoRoot: "/repo",
                                path: "src/webviews/react/CommitPanelApp.tsx",
                                status: "M",
                                staged: false,
                                additions: 3,
                                deletions: 1,
                            },
                            {
                                repoRoot: "/repo",
                                path: "package.json",
                                status: "?",
                                staged: false,
                                additions: 0,
                                deletions: 0,
                            },
                        ],
                        stashes: [
                            {
                                index: 0,
                                message: "On main: shelf-work",
                                date: "2026-02-19T00:00:00Z",
                                hash: "stashhash",
                            },
                        ],
                        shelfFiles: [
                            {
                                repoRoot: "/repo",
                                path: "src/webviews/react/CommitPanelApp.tsx",
                                status: "M",
                                staged: false,
                                additions: 3,
                                deletions: 1,
                            },
                        ],
                        selectedShelfIndex: 0,
                    },
                }),
            );
        });
        await flush();

        fireClick(document.querySelector('button[aria-label="Refresh"]'));
        fireClick(document.querySelector('button[aria-label="Rollback"]'));
        fireClick(document.querySelector('button[aria-label="Group by Directory"]'));
        fireClick(document.querySelector('button[aria-label="Show Diff Preview"]'));
        fireClick(document.querySelector('button[aria-label="Expand All"]'));
        fireClick(document.querySelector('button[aria-label="Collapse All"]'));

        fireClick(document.querySelector('button[aria-label="Expand All"]'));
        await flush();
        const fileCheckbox = document.querySelector('[title="package.json"]')
            ?.parentElement?.querySelector('input[type="checkbox"]');
        expect(fileCheckbox).toBeTruthy();
        fireClick(fileCheckbox!);

        const textarea = document.querySelector(
            'textarea[placeholder="Commit Message"]',
        ) as HTMLTextAreaElement;
        fireInput(textarea, "feat: integration");
        fireClick(
            Array.from(document.querySelectorAll("button")).find(
                (b) => b.textContent?.trim() === "Commit",
            ) ?? null,
        );

        fireClick(document.querySelector('[data-testid="amend-checkbox"]'));

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "amendMessage", repoRoot: "/repo", message: "last commit body" },
                }),
            );
        });
        await flush();
        expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toContain(
            "last commit body",
        );

        fireClick(Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === "Commit and Push...")!);
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "commitSelected", amend: true, message: "last commit body", draftRevision: expect.any(Number), push: true,
            targets: [{ repoRoot: "/repo", path: "package.json" }],
        });

        act(() => {
            const { draftRevision } = vscode.postMessage.mock.lastCall![0];
            window.dispatchEvent(new MessageEvent("message", { data: { type: "committed", draftRevision, amend: true, message: "" } }));
        });
        await flush();

        fireClick(
            Array.from(document.querySelectorAll("button")).find((b) =>
                b.textContent?.includes("Stash"),
            ),
        );
        fireClick(document.querySelector('[title="On main: shelf-work"]'));
        fireClick(
            Array.from(document.querySelectorAll("button")).find(
                (b) => b.textContent?.trim() === "Apply",
            ),
        );
        fireClick(
            Array.from(document.querySelectorAll("button")).find(
                (b) => b.textContent?.trim() === "Pop",
            ),
        );
        fireClick(
            Array.from(document.querySelectorAll("button")).find(
                (b) => b.textContent?.trim() === "Delete",
            ),
        );

        expect(vscode.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: "refresh" }),
        );
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "getLastCommitMessage", repoRoot: "/repo" });
        expect(vscode.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: "shelfApply", hash: "stashhash", repoRoot: "/repo" }),
        );
        expect(vscode.setState).toHaveBeenCalled();
    });
});

describe("CommitGraphApp integration", () => {
    it("shows the missing repository message only after receiving an explicit empty context", async () => {
        vi.resetModules();
        installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/CommitGraphApp");
        await flush();
        const loading = () => document.querySelector(".intelligit-initial-loading")?.textContent;
        expect(loading()).toBe("Loading commit history…");
        const empty = "No git repository found in this workspace.";
        expect(document.body.textContent).not.toContain(empty);
        expect(document.body.textContent).not.toContain("No repository");
        const context = (repository: {name: string; root: string} | null) => act(() => {
            window.dispatchEvent(new MessageEvent("message", {data: {type: "setRepositoryContext", repository}}));
        });
        context({name: "socratic-diagram-tools", root: "/repo"});
        expect(document.body.textContent).toContain("socratic-diagram-tools");
        expect(document.body.textContent).not.toContain(empty);
        expect(loading()).toBe("Loading commit history…");
        act(() => window.dispatchEvent(new MessageEvent("message", {data: {
            type: "loadCommits", commits: [], append: false, hasMore: false, unpushedHashes: [],
        }})));
        expect(loading()).toBeUndefined();
        context(null);
        expect(document.body.textContent).toContain(empty);
    });

    it.each(["squash", "reword"])("previews %s and sends edits only after confirmation", async operation => {
        vi.resetModules();
        const api = installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/CommitGraphApp");
        await flush();
        const open = async (id: number) => {
            act(() => window.dispatchEvent(new MessageEvent("message", { data: {
                type: "editHistory", id, prompt: {
                    operation, branch: "refs/heads/feature/local", message: "Old subject\n\nBody",
                    commits: [{ hash: "aaa11111", subject: "Old subject" }, { hash: "bbb22222", subject: "Follow-up" }],
                },
            } })));
            await flush();
        };
        const button = (label: string) => Array.from(document.querySelectorAll('[role="dialog"] button'))
            .find(el => el.textContent?.trim() === label) ?? null;
        await open(1);
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain("bbb22222 Follow-up");
        fireClick(button("Cancel"));
        expect(api.postMessage).toHaveBeenCalledWith({ type: "finishHistoryEdit", id: 1, message: undefined });
        await open(2);
        const textarea = document.querySelector('textarea[aria-label="Commit message"]') as HTMLTextAreaElement;
        expect(textarea.value).toBe("Old subject\n\nBody");
        const updated = "Updated subject\n\nUpdated body";
        fireInput(textarea, updated);
        fireClick(button(operation === "squash" ? "Squash commits" : "Save message"));
        expect(api.postMessage).toHaveBeenCalledWith({ type: "finishHistoryEdit", id: 2, message: updated });
    });

    it("keeps cached CI visible during refresh and repository switches until updated or reset", async () => {
        vi.resetModules();
        installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/CommitGraphApp");
        await flush();

        const hash = "a".repeat(40);
        const repoA = { repoId: "a", name: "repo-a", root: "/repo-a", color: "#4CAF50" };
        const repoB = { repoId: "b", name: "repo-b", root: "/repo-b", color: "#2196F3" };
        const send = (data: unknown) => act(() => {
            window.dispatchEvent(new MessageEvent("message", { data }));
        });
        const load = (repository: typeof repoA) => {
            send({ type: "setRepositoryContext", repository });
            send({
                type: "loadCommits", append: false, hasMore: false, unpushedHashes: [],
                commits: [{ hash, shortHash: hash.slice(0, 8), repoRoot: repository.root, repoId: repository.repoId,
                    message: "commit", author: "test", email: "test@example.test", date: "2026-10-15T00:00:00Z",
                    refs: [], parentHashes: [] }],
            });
        };
        const update = (repository: typeof repoA, state: string, title: string) => send({
            type: "setPipelineStatuses", statuses: [{ repoRoot: repository.root, hash,
                pipeline: { state, title, url: "https://example.test/pipeline/1" } }],
        });
        const column = () => document.querySelector('[title="Pipeline / checks"]');
        const indicator = (title: string) => document.querySelector(`button[title="${title}"]`);

        load(repoA);
        update(repoA, "running", "CI running");
        expect(column()).not.toBeNull();
        load(repoA);
        expect(column()).not.toBeNull();
        expect(indicator("CI running")).not.toBeNull();
        update(repoA, "success", "CI passed");
        expect(indicator("CI running")).toBeNull();
        expect(indicator("CI passed")).not.toBeNull();

        load(repoB);
        expect(indicator("CI passed")).toBeNull();
        update(repoB, "failed", "CI failed");
        load(repoA);
        expect(column()).not.toBeNull();
        expect(indicator("CI passed")).not.toBeNull();
        expect(indicator("CI failed")).toBeNull();
        load(repoB);
        expect(column()).not.toBeNull();
        expect(indicator("CI failed")).not.toBeNull();

        send({ type: "setPipelineStatuses", reset: true, statuses: [] });
        expect(column()).toBeNull();
        load(repoA);
        expect(indicator("CI passed")).toBeNull();
    });

    it("renders worktrees and sends open/delete messages", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        const rootHost = createRootHost();
        void rootHost;

        await import("../../src/webviews/react/CommitGraphApp");
        await flush();

        const repository = { repoId: ".", name: "repo", root: "/repo", color: "#4CAF50" };
        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "setRepositoryContext", repository },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "setRepositories", repositories: [repository] },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setRepositoryWorktrees",
                        worktreesByRoot: {
                            "/repo": [
                                { path: "/repo", branch: "main", detached: false },
                                {
                                    path: "/repo-feature",
                                    branch: "feature/demo",
                                    detached: false,
                                },
                            ],
                        },
                    },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "openWorktreesDialog", repoRoot: "/repo" },
                }),
            );
        });
        await flush();

        expect(document.body.textContent).toContain("Worktrees");
        expect(document.body.textContent).toContain("/repo-feature");
        const linkedRow = Array.from(document.querySelectorAll('[role="row"]')).find((row) =>
            row.textContent?.includes("/repo-feature"),
        ) as HTMLElement;
        expect(linkedRow).toBeTruthy();

        const linkedButtons = Array.from(linkedRow.querySelectorAll("button"));
        fireClick(linkedButtons.find((button) => button.textContent?.trim() === "Open") ?? null);
        await flush();
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "openWorktree",
            payload: { repoRoot: "/repo", path: "/repo-feature" },
        });

        fireClick(
            linkedButtons.find((button) => button.textContent?.trim() === "Delete...") ?? null,
        );
        await flush();
        const deleteButton = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Delete Worktree",
        );
        fireClick(deleteButton ?? null);
        await flush();
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "deleteWorktree",
            payload: { repoRoot: "/repo", path: "/repo-feature" },
        });

        const closeButton = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Close",
        );
        fireClick(closeButton ?? null);
        await flush();
    });

    it("opens the history project picker and displays the selected scope", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/CommitGraphApp");
        await flush();
        const repositories = ["server", "client", "rpc"].map(name => ({ root: "/" + name, name, repoId: name, color: "#888" }));
        act(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "setRepositories", repositories } })));
        const button = document.querySelector<HTMLButtonElement>('button[aria-label="Filter commit history by project"]');
        expect(button?.textContent).toBe("All projects");
        fireClick(button);
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "chooseProjectFilter" });
        for (const [roots, label] of [[["/server", "/rpc"], "2 projects"], [["/client"], "client"], [null, "All projects"]] as const) {
            act(() => window.dispatchEvent(new MessageEvent("message", { data: { type: "setHistoryProjects", roots } })));
            expect(button?.textContent).toBe(label);
        }
    });

    it("renders all repository worktrees and keeps row actions repository-scoped", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        const rootHost = createRootHost();
        void rootHost;

        await import("../../src/webviews/react/CommitGraphApp");
        await flush();

        const repoA = { repoId: "a", name: "repo-a", root: "/repo-a", color: "#4CAF50" };
        const repoB = { repoId: "b", name: "repo-b", root: "/repo-b", color: "#2196F3" };
        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "setRepositoryContext", repository: repoA },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "setRepositories", repositories: [repoA, repoB] },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setRepositoryWorktrees",
                        worktreesByRoot: {
                            "/repo-a": [{ path: "/repo-a", branch: "main", detached: false }],
                            "/repo-b": [
                                { path: "/repo-b", branch: "main", detached: false },
                                {
                                    path: "/repo-b-feature",
                                    branch: "feature/demo",
                                    detached: false,
                                },
                            ],
                        },
                    },
                }),
            );
        });
        await flush();
        fireClick(document.querySelector('button[aria-label="Worktrees"]'));
        expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "branchPopupAction", action: "worktrees", root: undefined }));
        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "openWorktreesDialog", groups: { "/repo-b-feature": [{ id: "batch-id", names: ["repo-a", "repo-b"] }] } },
                }),
            );
        });
        await flush();

        expect(document.body.textContent).toContain("repo-a");
        expect(document.body.textContent).toContain("repo-b");
        expect(document.body.textContent).toContain("/repo-b-feature");

        const repoSelect = document.querySelector(
            'select[aria-label="Filter worktrees by repository"]',
        ) as HTMLSelectElement;
        expect(repoSelect).toBeTruthy();
        const newWorktreeButton = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "New Worktrees...",
        );
        expect(newWorktreeButton).toBeTruthy();

        const linkedRow = Array.from(document.querySelectorAll('[role="row"]')).find((row) =>
            row.textContent?.includes("/repo-b-feature"),
        ) as HTMLElement;
        expect(linkedRow).toBeTruthy();
        act(() => { linkedRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
        await flush();
        expect(document.body.textContent).toContain("Open this Worktree in Codex · repo-b");
        const groupAction = Array.from(document.querySelectorAll('[role="menuitem"]')).find(el =>
            el.textContent?.includes("Open group in Codex (2) · repo-a + repo-b · Start in repo-b"));
        fireClick(groupAction as HTMLElement);
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "openWorktree", payload: {
            repoRoot: "/repo-b", path: "/repo-b-feature", codexAction: "openGroupInCodex", groupId: "batch-id", resumeTarget: undefined,
        } });
        act(() => { linkedRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
        await flush();
        fireClick(Array.from(document.querySelectorAll('[role="menuitem"]')).find(el =>
            el.textContent?.includes("Resume group in Codex · repo-a + repo-b")) as HTMLElement);
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "openWorktree", payload: {
            repoRoot: "/repo-b", path: "/repo-b-feature", codexAction: "resumeGroupInCodex", groupId: "batch-id", resumeTarget: undefined,
        } });

        const closeButton = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Close",
        );
        fireClick(closeButton ?? null);
        await flush();
    });

    it("submits per-repository bases and retries only the failed worktree", async () => {
        vi.resetModules();
        const api = installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/CommitGraphApp");
        await flush();
        const send = (data: unknown) => act(() => { window.dispatchEvent(new MessageEvent("message", { data })); });
        const repos = ["client", "server", "rpc"].map(name => ({
            name, root: "/" + name, targetPrefix: "/" + name + "-",
            branches: [{ name: "main", isCurrent: true }, { name: "develop", isCurrent: false }],
        }));
        send({ type: "openBatchWorktrees", id: 1, repos, selectedRoots: ["/client", "/server"] });
        await flush();
        const dialog = document.querySelector('[role="dialog"]')!;
        const button = (label: string) => Array.from(dialog.querySelectorAll("button")).find(b => b.textContent === label)!;
        fireInput(dialog.querySelector("input[placeholder]")!, "feat/drawing");
        expect((dialog.querySelectorAll('input[type="checkbox"]')[2] as HTMLInputElement).checked).toBe(false);
        const server = dialog.querySelector('select[aria-label="server base branch"]') as HTMLSelectElement;
        act(() => { server.value = "develop"; server.dispatchEvent(new Event("change", { bubbles: true })); });
        const targets = [{ root: "/client", base: "main" }, { root: "/server", base: "develop" }];
        fireClick(button("Create & Open in Codex"));
        expect(api.postMessage).toHaveBeenCalledWith({ type: "createBatchWorktrees", request: { id: 1, branch: "feat/drawing", targets, destination: "codex" } });
        send({ type: "batchWorktreeResult", result: { id: 1, created: { "/client": "/client-feat-drawing" }, errors: { "/server": "locked" } } });
        await flush();
        expect(dialog.textContent).toContain("locked");
        fireClick(button("Retry & Open in Codex"));
        expect(api.postMessage).toHaveBeenLastCalledWith({ type: "createBatchWorktrees", request: { id: 1, branch: "feat/drawing", targets: targets.slice(1), destination: "codex" } });
    });

    it("renders the new worktree dialog and submits a new-branch payload", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        const rootHost = createRootHost();
        void rootHost;

        await import("../../src/webviews/react/CommitGraphApp");
        await flush();

        const branches = [
            {
                name: "main",
                hash: "a1",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
            {
                name: "feature/demo",
                hash: "b2",
                isRemote: false,
                isCurrent: false,
                ahead: 0,
                behind: 0,
            },
            {
                name: "origin/main",
                hash: "c3",
                isRemote: true,
                isCurrent: false,
                remote: "origin",
                ahead: 0,
                behind: 0,
            },
        ];
        const repository = { repoId: ".", name: "repo", root: "/repo", color: "#4CAF50" };

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "setRepositoryContext", repository },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "setBranches", branches },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "setRepositoryBranches", branchesByRoot: { "/repo": branches } },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "openWorktreeDialog",
                        payload: {
                            repository,
                            branch: branches[0],
                            defaultLocation: "/Users/me/projects",
                            defaultProjectName: "repo-main",
                            worktrees: [{ path: "/repo", branch: "main", detached: false }],
                        },
                    },
                }),
            );
        });
        await flush();

        expect(document.body.textContent).toContain("New Worktree");
        expect(document.body.textContent).toContain("Local branch 'main' is already checked out at /repo");
        const createButton = Array.from(document.querySelectorAll("button")).find((button) =>
            button.textContent?.includes("Create Worktree"),
        ) as HTMLButtonElement;
        expect(createButton.disabled).toBe(true);

        const fromBranch = document.querySelector(
            'input[aria-label="From branch"]',
        ) as HTMLInputElement;
        expect(fromBranch.getAttribute("role")).toBe("combobox");
        fireInput(fromBranch, "origin/main");
        await flush();
        expect((document.querySelector('input[aria-label="New branch name"]') as HTMLInputElement).value).toBe("main");
        expect(createButton.disabled).toBe(true);
        fireInput(fromBranch, "feature");
        await flush();
        expect(document.body.textContent).toContain("Select an existing branch");
        expect(createButton.disabled).toBe(true);
        const matchingBranch = document.querySelector(
            '#intelligit-worktree-branch-list [role="option"]',
        ) as HTMLButtonElement;
        expect(matchingBranch.textContent).toContain("feature/demo");
        expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
        fireClick(matchingBranch);
        await flush();
        expect(fromBranch.value).toBe("feature/demo");
        expect(document.body.textContent).not.toContain("Select an existing branch");
        expect(createButton.disabled).toBe(false);

        fireClick(document.querySelector('button[aria-label="Choose location"]'));
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "chooseWorktreeLocation",
            currentLocation: "/Users/me/projects",
        });

        fireClick(document.querySelector('input[aria-label="New branch"]'));
        const newBranchName = document.querySelector(
            'input[aria-label="New branch name"]',
        ) as HTMLInputElement;
        fireInput(newBranchName, "feature/demo");
        await flush();
        expect(document.body.textContent).toContain("Local branch 'feature/demo' already exists");
        expect(createButton.disabled).toBe(true);
        fireInput(newBranchName, "feature/worktree");
        await flush();

        const projectName = document.querySelector(
            'input[aria-label="Project name"]',
        ) as HTMLInputElement;
        expect(projectName.value).toBe("repo-feature-worktree");
        expect(createButton.disabled).toBe(false);
        fireClick(createButton);
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "createWorktree",
            payload: {
                repoRoot: "/repo",
                branchName: "feature/demo",
                createBranch: true,
                newBranchName: "feature/worktree",
                projectName: "repo-feature-worktree",
                location: "/Users/me/projects",
            },
        });

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "worktreeCreateResult", success: false, message: "failed" },
                }),
            );
        });
        await flush();
        expect(document.body.textContent).toContain("failed");
        expect(document.body.textContent).toContain("New Worktree");

        fireInput(newBranchName, "feature/worktree-2");
        await flush();
        expect(document.body.textContent).not.toContain("failed");
        expect(createButton.disabled).toBe(false);
    });

    it("handles host messages, filtering, branch actions, and commit actions", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        const rootHost = createRootHost();
        void rootHost;

        await import("../../src/webviews/react/CommitGraphApp");
        await flush();
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "ready" });

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setBranches",
                        branches: [
                            {
                                name: "main",
                                hash: "a1",
                                isRemote: false,
                                isCurrent: true,
                                ahead: 0,
                                behind: 0,
                            },
                            {
                                name: "features/right-click-context",
                                hash: "b2",
                                isRemote: false,
                                isCurrent: false,
                                ahead: 1,
                                behind: 0,
                            },
                        ],
                    },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "loadCommits",
                        append: false,
                        hasMore: true,
                        unpushedHashes: ["aa11"],
                        commits: [
                            {
                                hash: "aa11",
                                shortHash: "aa11",
                                message: "feat: first commit",
                                author: "Mahesh",
                                email: "m@example.com",
                                date: "2026-02-19T00:00:00Z",
                                parentHashes: ["p1"],
                                refs: ["HEAD -> main"],
                            },
                            {
                                hash: "bb22",
                                shortHash: "bb22",
                                message: "Merge pull request #4",
                                author: "Mahesh",
                                email: "m@example.com",
                                date: "2026-02-18T00:00:00Z",
                                parentHashes: ["p1", "p2"],
                                refs: [],
                            },
                        ],
                    },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setSelectedBranch",
                        branch: "features/right-click-context",
                    },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "loadCommits",
                        append: true,
                        hasMore: false,
                        unpushedHashes: ["aa11", "cc33"],
                        commits: [
                            {
                                hash: "cc33",
                                shortHash: "cc33",
                                message: "feat: appended",
                                author: "Mahesh",
                                email: "m@example.com",
                                date: "2026-02-19T01:00:00Z",
                                parentHashes: ["bb22"],
                                refs: [],
                            },
                        ],
                    },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setCommitDetail",
                        detail: {
                            hash: "aa11",
                            shortHash: "aa11",
                            message: "feat: first commit",
                            body: "",
                            author: "Mahesh",
                            email: "m@example.com",
                            date: "2026-02-19T00:00:00Z",
                            parentHashes: ["p1"],
                            refs: ["HEAD -> main"],
                            files: [
                                {
                                    path: "src/feature.ts",
                                    status: "M",
                                    additions: 3,
                                    deletions: 1,
                                },
                            ],
                        },
                    },
                }),
            );
        });
        await flush();
        expect(document.querySelector('[aria-label="Filter commits by branch"]')?.textContent).toContain("features/right-click-context");
        fireClick(document.querySelector('button[aria-label="Filter commits by branch"]'));
        const picker = document.querySelector('[aria-label="Filter by branch"]');
        expect(picker?.querySelector("input")).toBeTruthy();
        fireClick(Array.from(picker!.querySelectorAll("button")).find(button => button.textContent === "Choose…")!);
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "chooseBranchFilter" });
        expect(vscode.postMessage).not.toHaveBeenCalledWith(
            expect.objectContaining({ type: "selectCommit" }),
        );
        const initialCommitRow = Array.from(document.querySelectorAll("div")).find(
            (row) =>
                (row as HTMLDivElement).style.cursor === "pointer" &&
                row.textContent?.includes("feat: first commit"),
        ) as HTMLDivElement;
        expect(initialCommitRow.style.background).toBe("transparent");
        const viewport = document.querySelector(
            '[data-testid="commit-list-viewport"]',
        ) as HTMLDivElement | null;
        expect(viewport).toBeTruthy();
        if (viewport) {
            Object.defineProperty(viewport, "clientHeight", {
                value: 20,
                configurable: true,
            });
            Object.defineProperty(viewport, "scrollTop", {
                value: 90,
                writable: true,
                configurable: true,
            });
        }

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "revealCommit",
                        hash: "cc33",
                    },
                }),
            );
        });
        await flush();
        expect(viewport?.scrollTop).toBeGreaterThan(0);

        const changedFileRow = document.querySelector(
            '[title="src/feature.ts"]',
        ) as HTMLElement | null;
        expect(changedFileRow).toBeTruthy();
        act(() => {
            changedFileRow?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        });

        const branchRow = Array.from(document.querySelectorAll(".branch-row")).find((row) =>
            row.getAttribute("aria-label")?.endsWith("(HEAD)"),
        ) as HTMLElement;
        fireClick(branchRow);
        act(() => window.dispatchEvent(new MessageEvent("message", {
            data: { type: "setSelectedBranch", branch: null },
        })));
        await flush();
        expect(document.querySelector('[aria-label="Filter commits by branch"]')?.textContent).toContain("All branches");
        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "loadCommits",
                        append: false,
                        hasMore: true,
                        unpushedHashes: ["aa11"],
                        commits: [
                            {
                                hash: "aa11",
                                shortHash: "aa11",
                                message: "feat: first commit",
                                author: "Mahesh",
                                email: "m@example.com",
                                date: "2026-02-19T00:00:00Z",
                                parentHashes: ["p1"],
                                refs: ["HEAD -> main"],
                            },
                            {
                                hash: "bb22",
                                shortHash: "bb22",
                                message: "Merge pull request #4",
                                author: "Mahesh",
                                email: "m@example.com",
                                date: "2026-02-18T00:00:00Z",
                                parentHashes: ["p1", "p2"],
                                refs: [],
                            },
                            {
                                hash: "cc33",
                                shortHash: "cc33",
                                message: "feat: appended",
                                author: "Mahesh",
                                email: "m@example.com",
                                date: "2026-02-19T01:00:00Z",
                                parentHashes: ["bb22"],
                                refs: [],
                            },
                        ],
                    },
                }),
            );
        });
        await flush();
        expect(viewport?.scrollTop).toBe(0);
        act(() => {
            branchRow.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 120,
                    clientY: 40,
                }),
            );
        });
        fireClick(
            Array.from(document.querySelectorAll(".intelligit-context-item")).find((item) =>
                item.textContent?.includes("Rename"),
            ) ?? null,
        );

        const commitRow = Array.from(document.querySelectorAll("div")).find(
            (row) =>
                (row as HTMLDivElement).style.cursor === "pointer" &&
                row.textContent?.includes("feat: first commit"),
        ) as HTMLElement;
        expect(commitRow).toBeTruthy();
        act(() => {
            commitRow.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 260,
                    clientY: 90,
                }),
            );
        });
        fireClick(
            Array.from(document.querySelectorAll(".intelligit-context-item")).find((item) =>
                item.textContent?.includes("Copy Revision Number"),
            ) ?? null,
        );

        expect(vscode.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: "revealCommit", hash: "a1" }),
        );
        expect(vscode.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: "branchAction", action: "renameBranch" }),
        );
        expect(vscode.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "openCommitFileDiff",
                commitHash: "aa11",
                filePath: "src/feature.ts",
            }),
        );

        const externalJumpArrow = document.querySelector(
            'button[aria-label="Load and jump to \'p1\'"]',
        );
        expect(externalJumpArrow).toBeTruthy();
        fireClick(externalJumpArrow);
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "revealCommit",
            hash: "p1",
        });

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setFilterText",
                        text: "",
                    },
                }),
            );
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "revealCommit",
                        hash: "cc33",
                    },
                }),
            );
        });
        await flush();
        expect((document.querySelector('input[placeholder="Text or hash"]') as HTMLInputElement).value).toBe("");
        expect(viewport?.scrollTop).toBeGreaterThan(0);
    });
});

describe("CommitInfoApp integration", () => {
    it("renders detail, supports resize/toggle, and clears", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        const rootHost = createRootHost();
        void rootHost;

        await import("../../src/webviews/react/CommitInfoApp");
        await flush();
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "ready" });

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setCommitDetail",
                        detail: {
                            hash: "abc123",
                            shortHash: "abc123",
                            message: "feat: commit info",
                            body: "body line",
                            author: "Mahesh",
                            email: "m@example.com",
                            date: "2026-02-19T00:00:00Z",
                            parentHashes: ["p1"],
                            refs: ["HEAD -> main", "tag:v0.3.1"],
                            containingBranches: [
                                "HEAD",
                                "main",
                                "origin/main",
                                "origin/release/demo",
                            ],
                            files: [
                                { path: "src/a.ts", status: "M", additions: 3, deletions: 1 },
                                { path: "src/b.ts", status: "A", additions: 4, deletions: 0 },
                            ],
                        },
                    },
                }),
            );
        });
        await flush();
        expect(document.body.textContent).toContain("feat: commit info");
        expect(document.body.textContent).toContain("2 files changed");
        expect(document.body.textContent).toContain("Branches");
        expect(document.body.textContent).toContain("Tags");
        expect(document.body.textContent).toContain("HEAD -> main");
        expect(document.body.textContent).toContain("In 4 branches:");
        expect(document.body.textContent).toContain("Show all");

        fireClick(Array.from(document.querySelectorAll("button")).find((el) => el.textContent === "Show all"));
        await flush();
        expect(document.body.textContent).toContain("origin/release/demo");
        expect(document.body.textContent).toContain("Hide");

        // Toggle "Commit Details" collapse/expand via its role="button" element
        const detailsToggle = document.querySelector('[role="button"][aria-expanded]');
        fireClick(detailsToggle);
        fireClick(detailsToggle);

        act(() => {
            window.dispatchEvent(new MessageEvent("message", { data: { type: "clear" } }));
        });
        await flush();
        expect(document.body.textContent).toContain("No commit selected");
    });
});

describe("MergeEditorApp integration", () => {
    async function openMerge(segments: unknown[]) {
        vi.resetModules();
        const vscode = installVsCodeMock();
        createRootHost();
        await act(async () => {
            await import("../../src/webviews/react/merge-editor/MergeEditorApp");
        });
        await flush();
        act(() =>
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setConflictData",
                        data: {
                            filePath: "src/file.ts",
                            oursLabel: "main",
                            theirsLabel: "feature",
                            eol: "\n",
                            hasTrailingNewline: true,
                            segments,
                        },
                    },
                }),
            ),
        );
        await flush();
        const { EditorView } = await import("@codemirror/view");
        const views = Array.from(document.querySelectorAll(".cm-editor"), (element) =>
            EditorView.findFromDOM(element as HTMLElement)!,
        );
        return { vscode, views };
    }
    const conflict = {
        type: "conflict",
        id: 0,
        changeKind: "conflict",
        oursLines: ["ours"],
        theirsLines: ["theirs"],
        baseLines: ["base"],
    };

    it("keeps every conflict resolvable after deleting across their shared result range", async () => {
        const { views } = await openMerge([
            conflict,
            { type: "common", lines: ["middle"] },
            { ...conflict, id: 1 },
        ]);
        act(() => views[1].dispatch({ changes: { from: 0, to: views[1].state.doc.length } }));
        expect(views[1].state.doc.toString()).toBe("");
        expect(document.querySelectorAll('[title="Mark this conflict resolved"]')).toHaveLength(2);
        fireClick(document.querySelector('[title="Mark this conflict resolved"]'));
        fireClick(document.querySelector('[title="Mark this conflict resolved"]'));
        expect(Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes("Apply (2/2)"))?.disabled).toBe(false);
    });

    it("requests native definition navigation on modifier-click", async () => {
        const lineText = "const value = helper();";
        const { vscode, views } = await openMerge([{ type: "common", lines: [lineText] }]);
        vi.spyOn(views[0], "posAtCoords").mockReturnValue(lineText.indexOf("helper") + 1);
        act(() =>
            views[0].contentDOM.dispatchEvent(
                new MouseEvent("click", {
                    bubbles: true,
                    cancelable: true,
                    metaKey: true,
                    clientX: 1,
                    clientY: 1,
                }),
            ),
        );
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "goToDefinition",
            pane: "left",
            lineNumber: 1,
            character: lineText.indexOf("helper") + 1,
            lineText,
        });
    });

    it("renders three full documents with automatic changes and unresolved conflict controls", async () => {
        const { views } = await openMerge([
            { type: "common", lines: ["before"] },
            {
                type: "conflict",
                id: 1,
                changeKind: "theirs-only",
                oursLines: [],
                theirsLines: ["right"],
                baseLines: [],
            },
            conflict,
        ]);
        expect(views).toHaveLength(3);
        expect(views[1].state.doc.toString()).toBe("before\nright\nbase\n");
        expect(document.querySelector(".merge-document-ribbons")).not.toBeNull();
        expect(document.querySelector(".merge-line-resolved")).not.toBeNull();
        expect(document.querySelector(".merge-line-pending")).not.toBeNull();
        const apply = Array.from(document.querySelectorAll("button")).find((button) =>
            button.textContent?.includes("Apply (0/1)"),
        );
        expect(apply?.disabled).toBe(true);
    });

    it("edits common code and conflict text, confirms discarding edits, and applies the full result", async () => {
        const { vscode, views } = await openMerge([
            { type: "common", lines: ["header"] },
            conflict,
        ]);
        act(() =>
            views[1].dispatch({
                changes: {
                    from: 0,
                    to: views[1].state.doc.length,
                    insert: "new header\nmanual result\n",
                },
            }),
        );
        const sides = document.querySelectorAll(".merge-document-pane");
        fireClick(sides[0].querySelector('[title="Discard this side"]'));
        fireClick(sides[2].querySelector('[title="Discard this side"]'));
        const request = vscode.postMessage.mock.calls
            .map(([message]) => message)
            .find((message) => message.type === "confirm");
        expect(request).toBeTruthy();
        expect(views[1].state.doc.toString()).toBe("new header\nmanual result\n");
        act(() =>
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "confirmResult", requestId: request.requestId, confirmed: false },
                }),
            ),
        );
        fireClick(document.querySelector('[title="Mark this conflict resolved"]'));
        const apply = Array.from(document.querySelectorAll("button")).find((button) =>
            button.textContent?.includes("Apply (1/1)"),
        );
        expect(apply?.disabled).toBe(false);
        fireClick(apply!);
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "applyResolution",
            content: "new header\nmanual result\n",
            mode: "apply",
        });
    });
});

describe("MergeConflictSessionApp integration", () => {
    it("labels both rebase sides and applies the side clicked for the displayed commit", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/merge-conflicts-session/MergeConflictSessionApp");
        await flush();
        act(() => window.dispatchEvent(new MessageEvent("message", { data: {
            type: "setSessionData", data: {
                operation: "rebase", replayedCommit: "abc1234", sourceBranch: "origin/main", targetBranch: "topic",
                selectedPath: "a.go", files: [{ path: "a.go", ours: "Modified", theirs: "Modified", resolved: false }],
            },
        } })));
        expect(document.querySelector("thead")?.textContent).toContain("Upstream (origin/main)");
        expect(document.querySelector("thead")?.textContent).toContain("Local commit (abc1234)");
        for (const [label, type] of [["Keep upstream version", "keepUpstream"], ["Keep local commit version", "keepLocalCommit"]]) {
            fireClick(Array.from(document.querySelectorAll("button")).find(b => b.textContent === label)!);
            expect(vscode.postMessage).toHaveBeenCalledWith({ type, filePath: "a.go", replayedCommit: "abc1234" });
        }
    });

    it("uses host-selected conflict paths when opening the merge editor", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        createRootHost();

        await import("../../src/webviews/react/merge-conflicts-session/MergeConflictSessionApp");
        await flush();
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "ready" });
        vscode.postMessage.mockClear();

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setSessionData",
                        data: {
                            sourceBranch: "feature",
                            targetBranch: "main",
                            selectedPath: "src/b.ts",
                            files: [
                                {
                                    path: "src/a.ts",
                                    code: "UU",
                                    ours: "Modified",
                                    theirs: "Modified",
                                    resolved: false,
                                },
                                {
                                    path: "src/b.ts",
                                    code: "UU",
                                    ours: "Modified",
                                    theirs: "Modified",
                                    resolved: false,
                                },
                            ],
                        },
                    },
                }),
            );
        });
        await flush();

        fireClick(
            Array.from(document.querySelectorAll("button")).find((button) =>
                button.textContent?.includes("Resolve File"),
            ) ?? null,
        );
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "openMerge",
            filePath: "src/b.ts",
        });

        vscode.postMessage.mockClear();
        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setSessionData",
                        data: {
                            sourceBranch: "feature",
                            targetBranch: "main",
                            selectedPath: "src/a.ts",
                            files: [
                                {
                                    path: "src/a.ts",
                                    code: "UU",
                                    ours: "Modified",
                                    theirs: "Modified",
                                    resolved: false,
                                },
                            ],
                        },
                    },
                }),
            );
        });
        await flush();

        fireClick(
            Array.from(document.querySelectorAll("button")).find((button) =>
                button.textContent?.includes("Resolve File"),
            ) ?? null,
        );
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "openMerge",
            filePath: "src/a.ts",
        });
    });

    it("shows file counts and explicit finish controls", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        createRootHost();

        await import("../../src/webviews/react/merge-conflicts-session/MergeConflictSessionApp");
        await flush();
        vscode.postMessage.mockClear();

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "setSessionData",
                        data: {
                            sourceBranch: "feature",
                            targetBranch: "main",
                            operation: "merge",
                            selectedPath: "src/auth.ts",
                            files: [
                                {
                                    path: "src/auth.ts",
                                    code: "UU",
                                    ours: "Modified",
                                    theirs: "Modified",
                                    resolved: false,
                                },
                                {
                                    path: "go.mod",
                                    code: "UU",
                                    ours: "Modified",
                                    theirs: "Modified",
                                    resolved: true,
                                },
                            ],
                        },
                    },
                }),
            );
        });
        await flush();

        expect(document.body.textContent).toContain("Unresolved 1 file");
        expect(document.body.textContent).toContain("Resolved 1 file");
        const finishButton = Array.from(document.querySelectorAll("button")).find((button) =>
            button.textContent?.includes("Finish Merge"),
        ) as HTMLButtonElement;
        const simpleButton = Array.from(document.querySelectorAll("button")).find((button) =>
            button.textContent?.includes("Resolve All Simple Conflicts"),
        );
        expect(finishButton.disabled).toBe(true);
        expect(simpleButton).toBeUndefined();

        fireClick(
            Array.from(document.querySelectorAll("button")).find((button) =>
                button.textContent?.includes("Abort Merge"),
            ) ?? null,
        );
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "abort" });
    });
});

describe("ProjectComparisonApp integration", () => {
    const repository = {
        repoId: ".",
        name: "IntelliGit",
        root: "/workspace/IntelliGit",
        relativePath: "packages/IntelliGit",
        color: "#4CAF50",
    };
    const files = [
        {
            repoId: ".",
            repoRoot: repository.root,
            path: "src/a.ts",
            status: "M",
            additions: 2,
            deletions: 1,
        },
        {
            repoId: ".",
            repoRoot: repository.root,
            path: "src/nested/b.ts",
            status: "A",
            additions: 4,
            deletions: 0,
        },
    ];

    function sendUpdate(updatedFiles: typeof files): void {
        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        type: "update", id: "1", tabs: [{ id: "1", repo: "repo", label: "feature ↔ main" }],
                        branchName: "feature/tree-ux",
                        targetLabel: "main",
                        repository,
                        files: updatedFiles,
                    },
                }),
            );
        });
    }

    it("keeps the selected comparison isolated and restores its filter and scroll", async () => {
        vi.resetModules();
        const api = installVsCodeMock();
        createRootHost();
        await import("../../src/webviews/react/project-comparison/ProjectComparisonApp");
        await flush();
        const tabs = ["main", "release"].map((label, index) => ({ id: String(index), label, repo: "repo" }));
        const send = (data: unknown) => act(() => { window.dispatchEvent(new MessageEvent("message", { data })); });
        const update = (id: string, viewState?: unknown) => send({ type: "update", id, tabs, viewState, files,
            branchName: tabs[Number(id)].label, targetLabel: "Working Tree", repository });

        send({ type: "empty" });
        fireClick(document.querySelector('button'));
        expect(api.postMessage).toHaveBeenCalledWith({ type: "newComparison", committed: false });
        update("0");
        const filter = document.querySelector('input[aria-label="Filter files by name or path"]') as HTMLInputElement;
        fireInput(filter, "nested");
        const selector = document.querySelector("select") as HTMLSelectElement;
        act(() => {
            selector.value = "1";
            selector.dispatchEvent(new Event("change", { bubbles: true }));
        });
        expect(api.postMessage).toHaveBeenCalledWith({ type: "activate", id: "1" });
        update("1");
        expect(filter.value).toBe("");
        fireClick(document.querySelector('[aria-label="Close comparison"]'));
        expect(api.postMessage).toHaveBeenCalledWith({ type: "close", id: "1" });
        update("0", { filterText: "nested", activePath: "src/nested/b.ts", scrollTop: 42,
            seenDirs: ["src", "src/nested"], expandedDirs: ["src", "src/nested"] });
        expect(filter.value).toBe("nested");
        expect(document.querySelector('[role="tree"]')?.scrollTop).toBe(42);
        expect(document.querySelector('[aria-selected="true"]')?.getAttribute("title")).toBe("src/nested/b.ts");
    });

    it("renders comparison context and supports keyboard tree interaction", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        createRootHost();

        await import("../../src/webviews/react/project-comparison/ProjectComparisonApp");
        await flush();
        expect(vscode.postMessage).toHaveBeenCalledWith({ type: "ready" });

        sendUpdate(files);
        await flush();

        expect(document.body.textContent).toContain("feature/tree-ux ↔ main");
        expect(document.body.textContent).toContain("packages/IntelliGit");

        let srcFolder = document.querySelector('[role="treeitem"][title="src"]');
        expect(srcFolder?.getAttribute("aria-expanded")).toBe("true");
        expect(srcFolder?.getAttribute("aria-level")).toBe("1");
        expect((srcFolder as HTMLElement).tabIndex).toBe(0);

        fireKey(srcFolder, "Enter");
        await flush();
        expect(srcFolder?.getAttribute("aria-expanded")).toBe("false");
        expect(document.querySelector('[role="treeitem"][title="src/a.ts"]')).toBeNull();

        const docsFile = {
            repoId: ".",
            repoRoot: repository.root,
            path: "docs/readme.md",
            status: "A" as const,
            additions: 1,
            deletions: 0,
        };
        sendUpdate([...files.map((file) => ({ ...file })), docsFile]);
        await flush();

        srcFolder = document.querySelector('[role="treeitem"][title="src"]');
        expect(srcFolder?.getAttribute("aria-expanded")).toBe("false");
        expect(document.querySelector('[role="treeitem"][title="src/a.ts"]')).toBeNull();
        expect(
            document.querySelector('[role="treeitem"][title="docs"]')?.getAttribute(
                "aria-expanded",
            ),
        ).toBe("true");
        expect(document.querySelector('[role="treeitem"][title="docs/readme.md"]')).not.toBeNull();

        fireKey(srcFolder, "ArrowRight");
        await flush();
        expect(srcFolder?.getAttribute("aria-expanded")).toBe("true");

        fireKey(srcFolder, "ArrowLeft");
        await flush();
        expect(srcFolder?.getAttribute("aria-expanded")).toBe("false");

        fireKey(srcFolder, " ");
        await flush();
        expect(srcFolder?.getAttribute("aria-expanded")).toBe("true");

        const fileRow = document.querySelector('[role="treeitem"][title="src/a.ts"]');
        expect(fileRow?.getAttribute("aria-level")).toBe("2");
        expect((fileRow as HTMLElement).tabIndex).toBe(0);

        vscode.postMessage.mockClear();
        fireKey(fileRow, "Enter");
        expect(vscode.postMessage).toHaveBeenCalledWith({ id: "1", type: "openDiff", path: "src/a.ts" });

        vscode.postMessage.mockClear();
        fireKey(fileRow, " ");
        expect(vscode.postMessage).toHaveBeenCalledWith({ id: "1", type: "openDiff", path: "src/a.ts" });
    });

    it("filters comparison files by partial name or path and clears the text filter", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        createRootHost();

        await import("../../src/webviews/react/project-comparison/ProjectComparisonApp");
        await flush();
        sendUpdate(files);
        await flush();

        const input = document.querySelector(
            'input[aria-label="Filter files by name or path"]',
        ) as HTMLInputElement;
        fireKey(document.querySelector('[role="treeitem"][title="src"]'), "ArrowLeft");
        await flush();

        // Matching a filename ignores case and surrounding whitespace, and reveals collapsed files.
        vscode.postMessage.mockClear();
        fireInput(input, " A.T ");
        await flush();
        expect(document.querySelector('[role="treeitem"][title="src/a.ts"]')).not.toBeNull();
        expect(document.querySelector('[role="treeitem"][title="src/nested/b.ts"]')).toBeNull();
        expect(document.body.textContent).toContain("1 / 2");
        expect(vscode.postMessage.mock.calls.every(([message]) => message.type === "viewState")).toBe(true);

        fireInput(input, "NEST");
        await flush();
        expect(document.querySelector('[role="treeitem"][title="src/a.ts"]')).toBeNull();
        const matchedFile = document.querySelector('[role="treeitem"][title="src/nested/b.ts"]');
        expect(matchedFile).not.toBeNull();
        fireKey(matchedFile, "Enter");
        expect(vscode.postMessage).toHaveBeenCalledWith({
            type: "openDiff", id: "1",
            path: "src/nested/b.ts",
        });

        const refreshedFiles = [...files, { ...files[1], path: "src/nested/c.ts" }];
        sendUpdate(refreshedFiles);
        await flush();
        expect(input.value).toBe("NEST");
        expect(document.querySelector('[role="treeitem"][title="src/nested/c.ts"]')).not.toBeNull();
        expect(document.body.textContent).toContain("2 / 3");

        fireInput(input, "missing");
        await flush();
        expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(0);
        expect(document.body.textContent).toContain("No matching files");
        expect(document.body.textContent).toContain("0 / 3");

        fireClick(document.querySelector('button[aria-label="Clear file filter"]'));
        await flush();
        expect(input.value).toBe("");
        for (const file of refreshedFiles) {
            expect(document.querySelector(`[role="treeitem"][title="${file.path}"]`)).not.toBeNull();
        }
        expect(document.body.textContent).toContain("3 / 3");

        fireInput(input, "missing");
        fireKey(input, "Escape");
        await flush();
        expect(input.value).toBe("");
        expect(document.body.textContent).toContain("3 / 3");

        sendUpdate([]);
        await flush();
        expect(document.body.textContent).toContain("No differences");
    });

    it("reopens and scrolls to the active file while refresh is disabled", async () => {
        vi.resetModules();
        const vscode = installVsCodeMock();
        createRootHost();

        await import("../../src/webviews/react/project-comparison/ProjectComparisonApp");
        await flush();
        sendUpdate(files);
        await flush();

        let srcFolder = document.querySelector('[role="treeitem"][title="src"]');
        fireKey(srcFolder, "ArrowLeft");
        await flush();
        expect(document.querySelector('[role="treeitem"][title="src/nested/b.ts"]')).toBeNull();

        scrollIntoViewMock.mockClear();
        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: { type: "setActiveFile", path: "src/nested/b.ts" },
                }),
            );
        });
        await flush();

        srcFolder = document.querySelector('[role="treeitem"][title="src"]');
        const nestedFolder = document.querySelector(
            '[role="treeitem"][title="src/nested"]',
        );
        const activeFile = document.querySelector(
            '[role="treeitem"][title="src/nested/b.ts"]',
        );
        expect(srcFolder?.getAttribute("aria-expanded")).toBe("true");
        expect(nestedFolder?.getAttribute("aria-expanded")).toBe("true");
        expect(activeFile?.getAttribute("aria-selected")).toBe("true");
        expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "nearest" });

        const refreshButton = document.querySelector(
            'button[aria-label="Refresh"]',
        ) as HTMLButtonElement;
        vscode.postMessage.mockClear();
        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", { data: { type: "refreshing", active: true } }),
            );
        });
        await flush();
        expect(refreshButton.disabled).toBe(true);
        act(() => refreshButton.click());
        expect(vscode.postMessage).not.toHaveBeenCalledWith({ id: "1", type: "refresh" });

        act(() => {
            window.dispatchEvent(
                new MessageEvent("message", { data: { type: "refreshing", active: false } }),
            );
        });
        await flush();
        expect(refreshButton.disabled).toBe(false);
        act(() => refreshButton.click());
        expect(vscode.postMessage).toHaveBeenCalledWith({ id: "1", type: "refresh" });
    });
});
