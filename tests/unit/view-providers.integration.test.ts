import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const multiDiffMocks = vi.hoisted(() => ({
    openWorkingTreeChanges: vi.fn(async () => undefined),
    openShelvedChanges: vi.fn(async () => undefined),
}));
vi.mock("../../src/services/multiDiffService", () => multiDiffMocks);

type MessageHandler = (message: unknown) => void | Promise<void>;

class FakeEventEmitter<T> {
    private listeners: Array<(value: T) => void> = [];
    readonly event = (listener: (value: T) => void) => {
        this.listeners.push(listener);
        return { dispose: vi.fn() };
    };
    fire(value: T): void {
        for (const listener of this.listeners) listener(value);
    }
    dispose = vi.fn();
}

class FakeTreeItem {
    public iconPath?: unknown;
    public contextValue?: string;
    public description?: string;
    public command?: unknown;
    constructor(
        public readonly label: string,
        public readonly collapsibleState: number = 0,
    ) {}
}

class FakeThemeIcon {
    constructor(
        public readonly id: string,
        public readonly color?: unknown,
    ) {}
}

class FakeThemeColor {
    constructor(public readonly id: string) {}
}

class FakeDisposable {
    constructor(private readonly disposeFn?: () => void) {}
    dispose(): void {
        this.disposeFn?.();
    }
}

const showErrorMessage = vi.fn(async (): Promise<string | undefined> => undefined);
const showWarningMessage = vi.fn(async () => undefined);
const showInformationMessage = vi.fn(async () => undefined);
const showTextDocument = vi.fn(async () => undefined);
const showQuickPick = vi.fn();
const executeCommand = vi.fn(async () => undefined);
const openTextDocument = vi.fn(async (arg) => {
    if (arg && typeof arg === "object" && "scheme" in arg && "path" in arg) {
        return { uri: arg, ...arg };
    }
    return {
        ...arg,
        uri: {
            scheme: "untitled",
            path: "/snapshot",
            fsPath: "/snapshot",
            toString: () => "untitled:/snapshot",
        },
    };
});
const readFile = vi.fn(async () => Buffer.from("working tree content", "utf8"));
const fsStat = vi.fn(async () => ({ type: 1, ctime: 0, mtime: 0, size: 1 }));
const writeFile = vi.fn(async () => undefined);
let registeredEditableDiffProvider:
    | {
          writeFile?: (uri: unknown, content: Uint8Array) => Promise<void> | void;
          readFile?: (uri: unknown) => Uint8Array;
      }
    | undefined;
const postMessageSpy = vi.fn();
const withProgress = vi.fn(
    async (_options: unknown, task: (progress: unknown, token: unknown) => Promise<unknown>) =>
        task(
            { report: vi.fn() },
            { isCancellationRequested: false, onCancellationRequested: vi.fn() },
        ),
);

const workspaceState: {
    workspaceFolders: Array<{ uri: { fsPath: string; path: string } }> | undefined;
    clearLastCommit: boolean;
} = {
    workspaceFolders: [{ uri: { fsPath: "/repo", path: "/repo" } }],
    clearLastCommit: true,
};

const vscodeMock = {
    EventEmitter: FakeEventEmitter,
    Disposable: FakeDisposable,
    env: { openExternal: vi.fn(async () => true) },
    TreeItem: FakeTreeItem,
    ThemeIcon: FakeThemeIcon,
    ThemeColor: FakeThemeColor,
    ProgressLocation: { Notification: 15 },
    FileType: { File: 1 },
    FileChangeType: { Changed: 0, Created: 1, Deleted: 2 },
    FileSystemError: {
        FileNotFound: (uri: unknown) => new Error(`File not found: ${String(uri)}`),
        NoPermissions: (message: string) => new Error(message),
    },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: {
        parse: (value: string) => ({ toString: () => value }),
        from: ({
            scheme,
            path,
            query,
        }: {
            scheme: string;
            path: string;
            query?: string;
        }): { scheme: string; path: string; query: string; fsPath: string; toString: () => string } => ({
            scheme,
            path,
            query: query ?? "",
            fsPath: path,
            toString: () => `${scheme}:${path}${query ? `?${query}` : ""}`,
        }),
        file: (value: string): { scheme: string; fsPath: string; path: string } => ({
            scheme: "file",
            fsPath: value,
            path: value,
        }),
        joinPath: (
            base: { fsPath?: string; path?: string },
            ...segments: string[]
        ): { fsPath: string; path: string } => {
            const basePath = base.fsPath ?? base.path;
            if (!basePath) {
                throw new Error("joinPath base must provide fsPath or path");
            }
            for (const segment of segments) {
                if (typeof segment !== "string") {
                    throw new Error("joinPath segments must be strings");
                }
            }
            const joined = [basePath, ...segments].join("/").replace(/\/+/g, "/");
            return { fsPath: joined, path: joined };
        },
    },
    languages: {
        registerDefinitionProvider: vi.fn(() => ({ dispose: vi.fn() })),
    },
    window: {
        showErrorMessage,
        showWarningMessage,
        showInformationMessage,
        showTextDocument,
        showQuickPick,
        showOpenDialog: vi.fn(),
        withProgress,
        onDidChangeActiveColorTheme: vi.fn(() => ({ dispose: vi.fn() })),
    },
    commands: {
        executeCommand,
    },
    workspace: {
        get workspaceFolders() {
            return workspaceState.workspaceFolders as
                | Array<{ uri: { fsPath: string; path: string } }>
                | undefined;
        },
        set workspaceFolders(value: Array<{ uri: { fsPath: string; path: string } }> | undefined) {
            workspaceState.workspaceFolders = value;
        },
        openTextDocument,
        getConfiguration: vi.fn(() => ({
            get: vi.fn((key: string, defaultValue?: unknown) =>
                key === "clearLastCommit" ? workspaceState.clearLastCommit : defaultValue,
            ),
        })),
        fs: { readFile, writeFile, stat: fsStat },
        registerTextDocumentContentProvider: vi.fn(() => ({ dispose: vi.fn() })),
        registerFileSystemProvider: vi.fn((_scheme, provider) => {
            registeredEditableDiffProvider = provider as typeof registeredEditableDiffProvider;
            return { dispose: vi.fn() };
        }),
        onDidCloseTextDocument: vi.fn(() => ({ dispose: vi.fn() })),
        onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
    },
};

const deleteFileWithFallback = vi.fn(async () => true);

vi.mock("vscode", () => vscodeMock);
vi.mock("../../src/views/webviewHtml", () => ({
    buildWebviewShellHtml: vi.fn(() => "<html></html>"),
}));
vi.mock("../../src/utils/fileOps", async () => {
    const actual = await vi.importActual("../../src/utils/fileOps");
    return {
        ...actual,
        deleteFileWithFallback,
    };
});

function createWebviewView() {
    let messageHandler: MessageHandler | undefined;
    let disposeHandler: (() => void) | undefined;

    const webview = {
        options: {},
        html: "",
        cspSource: "vscode-resource:",
        asWebviewUri: (uri: { fsPath?: string; path?: string }) => ({
            fsPath: `webview:${uri.fsPath ?? uri.path ?? ""}`,
            path: `webview:${uri.path ?? uri.fsPath ?? ""}`,
        }),
        postMessage: postMessageSpy,
        onDidReceiveMessage: vi.fn((cb: MessageHandler) => {
            messageHandler = cb;
            return { dispose: vi.fn() };
        }),
    };

    const view: Record<string, unknown> = {
        webview,
        visible: true,
        onDidChangeVisibility: vi.fn(() => ({ dispose: vi.fn() })),
        badge: undefined as { tooltip: string; value: number } | undefined,
        description: undefined as string | undefined,
        onDidDispose: vi.fn((cb: () => void) => {
            disposeHandler = cb;
            return { dispose: vi.fn() };
        }),
    };

    return {
        view,
        send: async (msg: unknown) => {
            if (messageHandler) {
                await messageHandler(msg);
            }
        },
        dispose: () => disposeHandler?.(),
    };
}

function makeGitOpsMock() {
    return {
        getLog: vi.fn(async () => [
            {
                hash: "abc1234",
                shortHash: "abc1234",
                message: "feat: test",
                author: "Mahesh",
                email: "m@example.com",
                date: "2026-02-19T00:00:00Z",
                parentHashes: [],
                refs: [],
            },
        ]),
        findCommitsByHashPrefix: vi.fn(async (hashPrefix: string) => [
            {
                hash: `${hashPrefix}full`,
                shortHash: hashPrefix.slice(0, 7),
                message: "hash match",
                author: "Mahesh",
                email: "m@example.com",
                date: "2026-02-19T00:00:00Z",
                parentHashes: [],
                refs: [],
            },
        ]),
        getUnpushedCommitHashes: vi.fn(async () => ["abc1234"]),
        getCommitDetail: vi.fn(async (hash: string) => ({
            hash,
            shortHash: hash.slice(0, 7),
            message: `detail:${hash}`,
            body: "",
            author: "Mahesh",
            email: "m@example.com",
            date: "2026-02-19T00:00:00Z",
            parentHashes: [],
            refs: [],
            files: [],
        })),
        getStatus: vi.fn(async () => [
            { path: "src/a.ts", status: "M", staged: false, additions: 1, deletions: 0 },
        ]),
        getFileContentAtRef: vi.fn(async (filePath: string, ref: string) => `${ref}:${filePath}`),
        listShelved: vi.fn(async () => [
            { index: 0, message: "On main: save", date: "2026-02-19T00:00:00Z", hash: "stashhash" },
        ]),
        getShelvedFiles: vi.fn(async () => [
            { path: "src/a.ts", status: "M", staged: false, additions: 2, deletions: 1 },
        ]),
        stageFiles: vi.fn(async () => undefined),
        commit: vi.fn(async () => "ok"),
        push: vi.fn(async () => "ok"),
        getPushBranch: vi.fn(async () => "main"),
        getPushHead: vi.fn(async () => "abcdef123456\nrefs/heads/main"),
        commitAndPush: vi.fn(async () => "ok"),
        getConflictOperation: vi.fn(async (): Promise<"merge" | "rebase" | null> => null),
        canAmendHead: vi.fn(async () => true),
        getPendingCommitMessage: vi.fn(async () => ""),
        getLastCommitMessage: vi.fn(async () => "last message"),
        rollbackAll: vi.fn(async () => undefined),
        rollbackFiles: vi.fn(async () => undefined),
        shelveSave: vi.fn(async () => "saved"),
        shelvePop: vi.fn(async () => "popped"),
        shelveApply: vi.fn(async () => "applied"),
        shelveDelete: vi.fn(async () => "deleted"),
        getShelvedFilePatch: vi.fn(async () => "diff --git a b"),
        getFileHistory: vi.fn(async () => "history line"),
    };
}

const testRepository = {
    name: "repo",
    root: "/repo",
} as const;

async function setupCommitPanelProvider() {
    const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
    const gitOps = makeGitOpsMock();
    const provider = new CommitPanelViewProvider(
        { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
        gitOps as unknown as object,
    );
    provider.setRepositoryContext(testRepository);
    const webview = createWebviewView();
    provider.resolveWebviewView(
        webview.view as unknown as object,
        {} as unknown as object,
        {} as unknown as object,
    );
    await webview.send({ type: "ready" });
    return { provider, gitOps, webview };
}

describe("view providers integration", () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        workspaceState.workspaceFolders = [{ uri: { fsPath: "/repo", path: "/repo" } }];
        workspaceState.clearLastCommit = true;
        readFile.mockResolvedValue(Buffer.from("working tree content", "utf8"));
        showWarningMessage.mockResolvedValue(undefined);
        const { registerDiffContentProvider } = await import("../../src/services/diffService");
        registerDiffContentProvider([]);
    });

    it("restores theme resources when the comparison sidebar is restored", async () => {
        const { ProjectBranchComparisonPanel } = await import("../../src/views/ProjectBranchComparisonPanel");
        const { FileIconThemeResolver } = await import("../../src/utils/fileIconTheme");
        const theme = vscodeMock.Uri.file("/test-theme");
        const resolver = FileIconThemeResolver.prototype;
        const root = vi.spyOn(resolver, "getThemeResourceRootUri").mockResolvedValue(theme as never);
        const folders = vi.spyOn(resolver, "getFolderIcons").mockResolvedValue({ folderIcon: { uri: "folder.svg" } });
        const icons = vi.spyOn(resolver, "decoratePathItems")
            .mockImplementation(async files => files.map(file => ({ ...file, icon: { uri: "go.svg" } })));
        const views = [createWebviewView(), createWebviewView()];
        const getBranchComparisonFiles = vi.fn(async () => [{ path: "admin/test.go", status: "M" }]);
        const panel = new ProjectBranchComparisonPanel(vscodeMock.Uri.file("/ext") as never, vi.fn());
        try {
            await panel.open(
                { info: { root: "/repo" }, gitOps: { getBranchComparisonFiles } } as never,
                "master", { kind: "working-tree", label: "Working Tree" },
            );
            const state = { filterText: "test", activePath: "admin/test.go", expandedDirs: ["admin"], seenDirs: ["admin"], scrollTop: 22 };
            for (const [index, view] of views.entries()) {
                panel.resolveWebviewView({ ...view.view, onDidChangeVisibility: vi.fn() } as never);
                postMessageSpy.mockClear();
                await view.send({ type: "ready" });
                await vi.waitFor(() => expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({
                    type: "update",
                    files: [expect.objectContaining({ icon: { uri: "go.svg" } })],
                    folderIcon: { uri: "folder.svg" },
                    viewState: index ? state : null,
                })));
                expect(view.view.webview).toMatchObject({
                    options: { localResourceRoots: expect.arrayContaining([theme]) },
                });
                await view.send({ type: "viewState", id: "1", state });
                view.dispose();
            }
            expect(getBranchComparisonFiles).toHaveBeenCalledOnce();
        } finally {
            panel.dispose();
            for (const spy of [root, folders, icons]) spy.mockRestore();
        }
    });

    it("CommitInfoViewProvider handles ready/set/clear lifecycle", async () => {
        const { CommitInfoViewProvider } = await import("../../src/views/CommitInfoViewProvider");
        const provider = new CommitInfoViewProvider({ fsPath: "/ext", path: "/ext" } as unknown as {
            fsPath: string;
            path: string;
        });
        const webview = createWebviewView();

        const openChanges = vi.fn();
        provider.onOpenCommitChanges(openChanges);
        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        provider.setCommitDetail({
            hash: "abc",
            shortHash: "abc",
            message: "msg",
            body: "",
            author: "a",
            email: "e",
            date: "d",
            parentHashes: [],
            refs: [],
            files: [],
        });
        expect(postMessageSpy).not.toHaveBeenCalledWith(
            expect.objectContaining({ type: "setCommitDetail" }),
        );

        await webview.send({ type: "ready" });
        await webview.send({ type: "openCommitChanges", commitHash: "abc", repoRoot: "/repo" });
        expect(openChanges).toHaveBeenCalledWith({ commitHash: "abc", repoRoot: "/repo" });
        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({ type: "setCommitDetail" }),
        );

        provider.clear();
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "clear" });

        webview.dispose();
        provider.dispose();
    });

    it("CommitGraphViewProvider refreshes history when the all-refs setting changes", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const originalConfiguration = vscodeMock.workspace.getConfiguration.getMockImplementation()!;
        let showAllRefs = false;
        vscodeMock.workspace.getConfiguration.mockImplementation(() => ({
            get: vi.fn((key: string, defaultValue?: unknown) =>
                key === "log.showAllRefs" ? showAllRefs : defaultValue),
        }));
        const gitOps = makeGitOpsMock();
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never, gitOps as never);
        const webview = createWebviewView();
        try {
            provider.setRepositoryContext(testRepository);
            provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
            await webview.send({ type: "ready" });
            expect(gitOps.getLog).toHaveBeenLastCalledWith(500, undefined, undefined, 0, false, {});
            const listeners = vscodeMock.workspace.onDidChangeConfiguration.mock.calls.map(
                (args) => (args as unknown as [(event: { affectsConfiguration: (key: string) => boolean }) => void])[0],
            );
            for (const enabled of [true, false]) {
                showAllRefs = enabled;
                gitOps.getLog.mockClear();
                for (const listener of listeners) {
                    listener({ affectsConfiguration: (key) => key === "intelligit.log.showAllRefs" });
                }
                await vi.waitFor(() => {
                    expect(gitOps.getLog).toHaveBeenLastCalledWith(500, undefined, undefined, 0, enabled, {});
                });
                await webview.send({ type: "filterText", text: "abc1234" });
                expect(gitOps.findCommitsByHashPrefix).toHaveBeenLastCalledWith("abc1234", 501, undefined, enabled, {});
                await webview.send({ type: "filterText", text: "" });
            }
        } finally {
            provider.dispose();
            vscodeMock.workspace.getConfiguration.mockImplementation(originalConfiguration);
        }
    });

    it("navigates actual edges in the clicked repository and lets users cancel a merge choice", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const hash = "a".repeat(40);
        const parent = "b".repeat(40);
        const sibling = "c".repeat(40);
        const base = (await makeGitOpsMock().getLog())[0];
        const entry = (root: string) => ({
            root, info: { ...testRepository, root }, executor: { run: vi.fn(async () => "origin git@github.com:org/app.git (fetch)") },
            gitOps: { ...makeGitOpsMock(), getBranches: vi.fn(async () => []), getLog: vi.fn(async () => [
                ...(root === "/other" ? [{ ...base, repoRoot: root, hash, parentHashes: [parent, sibling] }] : []),
                { ...base, repoRoot: root, hash: sibling },
                { ...base, repoRoot: root, hash: parent },
            ]) },
        });
        const entries = [entry("/repo"), entry("/other")];
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never,
            entries[0].gitOps as never, () => entries as never);
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();
        provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
        await webview.send({ type: "ready" });
        postMessageSpy.mockClear();
        const request = { type: "commitLink", action: "goToParent", hash, repoRoot: "/other" };
        showQuickPick.mockResolvedValueOnce(undefined);
        await webview.send(request);
        expect(postMessageSpy).not.toHaveBeenCalled();
        showQuickPick.mockImplementationOnce(async items => items[1]);
        await webview.send(request);
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "revealCommit", hash: sibling, repoRoot: "/repo" });
        await webview.send({ ...request, hash: parent, repoRoot: "/repo", action: "goToChild" });
        expect(postMessageSpy).toHaveBeenLastCalledWith({ type: "revealCommit", hash, repoRoot: "/other" });
        expect(entries[1].gitOps.getLog).toHaveBeenCalledTimes(1);
        await webview.send({ ...request, action: "openInBrowser" });
        expect(vscodeMock.env.openExternal.mock.calls.at(-1)?.[0].toString()).toBe(`https://github.com/org/app/commit/${hash}`);
        expect(entries[0].executor.run).not.toHaveBeenCalledWith(["remote", "-v"]);
        provider.dispose();
    });

    it("finds a child hidden by a text filter and selects it in the unfiltered graph", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const parent = { ...(await makeGitOpsMock().getLog())[0], repoRoot: "/repo" };
        const child = { ...parent, hash: "def4567", shortHash: "def4567", parentHashes: [parent.hash] };
        const gitOps = { ...makeGitOpsMock(), getChildHashes: vi.fn(async () => [child.hash]),
            getLog: vi.fn(async (_limit, _branch, text) => text ? [parent] : [child, parent]) };
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never, gitOps as never);
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();
        provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
        await webview.send({ type: "ready" });
        await webview.send({ type: "filterText", text: "parent" });
        postMessageSpy.mockClear();
        await webview.send({ type: "commitLink", action: "goToChild", hash: parent.hash, repoRoot: "/repo" });
        expect(gitOps.getChildHashes).toHaveBeenCalledWith(parent.hash, undefined, false);
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "setFilterText", text: "" });
        expect(postMessageSpy).toHaveBeenLastCalledWith({ type: "revealCommit", hash: child.hash, repoRoot: "/repo" });
        provider.dispose();
    });

    it("loads a parent beyond the first page without dropping the branch filter", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const base = (await makeGitOpsMock().getLog())[0];
        const rows = Array.from({ length: 501 }, (_, i) => ({
            ...base, repoRoot: "/repo", hash: String(i).padStart(40, "a"), parentHashes: [String(i + 1).padStart(40, "a")],
        }));
        const gitOps = { ...makeGitOpsMock(), getBranches: vi.fn(async () => [{ name: "main", isCurrent: true }]),
            getLog: vi.fn(async (limit, _branch, _filter, skip) => rows.slice(skip, skip + limit)) };
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never, gitOps as never);
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();
        provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
        provider.setBranches(await gitOps.getBranches() as never);
        await webview.send({ type: "ready" });
        await webview.send({ type: "filterBranch", branch: "main" });
        postMessageSpy.mockClear();
        await webview.send({ type: "commitLink", action: "goToParent", hash: rows[499].hash, repoRoot: "/repo" });
        expect(gitOps.getLog).toHaveBeenLastCalledWith(500, "main", undefined, 500, false, {});
        expect(postMessageSpy).toHaveBeenLastCalledWith({ type: "revealCommit", hash: rows[500].hash, repoRoot: "/repo" });
        provider.dispose();
    });

    it("CommitGraphViewProvider reveals a commit by resetting filters and posting a reveal message", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const gitOps = makeGitOpsMock();
        gitOps.getLog
            .mockResolvedValueOnce([
                {
                    hash: "old1111",
                    shortHash: "old1111",
                    message: "older",
                    author: "Mahesh",
                    email: "m@example.com",
                    date: "2026-02-18T00:00:00Z",
                    parentHashes: [],
                    refs: [],
                },
            ])
            .mockResolvedValueOnce([
                {
                    hash: "target123",
                    shortHash: "target12",
                    message: "target",
                    author: "Mahesh",
                    email: "m@example.com",
                    date: "2026-02-19T00:00:00Z",
                    parentHashes: [],
                    refs: [],
                },
            ]);
        const provider = new CommitGraphViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();

        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        await webview.send({ type: "ready" });
        postMessageSpy.mockClear();

        await provider.revealCommit("target123");

        expect(postMessageSpy).toHaveBeenCalledWith({ type: "setSelectedBranch", branch: null });
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "setFilterText", text: "" });
        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "loadCommits",
                append: false,
                commits: expect.arrayContaining([expect.objectContaining({ hash: "target123" })]),
            }),
        );
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "revealCommit", hash: "target123" });
        expect(gitOps.getCommitDetail).toHaveBeenCalledWith("target123");
        provider.dispose();
    });

    it("CommitGraphViewProvider reveals the commit even if detail loading fails", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const gitOps = makeGitOpsMock();
        gitOps.getLog.mockResolvedValue([
            {
                hash: "target123",
                shortHash: "target12",
                message: "target",
                author: "Mahesh",
                email: "m@example.com",
                date: "2026-02-19T00:00:00Z",
                parentHashes: [],
                refs: [],
            },
        ]);
        gitOps.getCommitDetail.mockRejectedValueOnce(new Error("detail failed"));
        const provider = new CommitGraphViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();

        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        await webview.send({ type: "ready" });
        postMessageSpy.mockClear();
        showErrorMessage.mockClear();

        await provider.revealCommit("target123");

        expect(postMessageSpy).toHaveBeenCalledWith({ type: "revealCommit", hash: "target123" });
        expect(showErrorMessage).toHaveBeenCalledWith("Commit graph error: detail failed");
        provider.dispose();
    });

    it("CommitGraphViewProvider queries only debounced visible commits and cancels obsolete requests", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        vi.useFakeTimers();
        const originalConfiguration = vscodeMock.workspace.getConfiguration.getMockImplementation()!;
        vscodeMock.workspace.getConfiguration.mockImplementation(() => ({
            get: vi.fn((key: string, defaultValue?: unknown) => key === "pipeline.providers"
                ? [{ type: "gitlab", url: "https://gitlab.example.test", token: "test-token" }] : defaultValue),
        }));
        const fetcher = vi.fn(async (_url: string, _options: RequestInit) => new Response(JSON.stringify([{ id: 42, status: "running" }])));
        vi.stubGlobal("fetch", fetcher);
        const gitOps = makeGitOpsMock();
        gitOps.getUnpushedCommitHashes.mockResolvedValue([]);
        const commits = Array.from({ length: 500 }, (_, index) => ({
            hash: index === 0 ? "abc1234" : `def${index}`, shortHash: "abc1234", repoRoot: "/repo", repoId: "repo",
            message: "commit", author: "test", email: "test@example.test", date: "2026-10-14T00:00:00Z", parentHashes: [], refs: [],
        }));
        gitOps.getLog.mockResolvedValue(commits);
        const entry = { root: "/repo", info: testRepository, gitOps,
            executor: { run: vi.fn(async () => "origin\tgit@gitlab.example.test:team/repo.git (fetch)") } };
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never,
            gitOps as never, () => [entry] as never);
        const webview = createWebviewView();
        const report = (hashes: string[]) => webview.send({ type: "setPipelineCommits",
            commits: hashes.map((hash) => ({ repoRoot: "/repo", hash })) });
        try {
            provider.setRepositoryContext(testRepository);
            provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
            await webview.send({ type: "ready" });
            await vi.advanceTimersByTimeAsync(1000);
            expect(fetcher).not.toHaveBeenCalled();

            await report(["def1", "def2"]);
            await vi.advanceTimersByTimeAsync(100);
            await report(["abc1234", "not-a-loaded-commit"]);
            await vi.advanceTimersByTimeAsync(249);
            expect(fetcher).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(fetcher).toHaveBeenCalledTimes(1);
            expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({
                type: "setPipelineStatuses", statuses: [expect.objectContaining({ repoRoot: "/repo", hash: "abc1234",
                    pipeline: expect.objectContaining({ state: "running" }) })],
            }));

            await vi.advanceTimersByTimeAsync(30_000);
            expect(fetcher).toHaveBeenCalledTimes(2);
            expect(fetcher.mock.calls.every(([url]) => new URL(url).searchParams.get("sha") === "abc1234")).toBe(true);
            await webview.send({ type: "openPipeline", repoRoot: "/repo", hash: "unknown", url: "https://untrusted.test" });
            expect(vscodeMock.env.openExternal).not.toHaveBeenCalled();
            await webview.send({ type: "openPipeline", repoRoot: "/repo", hash: "abc1234" });
            expect(vscodeMock.env.openExternal.mock.calls[0][0].toString())
                .toBe("https://gitlab.example.test/team/repo/-/pipelines/42");

            let finish!: (response: Response) => void;
            fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
            await report(["def1"]);
            await vi.advanceTimersByTimeAsync(250);
            expect(fetcher).toHaveBeenCalledTimes(3);
            const signal = fetcher.mock.calls[2][1].signal!;
            expect(signal.aborted).toBe(false);
            await report([]);
            expect(signal.aborted).toBe(true);
            postMessageSpy.mockClear();
            finish(new Response(JSON.stringify([{ id: 43, status: "failed" }])));
            await vi.advanceTimersByTimeAsync(60_000);
            expect(fetcher).toHaveBeenCalledTimes(3);
            expect(postMessageSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: "setPipelineStatuses" }));
            // GitLab initially has no pipeline. Refresh the graph before the
            // empty result expires, with the viewport report arriving afterwards.
            fetcher.mockResolvedValueOnce(new Response("[]"));
            await report(["def2"]);
            await vi.advanceTimersByTimeAsync(250);
            expect(fetcher).toHaveBeenCalledTimes(4);
            await provider.refresh();
            provider.refreshVisiblePipelineStatuses();
            await report(["def2"]);
            await vi.advanceTimersByTimeAsync(250);
            expect(fetcher).toHaveBeenCalledTimes(5);
            expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({
                type: "setPipelineStatuses", statuses: [expect.objectContaining({
                    hash: "def2", pipeline: expect.objectContaining({ state: "running" }),
                })],
            }));
            await report(["def2"]);
            await vi.advanceTimersByTimeAsync(250);
            expect(fetcher).toHaveBeenCalledTimes(5);
            webview.dispose();
        } finally {
            provider.dispose();
            vscodeMock.workspace.getConfiguration.mockImplementation(originalConfiguration);
            vi.unstubAllGlobals();
            vi.useRealTimers();
        }
    });

    it("accepts only the current history preview and cancels it when the graph closes", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never, makeGitOpsMock() as never);
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();
        provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
        await webview.send({ type: "ready" });
        const prompt = { operation: "reword" as const, repository: "repo", branch: "refs/heads/main",
            commits: [{ hash: "abc1234", subject: "A" }], message: "A" };
        postMessageSpy.mockReturnValue(true);
        try {
            const first = provider.editHistoryMessage(prompt);
            const firstId = postMessageSpy.mock.lastCall![0].id;
            const second = provider.editHistoryMessage(prompt);
            const secondId = postMessageSpy.mock.lastCall![0].id;
            await expect(first).resolves.toBeUndefined();
            await webview.send({ type: "finishHistoryEdit", id: firstId, message: "stale" });
            await webview.send({ type: "finishHistoryEdit", id: secondId, message: "B" });
            await expect(second).resolves.toBe("B");
            const closed = provider.editHistoryMessage(prompt);
            webview.dispose();
            await expect(closed).resolves.toBeUndefined();
        } finally {
            postMessageSpy.mockReset();
            provider.dispose();
        }
    });

    it("loads the hovered branch's configured upstream from the displayed repository", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const preview = { incoming: ["new upstream commit"], outgoing: ["local fix"] };
        const gitOps = { ...makeGitOpsMock(), getBranchTrackingPreview: vi.fn(async () => preview) };
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never, gitOps as never);
        const local = { name: "topic", upstream: "origin/base", hash: "abc1234", isRemote: false, isCurrent: true, ahead: 1, behind: 48 };
        provider.setRepositoryContext(testRepository);
        provider.setBranches([local, { ...local, name: "origin/base", hash: "def5678", isRemote: true, isCurrent: false }]);
        const webview = createWebviewView();
        provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
        await webview.send({ type: "ready" });
        const request = { type: "getTrackingPreview", requestId: 7, branchName: "topic" };
        await webview.send({ ...request, repoRoot: "/other" });
        expect(gitOps.getBranchTrackingPreview).not.toHaveBeenCalled();
        await webview.send({ ...request, repoRoot: "/repo" });
        expect(gitOps.getBranchTrackingPreview).toHaveBeenCalledWith(local, "def5678");
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "trackingPreview", requestId: 7, preview });
        provider.dispose();
    });

    it("filters local and remote branch histories through the picker and retains the filter on pagination", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const gitOps = makeGitOpsMock();
        const provider = new CommitGraphViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
        );
        provider.setRepositoryContext(testRepository);
        provider.setBranches(["main", "origin/feature/demo"].map((name) => ({
            name, hash: "abc1234", isRemote: name.startsWith("origin/"),
            isCurrent: name === "main", ahead: 0, behind: 0,
        })));
        const webview = createWebviewView();
        provider.resolveWebviewView(webview.view as unknown as object, {} as unknown as object, {} as unknown as object);
        await webview.send({ type: "ready" });
        const commit = (await gitOps.getLog())[0];
        gitOps.getLog.mockResolvedValue(Array.from({ length: 500 }, (_, i) => ({ ...commit, hash: `commit${i}` })));

        for (const branch of ["main", "origin/feature/demo"]) {
            showQuickPick.mockResolvedValueOnce({ label: branch, branch });
            await webview.send({ type: "chooseBranchFilter" });
            expect(gitOps.getLog).toHaveBeenLastCalledWith(500, branch, undefined, 0, false, {});
            expect(postMessageSpy).toHaveBeenCalledWith({ type: "setSelectedBranch", branch });
            await webview.send({ type: "loadMore" });
            expect(gitOps.getLog).toHaveBeenLastCalledWith(500, branch, undefined, 500, false, {});
        }
        expect(showQuickPick).toHaveBeenCalledWith(
            expect.arrayContaining([
                expect.objectContaining({ branch: null }),
                expect.objectContaining({ branch: "origin/feature/demo", description: "Remote branch" }),
            ]),
            expect.objectContaining({ title: "Filter commits by branch" }),
        );

        gitOps.getLog.mockClear();
        postMessageSpy.mockClear();
        showQuickPick.mockResolvedValueOnce(undefined);
        await webview.send({ type: "chooseBranchFilter" });
        expect(gitOps.getLog).not.toHaveBeenCalled();
        expect(postMessageSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: "setSelectedBranch" }));

        showQuickPick.mockResolvedValueOnce({ label: "All branches", branch: null });
        await webview.send({ type: "chooseBranchFilter" });
        expect(gitOps.getLog).toHaveBeenLastCalledWith(500, undefined, undefined, 0, false, {});
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "setSelectedBranch", branch: null });
        provider.dispose();
    });

    it("combines history filters across projects, branch, path picker, pagination, refresh and hash search", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const entry = (root: string) => ({
            root, info: { root, name: root.slice(1) },
            gitOps: {
                ...makeGitOpsMock(), getBranches: vi.fn(async () => []),
                getHistoryAuthors: vi.fn(async () => ["Shared <shared@test>", root.slice(1)]),
            },
        });
        const repo = entry("/repo");
        const other = entry("/other");
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never,
            repo.gitOps as never, () => [repo, other] as never);
        const view = createWebviewView();
        provider.setRepositoryContext(testRepository);
        provider.setBranches([{ name: "main", isCurrent: true, isRemote: false, ahead: 0, behind: 0, hash: "abc1234" }]);
        provider.resolveWebviewView(view.view as never, {} as never, {} as never);
        await view.send({ type: "ready" });
        expect(repo.gitOps.getHistoryAuthors).not.toHaveBeenCalled();
        await view.send({ type: "getHistoryAuthors" });
        const result = postMessageSpy.mock.calls.at(-1)![0];
        expect(result.type).toEqual("setHistoryAuthors");
        expect(result.authors.sort()).toEqual(["Shared <shared@test>", "other", "repo"]);
        const filters = { authors: "me", date: "7d" };
        await view.send({ type: "filterHistory", filters });
        expect(other.gitOps.getLog).toHaveBeenLastCalledWith(500, undefined, undefined, 0, false, filters);
        await view.send({ type: "filterText", text: "bugfix" });
        await view.send({ type: "filterBranch", branch: "main" });
        expect(repo.gitOps.getLog).toHaveBeenLastCalledWith(500, "main", "bugfix", 0, false, filters);
        vscodeMock.window.showOpenDialog.mockResolvedValueOnce([{ fsPath: "/repo/server/api" }]);
        await view.send({ type: "chooseHistoryPath", folder: true });
        const scoped = { ...filters, path: "server/api" };
        expect(repo.gitOps.getLog).toHaveBeenLastCalledWith(500, "main", "bugfix", 0, false, scoped);
        await view.send({ type: "loadMore" });
        expect(repo.gitOps.getLog).toHaveBeenLastCalledWith(500, "main", "bugfix", 1, false, scoped);
        await provider.refresh();
        expect(repo.gitOps.getLog).toHaveBeenLastCalledWith(501, "main", "bugfix", 0, false, scoped);
        await view.send({ type: "filterText", text: "abc1234" });
        expect(repo.gitOps.findCommitsByHashPrefix).toHaveBeenLastCalledWith("abc1234", 501, "main", false, scoped);
        provider.dispose();
    });

    it("does not append stale history while a branch filter is loading", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const gitOps = makeGitOpsMock();
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never, gitOps as never);
        provider.setRepositoryContext(testRepository);
        provider.setBranches([{ name: "feature", hash: "abc1234", isRemote: false, isCurrent: false, ahead: 0, behind: 0 }]);
        const webview = createWebviewView();
        provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
        await webview.send({ type: "ready" });
        const newCommits = [{ ...(await gitOps.getLog())[0], hash: "feature-commit" }];
        let finish!: (commits: typeof newCommits) => void;
        gitOps.getLog.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
        gitOps.getLog.mockClear();
        postMessageSpy.mockClear();
        const filtering = provider.filterByBranch("feature");
        await webview.send({ type: "loadMore" });
        finish(newCommits);
        await filtering;
        expect(gitOps.getLog).toHaveBeenCalledTimes(1);
        expect(postMessageSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: "loadCommits", append: true }));
        expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({
            type: "loadCommits", append: false,
            commits: [expect.objectContaining({ hash: "feature-commit" })],
        }));
        await webview.send({ type: "loadMore" });
        expect(gitOps.getLog).toHaveBeenLastCalledWith(500, "feature", undefined, 1, false, {});
        provider.dispose();
    });

    it("restores active branch and text filters when the graph webview is recreated", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const gitOps = makeGitOpsMock();
        const provider = new CommitGraphViewProvider({ fsPath: "/ext", path: "/ext" } as never, gitOps as never);
        provider.setRepositoryContext(testRepository);
        provider.setBranches([{ name: "feature", hash: "abc1234", isRemote: false, isCurrent: false, ahead: 0, behind: 0 }]);
        const first = createWebviewView();
        provider.resolveWebviewView(first.view as never, {} as never, {} as never);
        await first.send({ type: "ready" });
        await provider.filterByBranch("feature");
        await first.send({ type: "filterText", text: "fix bug" });
        first.dispose();
        const second = createWebviewView();
        provider.resolveWebviewView(second.view as never, {} as never, {} as never);
        postMessageSpy.mockClear();
        await second.send({ type: "ready" });
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "setSelectedBranch", branch: "feature" });
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "setFilterText", text: "fix bug" });
        expect(gitOps.getLog).toHaveBeenLastCalledWith(500, "feature", "fix bug", 0, false, {});
        provider.dispose();
    });

    it("CommitGraphViewProvider handles webview events and refresh/load flows", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const gitOps = makeGitOpsMock();
        const provider = new CommitGraphViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();

        const selected = vi.fn();
        const branchFilter = vi.fn();
        const branchAction = vi.fn();
        const chooseWorktreeLocation = vi.fn();
        const createWorktree = vi.fn();
        const openWorktree = vi.fn();
        const deleteWorktree = vi.fn();
        const commitAction = vi.fn();
        const openCommitFileDiff = vi.fn();
        const openCommitChanges = vi.fn();

        provider.onCommitSelected(selected);
        provider.onBranchFilterChanged(branchFilter);
        provider.onBranchAction(branchAction);
        provider.onChooseWorktreeLocation(chooseWorktreeLocation);
        provider.onCreateWorktree(createWorktree);
        provider.onOpenWorktree(openWorktree);
        provider.onDeleteWorktree(deleteWorktree);
        provider.onCommitAction(commitAction);
        provider.onOpenCommitFileDiff(openCommitFileDiff);
        provider.onOpenCommitChanges(openCommitChanges);

        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        await webview.send({ type: "ready" });
        expect(gitOps.getLog).toHaveBeenCalled();

        provider.setBranches([
            {
                name: "main",
                hash: "abc",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
        ]);
        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({ type: "setBranches" }),
        );

        await webview.send({ type: "selectCommit", hash: "abc1234" });
        expect(selected).toHaveBeenCalledWith("abc1234");

        await webview.send({ type: "filterBranch", branch: "main" });
        expect(branchFilter).toHaveBeenCalledWith("main");

        await webview.send({ type: "branchAction", action: "checkout", branchName: "main" });
        expect(branchAction).toHaveBeenCalledWith({ action: "checkout", branchName: "main" });

        await webview.send({ type: "chooseWorktreeLocation", currentLocation: "/repos" });
        expect(chooseWorktreeLocation).toHaveBeenCalledWith({ currentLocation: "/repos" });

        await webview.send({
            type: "createWorktree",
            payload: {
                repoRoot: "/repo",
                branchName: "main",
                createBranch: true,
                newBranchName: "feature/worktree",
                projectName: "repo-feature-worktree",
                location: "/repos",
            },
        });
        expect(createWorktree).toHaveBeenCalledWith({
            repoRoot: "/repo",
            branchName: "main",
            createBranch: true,
            newBranchName: "feature/worktree",
            projectName: "repo-feature-worktree",
            location: "/repos",
        });

        await webview.send({
            type: "openWorktree",
            payload: { repoRoot: "/repo", path: "/repo-feature" },
        });
        expect(openWorktree).toHaveBeenCalledWith({
            repoRoot: "/repo",
            path: "/repo-feature",
        });

        await webview.send({
            type: "deleteWorktree",
            payload: { repoRoot: "/repo", path: "/repo-feature" },
        });
        expect(deleteWorktree).toHaveBeenCalledWith({
            repoRoot: "/repo",
            path: "/repo-feature",
        });

        provider.openWorktreeDialog({
            repository: { repoId: ".", name: "repo", root: "/repo", color: "#4CAF50" },
            branch: {
                name: "main",
                hash: "abc",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
            defaultLocation: "/repos",
            defaultProjectName: "repo-main",
            worktrees: [{ path: "/repo", branch: "main", detached: false }],
        });
        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({ type: "openWorktreeDialog" }),
        );
        provider.setWorktreeLocationSelected("/next");
        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "worktreeLocationSelected",
            location: "/next",
        });
        provider.setWorktreeCreateResult({ success: false, message: "failed" });
        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "worktreeCreateResult",
            success: false,
            message: "failed",
        });
        provider.setRepositoryWorktrees("/repo", [
            { path: "/repo", branch: "main", detached: false },
            { path: "/repo-feature", branch: "feature/demo", detached: false },
        ]);
        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "setRepositoryWorktrees",
            worktreesByRoot: {
                "/repo": [
                    { path: "/repo", branch: "main", detached: false },
                    { path: "/repo-feature", branch: "feature/demo", detached: false },
                ],
            },
        });
        provider.openWorktreesDialog("/repo");
        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "openWorktreesDialog",
            repoRoot: "/repo",
        });
        provider.openWorktreesDialog();
        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "openWorktreesDialog",
        });
        provider.setWorktreeDeleteResult({ success: false, message: "dirty worktree" });
        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "worktreeDeleteResult",
            success: false,
            message: "dirty worktree",
        });

        await webview.send({ type: "commitAction", action: "copyRevision", hash: "abc1234" });
        expect(commitAction).toHaveBeenCalledWith({
            action: "copyRevision",
            hash: "abc1234",
        });

        await webview.send({
            type: "openCommitFileDiff",
            commitHash: "abc1234",
            filePath: "src/file.ts",
        });
        expect(openCommitFileDiff).toHaveBeenCalledWith({
            commitHash: "abc1234",
            filePath: "src/file.ts",
        });

        const logCallsBeforePagedFetch = gitOps.getLog.mock.calls.length;
        await webview.send({
            type: "openCommitChanges", commitHash: "abc1234", repoRoot: "/repo",
        });
        expect(openCommitChanges).toHaveBeenCalledWith({ commitHash: "abc1234", repoRoot: "/repo" });
        await webview.send({ type: "filterText", text: "feat" });
        await webview.send({ type: "loadMore" });
        expect(gitOps.getLog.mock.calls.length - logCallsBeforePagedFetch).toBe(2);

        const hashSearchCallsBefore = gitOps.findCommitsByHashPrefix.mock.calls.length;
        await webview.send({ type: "filterText", text: "55d744b" });
        expect(gitOps.findCommitsByHashPrefix.mock.calls.length - hashSearchCallsBefore).toBe(1);

        await webview.send({ type: "filterText", text: "feat" });
        gitOps.getLog.mockRejectedValueOnce(new Error("git failed"));
        await provider.refresh();
        expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Git log error"));

        provider.dispose();
    });

    it("does not reopen a slow working diff over a newer choice", async () => {
        const { provider, gitOps } = await setupCommitPanelProvider();
        let release!: (content: string) => void;
        gitOps.getFileContentAtRef.mockReturnValueOnce(new Promise<string>(resolve => { release = resolve; }));
        const slow = provider.openWorkingFileDiff({ repoRoot: "/repo", path: "slow.go" });
        await provider.openWorkingFileDiff({ repoRoot: "/repo", path: "latest.go" });
        release("old");
        await slow;
        expect(executeCommand.mock.calls.filter(([name]) => name === "vscode.diff").map(call => call[3]))
            .toEqual(["latest.go (HEAD ↔ Working Tree)"]);
        provider.dispose();
    });

    it("uses the actual worktree for identical paths, nested checkouts and editable snapshots", async () => {
        const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
        const entries = ["/repo", "/repo/nested", "/other"].map(root => {
            const gitOps = makeGitOpsMock();
            gitOps.getStatus.mockResolvedValue([{ repoRoot: root, path: "shared.md", status: "M", staged: false, additions: 1, deletions: 0 }]);
            return { root, gitOps, info: { name: root, root } };
        });
        const provider = new CommitPanelViewProvider(
            { fsPath: "/ext", path: "/ext" } as never, entries[0].gitOps as never, undefined, () => entries as never,
        );
        provider.setRepositoryContext(testRepository);
        await provider.refresh();
        const state = (uri: object) => provider.getDiffNavigationState({ document: { uri } } as never);
        expect(await state({ scheme: "intelligit-diff", query: "ref=HEAD&path=shared.md&repoRoot=%2Fother" }))
            .toMatchObject({ currentFile: 3, totalFiles: 3 });
        expect(await state({ scheme: "file", fsPath: "/repo/nested/shared.md" })).toMatchObject({ currentFile: 2 });
        expect(await state({ scheme: "intelligit-diff-editable", query: "ref=working-tree&path=shared.md&sourceFsPath=%2Fother%2Fshared.md" }))
            .toMatchObject({ currentFile: 3 });
        expect(await state({ scheme: "intelligit-diff", query: "ref=HEAD&path=shared.md&repoRoot=%2Fremoved" }))
            .toMatchObject({ active: false });
        provider.dispose();
    });

    it("keeps checked preview navigation within the original selection", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        gitOps.getStatus.mockResolvedValue(["a.ts", "b.ts", "c.ts"].map(path => ({
            repoRoot: "/repo", repoId: ".", path, status: "M", staged: false, additions: 1, deletions: 0,
        })));
        await provider.refresh();
        const targets = ["a.ts", "c.ts"].map(path => ({ repoRoot: "/repo", path }));
        await webview.send({ type: "previewCheckedDiffs", targets });
        expect(await provider.getDiffNavigationState()).toMatchObject({ currentFile: 1, totalFiles: 2 });
        await provider.navigateFile("next");
        expect(executeCommand).toHaveBeenCalledWith("vscode.diff", expect.anything(), expect.anything(), "c.ts (HEAD ↔ Working Tree) · 2/2");
        expect(await provider.getDiffNavigationState()).toMatchObject({ currentFile: 2, totalFiles: 2, hasNext: false });
        await provider.navigateFile("previous");
        expect(await provider.getDiffNavigationState()).toMatchObject({ currentFile: 1, hasPrevious: false });
        await webview.send({ type: "showDiff", target: targets[0] });
        expect(await provider.getDiffNavigationState()).toMatchObject({ totalFiles: 3 });
        provider.dispose();
    });

    it("CommitPanelViewProvider keeps collection diff scopes separate and rejects stale stash requests", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        gitOps.getStatus.mockResolvedValue([
            { repoId: ".", repoRoot: "/repo", path: "same.ts", status: "M", staged: false, additions: 1, deletions: 0 },
            { repoId: ".", repoRoot: "/repo", path: "same.ts", status: "M", staged: true, additions: 2, deletions: 0 },
        ]);
        await provider.refresh();
        await webview.send({ type: "showAllDiffs", repoRoot: "/repo" });
        expect(multiDiffMocks.openWorkingTreeChanges).toHaveBeenCalledWith(
            expect.arrayContaining([
                expect.objectContaining({ path: "same.ts", staged: false, repoRoot: "/repo" }),
                expect.objectContaining({ path: "same.ts", staged: true, repoRoot: "/repo" }),
            ]), "/repo", expect.anything(),
        );
        await webview.send({ type: "showAllShelfDiff", repoRoot: "/repo", index: 0, hash: "stashhash" });
        expect(multiDiffMocks.openShelvedChanges).toHaveBeenCalledWith(
            0, "/repo", expect.anything(), "stashhash",
        );
        multiDiffMocks.openShelvedChanges.mockClear();
        await webview.send({ type: "showAllShelfDiff", repoRoot: "/closed", index: 0, hash: "stashhash" });
        await webview.send({ type: "showAllShelfDiff", repoRoot: "/repo", index: 0, hash: "old-stash" });
        await webview.send({ type: "showAllShelfDiff", repoRoot: "/repo", index: 999, hash: "stashhash" });
        expect(multiDiffMocks.openShelvedChanges).not.toHaveBeenCalled();
        expect(showErrorMessage).toHaveBeenCalledWith("Stash is no longer available: 999");
        provider.dispose();
    });

    it("CommitGraphViewProvider preserves single-repo git log order for all-branches graphs", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const gitOps = makeGitOpsMock();
        gitOps.getLog.mockResolvedValueOnce([
            {
                hash: "head",
                shortHash: "head",
                message: "head",
                author: "Mahesh",
                email: "m@example.com",
                date: "2026-06-03T15:31:17+08:00",
                parentHashes: ["mid"],
                refs: ["HEAD -> feature/test"],
            },
            {
                hash: "mid",
                shortHash: "mid",
                message: "mid",
                author: "Mahesh",
                email: "m@example.com",
                date: "2026-06-03T13:20:27+08:00",
                parentHashes: ["base"],
                refs: [],
            },
            {
                hash: "base",
                shortHash: "base",
                message: "base",
                author: "Mahesh",
                email: "m@example.com",
                date: "2026-06-03T14:40:33+08:00",
                parentHashes: [],
                refs: [],
            },
        ]);

        const repositoryEntry = {
            root: "/repo",
            name: "repo",
            gitOps,
        };
        const provider = new CommitGraphViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
            () => [repositoryEntry] as never,
            (root: string) => (root === "/repo" ? (repositoryEntry as never) : null),
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();

        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        await webview.send({ type: "ready" });

        const loadCommitsMessage = postMessageSpy.mock.calls
            .map((call) => call[0])
            .find((message) => message?.type === "loadCommits");
        expect(loadCommitsMessage).toBeTruthy();
        expect(loadCommitsMessage.commits.map((commit: { hash: string }) => commit.hash)).toEqual([
            "head",
            "mid",
            "base",
        ]);

        provider.dispose();
    });

    it.each([["/a"], ["/b", "/c"], ["/a", "/b", "/c"], []].map(roots => ({ roots })))(
        "restores the confirmed project selection $roots in the same workspace only",
        async ({ roots }) => {
            const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
            const temp = mkdtempSync(join(tmpdir(), "intelligit-history-"));
            const entries = ["/a", "/b", "/c"].map(root => ({
                info: { root, name: root.slice(1) }, root, gitOps: { ...makeGitOpsMock(), getBranches: async () => [] },
            }));
            async function open(workspace: string) {
                const provider = new CommitGraphViewProvider({ fsPath: "/ext" } as never, entries[0].gitOps as never,
                    () => entries as never, undefined, { fsPath: join(temp, workspace) } as never);
                provider.setRepositoryContext(entries[0].info as never);
                const view = createWebviewView();
                provider.resolveWebviewView(view.view as never, {} as never, {} as never);
                await view.send({ type: "ready" });
                return { provider, view };
            }
            try {
                const first = await open("first");
                showQuickPick.mockResolvedValueOnce(entries.filter(entry => roots.includes(entry.root)));
                await first.view.send({ type: "chooseProjectFilter" });
                first.provider.dispose();
                postMessageSpy.mockClear();
                const reopened = await open("first");
                expect(postMessageSpy).toHaveBeenCalledWith({ type: "setHistoryProjects", roots: roots.length === 3 ? null : roots });
                reopened.provider.dispose();
                postMessageSpy.mockClear();
                const other = await open("other");
                expect(postMessageSpy).toHaveBeenCalledWith({ type: "setHistoryProjects", roots: null });
                other.provider.dispose();
            } finally {
                rmSync(temp, { recursive: true, force: true });
            }
        },
    );

    it("CommitGraphViewProvider deduplicates shared history before pagination, refresh, and hash search", async () => {
        const { CommitGraphViewProvider } = await import("../../src/views/CommitGraphViewProvider");
        const gitOps = { ...makeGitOpsMock(), getBranches: vi.fn(async () => []) };
        const otherGitOps = { ...makeGitOpsMock(), getBranches: vi.fn(async () => []) };
        const sharedCommits = Array.from({ length: 502 }, (_, index) => ({
            hash: `abcd${index.toString().padStart(4, "0")}`.padEnd(40, "0"),
            shortHash: `abcd${index.toString().padStart(4, "0")}`,
            message: `shared commit ${index}`,
            author: "Mahesh",
            email: "m@example.com",
            date: new Date(Date.UTC(2026, 5, 1) - index * 60_000).toISOString(),
            parentHashes: index < 501
                ? [`abcd${(index + 1).toString().padStart(4, "0")}`.padEnd(40, "0")]
                : [],
            refs: [],
            repoId: "repo",
            repoRoot: "/repo",
        }));
        const firstHistory = [{
            ...sharedCommits[0],
            hash: "first-only",
            message: "first repository only",
            date: "2026-06-02T00:00:00Z",
            parentHashes: [sharedCommits[0].hash],
        }, ...sharedCommits];
        const otherHistory = [{
            ...sharedCommits[0],
            hash: "other-only",
            message: "other repository only",
            date: "2026-06-01T12:00:00Z",
            parentHashes: [sharedCommits[0].hash],
        }, ...sharedCommits].map((commit) => ({ ...commit, repoId: "other", repoRoot: "/other" }));
        for (const [ops, history] of [[gitOps, firstHistory], [otherGitOps, otherHistory]] as const) {
            ops.getLog.mockImplementation(async (limit = 500, _branch, _text, skip = 0) =>
                history.slice(skip, skip + limit),
            );
            ops.findCommitsByHashPrefix.mockImplementation(async (prefix, limit = 500) =>
                history.filter((commit) => commit.hash.startsWith(prefix)).slice(0, limit),
            );
        }
        const entries = [
            { root: "/repo", info: testRepository, gitOps },
            { root: "/other", info: { name: "other", root: "/other" }, gitOps: otherGitOps },
        ];
        const provider = new CommitGraphViewProvider(
            { fsPath: "/ext", path: "/ext" } as never,
            gitOps as never,
            () => entries as never,
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();
        provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
        const lastCommitMessage = () => postMessageSpy.mock.calls
            .map((call) => call[0])
            .filter((message) => message?.type === "loadCommits")
            .at(-1);

        await webview.send({ type: "ready" });
        const firstPage = lastCommitMessage();
        const expectedHashes = ["first-only", "other-only", ...sharedCommits.map((commit) => commit.hash)];
        expect(firstPage.commits.map((commit) => commit.hash)).toEqual(expectedHashes.slice(0, 500));
        expect(firstPage.hasMore).toBe(true);
        expect(firstPage.commits.find((commit) => commit.hash === "other-only").repoRoot).toBe("/other");
        expect(firstPage.commits.find((commit) => commit.hash === sharedCommits[0].hash).repoRoot).toBe("/repo");

        await webview.send({ type: "loadMore" });
        const nextPage = lastCommitMessage();
        expect(nextPage.append).toBe(true);
        expect(nextPage.commits.map((commit) => commit.hash)).toEqual(expectedHashes.slice(500));
        expect(nextPage.hasMore).toBe(false);

        await provider.refresh();
        expect(lastCommitMessage().commits.map((commit) => commit.hash)).toEqual(expectedHashes);
        expect(lastCommitMessage().hasMore).toBe(false);

        await webview.send({ type: "filterText", text: "abcd" });
        expect(lastCommitMessage().commits.map((commit) => commit.hash)).toEqual(expectedHashes.slice(2, 502));
        await webview.send({ type: "loadMore" });
        expect(lastCommitMessage().commits.map((commit) => commit.hash)).toEqual(expectedHashes.slice(502));
        expect(lastCommitMessage().hasMore).toBe(false);

        // Select only the second project while the first is still the active repository.
        showQuickPick.mockResolvedValueOnce([entries[1]]);
        gitOps.findCommitsByHashPrefix.mockClear();
        await webview.send({ type: "chooseProjectFilter" });
        expect(lastCommitMessage().commits[0].repoRoot).toBe("/other");
        expect(gitOps.findCommitsByHashPrefix).not.toHaveBeenCalled();
        expect(provider.getHistoryRepositories()).toEqual([entries[1]]);
        provider.setBranches([{ name: "main", hash: "abc1234", isRemote: false, isCurrent: true, ahead: 0, behind: 0 }]);
        await provider.filterByBranch("main");
        expect(provider.getHistoryRepositories()).toEqual([entries[0]]);
        await provider.filterByBranch(null);
        expect(provider.getHistoryRepositories()).toEqual([entries[1]]);
        gitOps.getLog.mockClear();
        await webview.send({ type: "filterText", text: "" });
        await webview.send({ type: "loadMore" });
        await provider.refresh();
        expect(lastCommitMessage().commits.map(commit => commit.hash)).toEqual(otherHistory.map(commit => commit.hash));
        expect(gitOps.getLog).not.toHaveBeenCalled();
        showQuickPick.mockResolvedValueOnce(entries);
        await webview.send({ type: "chooseProjectFilter" });
        expect(lastCommitMessage().commits.map(commit => commit.hash)).toEqual(expectedHashes.slice(0, 500));

        // A click also narrows the history when the left-hand project is already active.
        otherGitOps.getLog.mockClear();
        await webview.send({ type: "branchPopupAction", action: "switchRepository", root: "/repo" });
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "setHistoryProjects", roots: ["/repo"] });
        expect(lastCommitMessage().commits[0].hash).toBe("first-only");
        expect(otherGitOps.getLog).not.toHaveBeenCalled();

        const switchAction = vi.fn();
        provider.onBranchPopupAction(switchAction);
        await webview.send({ type: "branchPopupAction", action: "switchRepository", root: "/other" });
        expect(switchAction).toHaveBeenCalledWith(expect.objectContaining({ root: "/other" }));
        provider.setRepositoryContext(entries[1].info as never);
        await provider.refresh({ reset: true });
        expect(lastCommitMessage().commits[0].hash).toBe("other-only");

        showQuickPick.mockResolvedValueOnce(entries);
        await webview.send({ type: "chooseProjectFilter" });
        expect(lastCommitMessage().commits.map(commit => commit.hash)).toEqual(expectedHashes.slice(0, 500));
        provider.dispose();
    });

    it.each(["merge", "rebase"] as const)("blocks ordinary commit and rollback during %s and routes Finish to the target repository", async operation => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        gitOps.getConflictOperation.mockResolvedValue(operation);
        await provider.refresh();
        expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({ type: "update", conflictSessionRoots: ["/repo"] }));
        for (const push of [false, true]) {
            await webview.send({ type: "commitSelected", paths: ["src/a.ts"], message: "only A", push });
        }
        for (const paths of [[], ["src/a.ts"]]) {
            showWarningMessage.mockResolvedValueOnce("Rollback");
            await webview.send({ type: "rollback", paths });
        }
        expect(gitOps.rollbackAll).not.toHaveBeenCalled();
        expect(gitOps.rollbackFiles).not.toHaveBeenCalled();
        expect(gitOps.stageFiles).not.toHaveBeenCalled();
        expect(gitOps.commit).not.toHaveBeenCalled();
        expect(gitOps.push).not.toHaveBeenCalled();
        await webview.send({ type: "openMergeSession", repoRoot: "/repo" });
        expect(executeCommand).toHaveBeenCalledWith("intelligit.openConflictSession", "/repo");
        gitOps.getConflictOperation.mockResolvedValue(null);
        await webview.send({ type: "commitSelected", paths: ["src/a.ts"], message: "only A" });
        expect(gitOps.commit).toHaveBeenCalledWith("only A", false, ["src/a.ts"]);
        provider.dispose();
    });

    it.each(["go", "png"])("reads the old name from HEAD and opens the new working path for a renamed %s file", async ext => {
        const { provider, gitOps } = await setupCommitPanelProvider();
        const old = "old." + ext;
        const name = "new." + ext;
        gitOps.getStatus.mockResolvedValue([{ repoRoot: "/repo", path: name, renamedFrom: old, status: "R", staged: true, additions: 1, deletions: 1 }] as never);
        await provider.refresh();
        await provider.openWorkingFileDiff({ repoRoot: "/repo", path: name });
        const call = executeCommand.mock.calls.find(([c]) => c === "vscode.diff")!;
        expect(call[2].fsPath).toBe("/repo/" + name);
        if (ext === "png") expect(JSON.parse(call[1].query)).toMatchObject({ path: "/repo/" + old, ref: "HEAD" });
        else expect(gitOps.getFileContentAtRef).toHaveBeenCalledWith(old, "HEAD");
        provider.dispose();
    });

    it("CommitPanelViewProvider handles commit flows", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        await webview.send({ type: "commit", message: "", amend: false });
        expect(showWarningMessage).toHaveBeenCalledWith("Enter a commit message.");

        await webview.send({
            type: "commitSelected",
            message: "feat: selected",
            amend: false,
            push: false,
            paths: [],
        });
        expect(showWarningMessage).toHaveBeenCalledWith("Select files to commit.");
        expect(gitOps.stageFiles).not.toHaveBeenCalled();

        await webview.send({ type: "commit", message: "feat: ok", amend: false });
        await webview.send({
            type: "commitSelected",
            message: "feat: selected",
            amend: false,
            push: true,
            paths: ["src/a.ts"],
        });
        await webview.send({ type: "commitAndPush", message: "feat: push", amend: false });
        expect(gitOps.commit).toHaveBeenCalled();
        expect(gitOps.push).toHaveBeenCalledTimes(2);
        expect(gitOps.stageFiles).toHaveBeenCalledWith(["src/a.ts"]);
        expect(gitOps.commit).toHaveBeenCalledWith("feat: selected", false, ["src/a.ts"]);
        expect(withProgress).toHaveBeenCalled();

        await webview.send({ type: "getLastCommitMessage" });
        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "lastCommitMessage",
            message: "last message",
        });
        provider.dispose();
    });

    it("CommitPanelViewProvider retains the submitted message when clearing is disabled", async () => {
        workspaceState.clearLastCommit = false;
        const { provider, webview } = await setupCommitPanelProvider();

        await webview.send({ type: "commitSelected", paths: ["src/a.ts"], message: "feat: retain", draftRevision: 3, amend: false });

        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "committed",
            draftRevision: 3,
            message: "feat: retain",
            amend: false,
        });
        provider.dispose();
    });

    it("CommitPanelViewProvider commits only checked paths even when other files are already staged", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();

        await webview.send({
            type: "commitSelected",
            message: "feat: selected only",
            amend: false,
            push: false,
            paths: ["src/a.ts"],
        });

        expect(gitOps.stageFiles).toHaveBeenCalledWith(["src/a.ts"]);
        expect(gitOps.commit).toHaveBeenCalledWith("feat: selected only", false, ["src/a.ts"]);
        provider.dispose();
    });

    it("reports a silent commit hook rejection and allows the same selection to be retried", async () => {
        const fs = await import("node:fs/promises");
        const { tmpdir } = await import("node:os");
        const { join } = await import("node:path");
        const { GitExecutor } = await import("../../src/git/executor");
        const { GitOps } = await import("../../src/git/operations");
        const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
        const root = await fs.mkdtemp(join(tmpdir(), "intelligit-commit-hook-"));
        const executor = new GitExecutor(root);
        const git = (...args: string[]) => executor.runWithStderr(args);
        const ops = new GitOps(executor, undefined, { repoId: ".", repoRoot: root });
        const uri = { fsPath: root, path: root };
        const provider = new CommitPanelViewProvider(uri as never, ops, () => uri as never);
        try {
            await git("init", "-q");
            await git("config", "user.name", "Test");
            await git("config", "user.email", "test@example.org");
            await git("config", "commit.gpgsign", "false");
            const hooks = join(root, ".git", "test-hooks");
            await fs.mkdir(hooks);
            await git("config", "core.hooksPath", hooks);
            await git("commit", "--allow-empty", "-qm", "base");
            const head = await git("rev-parse", "HEAD");
            const hook = join(hooks, "commit-msg");
            await fs.writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
            await fs.writeFile(join(root, "new.go"), "new contents");
            provider.setRepositoryContext({ ...testRepository, root });
            const webview = createWebviewView();
            provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
            await webview.send({ type: "ready" });

            const request = { type: "commitSelected", paths: ["new.go"], message: "add file", draftRevision: 2 };
            await webview.send(request);
            expect(await git("rev-parse", "HEAD")).toBe(head);
            expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Git command failed with exit code 1"));
            expect(showInformationMessage).not.toHaveBeenCalledWith(expect.stringContaining("Committed successfully"));
            expect(postMessageSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: "committed" }));

            await fs.writeFile(hook, "#!/bin/sh\nexit 0\n");
            await webview.send(request);
            expect((await git("show", "HEAD:new.go")).trim()).toBe("new contents");
            expect(postMessageSpy).toHaveBeenCalledWith({ type: "committed", draftRevision: 2, amend: false, message: "" });
        } finally {
            provider.dispose();
            await fs.rm(root, { recursive: true, force: true });
        }
    });

    it.each([
        { selected: ["new"], oldInCommit: false, amend: false },
        { selected: ["new", "old"], oldInCommit: true, amend: false },
        { selected: ["new"], oldInCommit: false, amend: true },
    ])("commits a rename with a reused source path ($selected, amend=$amend)", async ({ selected, oldInCommit, amend }) => {
        const fs = await import("node:fs/promises");
        const { tmpdir } = await import("node:os");
        const { join } = await import("node:path");
        const { GitExecutor } = await import("../../src/git/executor");
        const { GitOps } = await import("../../src/git/operations");
        const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
        const root = await fs.mkdtemp(join(tmpdir(), "intelligit-rename-"));
        const executor = new GitExecutor(root);
        const git = (...args: string[]) => executor.runWithStderr(args);
        const ops = new GitOps(executor, undefined, { repoId: ".", repoRoot: root });
        const uri = { fsPath: root, path: root };
        const provider = new CommitPanelViewProvider(uri as never, ops, () => uri as never);
        try {
            await git("init", "-q");
            await git("config", "user.name", "Test");
            await git("config", "user.email", "test@example.org");
            await git("config", "core.hooksPath", join(root, ".git", "empty-hooks"));
            await git("config", "commit.gpgsign", "false");
            await fs.writeFile(join(root, "old"), "original");
            await git("add", "old");
            await git("commit", "-qm", "base");
            await git("mv", "old", "new");
            await fs.writeFile(join(root, "old"), "independent");
            await fs.writeFile(join(root, "other"), "already staged");
            await git("add", "other");
            provider.setRepositoryContext({ ...testRepository, root });
            const webview = createWebviewView();
            provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
            await webview.send({ type: "ready" });
            await webview.send({ type: "commitSelected", paths: selected, message: "rename", amend });
            expect((await git("ls-tree", "--name-only", "HEAD")).trim().split("\n")).toEqual(oldInCommit ? ["new", "old"] : ["new"]);
            expect(await git("show", "HEAD:new")).toBe("original");
            expect((await git("diff", "--cached", "--name-only")).trim()).toBe("other");
            expect(await fs.readFile(join(root, "old"), "utf8")).toBe("independent");
            if (oldInCommit) expect(await git("show", "HEAD:old")).toBe("independent");
            else expect(await git("status", "--short")).toContain("?? old");
        } finally {
            provider.dispose();
            await fs.rm(root, { recursive: true, force: true });
        }
    });

    it("amends checked files, preserves the index and retries a rejected push against a local remote", async () => {
        const fs = await import("node:fs/promises");
        const { tmpdir } = await import("node:os");
        const { join } = await import("node:path");
        const { GitExecutor } = await import("../../src/git/executor");
        const { GitOps } = await import("../../src/git/operations");
        const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
        const root = await fs.mkdtemp(join(tmpdir(), "intelligit-amend-"));
        const executor = new GitExecutor(root);
        const git = (args: string[]) => executor.run(args);
        const ops = new GitOps(executor, undefined, { repoRoot: root });
        const uri = { fsPath: root, path: root };
        const provider = new CommitPanelViewProvider(uri as never, ops, () => uri as never);
        try {
            await git(["init", "-q"]);
            await git(["config", "user.name", "Test"]);
            await git(["config", "user.email", "test@example.org"]);
            await git(["config", "core.hooksPath", join(root, ".git", "empty-hooks")]);
            await git(["config", "commit.gpgSign", "false"]);
            await fs.writeFile(join(root, "a"), "initial");
            await fs.writeFile(join(root, "old"), "renamed");
            await fs.writeFile(join(root, "removed"), "deleted");
            await git(["add", "."]);
            await git(["commit", "-qm", "original"]);
            await git(["mv", "old", "new"]);
            await git(["rm", "removed"]);
            await fs.writeFile(join(root, "a"), "unrelated");
            await git(["add", "a"]);
            await fs.writeFile(join(root, "test[2].go"), "package test");
            await fs.writeFile(join(root, "test2.go"), "leave untracked");
            provider.setRepositoryContext({ ...testRepository, root });
            const webview = createWebviewView();
            provider.resolveWebviewView(webview.view as never, {} as never, {} as never);
            await webview.send({ type: "ready" });
            await webview.send({ type: "commitSelected", amend: true, message: "", paths: ["test[2].go", "new", "removed"] });
            expect((await git(["ls-tree", "--name-only", "HEAD"])).trim().split("\n")).toEqual(["a", "new", "test[2].go"]);
            expect(await git(["show", "HEAD:a"])).toBe("initial");
            expect((await git(["log", "-1", "--format=%s"])).trim()).toBe("original");
            await webview.send({ type: "commitSelected", amend: true, message: "corrected", paths: [] });
            expect((await git(["log", "-1", "--format=%s"])).trim()).toBe("corrected");
            expect((await git(["diff", "--cached", "--name-only"])).trim()).toBe("a");
            expect((await git(["rev-list", "--count", "HEAD"])).trim()).toBe("1");

            const remote = join(root, ".git", "test-remote.git");
            await git(["init", "--bare", remote]);
            await git(["remote", "add", "origin", remote]);
            await git(["push", "-u", "origin", "HEAD"]);
            const publishedHead = await git(["rev-parse", "HEAD"]);
            const indexBefore = await git(["write-tree"]);
            await webview.send({ type: "commitSelected", amend: true, message: "already published", paths: ["test2.go"], push: true });
            expect(await git(["rev-parse", "HEAD"])).toBe(publishedHead);
            expect(await git(["write-tree"])).toBe(indexBefore);
            expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({ type: "update", amendableRoots: [] }));
            await expect(ops.commit("already published", true, [])).rejects.toThrow("unpushed commit");
            await git(["remote", "set-url", "--push", "origin", join(root, ".git", "offline")]);
            showErrorMessage.mockImplementationOnce(async () => {
                await git(["remote", "set-url", "--push", "origin", remote]);
                return "Retry Push";
            });
            await webview.send({ type: "commitSelected", paths: ["test2.go"], message: "second", push: true });
            await vi.waitFor(() => expect(showInformationMessage).toHaveBeenCalledWith("Pushed repo successfully."));
            expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Committed locally"), "Retry Push");
            expect(await git(["rev-parse", "@{u}"])).toEqual(await git(["rev-parse", "HEAD"]));
            expect((await git(["rev-list", "--count", "HEAD"])).trim()).toBe("2");
            expect((await git(["diff", "--cached", "--name-only"])).trim()).toBe("a");
        } finally {
            provider.dispose();
            await fs.rm(root, { recursive: true, force: true });
        }
    });

    it("keeps the commit local if HEAD switches branches before the push", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        gitOps.getPushHead.mockResolvedValueOnce("abcdef123456\nrefs/heads/other");
        await webview.send({ type: "commitAndPush", message: "pin branch" });
        expect(gitOps.commit).toHaveBeenCalledTimes(1);
        expect(gitOps.push).not.toHaveBeenCalled();
        expect(showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("same local branch"));
        provider.dispose();
    });

    it.each([false, true])("reports a successful commit after push rejection and checks HEAD before retry (switched=%s)", async switched => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        gitOps.push.mockRejectedValueOnce(new Error("non-fast-forward"));
        if (switched) gitOps.getPushHead
            .mockResolvedValueOnce("abcdef123456\nrefs/heads/main")
            .mockResolvedValueOnce("abcdef123456\nrefs/heads/other");
        showErrorMessage.mockResolvedValueOnce("Retry Push");
        await webview.send({ type: "commitSelected", paths: ["new.go"], message: "test", push: true });
        expect(showErrorMessage).toHaveBeenCalledWith(expect.stringMatching(/Committed locally.*abcdef12.*non-fast-forward/), "Retry Push");
        expect(gitOps.commit).toHaveBeenCalledTimes(1);
        expect(gitOps.push).toHaveBeenCalledTimes(switched ? 1 : 2);
        expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({ type: "committed", message: "" }));
        provider.dispose();
    });

    it("CommitPanelViewProvider warns before committing newer edits to externally staged files", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        gitOps.getStatus.mockResolvedValue([
            {
                repoId: ".",
                repoRoot: "/repo",
                path: "src/a.ts",
                status: "M",
                staged: true,
                additions: 1,
                deletions: 0,
            },
            {
                repoId: ".",
                repoRoot: "/repo",
                path: "src/a.ts",
                status: "M",
                staged: false,
                additions: 1,
                deletions: 1,
            },
        ]);
        await webview.send({ type: "refresh" });
        gitOps.stageFiles.mockClear();

        await webview.send({
            type: "commitSelected",
            message: "feat: partial",
            amend: false,
            push: false,
            paths: ["src/a.ts"],
        });
        expect(showWarningMessage).toHaveBeenCalledWith(
            "该文件还有未暂存的新修改，继续提交会将最新工作区版本一并暂存和提交。",
            { modal: true },
            "继续提交",
        );
        expect(gitOps.stageFiles).not.toHaveBeenCalled();

        showWarningMessage.mockResolvedValueOnce("继续提交");
        await webview.send({
            type: "commitSelected",
            message: "feat: partial",
            amend: false,
            push: false,
            paths: ["src/a.ts"],
        });
        expect(gitOps.stageFiles).toHaveBeenCalledWith(["src/a.ts"]);

        provider.dispose();
    });

    it("CommitPanelViewProvider validates malformed commit payloads defensively", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();

        // Each payload exercises a single validation guard independently:
        // 1. Non-string message with valid paths → message guard
        await webview.send({
            type: "commitSelected",
            message: undefined,
            amend: false,
            push: false,
            paths: ["src/a.ts"],
        });
        // 2. Valid message with empty paths → paths guard
        await webview.send({
            type: "commitSelected",
            message: "valid msg",
            amend: false,
            push: false,
            paths: [],
        });
        // 3. Null message on commitAndPush → message guard
        await webview.send({ type: "commitAndPush", message: null, amend: false });

        expect(showWarningMessage).toHaveBeenCalledTimes(3);
        expect(showWarningMessage).toHaveBeenNthCalledWith(1, "Enter a commit message.");
        expect(showWarningMessage).toHaveBeenNthCalledWith(2, "Select files to commit.");
        expect(showWarningMessage).toHaveBeenNthCalledWith(3, "Enter a commit message.");
        expect(gitOps.stageFiles).not.toHaveBeenCalled();
        expect(gitOps.commit).not.toHaveBeenCalled();
        expect(gitOps.commitAndPush).not.toHaveBeenCalled();

        provider.dispose();
    });

    it("CommitPanelViewProvider updates description and fires file count after commit", async () => {
        const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
        const gitOps = makeGitOpsMock();
        const provider = new CommitPanelViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();

        // Register event listener BEFORE resolving the view (which triggers refreshData)
        const counts: number[] = [];
        provider.onDidChangeFileCount((n: number) => counts.push(n));

        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        await webview.send({ type: "ready" });

        const view = (provider as unknown as { view: Record<string, unknown> }).view;

        // Initial state: getStatus returns 1 file → description set, event fired
        expect(view.description).toBe("1");
        expect(counts).toContain(1);

        // After commit, getStatus returns 0 files → description cleared, event fired with 0
        gitOps.getStatus.mockResolvedValueOnce([]);
        await webview.send({ type: "commit", message: "feat: clear", amend: false });
        expect(view.description).toBe("");
        expect(counts).toContain(0);

        provider.dispose();
    });

    it("CommitPanelViewProvider handles rollback actions", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        showWarningMessage.mockResolvedValueOnce("Rollback");
        await webview.send({ type: "rollback", paths: [] });
        showWarningMessage.mockResolvedValueOnce("Rollback");
        await webview.send({ type: "rollback", paths: ["src/a.ts"] });
        expect(gitOps.rollbackAll).toHaveBeenCalled();
        expect(gitOps.rollbackFiles).toHaveBeenCalledWith(["src/a.ts"]);
        provider.dispose();
    });

    it("CommitPanelViewProvider handles diff/open/history actions", async () => {
        const { provider, webview } = await setupCommitPanelProvider();
        await webview.send({ type: "showDiff", path: "src/a.ts" });
        const diffCall = executeCommand.mock.calls.find((call) => call[0] === "vscode.diff");
        expect(diffCall).toEqual([
            "vscode.diff",
            expect.any(Object),
            expect.objectContaining({
                scheme: "file",
                fsPath: "/repo/src/a.ts",
                path: "/repo/src/a.ts",
            }),
            expect.stringContaining("src/a.ts"),
        ]);
        expect(diffCall?.[1]).toEqual(
            expect.objectContaining({
                path: expect.stringMatching(/\/a\.ts$/),
                query: expect.stringContaining("path=src%2Fa.ts"),
            }),
        );
        expect(readFile).toHaveBeenCalledWith(
            expect.objectContaining({
                scheme: "file",
                fsPath: "/repo/src/a.ts",
            }),
        );
        expect(openTextDocument).not.toHaveBeenCalledWith(
            expect.objectContaining({
                content: expect.any(String),
            }),
        );
        await webview.send({ type: "openFile", path: "src/a.ts" });
        await webview.send({ type: "showHistory", path: "src/a.ts" });
        expect(openTextDocument).toHaveBeenCalled();
        expect(showTextDocument).toHaveBeenCalled();
        provider.dispose();
    });

    it.each(["docs/新文件.txt", '"quoted.txt"'])("openCommitFileDiff preserves the parsed Git path %s", async filePath => {
        const { openCommitFileDiff, getCommitDiffSourceFileUri } = await import("../../src/services/diffService");
        const gitOps = {
            getFileContentAtRef: vi.fn(async (_filePath: string, ref: string) => `content:${ref}`),
        };
        const executor = {
            run: vi.fn(async () => "a1b2c3d4 parent1234"),
        };

        const result = await openCommitFileDiff(
            "a1b2c3d4",
            filePath,
            "/repo",
            gitOps as unknown as never,
            executor as unknown as never,
        );

        expect(result).not.toBeNull();
        const vscode = await import("vscode");
        expect(getCommitDiffSourceFileUri(result!.rightUri, vscode.Uri.file("/other-checkout"))?.fsPath)
            .toBe("/repo/" + filePath);
        expect(gitOps.getFileContentAtRef).toHaveBeenNthCalledWith(
            1,
            filePath,
            "parent1234",
        );
        expect(gitOps.getFileContentAtRef).toHaveBeenNthCalledWith(
            2,
            filePath,
            "a1b2c3d4",
        );
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("originalPath=" + encodeURIComponent(filePath)),
            }),
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("intelligitCommitDiff=1"),
            }),
            `${filePath} (parent12 ↔ a1b2c3d4)`,
        );
    });

    it("openCommitFileDiff replaces binary commit content with text placeholders", async () => {
        const { openCommitFileDiff } = await import("../../src/services/diffService");
        const gitOps = {
            getFileContentAtRef: vi.fn(async (_filePath: string, ref: string) =>
                ref === "parent1234" ? "parent\0binary" : "\u0001\u0002commit-binary",
            ),
        };
        const executor = {
            run: vi.fn(async () => "a1b2c3d4 parent1234"),
        };

        const result = await openCommitFileDiff(
            "a1b2c3d4",
            "profiles/cpu-hotspot.pprof",
            "/repo",
            gitOps as unknown as never,
            executor as unknown as never,
        );

        expect(result?.leftUri.path).toMatch(/\.txt$/);
        expect(result?.rightUri.path).toMatch(/\.txt$/);
        expect(openTextDocument).toHaveBeenCalledTimes(2);
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "intelligit-diff",
                path: expect.stringMatching(/\.txt$/),
            }),
            expect.objectContaining({
                scheme: "intelligit-diff",
                path: expect.stringMatching(/\.txt$/),
            }),
            "profiles/cpu-hotspot.pprof (parent12 ↔ a1b2c3d4)",
        );
    });

    it("openCommitFileDiff uses native git diff resources for previewable images", async () => {
        const { openCommitFileDiff } = await import("../../src/services/diffService");
        const gitOps = {
            getFileContentAtRef: vi.fn(async () => {
                throw new Error("text fallback should not run for previewable images");
            }),
        };
        const executor = {
            run: vi.fn(async () => "a1b2c3d4 parent1234"),
        };

        const result = await openCommitFileDiff(
            "a1b2c3d4",
            "assets/logo.png",
            "/repo",
            gitOps as unknown as never,
            executor as unknown as never,
        );

        expect(result).not.toBeNull();
        expect(gitOps.getFileContentAtRef).not.toHaveBeenCalled();
        expect(openTextDocument).not.toHaveBeenCalled();
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "git",
                path: "/repo/assets/logo.png",
                query: expect.stringContaining("\"ref\":\"parent1234\""),
            }),
            expect.objectContaining({
                scheme: "git",
                path: "/repo/assets/logo.png",
                query: expect.stringContaining("\"ref\":\"a1b2c3d4\""),
            }),
            "assets/logo.png (parent12 ↔ a1b2c3d4)",
        );
    });

    it("openCommitFileDiff uses an image placeholder for added previewable images", async () => {
        const { openCommitFileDiff } = await import("../../src/services/diffService");
        const gitOps = {
            getFileContentAtRef: vi.fn(async () => {
                throw new Error("text fallback should not run for added previewable images");
            }),
        };
        const executor = {
            run: vi.fn(async (args: string[]) => {
                if (args[0] === "rev-list" && args[1] === "--parents") {
                    return "a1b2c3d4 parent1234";
                }
                if (args[0] === "cat-file" && args[1] === "-e") {
                    return args[2] === "a1b2c3d4:assets/new-logo.png"
                        ? ""
                        : Promise.reject(new Error("missing"));
                }
                return "";
            }),
        };

        const result = await openCommitFileDiff(
            "a1b2c3d4",
            "assets/new-logo.png",
            "/repo",
            gitOps as unknown as never,
            executor as unknown as never,
        );

        expect(result).not.toBeNull();
        expect(gitOps.getFileContentAtRef).not.toHaveBeenCalled();
        expect(writeFile).toHaveBeenCalledWith(
            expect.objectContaining({
                scheme: "file",
                fsPath: expect.stringContaining("intelligit-image-placeholders"),
            }),
            expect.any(Uint8Array),
        );
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "file",
                fsPath: expect.stringContaining("intelligit-image-placeholders"),
            }),
            expect.objectContaining({
                scheme: "git",
                path: "/repo/assets/new-logo.png",
                query: expect.stringContaining("\"ref\":\"a1b2c3d4\""),
            }),
            "assets/new-logo.png (parent12 ↔ a1b2c3d4)",
        );
    });

    it("openCommitFileDiff uses an image placeholder for deleted previewable images", async () => {
        const { openCommitFileDiff } = await import("../../src/services/diffService");
        const gitOps = {
            getFileContentAtRef: vi.fn(async () => {
                throw new Error("text fallback should not run for deleted previewable images");
            }),
        };
        const executor = {
            run: vi.fn(async (args: string[]) => {
                if (args[0] === "rev-list" && args[1] === "--parents") {
                    return "a1b2c3d4 parent1234";
                }
                if (args[0] === "cat-file" && args[1] === "-e") {
                    return args[2] === "parent1234:assets/removed-logo.png"
                        ? ""
                        : Promise.reject(new Error("missing"));
                }
                return "";
            }),
        };

        const result = await openCommitFileDiff(
            "a1b2c3d4",
            "assets/removed-logo.png",
            "/repo",
            gitOps as unknown as never,
            executor as unknown as never,
        );

        expect(result).not.toBeNull();
        expect(gitOps.getFileContentAtRef).not.toHaveBeenCalled();
        expect(writeFile).toHaveBeenCalledWith(
            expect.objectContaining({
                scheme: "file",
                fsPath: expect.stringContaining("intelligit-image-placeholders"),
            }),
            expect.any(Uint8Array),
        );
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "git",
                path: "/repo/assets/removed-logo.png",
                query: expect.stringContaining("\"ref\":\"parent1234\""),
            }),
            expect.objectContaining({
                scheme: "file",
                fsPath: expect.stringContaining("intelligit-image-placeholders"),
            }),
            "assets/removed-logo.png (parent12 ↔ a1b2c3d4)",
        );
    });

    it("openCommitFileDiff keeps added files eligible for Open in Editor", async () => {
        const { openCommitFileDiff } = await import("../../src/services/diffService");
        const gitOps = {
            getFileContentAtRef: vi.fn(async (_filePath: string, ref: string) =>
                ref === "parent1234" ? "" : "package main\n",
            ),
        };
        const executor = {
            run: vi.fn(async (args: string[]) => {
                if (args[0] === "rev-list" && args[1] === "--parents") {
                    return "a1b2c3d4 parent1234";
                }
                if (args[0] === "cat-file" && args[1] === "-e") {
                    return args[2] === "a1b2c3d4:src/new-file.go" ? "" : Promise.reject(new Error("missing"));
                }
                return "";
            }),
        };

        const result = await openCommitFileDiff(
            "a1b2c3d4",
            "src/new-file.go",
            "/repo",
            gitOps as unknown as never,
            executor as unknown as never,
        );

        expect(result).not.toBeNull();
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("intelligitCommitDiff=1"),
            }),
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("intelligitCommitDiff=1"),
            }),
            "src/new-file.go (parent12 ↔ a1b2c3d4)",
        );
    });

    it("openBranchComparisonFileDiff compares renamed text snapshots with HEAD", async () => {
        const { openBranchComparisonFileDiff } = await import("../../src/services/diffService");
        const gitOps = {
            getFileContentAtRef: vi.fn(async (filePath: string, ref: string) =>
                `${ref}:${filePath}`,
            ),
        };

        await openBranchComparisonFileDiff(
            {
                repoId: ".",
                repoRoot: "/repo",
                path: "src/new-name.ts",
                oldPath: "src/old-name.ts",
                status: "R",
                additions: 2,
                deletions: 1,
            },
            "feature",
            { kind: "current-branch", label: "Current Branch" },
            "/repo",
            gitOps as unknown as never,
            undefined,
            2,
            "comparison-1",
        );

        expect(gitOps.getFileContentAtRef).toHaveBeenNthCalledWith(
            1,
            "src/old-name.ts",
            "feature",
        );
        expect(gitOps.getFileContentAtRef).toHaveBeenNthCalledWith(
            2,
            "src/new-name.ts",
            "HEAD",
        );
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("ref=feature"),
            }),
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("ref=HEAD"),
            }),
            "src/new-name.ts (feature ↔ Current Branch)",
            { viewColumn: 2, preview: true },
        );
        const diffCall = executeCommand.mock.calls.find((call) => call[0] === "vscode.diff");
        expect(diffCall?.[1]?.query).toContain("intelligitProjectComparison=comparison-1");
        expect(diffCall?.[2]?.query).toContain("intelligitProjectComparison=comparison-1");
        expect(new URLSearchParams(diffCall?.[2]?.query).get("sourceFsPath")).toBe("/repo/src/new-name.ts");
    });

    it("openBranchComparisonFileDiff previews an added HEAD image against a placeholder", async () => {
        const { openBranchComparisonFileDiff } = await import("../../src/services/diffService");
        const gitOps = {
            getFileContentAtRef: vi.fn(async () => {
                throw new Error("image text fallback should not run");
            }),
        };
        const executor = {
            run: vi.fn(async (args: string[]) => {
                if (args[0] === "cat-file" && args[2] === "HEAD:assets/new-logo.png") {
                    return "";
                }
                throw new Error("missing");
            }),
        };

        await openBranchComparisonFileDiff(
            {
                repoId: ".",
                repoRoot: "/repo",
                path: "assets/new-logo.png",
                status: "A",
                additions: 0,
                deletions: 0,
            },
            "feature",
            { kind: "current-branch", label: "Current Branch" },
            "/repo",
            gitOps as unknown as never,
            executor as unknown as never,
        );

        expect(gitOps.getFileContentAtRef).not.toHaveBeenCalled();
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "file",
                fsPath: expect.stringContaining("intelligit-image-placeholders"),
            }),
            expect.objectContaining({
                scheme: "git",
                path: "/repo/assets/new-logo.png",
                query: expect.stringContaining('"ref":"HEAD"'),
            }),
            "assets/new-logo.png (feature ↔ Current Branch)",
        );
        const diffCall = executeCommand.mock.calls.find((call) => call[0] === "vscode.diff");
        expect(diffCall?.[2]?.query).toContain('"originalPath":"assets/new-logo.png"');
    });

    it("openBranchComparisonFileDiff previews a working-tree deletion against a placeholder", async () => {
        const { openBranchComparisonFileDiff } = await import("../../src/services/diffService");
        const gitOps = {
            getFileContentAtRef: vi.fn(async () => {
                throw new Error("image text fallback should not run");
            }),
        };
        const executor = { run: vi.fn(async () => "") };
        fsStat.mockRejectedValueOnce(new Error("missing"));

        await openBranchComparisonFileDiff(
            {
                repoId: ".",
                repoRoot: "/repo",
                path: "assets/removed-logo.png",
                status: "D",
                additions: 0,
                deletions: 0,
            },
            "feature",
            { kind: "working-tree", label: "Working Tree" },
            "/repo",
            gitOps as unknown as never,
            executor as unknown as never,
        );

        expect(gitOps.getFileContentAtRef).not.toHaveBeenCalled();
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "git",
                path: "/repo/assets/removed-logo.png",
                query: expect.stringContaining('"originalPath":"assets/removed-logo.png"'),
            }),
            expect.objectContaining({
                scheme: "file",
                fsPath: expect.stringContaining("intelligit-image-placeholders"),
            }),
            "assets/removed-logo.png (feature ↔ Working Tree)",
        );
    });

    it("CommitPanelViewProvider opens binary working files as placeholder diffs", async () => {
        const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
        const gitOps = makeGitOpsMock();
        gitOps.getStatus.mockResolvedValueOnce([
            {
                repoRoot: "/repo",
                path: "profiles/cpu.pb.gz",
                status: "?",
                staged: false,
                additions: 0,
                deletions: 0,
            },
        ]);
        const provider = new CommitPanelViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
            () => ({ fsPath: "/repo", path: "/repo" }) as unknown as { fsPath: string; path: string },
            () => [
                {
                    root: "/repo",
                    uri: { fsPath: "/repo", path: "/repo" },
                    info: testRepository,
                    gitOps,
                    executor: { run: vi.fn(async () => "") },
                } as unknown as never,
            ],
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();
        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        await webview.send({ type: "ready" });

        await provider.openWorkingFileDiff({ repoRoot: "/repo", path: "profiles/cpu.pb.gz" });

        expect(openTextDocument).toHaveBeenCalledWith(
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("working-tree"),
            }),
        );
        expect(readFile).not.toHaveBeenCalled();
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.any(Object),
            expect.any(Object),
            expect.stringContaining("profiles/cpu.pb.gz"),
        );
        provider.dispose();
    });

    it("CommitPanelViewProvider opens previewable images with native git/file diff", async () => {
        const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
        const gitOps = makeGitOpsMock();
        gitOps.getStatus.mockResolvedValueOnce([
            {
                repoRoot: "/repo",
                path: "assets/logo.png",
                status: "M",
                staged: false,
                additions: 0,
                deletions: 0,
            },
        ]);
        const provider = new CommitPanelViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
            () => ({ fsPath: "/repo", path: "/repo" }) as unknown as { fsPath: string; path: string },
            () => [
                {
                    root: "/repo",
                    uri: { fsPath: "/repo", path: "/repo" },
                    info: testRepository,
                    gitOps,
                    executor: { run: vi.fn(async () => "") },
                } as unknown as never,
            ],
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();
        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        await webview.send({ type: "ready" });

        await provider.openWorkingFileDiff({ repoRoot: "/repo", path: "assets/logo.png" });

        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "git",
                path: "/repo/assets/logo.png",
                query: expect.stringContaining("\"ref\":\"HEAD\""),
            }),
            expect.objectContaining({
                scheme: "file",
                fsPath: "/repo/assets/logo.png",
                path: "/repo/assets/logo.png",
            }),
            expect.stringContaining("assets/logo.png"),
        );
        expect(openTextDocument).not.toHaveBeenCalled();
        provider.dispose();
    });

    it("openWorkingTreeFileDiff previews untracked images against an empty image", async () => {
        const { openWorkingTreeFileDiff } = await import("../../src/services/diffService");
        const gitOps = makeGitOpsMock();

        await openWorkingTreeFileDiff(
            {
                repoId: ".",
                repoRoot: "/repo",
                path: "assets/new-photo.jpg",
                status: "?",
                staged: false,
                additions: 0,
                deletions: 0,
            },
            "/repo",
            gitOps as unknown as object,
        );

        expect(writeFile).toHaveBeenCalledWith(
            expect.objectContaining({
                scheme: "file",
                fsPath: expect.stringContaining("intelligit-image-placeholders"),
            }),
            expect.any(Uint8Array),
        );
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "file",
                fsPath: expect.stringContaining("new-photo.jpg-left.png"),
            }),
            expect.objectContaining({
                scheme: "file",
                fsPath: "/repo/assets/new-photo.jpg",
            }),
            expect.stringContaining("assets/new-photo.jpg"),
        );
        expect(openTextDocument).not.toHaveBeenCalled();
    });

    it("CommitPanelViewProvider avoids editable diffs for binary working tree content", async () => {
        const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
        const gitOps = makeGitOpsMock();
        gitOps.getStatus.mockResolvedValueOnce([
            {
                repoRoot: "/repo",
                path: "profiles/cpu.sample",
                status: "M",
                staged: false,
                additions: 1,
                deletions: 1,
            },
        ]);
        readFile.mockResolvedValue(Buffer.from([0, 1, 2, 3, 4]));
        const provider = new CommitPanelViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
            () => ({ fsPath: "/repo", path: "/repo" }) as unknown as { fsPath: string; path: string },
            () => [
                {
                    root: "/repo",
                    uri: { fsPath: "/repo", path: "/repo" },
                    info: testRepository,
                    gitOps,
                    executor: { run: vi.fn(async () => "") },
                } as unknown as never,
            ],
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();
        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        await webview.send({ type: "ready" });

        await provider.openWorkingFileDiff({ repoRoot: "/repo", path: "profiles/cpu.sample" });

        expect(readFile).toHaveBeenCalled();
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.any(Object),
            expect.objectContaining({
                scheme: "intelligit-diff",
                path: expect.stringMatching(/\.txt$/),
            }),
            expect.stringContaining("profiles/cpu.sample"),
        );
        provider.dispose();
    });

    it("CommitPanelViewProvider preserves Markdown language in working tree diffs", async () => {
        const { CommitPanelViewProvider } = await import("../../src/views/CommitPanelViewProvider");
        const gitOps = makeGitOpsMock();
        gitOps.getStatus.mockResolvedValueOnce([
            {
                repoRoot: "/repo",
                path: "todo.md",
                status: "M",
                staged: false,
                additions: 16,
                deletions: 16,
            },
            {
                repoRoot: "/repo",
                path: "go.sum",
                status: "M",
                staged: false,
                additions: 1,
                deletions: 0,
            },
        ]);
        const executor = {
            run: vi.fn(async () => "@@ -1 +1 @@\n-old\n+new"),
        };
        const provider = new CommitPanelViewProvider(
            { fsPath: "/ext", path: "/ext" } as unknown as { fsPath: string; path: string },
            gitOps as unknown as object,
            () => ({ fsPath: "/repo", path: "/repo" }) as unknown as { fsPath: string; path: string },
            () => [
                {
                    root: "/repo",
                    uri: { fsPath: "/repo", path: "/repo" },
                    info: testRepository,
                    gitOps,
                    executor,
                } as unknown as never,
            ],
        );
        provider.setRepositoryContext(testRepository);
        const webview = createWebviewView();
        provider.resolveWebviewView(
            webview.view as unknown as object,
            {} as unknown as object,
            {} as unknown as object,
        );
        await webview.send({ type: "ready" });
        await new Promise((resolve) => setTimeout(resolve, 0));
        await provider.openWorkingFileDiff({ repoRoot: "/repo", path: "todo.md" });
        await new Promise((resolve) => setTimeout(resolve, 0));
        const markdownDiffCall = executeCommand.mock.calls.find((call) => call[0] === "vscode.diff");
        expect(markdownDiffCall?.[1]).toEqual(
            expect.objectContaining({
                path: expect.stringMatching(/\/todo\.md$/),
                query: expect.stringContaining("path=todo.md"),
            }),
        );
        expect(markdownDiffCall?.[2]).toEqual(
            expect.objectContaining({
                scheme: "file",
                path: "/repo/todo.md",
            }),
        );
        executeCommand.mockClear();

        provider.syncActiveEditor({
            document: {
                uri: {
                    scheme: "intelligit-diff-editable",
                    path: "/__intelligit_text_diff__/1/todo.md",
                    query: "ref=working-tree&path=todo.md",
                    fsPath: "/__intelligit_text_diff__/1/todo.md",
                },
            },
            selection: { active: { line: 1, character: 0 } },
        } as unknown as Parameters<typeof provider.syncActiveEditor>[0]);
        await new Promise((resolve) => setTimeout(resolve, 0));

        await expect(provider.getDiffNavigationState()).resolves.toMatchObject({
            active: true,
            currentFile: 1,
            totalFiles: 1,
        });
        executeCommand.mockClear();

        provider.syncActiveEditor(undefined);
        await new Promise((resolve) => setTimeout(resolve, 0));

        await expect(provider.getDiffNavigationState()).resolves.toMatchObject({ active: true });
        provider.dispose();
    });

    it("CommitPanelViewProvider delivers the stash repository to a ready webview", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        gitOps.listShelved.mockResolvedValue([
            { index: 0, message: "On main: first", date: "", hash: "first" },
            { index: 1, message: "On main: second", date: "", hash: "second" },
        ]);
        // A fresh webview cannot receive messages posted before its listener is installed.
        postMessageSpy.mockClear();
        await webview.send({ type: "ready" });
        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "setRepositoryContext",
            repository: testRepository,
        });
        expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({
            type: "update", selectedShelfIndex: 0,
        }));

        gitOps.listShelved.mockRejectedValueOnce(new Error("temporary read error"));
        postMessageSpy.mockClear();
        await provider.refresh();
        expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({
            type: "update", stashes: expect.arrayContaining([expect.objectContaining({ hash: "first" })]),
        }));
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "error", message: "Could not refresh stashes: temporary read error" });

        const selection = { hash: "second", repoRoot: "/repo" };
        gitOps.getShelvedFiles.mockRejectedValueOnce(new Error("Preview failed"));
        await webview.send({ type: "shelfSelect", ...selection });
        expect(postMessageSpy).toHaveBeenCalledWith({
            type: "error", message: "Preview failed", shelfSelection: selection,
        });

        await webview.send({ type: "shelfSelect", ...selection });
        expect(gitOps.getShelvedFiles).toHaveBeenLastCalledWith(1, "second");
        expect(postMessageSpy).toHaveBeenCalledWith(expect.objectContaining({
            type: "update", selectedShelfIndex: 1,
        }));
        await webview.send({ type: "shelfApply", ...selection });
        expect(gitOps.shelveApply).toHaveBeenCalledWith("second");
        provider.dispose();
    });

    it("CommitPanelViewProvider handles shelf operations", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        await webview.send({
            type: "shelveSave",
            name: "work",
            keepIndex: true,
            paths: ["src/a.ts"],
        });
        await webview.send({ type: "shelfPop", hash: "stashhash", repoRoot: "/repo" });
        await webview.send({ type: "shelfApply", hash: "stashhash", repoRoot: "/repo" });
        showWarningMessage.mockResolvedValueOnce("Delete");
        await webview.send({ type: "shelfDelete", hash: "stashhash", repoRoot: "/repo" });
        expect(gitOps.shelveSave).toHaveBeenCalledWith(["src/a.ts"], "work", {
            keepIndex: true,
        });
        gitOps.shelveSave.mockClear();
        await webview.send({
            type: "shelveSave",
            name: "all",
            repoRoot: "/repo",
            keepIndex: false,
        });
        expect(gitOps.shelveSave).toHaveBeenCalledWith(undefined, "all", {
            keepIndex: false,
        });
        expect(gitOps.shelvePop).toHaveBeenCalledWith("stashhash");
        expect(gitOps.shelveApply).toHaveBeenCalledWith("stashhash");
        expect(gitOps.shelveDelete).toHaveBeenCalledWith("stashhash");

        await webview.send({ type: "shelfSelect", hash: "missing", repoRoot: "/repo" });
        expect(postMessageSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "error",
                message: expect.stringContaining("Stash selection changed"),
            }),
        );

        openTextDocument.mockClear();
        executeCommand.mockClear();
        await webview.send({ type: "showShelfDiff", hash: "stashhash", repoRoot: "/repo", index: 0, path: "src/a.ts" });
        expect(gitOps.getFileContentAtRef).toHaveBeenNthCalledWith(1, "src/a.ts", "stashhash^");
        expect(gitOps.getFileContentAtRef).toHaveBeenNthCalledWith(2, "src/a.ts", "stashhash");
        expect(gitOps.getShelvedFilePatch).not.toHaveBeenCalled();
        expect(openTextDocument).toHaveBeenCalledTimes(2);
        expect(openTextDocument).toHaveBeenCalledWith(
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("path=src%2Fa.ts"),
            }),
        );
        expect(executeCommand).toHaveBeenCalledWith(
            "vscode.diff",
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("ref=stashhash%5E"),
            }),
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("ref=stashhash"),
            }),
            "src/a.ts (Stash 0)",
        );
        provider.dispose();
    });

    it("CommitPanelViewProvider handles file delete with confirmation", async () => {
        const { provider, webview } = await setupCommitPanelProvider();
        showWarningMessage.mockResolvedValueOnce("Delete");
        await webview.send({ type: "deleteFile", path: "src/a.ts" });
        expect(deleteFileWithFallback).toHaveBeenCalled();
        provider.dispose();
    });

    it("CommitPanelViewProvider rejects malformed array payloads strictly", async () => {
        const { provider, webview } = await setupCommitPanelProvider();
        // Mixed array with non-string elements should fail, not silently filter
        await webview.send({ type: "previewCheckedDiffs", paths: ["src/a.ts", 42] });
        expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("all elements"));
        // Non-array should also fail
        await webview.send({ type: "previewCheckedDiffs", paths: "not-an-array" });
        expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Expected string[]"));
        provider.dispose();
    });

    it("CommitPanelViewProvider rejects path traversal in file operations", async () => {
        const { provider, webview } = await setupCommitPanelProvider();
        await webview.send({ type: "showDiff", path: "../etc/passwd" });
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("escaping repo root"),
        );
        await webview.send({ type: "openFile", path: "/etc/passwd" });
        expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("non-relative"));
        provider.dispose();
    });

    it("CommitPanelViewProvider surfaces operation errors", async () => {
        const { provider, gitOps, webview } = await setupCommitPanelProvider();
        gitOps.shelveSave.mockRejectedValueOnce(new Error("stash failed"));
        await webview.send({ type: "shelveSave", paths: ["src/a.ts"] });
        expect(showErrorMessage).toHaveBeenCalledWith("stash failed");
        expect(postMessageSpy).toHaveBeenCalledWith({ type: "error", message: "stash failed" });
        provider.dispose();
    });

    it("CommitPanelViewProvider guards workspace-dependent actions", async () => {
        const { provider, webview } = await setupCommitPanelProvider();
        workspaceState.workspaceFolders = undefined;
        await webview.send({ type: "showDiff", path: "src/a.ts" });
        expect(showErrorMessage).toHaveBeenCalledWith("No IntelliGit repository is selected.");

        provider.dispose();
    });
});
