import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import type * as vscode from "vscode";

vi.mock("../../src/services/CopilotStatusBarController", () => ({
    CopilotStatusBarController: class { dispose = vi.fn(); },
}));
vi.mock("../../src/services/DiffOverlayController", async (importOriginal) => ({
    ...await importOriginal<typeof import("../../src/services/DiffOverlayController")>(),
    DiffOverlayController: class { dispose = vi.fn(); },
    showComparisonInOverlay: vi.fn(async () => undefined),
    openMergeInOverlay: vi.fn(async (_uri, open: () => Promise<void>) => open()),
}));

type CommandHandler = (...args: unknown[]) => unknown;

const openCommitChangesMock = vi.hoisted(() => vi.fn(async () => undefined));
const openBranchComparisonChangesMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../src/services/multiDiffService", async (importOriginal) => ({
    ...await importOriginal<typeof import("../../src/services/multiDiffService")>(),
    openCommitChanges: openCommitChangesMock,
    openBranchComparisonChanges: openBranchComparisonChangesMock,
}));

const registeredCommands = new Map<string, CommandHandler>();
const mockDisposables: Array<{ dispose: () => void }> = [];
const executeCommandFallback = vi.fn(async () => undefined);
const implementationEditors: Array<{
    document: { uri: { scheme: string; toString: () => string }; languageId: string; version: number; isClosed: boolean; lineAt: (line: number) => { range: MockRange } };
    setDecorations: ReturnType<typeof vi.fn>;
}> = [];
const registerCodeLensProvider = vi.fn(() => ({ dispose: vi.fn() }));
const registerInlayHintsProvider = vi.fn(() => ({ dispose: vi.fn() }));
const createTextEditorDecorationType = vi.fn(() => ({ dispose: vi.fn() }));
const implementationDiagnostics = new Set<(event: vscode.DiagnosticChangeEvent) => void>();
const showInformationMessage = vi.fn(async () => undefined);
const showErrorMessage = vi.fn(async () => undefined);
const showWarningMessage = vi.fn(
    async (_msg?: string, _opts?: unknown, ...items: string[]) => items[0],
);
const showInputBox = vi.fn(async (opts?: { prompt?: string; value?: string }) => {
    if (!opts?.prompt) return "input";
    if (opts.prompt.includes("New branch")) return "feature/new";
    if (opts.prompt.includes("New tag")) return "v1.0.0";
    if (opts.prompt.includes("Rename")) return "renamed-branch";
    if (opts.prompt.includes("Edit commit message")) return "edited message";
    return "input";
});
const showSaveDialog = vi.fn(async () => ({ fsPath: "/tmp/patch.diff", path: "/tmp/patch.diff" }));
const showOpenDialog = vi.fn(async () => [{ fsPath: "/tmp", path: "/tmp" }]);
const showQuickPick = vi.fn(async (items: Array<Record<string, unknown>>) => items[0]);
const createQuickPick = vi.fn();
const updateWorkspaceFolders = vi.fn(() => true);
const showTextDocument = vi.fn(async () => undefined);
const openTextDocument = vi.fn(async (arg: unknown) => arg);
const writeFile = vi.fn(async () => undefined);
const readFile = vi.fn(async () => Buffer.from(""));
const fsStat = vi.fn(async () => ({ type: 1, ctime: 0, mtime: 0, size: 1 }));
const clipboardWriteText = vi.fn(async () => undefined);
const createOutputChannel = vi.fn(() => ({ appendLine: vi.fn() }));
const createdStatusBarItems: Array<{
    text?: string;
    tooltip?: string;
    command?: string;
    name?: string;
    backgroundColor?: unknown;
    color?: unknown;
    accessibilityInformation?: unknown;
    show: ReturnType<typeof vi.fn>;
    hide: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
}> = [];
const createStatusBarItem = vi.fn(() => {
    const item = {
        text: "",
        tooltip: "",
        command: "",
        name: "",
        backgroundColor: undefined,
        color: undefined,
        accessibilityInformation: undefined,
        show: vi.fn(),
        hide: vi.fn(),
        dispose: vi.fn(),
    };
    createdStatusBarItems.push(item);
    return item;
});
const withProgress = vi.fn(
    async (
        _options: unknown,
        task: (
            progress: { report: ReturnType<typeof vi.fn> },
            token: {
                isCancellationRequested: boolean;
                onCancellationRequested: ReturnType<typeof vi.fn>;
            },
        ) => Promise<unknown>,
    ) =>
        task(
            { report: vi.fn() },
            { isCancellationRequested: false, onCancellationRequested: vi.fn() },
        ),
);
const registerWebviewViewProvider = vi.fn(() => ({ dispose: vi.fn() }));
const createTerminal = vi.fn(() => ({ show: vi.fn(), sendText: vi.fn() }));
const textDocListeners: Array<() => void> = [];
const closeDocListeners: Array<(document: { uri: { scheme?: string; toString?: () => string } }) => void> = [];
const saveDocListeners: Array<() => void> = [];
const createFileListeners: Array<() => void> = [];
const deleteFileListeners: Array<() => void> = [];
const renameFileListeners: Array<() => void> = [];
const activeEditorListeners: Array<(editor: unknown) => void> = [];
const editorSelectionListeners: Array<(event: { textEditor: unknown }) => void> = [];
const workspaceFolderListeners: Array<() => void> = [];
type FsWatchCallback = (...args: unknown[]) => void;
const fsWatchCallbacks: FsWatchCallback[] = [];
const fsWatchPaths: string[] = [];
const fileSystemWatchers: Array<{
    pattern: { baseUri: { fsPath: string }; pattern: string };
    change: MockEventEmitter<unknown>;
    create: MockEventEmitter<unknown>;
    delete: MockEventEmitter<unknown>;
    dispose: ReturnType<typeof vi.fn>;
}> = [];
const fsStatSync = vi.fn();
const fsReadFileSync = vi.fn();
let registeredDefinitionProvider:
    | {
          provideDefinition: (
              document: unknown,
              position: unknown,
          ) => Promise<unknown> | unknown;
      }
    | undefined;
type MockWebviewPanel = {
    webview: { postMessage: ReturnType<typeof vi.fn> };
    viewColumn: number | undefined;
    active: boolean;
    visible: boolean;
    emitMessage: (message: unknown) => Promise<void>;
    emitViewState: (active: boolean, viewColumn?: number) => Promise<void>;
    dispose: () => void;
};
function createComparisonView() {
    let receive: (message: unknown) => Promise<void>;
    let dispose: () => void;
    let id: string | undefined;
    return {
        webview: {
            options: {},
            asWebviewUri: (uri: unknown) => uri,
            onDidReceiveMessage(listener: typeof receive) { receive = listener; },
            postMessage: vi.fn(async message => {
                if (message.type === "update") id = message.id;
                return true;
            }),
        },
        onDidChangeVisibility: vi.fn(),
        onDidDispose(listener: () => void) { dispose = listener; },
        dispose: () => dispose(),
        show: vi.fn(),
        emitMessage: (message: object) => receive({ id, ...message }),
    };
}
let comparisonView: ReturnType<typeof createComparisonView> | undefined;
const createdWebviewPanels: MockWebviewPanel[] = [];
let latestWebviewPanel: MockWebviewPanel | undefined;

let workspaceFolders: Array<{ uri: { fsPath: string; path: string } }> | undefined = [
    { uri: { fsPath: "/repo", path: "/repo" } },
];
let workspaceFile:
    | { scheme: string; fsPath: string; path: string }
    | undefined;
let activeTextEditor:
    | {
          document: {
              uri: { fsPath: string; path: string; scheme: string };
          };
          selection?: { active: { line: number; character: number } };
      }
    | undefined = undefined;
let editorTabGroups: unknown[] = [{}, {}];

class MockTextDiff {
    constructor(readonly original: unknown, readonly modified: unknown) {}
}

class MockDisposable {
    constructor(private readonly fn: () => void) {}
    dispose(): void {
        this.fn();
    }
}

class MockPosition {
    constructor(
        public readonly line: number,
        public readonly character: number,
    ) {}
}

class MockRange {
    constructor(
        public readonly start: { line: number; character: number },
        public readonly end: { line: number; character: number },
    ) {}
}

class MockEventEmitter<T> {
    private listeners: Array<(value: T) => unknown> = [];
    readonly event = (listener: (value: T) => void) => {
        this.listeners.push(listener);
        return { dispose: vi.fn() };
    };
    fire(value: T): void {
        void this.fireAsync(value);
    }
    async fireAsync(value: T): Promise<void> {
        for (const listener of this.listeners) await listener(value);
    }
    dispose = vi.fn();
}

const defaultExecutorRunImpl = async (args: string[]) => {
    if (args[0] === "for-each-ref" && args[1].includes("upstream:remoteref")) {
        const name = args[2].slice("refs/heads/".length);
        return [args[2], "origin", `refs/heads/${name}`, "origin"].join("\0");
    }
    if (args.join(" ") === "branch --show-current") return "main";
    if (args.join(" ") === "symbolic-ref --quiet HEAD") return "refs/heads/main";
    if (args.join(" ") === "rev-parse --verify FETCH_HEAD") return "cab12345";
    if (args[0] === "rev-parse" && args[1] === "--verify" && args[2]?.startsWith("refs/heads/")) return "a1b2c3d4";
    if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return "main";
    if (args[0] === "rev-parse" && args[1] === "--short") return args[2]?.slice(0, 7) ?? "feed123";
    if (args[0] === "rev-parse" && args[1] === "HEAD") return "feed1234";
    if (args[0] === "worktree" && args[1] === "list") {
        return ["worktree /repo-a", "HEAD feed1234", "branch refs/heads/main", ""].join("\n");
    }
    if (args[0] === "format-patch") return "patch-content";
    if (args[0] === "log" && args.includes("--format=%B")) return "current commit body";
    if (args[0] === "rev-list" && args[1] === "--count") return "2";
    if (args[0] === "rev-list" && args[1] === "--parents") {
        const hash = args[args.length - 1];
        if (hash === "deadbee") return `${hash} parent1 parent2`;
        return `${hash} parent1`;
    }
    if (args[0] === "merge-base" && args.includes("refs/heads/feature-unmerged")) {
        throw new Error("not ancestor");
    }
    if (args[0] === "branch" && args[1] === "-d" && args[2] === "feature-force") {
        throw new Error("not fully merged");
    }
    return "";
};
const executorRun = vi.fn(defaultExecutorRunImpl);

const gitOpsState = {
    isRepository: vi.fn(async () => true),
    getBranches: vi.fn(async () => [
        { name: "main", hash: "feed1234", isRemote: false, isCurrent: true, ahead: 0, behind: 0 },
        {
            name: "feature-local",
            hash: "a1b2c3d4",
            isRemote: false,
            isCurrent: false,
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
        {
            name: "origin/feature-remote",
            hash: "a1b2c3d4",
            isRemote: true,
            isCurrent: false,
            remote: "origin",
            ahead: 0,
            behind: 0,
        },
        {
            name: "origin/force-fail",
            hash: "abc123",
            isRemote: true,
            isCurrent: false,
            remote: "origin",
            ahead: 0,
            behind: 0,
        },
    ]),
    getCommitDetail: vi.fn(async (hash: string) => ({
        hash,
        shortHash: hash.slice(0, 7),
        message: "msg",
        body: "",
        author: "Mahesh",
        email: "m@example.com",
        date: "2026-02-19T00:00:00Z",
        parentHashes: [],
        refs: [],
        files: [],
    })),
    getUnpushedCommitHashes: vi.fn(async () => ["a1b2c3d4", "feed1234", "deadbee"]),
    getFileContentAtRef: vi.fn(async (_filePath: string, ref: string) => `content:${ref}`),
    getBranchComparisonFiles: vi.fn(async () => [
        {
            repoId: ".",
            repoRoot: "/repo-a",
            path: "src/changed.ts",
            status: "M",
            additions: 1,
            deletions: 1,
        },
        {
            repoId: ".",
            repoRoot: "/repo-a",
            path: "src/next.ts",
            status: "M",
            additions: 2,
            deletions: 0,
        },
    ]),
    rollbackFiles: vi.fn(async () => undefined),
    shelveSave: vi.fn(async () => "saved"),
    getFileHistory: vi.fn(async () => "history"),
    getStatus: vi.fn(async () => []),
    listShelved: vi.fn(async () => []),
    getShelvedFiles: vi.fn(async () => []),
    getConflictedFiles: vi.fn(async () => []),
    getConflictFilesDetailed: vi.fn(async () => []),
    acceptConflictSide: vi.fn(async () => undefined),
    getConflictFileVersions: vi.fn(async () => ({ base: "", ours: "", theirs: "" })),
    deleteFile: vi.fn(async () => undefined),
    stageFile: vi.fn(async () => undefined),
    commit: vi.fn(async () => "committed"),
    commitAndPush: vi.fn(async () => "committed and pushed"),
    isMergeInProgress: vi.fn(async () => false),
    getReplayedCommitHash: vi.fn(async () => "abcd123"),
    isRebaseInProgress: vi.fn(async () => false),
    continueRebase: vi.fn(async () => "continued"),
    abortMerge: vi.fn(async () => ""),
    abortRebase: vi.fn(async () => ""),
    getConflictOperation: vi.fn(async (): Promise<"merge" | "rebase" | null> => null),
    getPendingCommitMessage: vi.fn(async () => ""),
    push: vi.fn(async () => ""),
};

const repositoryEntries = [
    {
        root: "/repo-a",
        uri: { fsPath: "/repo-a", path: "/repo-a" },
        info: { name: "repo-a", root: "/repo-a", relativePath: "repo-a" },
        executor: { run: executorRun, runWithStderr: executorRun },
        gitOps: gitOpsState,
    },
    {
        root: "/repo-b",
        uri: { fsPath: "/repo-b", path: "/repo-b" },
        info: { name: "repo-b", root: "/repo-b", relativePath: "repo-b" },
        executor: { run: executorRun, runWithStderr: executorRun },
        gitOps: gitOpsState,
    },
] as const;
let currentRepositoryRoot = repositoryEntries[0].root;

const deleteFileWithFallback = vi.fn(async () => true);
type MockExtensionContext = {
    extensionUri: { fsPath: string; path: string };
    subscriptions: Array<{ dispose: () => void }>;
};

let latestCommitGraphProvider: MockCommitGraphViewProvider | undefined;
let latestCommitPanelProvider: MockCommitPanelViewProvider | undefined;
let latestBlameController: MockEditorBlameController | undefined;

class MockCommitGraphViewProvider {
    static readonly viewType = "intelligit.commitGraph";
    private commitSelectedEmitter = new MockEventEmitter<string>();
    private branchFilterEmitter = new MockEventEmitter<string | null>();
    private branchActionEmitter = new MockEventEmitter<{
        action: string;
        branchName: string;
        repoRoot?: string;
        allRepositories?: boolean;
    }>();
    private branchPopupActionEmitter = new MockEventEmitter<{
        action: string;
        root?: string;
    }>();
    private chooseWorktreeLocationEmitter = new MockEventEmitter<{ currentLocation?: string }>();
    batchWorktrees = new MockEventEmitter<Record<string, unknown>>();
    onBatchWorktrees = this.batchWorktrees.event;
    openBatchWorktrees = vi.fn();
    setBatchWorktreeResult = vi.fn();
    private createWorktreeEmitter = new MockEventEmitter<Record<string, unknown>>();
    private openWorktreeEmitter = new MockEventEmitter<{ repoRoot: string; path: string }>();
    private deleteWorktreeEmitter = new MockEventEmitter<{ repoRoot: string; path: string }>();
    private commitActionEmitter = new MockEventEmitter<{
        action: string;
        hash: string;
    }>();
    private openCommitFileDiffEmitter = new MockEventEmitter<{
        commitHash: string;
        filePath: string;
    }>();

    constructor(_uri: unknown, _gitOps: unknown) {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        latestCommitGraphProvider = this;
    }
    onCommitSelected = this.commitSelectedEmitter.event;
    onBranchFilterChanged = this.branchFilterEmitter.event;
    onBranchAction = this.branchActionEmitter.event;
    onBranchPopupAction = this.branchPopupActionEmitter.event;
    onChooseWorktreeLocation = this.chooseWorktreeLocationEmitter.event;
    onCreateWorktree = this.createWorktreeEmitter.event;
    onOpenWorktree = this.openWorktreeEmitter.event;
    onDeleteWorktree = this.deleteWorktreeEmitter.event;
    onCommitAction = this.commitActionEmitter.event;
    onOpenCommitFileDiff = this.openCommitFileDiffEmitter.event;
    private openCommitChangesEmitter = new MockEventEmitter<{ commitHash: string; repoRoot: string }>();
    onOpenCommitChanges = this.openCommitChangesEmitter.event;
    async emitOpenCommitChanges(payload: { commitHash: string; repoRoot: string }): Promise<void> {
        await this.openCommitChangesEmitter.fireAsync(payload);
    }
    setBranches = vi.fn();
    getHistoryRepositories = vi.fn(() => [...repositoryEntries]);
    refreshVisiblePipelineStatuses = vi.fn();
    setRepositoryContext = vi.fn();
    refresh = vi.fn(async () => undefined);
    filterByBranch = vi.fn(async () => undefined);
    revealCommit = vi.fn(async () => undefined);
    openBranchPopup = vi.fn();
    openWorktreeDialog = vi.fn();
    openWorktreesDialog = vi.fn();
    setWorktreeLocationSelected = vi.fn();
    setWorktreeCreateResult = vi.fn();
    setRepositoryWorktrees = vi.fn();
    setWorktreeDeleteResult = vi.fn();
    setCommitDetail = vi.fn();
    clearCommitDetail = vi.fn();
    dispose = vi.fn();

    emitCommitSelected(hash: string): void {
        this.commitSelectedEmitter.fire(hash);
    }
    emitBranchFilterChanged(value: string | null): void {
        this.branchFilterEmitter.fire(value);
    }
    async emitBranchAction(payload: {
        action: string;
        branchName: string;
        repoRoot?: string;
        allRepositories?: boolean;
    }): Promise<void> {
        await this.branchActionEmitter.fireAsync(payload);
    }
    async emitBranchPopupAction(payload: { action: string; root?: string; allRepositories?: boolean }): Promise<void> {
        await this.branchPopupActionEmitter.fireAsync(payload);
    }
    async emitChooseWorktreeLocation(payload: { currentLocation?: string }): Promise<void> {
        await this.chooseWorktreeLocationEmitter.fireAsync(payload);
    }
    async emitCreateWorktree(payload: Record<string, unknown>): Promise<void> {
        await this.createWorktreeEmitter.fireAsync(payload);
    }
    async emitOpenWorktree(payload: { repoRoot: string; path: string; marker?: string; codexAction?: string }): Promise<void> {
        await this.openWorktreeEmitter.fireAsync(payload);
    }
    async emitDeleteWorktree(payload: { repoRoot: string; path: string; marker?: string }): Promise<void> {
        await this.deleteWorktreeEmitter.fireAsync(payload);
    }
    emitCommitAction(payload: { action: string; hash: string; repoRoot?: string }): Promise<void> {
        return this.commitActionEmitter.fireAsync(payload);
    }
    emitOpenCommitFileDiff(payload: { commitHash: string; filePath: string }): void {
        this.openCommitFileDiffEmitter.fire(payload);
    }
}

class MockCommitInfoViewProvider {
    static readonly viewType = "intelligit.commitFiles";
    private openCommitFileDiffEmitter = new MockEventEmitter<{
        commitHash: string;
        filePath: string;
    }>();
    setCommitDetail = vi.fn();
    clear = vi.fn();
    onOpenCommitFileDiff = this.openCommitFileDiffEmitter.event;
    onOpenCommitChanges = new MockEventEmitter<{ commitHash: string; repoRoot: string }>().event;
    dispose = vi.fn();
}

class MockCommitPanelViewProvider {
    static readonly viewType = "intelligit.commitPanel";
    private fileCountEmitter = new MockEventEmitter<number>();
    constructor(_uri: unknown, _gitOps: unknown) {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        latestCommitPanelProvider = this;
    }
    onDidChangeFileCount = this.fileCountEmitter.event;
    setRepositoryContext = vi.fn();
    refresh = vi.fn(async () => undefined);
    syncActiveEditor = vi.fn();
    getAdjacentWorkingFileTarget = vi.fn(() => null);
    openWorkingFileDiff = vi.fn(async () => undefined);
    navigateFile = vi.fn(async () => undefined);
    getDiffNavigationState = vi.fn(async () => ({
        active: true,
        hasPrevious: true,
        hasNext: true,
        currentFile: 1,
        totalFiles: 2,
    }));
    dispose = vi.fn();
    emitFileCount(count: number): void {
        this.fileCountEmitter.fire(count);
    }
}

class MockEditorBlameController {
    constructor(
        _repoRoot: string,
        _gitOps: unknown,
        _revealCommitInGraph: (hash: string) => Promise<void>,
    ) {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        latestBlameController = this;
    }
    initialize = vi.fn(async () => undefined);
    annotateActiveEditor = vi.fn(async () => undefined);
    toggleEditor = vi.fn(async () => undefined);
    clear = vi.fn(async () => undefined);
    dispose = vi.fn();
}

vi.mock("fs", () => ({
    existsSync: () => false,
    watch: vi.fn((...args: unknown[]) => {
        fsWatchPaths.push(String(args[0]));
        const callback = args[args.length - 1];
        if (typeof callback === "function") fsWatchCallbacks.push(callback);
        return { close: vi.fn() };
    }),
    statSync: (...args: unknown[]) => fsStatSync(...args),
    readFileSync: (...args: unknown[]) => fsReadFileSync(...args),
}));

const registerLmTool = vi.fn(() => ({ dispose: vi.fn() }));
vi.mock("vscode", () => ({
    TabInputTextDiff: MockTextDiff,
    lm: { registerTool: registerLmTool },
    LanguageModelToolResult: class { constructor(public content: unknown[]) {} },
    LanguageModelTextPart: class { constructor(public value: string) {} },
    RelativePattern: class {
        constructor(public baseUri: { fsPath: string }, public pattern: string) {}
    },
    Disposable: MockDisposable,
    EventEmitter: MockEventEmitter,
    ThemeIcon: class {
        constructor(_id: string, _color?: unknown) {}
    },
    ThemeColor: class {
        constructor(_id: string) {}
    },
    TreeItem: class {
        constructor(_label: string, _state?: unknown) {}
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    QuickPickItemKind: { Separator: -1 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
    ProgressLocation: { Notification: 15 },
    FileType: { File: 1, Directory: 2 },
    FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
    FileSystemError: {
        FileNotFound: (uri: unknown) => new Error(`File not found: ${String(uri)}`),
        NoPermissions: (message: string) => new Error(message),
    },
    Uri: {
        parse: (value: string) => ({
            scheme: value.slice(0, value.indexOf(":")),
            path: value.slice(value.indexOf(":") + 1),
            toString: (skipEncoding = false) => skipEncoding ? value
                : value.replaceAll(";", "%3B").replaceAll(",", "%2C"),
        }),
        file: (value: string) => ({ scheme: "file", fsPath: value, path: value }),
        from: ({
            scheme,
            path,
            query,
        }: {
            scheme: string;
            path: string;
            query?: string;
        }) => ({
            scheme,
            path,
            query,
            fsPath: path,
            toString: () => `${scheme}:${path}${query ? `?${query}` : ""}`,
        }),
        joinPath: (base: { fsPath?: string; path?: string }, ...parts: string[]) => {
            const prefix = base.fsPath ?? base.path ?? "";
            const joined = [prefix, ...parts].join("/").replace(/\/+/g, "/");
            return { fsPath: joined, path: joined };
        },
    },
    Position: MockPosition,
    Range: MockRange,
    Location: class {
        constructor(public uri: unknown, public range: unknown) {}
    },
    InlayHint: class {
        constructor(public position: unknown, public label: unknown) {}
    },
    InlayHintLabelPart: class {
        constructor(public value: string) {}
    },
    CodeLens: class {
        constructor(public range: unknown, public command?: unknown) {}
    },
    SymbolKind: { Interface: 10, Method: 5, Function: 11 },
    languages: {
        registerCodeLensProvider,
        registerInlayHintsProvider,
        onDidChangeDiagnostics: vi.fn((listener: (event: vscode.DiagnosticChangeEvent) => void) => {
            implementationDiagnostics.add(listener);
            return { dispose: () => implementationDiagnostics.delete(listener) };
        }),
        registerDefinitionProvider: vi.fn((_selector, provider) => {
            if (Array.isArray(_selector) && _selector.some((filter) => filter.scheme === "git")) {
                registeredDefinitionProvider = provider as typeof registeredDefinitionProvider;
            }
            return { dispose: vi.fn() };
        }),
    },
    commands: {
        registerCommand: vi.fn((id: string, handler: CommandHandler) => {
            registeredCommands.set(id, handler);
            return { dispose: vi.fn() };
        }),
        executeCommand: vi.fn(async (id: string, ...args: unknown[]) => {
            if (id === "intelligit.projectBranchComparison.focus") {
                const [, provider] = registerWebviewViewProvider.mock.calls.find(([key]) => key === "intelligit.projectBranchComparison")!;
                comparisonView = createComparisonView();
                provider.resolveWebviewView(comparisonView);
                await comparisonView.emitMessage({ type: "ready" });
            }
            if (id === "vscode.diff" && args[1] && typeof args[1] === "object") {
                if (editorTabGroups.length === 1) editorTabGroups = [...editorTabGroups, {}];
                activeTextEditor = {
                    document: {
                        uri: args[1] as { fsPath: string; path: string; scheme: string },
                    },
                    selection: { active: { line: 0, character: 0 } },
                };
            }
            const handler = registeredCommands.get(id);
            if (handler) return handler(...args);
            return executeCommandFallback(id, ...args);
        }),
    },
    window: {
        visibleTextEditors: implementationEditors,
        createTextEditorDecorationType,
        onDidChangeVisibleTextEditors: vi.fn(() => ({ dispose: vi.fn() })),
        onDidChangeTextEditorVisibleRanges: vi.fn(() => ({ dispose: vi.fn() })),
        get activeTextEditor() {
            return activeTextEditor;
        },
        tabGroups: {
            get activeTabGroup() {
                return editorTabGroups[0];
            },
            get all() {
                return editorTabGroups;
            },
        },
        onDidChangeActiveTextEditor: vi.fn((listener: (editor: unknown) => void) => {
            activeEditorListeners.push(listener);
            return { dispose: vi.fn() };
        }),
        onDidChangeTextEditorSelection: vi.fn((listener: (event: { textEditor: unknown }) => void) => {
            editorSelectionListeners.push(listener);
            return { dispose: vi.fn() };
        }),
        onDidChangeActiveColorTheme: vi.fn(() => ({ dispose: vi.fn() })),
        registerWebviewViewProvider,
        registerCustomEditorProvider: vi.fn(() => ({ dispose: vi.fn() })),
        onDidCloseTerminal: vi.fn(() => ({ dispose: vi.fn() })),
        onDidChangeActiveTerminal: vi.fn(() => ({ dispose: vi.fn() })),
        createTreeView: vi.fn(() => ({
            badge: undefined,
            dispose: vi.fn(),
        })),
        createWebviewPanel: vi.fn((_viewType: string, _title: string, showOptions: unknown) => {
            const msgListeners: Array<(msg: unknown) => void> = [];
            const disposeListeners: Array<() => void> = [];
            const viewStateListeners: Array<(event: { webviewPanel: MockWebviewPanel }) => void> = [];
            let disposed = false;
            for (const existingPanel of createdWebviewPanels) existingPanel.active = false;
            const panel: MockWebviewPanel & {
                webview: MockWebviewPanel["webview"] & Record<string, unknown>;
                onDidDispose: ReturnType<typeof vi.fn>;
                onDidChangeViewState: ReturnType<typeof vi.fn>;
                reveal: ReturnType<typeof vi.fn>;
            } = {
                viewColumn:
                    typeof showOptions === "number"
                        ? showOptions
                        : (showOptions as { viewColumn?: number } | undefined)?.viewColumn,
                active: true,
                visible: true,
                webview: {
                    options: {},
                    html: "",
                    onDidReceiveMessage: vi.fn((listener: (msg: unknown) => void) => {
                        msgListeners.push(listener);
                        return { dispose: vi.fn() };
                    }),
                    postMessage: vi.fn(async () => true),
                    asWebviewUri: vi.fn((uri: { path?: string }) => uri),
                    cspSource: "https://test.csp",
                },
                onDidDispose: vi.fn((listener: () => void) => {
                    disposeListeners.push(listener);
                    return { dispose: vi.fn() };
                }),
                onDidChangeViewState: vi.fn(
                    (listener: (event: { webviewPanel: MockWebviewPanel }) => void) => {
                        viewStateListeners.push(listener);
                        return { dispose: vi.fn() };
                    },
                ),
                reveal: vi.fn(),
                dispose: vi.fn(() => {
                    if (disposed) return;
                    disposed = true;
                    for (const listener of disposeListeners) listener();
                }),
                async emitMessage(message: unknown): Promise<void> {
                    for (const listener of msgListeners) await listener(message);
                },
                async emitViewState(active: boolean, viewColumn?: number): Promise<void> {
                    panel.active = active;
                    if (viewColumn !== undefined) panel.viewColumn = viewColumn;
                    for (const listener of viewStateListeners) {
                        await listener({ webviewPanel: panel });
                    }
                },
            };
            latestWebviewPanel = panel;
            createdWebviewPanels.push(panel);
            return panel;
        }),
        showInformationMessage,
        showErrorMessage,
        showWarningMessage,
        showInputBox,
        showSaveDialog,
        showOpenDialog,
        showQuickPick,
        showTextDocument,
        createStatusBarItem,
        createQuickPick,
        createTerminal,
        createOutputChannel,
        withProgress,
    },
    workspace: {
        isTrusted: true,
        getConfiguration: vi.fn(() => ({ inspect: () => undefined, get: (key: string, fallback: unknown) => key === "goRelationships.enabled" ? false : fallback })),
        updateWorkspaceFolders,
        get workspaceFile() {
            return workspaceFile;
        },
        get workspaceFolders() {
            return workspaceFolders;
        },
        onDidChangeWorkspaceFolders: vi.fn((listener: () => void) => {
            workspaceFolderListeners.push(listener);
            return { dispose: vi.fn() };
        }),
        onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
        textDocuments: [],
        fs: { readFile, writeFile, stat: fsStat },
        createFileSystemWatcher: vi.fn((pattern) => {
            const watcher = {
                pattern,
                change: new MockEventEmitter<unknown>(),
                create: new MockEventEmitter<unknown>(),
                delete: new MockEventEmitter<unknown>(),
                dispose: vi.fn(),
            };
            fileSystemWatchers.push(watcher);
            return {
                onDidChange: watcher.change.event,
                onDidCreate: watcher.create.event,
                onDidDelete: watcher.delete.event,
                dispose: watcher.dispose,
            };
        }),
        openTextDocument,
        registerTextDocumentContentProvider: vi.fn(() => ({ dispose: vi.fn() })),
        registerFileSystemProvider: vi.fn(() => ({ dispose: vi.fn() })),
        onDidChangeTextDocument: vi.fn((listener: (event: unknown) => void) => {
            textDocListeners.push(() => listener({ document: { languageId: "typescript" }, contentChanges: [] }));
            return { dispose: vi.fn() };
        }),
        onDidCloseTextDocument: vi.fn((listener: (document: { uri: { scheme?: string; toString?: () => string } }) => void) => {
            closeDocListeners.push(listener);
            return { dispose: vi.fn() };
        }),
        onDidSaveTextDocument: vi.fn((listener: (document: unknown) => void) => {
            saveDocListeners.push(() => listener({ languageId: "typescript" }));
            return { dispose: vi.fn() };
        }),
        onDidCreateFiles: vi.fn((listener: () => void) => {
            createFileListeners.push(listener);
            return { dispose: vi.fn() };
        }),
        onDidDeleteFiles: vi.fn((listener: () => void) => {
            deleteFileListeners.push(listener);
            return { dispose: vi.fn() };
        }),
        onDidRenameFiles: vi.fn((listener: () => void) => {
            renameFileListeners.push(listener);
            return { dispose: vi.fn() };
        }),
    },
    env: {
        clipboard: { writeText: clipboardWriteText },
    },
}));

vi.mock("../../src/git/executor", () => ({
    GitExecutor: class {
        run = executorRun;
        runWithStderr = executorRun;
    },
}));

vi.mock("../../src/git/operations", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../src/git/operations")>();
    return {
        UpstreamPushDeclinedError: actual.UpstreamPushDeclinedError,
        GitOps: class {
            isRepository = gitOpsState.isRepository;
            getBranches = gitOpsState.getBranches;
            getCommitDetail = gitOpsState.getCommitDetail;
            getUnpushedCommitHashes = gitOpsState.getUnpushedCommitHashes;
            getFileContentAtRef = gitOpsState.getFileContentAtRef;
            getBranchComparisonFiles = gitOpsState.getBranchComparisonFiles;
            rollbackFiles = gitOpsState.rollbackFiles;
            shelveSave = gitOpsState.shelveSave;
            getFileHistory = gitOpsState.getFileHistory;
            getStatus = gitOpsState.getStatus;
            listShelved = gitOpsState.listShelved;
            getShelvedFiles = gitOpsState.getShelvedFiles;
            getConflictedFiles = gitOpsState.getConflictedFiles;
            getConflictFilesDetailed = gitOpsState.getConflictFilesDetailed;
            acceptConflictSide = gitOpsState.acceptConflictSide;
            getConflictFileVersions = gitOpsState.getConflictFileVersions;
            deleteFile = gitOpsState.deleteFile;
            stageFile = gitOpsState.stageFile;
            commit = gitOpsState.commit;
            commitAndPush = gitOpsState.commitAndPush;
            isRebaseInProgress = gitOpsState.isRebaseInProgress;
            getReplayedCommitHash = gitOpsState.getReplayedCommitHash;
            isMergeInProgress = gitOpsState.isMergeInProgress;
            abortMerge = gitOpsState.abortMerge;
            abortRebase = gitOpsState.abortRebase;
            getConflictOperation = gitOpsState.getConflictOperation;
            getPendingCommitMessage = gitOpsState.getPendingCommitMessage;
            push = gitOpsState.push;
        },
    };
});

vi.mock("../../src/views/CommitGraphViewProvider", () => ({
    CommitGraphViewProvider: MockCommitGraphViewProvider,
}));

vi.mock("../../src/views/CommitInfoViewProvider", () => ({
    CommitInfoViewProvider: MockCommitInfoViewProvider,
}));

vi.mock("../../src/views/CommitPanelViewProvider", () => ({
    CommitPanelViewProvider: MockCommitPanelViewProvider,
}));

vi.mock("../../src/services/EditorBlameController", () => ({
    EditorBlameController: MockEditorBlameController,
}));

vi.mock("../../src/services/RepositoryContextService", () => ({
    RepositoryContextService: class {
        async initialize() {}
        async refreshRepositories() {
            return repositoryEntries.find((entry) => entry.root === currentRepositoryRoot) ?? null;
        }
        async followActiveEditor(
            editor:
                | {
                      document?: { uri?: { fsPath?: string } };
                  }
                | undefined,
        ) {
            const fsPath = editor?.document?.uri?.fsPath;
            if (!fsPath) return false;
            const next =
                repositoryEntries.find((entry) => fsPath.startsWith(`${entry.root}/`)) ?? null;
            if (!next || next.root === currentRepositoryRoot) return false;
            currentRepositoryRoot = next.root;
            return true;
        }
        switchRepository(root: string) {
            if (!repositoryEntries.some((entry) => entry.root === root)) return false;
            if (root === currentRepositoryRoot) return false;
            currentRepositoryRoot = root;
            return true;
        }
        listRepositories() {
            return [...repositoryEntries];
        }
        getCurrentRepository() {
            return repositoryEntries.find((entry) => entry.root === currentRepositoryRoot) ?? null;
        }
        getCurrentRepositoryInfo() {
            return (
                repositoryEntries.find((entry) => entry.root === currentRepositoryRoot)?.info ??
                null
            );
        }
        getRepositoryForUri(uri?: { fsPath?: string }) {
            const fsPath = uri?.fsPath;
            if (!fsPath) return null;
            return (
                repositoryEntries.find(
                    (entry) => fsPath === entry.root || fsPath.startsWith(`${entry.root}/`),
                ) ?? null
            );
        }
        requireCurrentRepository() {
            const repository = repositoryEntries.find(
                (entry) => entry.root === currentRepositoryRoot,
            );
            if (!repository) throw new Error("No git repository found in the current workspace.");
            return repository;
        }
    },
    createRepositoryScopedExecutor: vi.fn(() => ({
        run: executorRun,
        runWithStderr: executorRun,
    })),
    createRepositoryScopedGitOps: vi.fn(() => ({
        isRepository: gitOpsState.isRepository,
        getBranches: gitOpsState.getBranches,
        getCommitDetail: gitOpsState.getCommitDetail,
        getUnpushedCommitHashes: gitOpsState.getUnpushedCommitHashes,
            getFileContentAtRef: gitOpsState.getFileContentAtRef,
            getBranchComparisonFiles: gitOpsState.getBranchComparisonFiles,
            rollbackFiles: gitOpsState.rollbackFiles,
        shelveSave: gitOpsState.shelveSave,
        getFileHistory: gitOpsState.getFileHistory,
        getStatus: gitOpsState.getStatus,
        listShelved: gitOpsState.listShelved,
        getShelvedFiles: gitOpsState.getShelvedFiles,
        getConflictedFiles: gitOpsState.getConflictedFiles,
        getConflictFilesDetailed: gitOpsState.getConflictFilesDetailed,
        acceptConflictSide: gitOpsState.acceptConflictSide,
        getConflictFileVersions: gitOpsState.getConflictFileVersions,
        deleteFile: gitOpsState.deleteFile,
        stageFile: gitOpsState.stageFile,
        commit: gitOpsState.commit,
        commitAndPush: gitOpsState.commitAndPush,
        isRebaseInProgress: gitOpsState.isRebaseInProgress,
        getReplayedCommitHash: gitOpsState.getReplayedCommitHash,
        isMergeInProgress: gitOpsState.isMergeInProgress,
        abortMerge: gitOpsState.abortMerge,
        abortRebase: gitOpsState.abortRebase,
        getConflictOperation: gitOpsState.getConflictOperation,
        getPendingCommitMessage: gitOpsState.getPendingCommitMessage,
        push: gitOpsState.push,
    })),
}));

vi.mock("../../src/utils/fileOps", async () => {
    const actual = await vi.importActual("../../src/utils/fileOps");
    return {
        ...actual,
        deleteFileWithFallback,
    };
});

describe("project switcher", () => {
    let accept: () => void;
    let hide: () => void;
    let picker: {
        items: Array<vscode.QuickPickItem & { uri?: vscode.Uri; current?: boolean }>;
        selectedItems: vscode.QuickPickItem[];
        activeItems: vscode.QuickPickItem[];
        busy: boolean;
        matchOnDescription?: boolean;
        matchOnDetail?: boolean;
        show: ReturnType<typeof vi.fn>;
        hide: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
    };

    beforeEach(() => {
        vi.useRealTimers();
        registeredCommands.clear();
        executeCommandFallback.mockReset();
        workspaceFolders = undefined;
        workspaceFile = undefined;
        showQuickPick.mockReset();
        showQuickPick.mockResolvedValue("当前窗口" as never);
        updateWorkspaceFolders.mockClear();
        createdStatusBarItems.length = 0;
        registerWebviewViewProvider.mockClear();
        picker = {
            items: [], selectedItems: [], activeItems: [], busy: false,
            show: vi.fn(), hide: vi.fn(() => hide()), dispose: vi.fn(),
        };
        createQuickPick.mockReturnValue({
            ...picker,
            onDidAccept: (listener: () => void) => {
                accept = listener;
                return { dispose: vi.fn() };
            },
            onDidHide: (listener: () => void) => {
                hide = listener;
                return { dispose: vi.fn() };
            },
        });
        picker = createQuickPick();
        createQuickPick.mockClear();
    });

    afterEach(() => {
        executeCommandFallback.mockReset();
        executeCommandFallback.mockResolvedValue(undefined);
        showQuickPick.mockReset();
        showQuickPick.mockImplementation(async (items) => items[0]);
        hide?.();
    });

    async function open(workspaces: unknown[]) {
        picker.show.mockClear();
        executeCommandFallback.mockResolvedValueOnce({ workspaces } as never);
        const { openRecentProject } = await import("../../src/commands/projectPopup");
        const completion = openRecentProject();
        await vi.waitFor(() => expect(picker.show).toHaveBeenCalled());
        return { completion };
    }

    it("keeps the project command available without adding a separate sidebar pane", async () => {
        const { registerProjectSwitcher } = await import("../../src/commands/projectPopup");
        const subscriptions: vscode.Disposable[] = [];
        registerProjectSwitcher({ subscriptions } as vscode.ExtensionContext);
        expect(createdStatusBarItems).toHaveLength(0);
        expect(registerWebviewViewProvider).not.toHaveBeenCalled();
        expect(registeredCommands.has("intelligit.openRecentProject")).toBe(true);
        executeCommandFallback.mockResolvedValueOnce({ workspaces: [] } as never);
        const completion = registeredCommands.get("intelligit.openRecentProject")!();
        await vi.waitFor(() => expect(picker.show).toHaveBeenCalled());
        hide();
        await completion;
        subscriptions.forEach((subscription) => subscription.dispose());
    });

    it("uses stable colored initials for projects instead of uniform folder icons", async () => {
        const { completion } = await open([
            { folderUri: { scheme: "file", path: "/BrainGame" } },
            { folderUri: { scheme: "file", path: "/SearchHelper" } },
            { folderUri: { scheme: "file", path: "/Upstudy" } },
        ]);
        const projects = picker.items.filter((item) => item.uri);
        const decode = (item: vscode.QuickPickItem) => Buffer.from(
            (item.iconPath as vscode.Uri).toString(true).split(",")[1], "base64",
        ).toString();
        expect(projects.map((item) => item.label)).toEqual(["BrainGame", "SearchHelper", "Upstudy"]);
        expect(decode(projects[0])).toContain(">BG</text>");
        expect(decode(projects[1])).toContain(">SH</text>");
        expect(decode(projects[2])).toContain(">U</text>");
        expect(new Set(projects.map((item) => decode(item).match(/fill="(#[\da-fA-F]+)"/)![1])).size)
            .toBeGreaterThan(1);
        const icons = projects.map((item) => item.iconPath!.toString());
        hide();
        await completion;
        const reopened = await open(projects.map((item) => ({ folderUri: item.uri })));
        expect(picker.items.filter((item) => item.uri).map((item) => item.iconPath!.toString())).toEqual(icons);
        hide();
        await reopened.completion;
    });

    it("groups and deduplicates projects, supports searching paths and branches, and opens a selection", async () => {
        workspaceFolders = [{ name: "Current", uri: { scheme: "file", fsPath: "/current", path: "/current" } }] as typeof workspaceFolders;
        const { completion } = await open([
            { folderUri: { scheme: "file", path: "/current" } },
            { folderUri: { scheme: "file", path: "/other" } },
            { folderUri: { scheme: "file", path: "/other" } },
            { fileUri: { scheme: "file", path: "/loose.txt" } },
        ]);
        expect(picker.items.filter((item) => item.kind === -1).map((item) => item.label))
            .toEqual(["当前项目", "最近项目"]);
        expect(picker.items.filter((item) => item.uri)).toHaveLength(2);
        expect(picker.matchOnDescription).toBe(true);
        expect(picker.matchOnDetail).toBe(true);
        const other = picker.items.find((item) => item.detail === "/other")!;
        picker.selectedItems = [other];
        accept();
        await completion;
        expect(executeCommandFallback).toHaveBeenCalledWith("vscode.openFolder", other.uri,
            { forceNewWindow: false, forceReuseWindow: true });
        expect(picker.dispose).toHaveBeenCalledTimes(1);
    });

    it("loads a real Git branch without delaying the search box", async () => {
        const { execFileSync } = await import("child_process");
        const root = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-switcher-"));
        try {
            execFileSync("git", ["init", "-b", "feature/search", root]);
            const { completion } = await open([{ folderUri: { scheme: "file", path: root } }]);
            expect(picker.show).toHaveBeenCalled();
            await vi.waitFor(() => expect(picker.items.find((item) => item.uri)?.description)
                .toBe("$(git-branch) feature/search"));
            hide();
            await completion;
        } finally {
            await fs.rm(root, { recursive: true, force: true });
        }
    });

    it("keeps non-Git folders selectable and does nothing on cancellation", async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-no-git-"));
        try {
            const { completion } = await open([{ folderUri: { scheme: "file", path: root } }]);
            await vi.waitFor(() => expect(picker.busy).toBe(false));
            expect(picker.items.find((item) => item.uri)?.description).toBeUndefined();
            hide();
            await completion;
            expect(executeCommandFallback).toHaveBeenCalledTimes(1);
        } finally {
            await fs.rm(root, { recursive: true, force: true });
        }
    });

    it("opens a recent workspace with its original URI and remote authority", async () => {
        const { completion } = await open([{
            workspace: { configPath: { scheme: "file", path: "/projects.code-workspace" } },
            remoteAuthority: "ssh-remote+server",
        }]);
        const item = picker.items.find((entry) => entry.uri)!;
        expect(item.description).toBe("工作区");
        picker.selectedItems = [item];
        accept();
        await completion;
        expect(executeCommandFallback).toHaveBeenCalledWith("_files.windowOpen",
            [{ workspaceUri: item.uri }],
            { remoteAuthority: "ssh-remote+server", forceNewWindow: false, forceReuseWindow: true });
        expect(showQuickPick).toHaveBeenCalledWith(
            ["当前窗口", "新窗口", "取消"], expect.any(Object),
        );
    });

    it.each(["vscode.openFolder", "git.clone"])("routes the %s action", async (command) => {
        const { completion } = await open([]);
        picker.selectedItems = [picker.items[command === "git.clone" ? 1 : 0]];
        accept();
        await completion;
        expect(executeCommandFallback).toHaveBeenCalledWith(command);
    });

    it("opens the selected project in a new window when requested", async () => {
        showQuickPick.mockResolvedValueOnce("新窗口" as never);
        const { completion } = await open([{ folderUri: { scheme: "file", path: "/other" } }]);
        const item = picker.items.find((entry) => entry.uri)!;
        picker.selectedItems = [item];
        accept();
        await completion;
        expect(executeCommandFallback).toHaveBeenCalledWith("vscode.openFolder", item.uri,
            { forceNewWindow: true, forceReuseWindow: false });
    });

    it("attaches a folder to the current workspace without opening another window", async () => {
        showQuickPick.mockResolvedValueOnce("添加到当前工作区" as never);
        const { completion } = await open([{ folderUri: { scheme: "file", path: "/other" } }]);
        const item = picker.items.find((entry) => entry.uri)!;
        picker.selectedItems = [item];
        accept();
        await completion;
        expect(showQuickPick).toHaveBeenLastCalledWith(
            ["当前窗口", "新窗口", "添加到当前工作区", "取消"],
            {
                title: "如何打开 other？",
                placeHolder: "↑ ↓ 选择，Enter 确认，Esc 取消",
                ignoreFocusOut: true,
            },
        );
        expect(updateWorkspaceFolders).toHaveBeenCalledWith(0, 0, { uri: item.uri });
        expect(executeCommandFallback).toHaveBeenCalledTimes(1);
    });

    it.each([undefined, "取消"])("does not switch projects if the opening choice is cancelled (%s)", async (choice) => {
        showQuickPick.mockResolvedValueOnce(choice as never);
        const { completion } = await open([{ folderUri: { scheme: "file", path: "/other" } }]);
        picker.selectedItems = [picker.items.find((entry) => entry.uri)!];
        accept();
        await completion;
        expect(executeCommandFallback).toHaveBeenCalledTimes(1);
        expect(updateWorkspaceFolders).not.toHaveBeenCalled();
    });

    it("falls back to the original recent picker when history is unavailable", async () => {
        executeCommandFallback.mockRejectedValueOnce(new Error("Unknown command"));
        const { openRecentProject } = await import("../../src/commands/projectPopup");
        await openRecentProject();
        expect(executeCommandFallback).toHaveBeenLastCalledWith("workbench.action.openRecent");
        expect(createQuickPick).not.toHaveBeenCalled();
    });
});

async function waitForAsync(): Promise<void> {
    const maxPasses = 8;
    for (let i = 0; i < maxPasses; i++) {
        await Promise.resolve();
        try {
            await vi.runAllTimersAsync();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const isExpectedTimerError =
                message.includes("Timers are not mocked") ||
                message.includes("Cannot call") ||
                message.includes("runAllTimers");
            if (!isExpectedTimerError) throw error;
        }
    }
    await Promise.resolve();
}

describe("extension integration", () => {
    afterEach(() => {
        for (const panel of createdWebviewPanels) panel.dispose();
        createdWebviewPanels.length = 0;
    });

    beforeEach(() => {
        vi.clearAllMocks();
        [
            showInformationMessage,
            showErrorMessage,
            showWarningMessage,
            showInputBox,
            showSaveDialog,
            showOpenDialog,
            showQuickPick,
            showTextDocument,
            openTextDocument,
            readFile,
            writeFile,
            fsStat,
            executorRun,
            deleteFileWithFallback,
        ].forEach((mock) => mock.mockReset());
        Object.values(gitOpsState).forEach((mock) => mock.mockReset());
        registeredCommands.clear();
        mockDisposables.length = 0;
        textDocListeners.length = 0;
        closeDocListeners.length = 0;
        saveDocListeners.length = 0;
        createFileListeners.length = 0;
        deleteFileListeners.length = 0;
        renameFileListeners.length = 0;
        activeEditorListeners.length = 0;
        editorSelectionListeners.length = 0;
        workspaceFolderListeners.length = 0;
        fsWatchCallbacks.length = 0;
        fsWatchPaths.length = 0;
        fileSystemWatchers.length = 0;
        fsStatSync.mockReset();
        fsReadFileSync.mockReset();
        fsStatSync.mockImplementation(() => ({ isFile: () => false }));
        fsReadFileSync.mockImplementation(() => {
            throw new Error("ENOENT");
        });
        workspaceFolders = [{ uri: { fsPath: "/repo", path: "/repo" } }];
        workspaceFile = undefined;
        activeTextEditor = undefined;
        currentRepositoryRoot = repositoryEntries[0].root;
        latestCommitGraphProvider = undefined;
        latestCommitPanelProvider = undefined;
        latestBlameController = undefined;
        latestWebviewPanel = undefined;
        comparisonView = undefined;
        editorTabGroups = [{}, {}];
        createdWebviewPanels.length = 0;
        createdStatusBarItems.length = 0;
        openTextDocument.mockImplementation(async (arg: unknown) => ({
            uri: arg,
            languageId: "typescript",
        }));
        readFile.mockResolvedValue(Buffer.from(""));
        writeFile.mockResolvedValue(undefined);
        fsStat.mockResolvedValue({ type: 1, ctime: 0, mtime: 0, size: 1 });

        executorRun.mockImplementation(defaultExecutorRunImpl);
        gitOpsState.isRepository.mockResolvedValue(true);
        gitOpsState.getBranches.mockResolvedValue([
            {
                name: "main",
                hash: "feed1234",
                isRemote: false,
                isCurrent: true,
                ahead: 0,
                behind: 0,
            },
            {
                name: "feature-local",
                hash: "a1b2c3d4",
                isRemote: false,
                isCurrent: false,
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
            {
                name: "origin/feature-remote",
                hash: "a1b2c3d4",
                isRemote: true,
                isCurrent: false,
                remote: "origin",
                ahead: 0,
                behind: 0,
            },
            {
                name: "origin/force-fail",
                hash: "abc123",
                isRemote: true,
                isCurrent: false,
                remote: "origin",
                ahead: 0,
                behind: 0,
            },
        ]);
        gitOpsState.getCommitDetail.mockImplementation(async (hash: string) => ({
            hash,
            shortHash: hash.slice(0, 7),
            message: "msg",
            body: "",
            author: "Mahesh",
            email: "m@example.com",
            date: "2026-02-19T00:00:00Z",
            parentHashes: [],
            refs: [],
            files: [],
        }));
        gitOpsState.getUnpushedCommitHashes.mockResolvedValue(["a1b2c3d4", "feed1234", "deadbee"]);
        gitOpsState.getFileContentAtRef.mockImplementation(
            async (_filePath: string, ref: string) => `content:${ref}`,
        );
        gitOpsState.getBranchComparisonFiles.mockResolvedValue([
            {
                repoId: ".",
                repoRoot: "/repo-a",
                path: "src/changed.ts",
                status: "M",
                additions: 1,
                deletions: 1,
            },
            {
                repoId: ".",
                repoRoot: "/repo-a",
                path: "src/next.ts",
                status: "M",
                additions: 2,
                deletions: 0,
            },
        ]);
        gitOpsState.rollbackFiles.mockResolvedValue(undefined);
        gitOpsState.shelveSave.mockResolvedValue("saved");
        gitOpsState.getFileHistory.mockResolvedValue("history");
        gitOpsState.getConflictedFiles.mockResolvedValue([]);
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([]);
        gitOpsState.acceptConflictSide.mockResolvedValue(undefined);
        gitOpsState.commit.mockResolvedValue("committed");
        gitOpsState.commitAndPush.mockResolvedValue("committed and pushed");
        gitOpsState.isMergeInProgress.mockResolvedValue(false);
        gitOpsState.isRebaseInProgress.mockResolvedValue(false);
        gitOpsState.getConflictOperation.mockImplementation(async () => await gitOpsState.isMergeInProgress()
            ? "merge" : (await gitOpsState.isRebaseInProgress() ? "rebase" : null));
        gitOpsState.continueRebase.mockResolvedValue("continued");
        gitOpsState.abortMerge.mockResolvedValue("");
        gitOpsState.getPendingCommitMessage.mockResolvedValue("");
        deleteFileWithFallback.mockResolvedValue(true);

        showWarningMessage.mockImplementation(
            async (_msg?: string, _opts?: unknown, ...items: string[]) => items[0],
        );
        showInputBox.mockImplementation(async (opts?: { prompt?: string; value?: string }) => {
            if (!opts?.prompt) return "input";
            if (opts.prompt.includes("New branch")) return "feature/new";
            if (opts.prompt.includes("New tag")) return "v1.0.0";
            if (opts.prompt.includes("Rename")) return "renamed-branch";
            if (opts.prompt.includes("Edit commit message")) return "edited message";
            return "input";
        });
        showSaveDialog.mockResolvedValue({
            fsPath: "/tmp/patch.diff",
            path: "/tmp/patch.diff",
        } as unknown as { fsPath: string; path: string });
        showOpenDialog.mockResolvedValue([{ fsPath: "/tmp", path: "/tmp" }]);
        showQuickPick.mockImplementation(async (items: Array<Record<string, unknown>>) => items[0]);
    });

    it("finishes activation while the initial working-file scan is still pending", async () => {
        const { activate } = await import("../../src/extension");
        let releaseScan!: () => void;
        const pendingScan = new Promise<void>((resolve) => { releaseScan = resolve; });
        let notifyScanStarted!: () => void;
        const scanStarted = new Promise<void>((resolve) => { notifyScanStarted = resolve; });
        registerWebviewViewProvider.mockImplementation((viewType, provider) => {
            if (viewType === MockCommitPanelViewProvider.viewType) {
                provider.refresh.mockImplementation(() => {
                    notifyScanStarted();
                    return pendingScan;
                });
            }
            return { dispose: vi.fn() };
        });
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: mockDisposables,
        } as unknown as MockExtensionContext;
        let activated = false;
        const activation = activate(context).then(() => { activated = true; });

        try {
            await scanStarted;
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(activated).toBe(true);
            expect(latestCommitPanelProvider?.refresh).toHaveBeenCalledTimes(1);
            expect(latestCommitGraphProvider?.setRepositoryContext).toHaveBeenCalled();
            expect(latestCommitGraphProvider?.setBranches).toHaveBeenCalled();
        } finally {
            releaseScan();
            await activation;
            registerWebviewViewProvider.mockImplementation(() => ({ dispose: vi.fn() }));
        }
    });

    it.each(["selected", "all", "failure", "repeat"])("fetches displayed repositories before manually refreshing (%s)", async mode => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: mockDisposables } as never);
        const graph = latestCommitGraphProvider!;
        const calls: string[] = [];
        let release = () => {};
        const pending = new Promise<void>(resolve => { release = resolve; });
        const entries = repositoryEntries.map((entry, index) => ({
            ...entry,
            executor: { ...entry.executor, runWithStderr: vi.fn(async () => {
                calls.push(entry.root);
                if (mode === "repeat") await pending;
                if (mode === "failure" && index === 0) throw new Error("remote unavailable");
                return "";
            }) },
        }));
        graph.getHistoryRepositories.mockReturnValue(mode === "selected" ? [entries[1]] : entries);
        graph.refresh.mockClear();
        const refresh = registeredCommands.get("intelligit.refreshCommitGraph")!;
        const first = refresh() as Promise<void>;
        if (mode === "repeat") {
            await refresh();
            expect(calls).toHaveLength(1);
            release();
        }
        await first;
        expect(calls).toEqual((mode === "selected" ? [entries[1]] : entries).map(entry => entry.root));
        for (const entry of entries) {
            expect(entry.executor.runWithStderr).toHaveBeenCalledTimes(mode === "selected" && entry !== entries[1] ? 0 : 1);
        }
        expect(entries[mode === "selected" ? 1 : 0].executor.runWithStderr).toHaveBeenCalledWith(
            ["fetch", "--all", "--prune", "--recurse-submodules=no"]);
        expect(graph.refresh).toHaveBeenCalled();
        expect(graph.refreshVisiblePipelineStatuses).toHaveBeenCalledTimes(1);
        if (mode === "failure") expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("remote unavailable"));
        for (const entry of entries) entry.executor.runWithStderr.mockClear();
        await registeredCommands.get("intelligit.refresh")!();
        for (const entry of entries) expect(entry.executor.runWithStderr).not.toHaveBeenCalled();
    });

    it("activates and executes branch/file command handlers", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: mockDisposables,
        } as unknown as MockExtensionContext;

        await activate(context);

        expect(registeredCommands.has("intelligit.refresh")).toBe(true);
        expect(registeredCommands.has("intelligit.checkout")).toBe(true);
        expect(registeredCommands.has("intelligit.fileDelete")).toBe(true);
        expect(registeredCommands.has("intelligit.openMergeConflict")).toBe(true);
        expect(registeredCommands.has("intelligit.conflictAcceptYours")).toBe(true);
        expect(registeredCommands.has("intelligit.conflictAcceptTheirs")).toBe(true);
        expect(registeredCommands.has("intelligit.openConflictSession")).toBe(true);
        expect(registeredCommands.has("intelligit.annotateWithGitBlame")).toBe(true);
        expect(registeredCommands.has("intelligit.clearGitBlame")).toBe(true);
        expect(registeredCommands.has("intelligit.revealCommitInGraph")).toBe(true);
        expect(registeredCommands.has("intelligit.openCommitDiffSource")).toBe(true);
        expect(registeredCommands.has("intelligit.compareProjectWithBranch")).toBe(true);
        expect(registeredCommands.has("intelligit.compareCurrentBranchWithBranch")).toBe(true);
        expect(registeredCommands.has("intelligit.showBranchPopup")).toBe(true);
        await registeredCommands.get("intelligit.openRecentProject")!();
        expect(executeCommandFallback).toHaveBeenCalledWith("workbench.action.openRecent");
        expect(registeredCommands.has("intelligit.abortMerge")).toBe(true);
        expect(registeredCommands.has("intelligit.previousDiffFile")).toBe(true);
        expect(registeredCommands.has("intelligit.nextDiffFile")).toBe(true);
        expect(registeredCommands.has("intelligit.previousDiffChange")).toBe(false);
        expect(registeredCommands.has("intelligit.nextDiffChange")).toBe(false);
        expect(registeredCommands.has("intelligit.previousWorkingFileChange")).toBe(false);
        expect(registeredCommands.has("intelligit.nextWorkingFileChange")).toBe(false);
        expect(registeredCommands.has("intelligit.previousProjectComparisonChange")).toBe(false);
        expect(registeredCommands.has("intelligit.nextProjectComparisonChange")).toBe(false);

        function getCommand(id: string): CommandHandler {
            const cmd = registeredCommands.get(id);
            if (!cmd) throw new Error(`Missing command registration: ${id}`);
            return cmd;
        }

        expect(createStatusBarItem).toHaveBeenCalledWith(1, 100);
        expect(createStatusBarItem).toHaveBeenCalledWith(1, 99);
        expect(createStatusBarItem).toHaveBeenCalledWith(1, 98);
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Branch")?.command).toBe("intelligit.showBranchPopup");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Branch")?.text).toContain("main");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Branch")?.text).not.toContain("chevron-down");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Branch")?.text).not.toContain("↗");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Branch")?.text).not.toContain("↙");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Branch")?.show).toHaveBeenCalled();
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Abort Merge")?.command).toBe("intelligit.abortMerge");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Abort Merge")?.hide).toHaveBeenCalled();
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Diff File Position")?.text).toBe("1/2 files");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Diff File Position")?.show).toHaveBeenCalled();

        await getCommand("intelligit.showBranchPopup")();
        expect(executeCommandFallback).toHaveBeenCalledWith("intelligit.commitGraph.focus");
        expect(latestCommitGraphProvider!.openBranchPopup).toHaveBeenCalled();

        await getCommand("intelligit.refresh")();
        await getCommand("intelligit.filterByBranch")("main");
        await getCommand("intelligit.showGitLog")();
        await getCommand("intelligit.annotateWithGitBlame")();
        await getCommand("intelligit.clearGitBlame")();
        await getCommand("intelligit.revealCommitInGraph")("deadbee");

        await getCommand("intelligit.checkout")({
            branch: { name: "feature-local", isRemote: false },
        });
        await getCommand("intelligit.newBranchFrom")({
            branch: { name: "feature-local", isRemote: false },
        });
        expect(showInputBox).toHaveBeenCalledWith(
            expect.objectContaining({
                prompt: "New branch from feature-local",
                value: "feature-local",
                valueSelection: [0, "feature-local".length],
            }),
        );
        await getCommand("intelligit.checkoutAndRebase")({
            branch: { name: "feature-local", isRemote: false },
        });
        await getCommand("intelligit.rebaseCurrentOnto")({
            branch: { name: "feature-local", isRemote: false },
        });
        await getCommand("intelligit.mergeIntoCurrent")({
            branch: { name: "feature-local", isRemote: false },
        });
        await getCommand("intelligit.updateBranch")({
            branch: { name: "main", isRemote: false, isCurrent: true },
        });
        await getCommand("intelligit.pushBranch")({
            branch: { name: "main", isRemote: false, isCurrent: true, remote: "origin" },
        });
        await getCommand("intelligit.renameBranch")({
            branch: { name: "feature-local", isRemote: false },
        });
        await getCommand("intelligit.deleteBranch")({
            branch: { name: "feature-unmerged", isRemote: false },
        });
        await getCommand("intelligit.deleteBranch")({
            branch: { name: "feature-force", isRemote: false },
        });
        await getCommand("intelligit.deleteBranch")({
            branch: { name: "origin/feature-remote", isRemote: true, remote: "origin" },
        });

        await getCommand("intelligit.fileRollback")({ filePath: "src/a.ts" });
        await getCommand("intelligit.fileJumpToSource")({ filePath: "src/a.ts" });
        await getCommand("intelligit.fileDelete")({ filePath: "src/a.ts" });
        await getCommand("intelligit.fileShelve")({ filePath: "src/a.ts" });
        await getCommand("intelligit.fileShowHistory")({ filePath: "src/a.ts" });
        await getCommand("intelligit.fileRefresh")();
        await getCommand("intelligit.openMergeConflict")({
            filePath: "src/conflicted.ts",
        });
        await getCommand("intelligit.conflictAcceptYours")({
            filePath: "src/conflicted.ts",
        });
        await getCommand("intelligit.conflictAcceptTheirs")({
            filePath: "src/conflicted.ts",
        });
        await getCommand("intelligit.mergeConflictsRefresh")();
        await getCommand("intelligit.openConflictSession")();

        expect(executorRun).toHaveBeenCalled();
        expect(showInformationMessage).toHaveBeenCalled();
        expect(showWarningMessage).toHaveBeenCalled();
        expect(gitOpsState.acceptConflictSide).toHaveBeenCalledWith("src/conflicted.ts", "ours");
        expect(gitOpsState.acceptConflictSide).toHaveBeenCalledWith("src/conflicted.ts", "theirs");
        expect(withProgress).toHaveBeenCalledWith(
            expect.objectContaining({
                location: 15,
                title: expect.stringContaining("Deleting remote branch origin/feature-remote"),
            }),
            expect.any(Function),
        );
        expect(deleteFileWithFallback).toHaveBeenCalled();
        expect(latestBlameController!.initialize).toHaveBeenCalled();
        expect(latestBlameController!.annotateActiveEditor).toHaveBeenCalled();
        expect(latestBlameController!.clear).toHaveBeenCalled();
        expect(latestCommitGraphProvider!.revealCommit).toHaveBeenCalledWith("deadbee");
    });

    it("shows merge state in the status bar and aborts the current merge", async () => {
        gitOpsState.isMergeInProgress.mockResolvedValue(true);
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Branch")?.text).toBe("$(warning) Merging main");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Branch")?.command).toBe("intelligit.openConflictSession");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Abort Merge")?.text).toBe("$(close)");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Abort Merge")?.command).toBe("intelligit.abortMerge");
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Abort Merge")?.show).toHaveBeenCalled();

        await registeredCommands.get("intelligit.abortMerge")?.();

        expect(showWarningMessage).toHaveBeenCalledWith(
            "Abort the current merge and discard merge conflict resolutions?",
            { modal: true },
            "Abort Merge",
        );
        expect(gitOpsState.abortMerge).toHaveBeenCalled();
        expect(showInformationMessage).toHaveBeenCalledWith("Merge aborted.");
    });

    it("ignores selection changes in an editor behind the active Diff", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        const sync = latestCommitPanelProvider!.syncActiveEditor;
        sync.mockClear();
        for (const listener of editorSelectionListeners) listener({ textEditor: { document: { uri: { scheme: "file", fsPath: "/repo/other.ts" } } } });
        expect(sync).not.toHaveBeenCalled();
        for (const listener of editorSelectionListeners) listener({ textEditor: activeTextEditor });
        expect(sync).toHaveBeenCalledWith(activeTextEditor);
    });

    it("opens the previous working file without custom hunk navigation", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);

        activeTextEditor = {
            document: {
                uri: {
                    scheme: "intelligit-diff-editable",
                    fsPath: "/__intelligit_text_diff__/1/current.ts",
                    path: "/__intelligit_text_diff__/1/current.ts",
                    query: "ref=working-tree&path=src/current.ts",
                    toString: () =>
                        "intelligit-diff-editable:/__intelligit_text_diff__/1/current.ts?ref=working-tree&path=src/current.ts",
                },
            },
            selection: { active: { line: 10, character: 0 } },
        } as unknown as typeof activeTextEditor;
        executeCommandFallback.mockClear();

        await registeredCommands.get("intelligit.previousDiffFile")?.();

        expect(latestCommitPanelProvider!.navigateFile).toHaveBeenCalledWith("previous", activeTextEditor);
        expect(executeCommandFallback).not.toHaveBeenCalledWith(
            "workbench.action.compareEditor.previousChange",
        );
    });

    it("updates non-current local branch via fetch refspec without checkout", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        executorRun.mockImplementation(async args =>
            args.join(" ") === "branch --show-current" ? "another" : defaultExecutorRunImpl(args));
        await registeredCommands.get("intelligit.updateBranch")?.({
            branch: { name: "main", isRemote: false, isCurrent: true, remote: "origin" },
        });

        expect(executorRun).toHaveBeenCalledWith([
            "fetch",
            "origin",
            "refs/heads/main:refs/heads/main",
            "--recurse-submodules=no",
            "--progress",
            "--prune",
        ]);
        expect(executorRun).not.toHaveBeenCalledWith(["checkout", "main"]);
        expect(withProgress).toHaveBeenCalledWith(
            expect.objectContaining({
                location: 15,
                title: expect.stringContaining("Updating main"),
            }),
            expect.any(Function),
        );
    });

    it("updates the current branch from the toolbar without relying on branch metadata", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        await latestCommitGraphProvider!.emitBranchPopupAction({ action: "updateProject", root: "/repo-a" });

        expect(executorRun).toHaveBeenCalledWith([
            "fetch",
            "origin",
            "refs/heads/main",
            "--recurse-submodules=no",
            "--progress",
            "--prune",
        ]);
        expect(executorRun).toHaveBeenCalledWith(["merge", "--ff-only", "cab12345"]);
        expect(executorRun).not.toHaveBeenCalledWith(["rebase", "--autostash", "cab12345"]);
        expect(executorRun).not.toHaveBeenCalledWith(["pull", "--ff-only"]);
    });

    it.each(["Merge", "Rebase", "Cancel", "Dirty", "Branch switched"])("handles %s when Update cannot fast-forward", async scenario => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        let current = "main";
        executorRun.mockImplementation(async (args: string[]) => {
            if (args.join(" ") === "branch --show-current") return current;
            if (args[0] === "rev-list" && args[1] === "--left-right") return scenario === "Dirty" ? "0  1" : "1  1";
            if (args[0] === "merge" && args[1] === "--ff-only" && args[2] === "cab12345") {
                throw new Error("not possible to fast-forward");
            }
            return defaultExecutorRunImpl(args);
        });

        showQuickPick.mockImplementationOnce(async items => {
            expect(items.map(item => item.label)).toEqual(["Merge", "Rebase"]);
            if (scenario === "Branch switched") current = "other";
            return scenario === "Cancel" ? undefined : items[scenario === "Rebase" ? 1 : 0];
        });
        await registeredCommands.get("intelligit.updateBranch")?.({
            branch: { name: "main", isRemote: false, isCurrent: true },
        });

        expect(executorRun).toHaveBeenCalledWith(["merge", "--ff-only", "cab12345"]);
        const merge = ["merge", "--no-ff", "-m", "Merge branch 'origin/main' into 'main'", "cab12345"];
        const rebase = ["rebase", "--autostash", "cab12345"];
        if (scenario === "Merge") expect(executorRun).toHaveBeenCalledWith(merge);
        else expect(executorRun).not.toHaveBeenCalledWith(merge);
        if (scenario === "Rebase") expect(executorRun).toHaveBeenCalledWith(rebase);
        else expect(executorRun).not.toHaveBeenCalledWith(rebase);
        if (scenario === "Merge" || scenario === "Rebase") expect(showInformationMessage).toHaveBeenCalledWith("Updated main");
        else expect(showInformationMessage).not.toHaveBeenCalledWith("Updated main");
        if (scenario === "Dirty") expect(showQuickPick).not.toHaveBeenCalled();
    });

    it.each(["Merge", "Rebase"])("opens the conflict session for Update with %s", async strategy => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "merge" && args[1] === "--ff-only" && args[2] === "cab12345") {
                throw new Error("not possible to fast-forward");
            }
            if (args[0] === "rev-list" && args[1] === "--left-right") return "1  1";
            if (args[0] === "rebase" || (args[0] === "merge" && args[1] === "--no-ff")) {
                throw new Error("rebase conflict");
            }
            return defaultExecutorRunImpl(args);
        });
        showQuickPick.mockImplementationOnce(async items => items.find(item => item.label === strategy));
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([
            {
                path: "src/conflicted.ts",
                code: "UU",
                ours: "Modified",
                theirs: "Modified",
            },
        ]);

        await registeredCommands.get("intelligit.updateBranch")?.({
            branch: { name: "main", isRemote: false, isCurrent: true },
        });

        const vscode = await import("vscode");
        const createWebviewPanelMock = vi.mocked(vscode.window.createWebviewPanel);
        expect(createWebviewPanelMock).toHaveBeenCalledWith(
            "intelligit.mergeConflictSession",
            "Conflicts",
            expect.any(Number),
            expect.objectContaining({ enableScripts: true }),
        );
        expect(showWarningMessage).toHaveBeenCalledWith(
            "Update produced 1 unresolved conflict file. Opened Conflicts session.",
        );
        expect(showInformationMessage).not.toHaveBeenCalledWith("Updated main");
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();
    });

    it("opens the new worktree dialog from a branch action", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        await latestCommitGraphProvider!.emitBranchAction({
            action: "newWorktreeFrom",
            branchName: "main",
        });
        await waitForAsync();

        expect(executorRun).toHaveBeenCalledWith(["worktree", "list", "--porcelain", "-z"]);
        expect(latestCommitGraphProvider!.openWorktreeDialog).toHaveBeenCalledWith(
            expect.objectContaining({
                branch: expect.objectContaining({ name: "main" }),
                defaultLocation: "/",
                defaultProjectName: "repo-a-main",
                worktrees: [{ path: "/repo-a", head: "feed1234", branch: "main", detached: false }],
            }),
        );
        expect(executorRun).not.toHaveBeenCalledWith(
            expect.arrayContaining(["worktree", "add"]),
        );
    });

    it("rejects explicit stale repository targets for branch and commit actions", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        executorRun.mockClear();
        await latestCommitGraphProvider!.emitBranchAction({
            action: "checkout", branchName: "main", repoRoot: "/closed-repository",
        });
        await latestCommitGraphProvider!.emitCommitAction({
            action: "checkoutRevision", hash: "a1b2c3d4", repoRoot: "/closed-repository",
        });
        expect(executorRun).not.toHaveBeenCalledWith(expect.arrayContaining(["checkout"]));
        expect(showWarningMessage).toHaveBeenCalledWith("The selected repository is no longer open.");
        expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("The selected repository is no longer available."));
    });

    it("opens the checked-out worktree for a branch action", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "worktree" && args[1] === "list") {
                return [
                    "worktree /repo-a",
                    "HEAD feed1234",
                    "branch refs/heads/main",
                    "",
                    "worktree /repo-a-feature",
                    "HEAD a1b2c3d4",
                    "branch refs/heads/feature-local",
                    "",
                ].join("\n");
            }
            return defaultExecutorRunImpl(args);
        });
        await activate(context);
        executeCommandFallback.mockClear();

        await latestCommitGraphProvider!.emitBranchAction({
            action: "openWorktree",
            branchName: "feature-local",
        });
        await waitForAsync();

        expect(latestCommitGraphProvider!.setRepositoryWorktrees).toHaveBeenCalledWith(
            "/repo-a",
            expect.arrayContaining([
                expect.objectContaining({ path: "/repo-a-feature", branch: "feature-local" }),
            ]),
        );
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "vscode.openFolder",
            expect.objectContaining({ fsPath: "/repo-a-feature" }),
            true,
        );
    });

    it("keeps file paths out of the Checkout Revision form", async () => {
        const { activate } = await import("../../src/extension");
        const { GitExecutor } = await vi.importActual<typeof import("../../src/git/executor")>("../../src/git/executor");
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-revision-"));
        const git = new GitExecutor(dir);
        try {
            await git.run(["init", "-b", "main"]);
            await fs.writeFile(path.join(dir, "example.go"), "original");
            await git.run(["add", "example.go"]);
            await git.runWithStderr(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null",
                "-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
            await fs.writeFile(path.join(dir, "example.go"), "my unstaged edit");
            await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as never);
            executorRun.mockImplementation(args => git.run(args));
            showInputBox.mockResolvedValueOnce("example.go");
            await latestCommitGraphProvider!.emitBranchPopupAction({ action: "checkoutRevision", root: "/repo-a" });
            expect(await fs.readFile(path.join(dir, "example.go"), "utf8")).toBe("my unstaged edit");
            expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Checkout failed"));
        } finally {
            executorRun.mockImplementation(defaultExecutorRunImpl);
            await fs.rm(dir, { recursive: true, force: true });
        }
    });

    it.each(["cancel", "failure", "conflicts"])("reports each repository when a batch checkout stops (%s)", async mode => {
        const { activate } = await import("../../src/extension");
        const commands = await import("../../src/commands/branchCommands");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as never);
        const checkout = vi.spyOn(commands, "checkoutBranchKeepingChanges");
        try {
            if (mode === "cancel") checkout.mockResolvedValueOnce({ status: "cancelled" });
            else {
                checkout.mockResolvedValueOnce({ status: "switched", name: "main", keptStash: "backup" });
                if (mode === "failure") checkout.mockRejectedValueOnce(new Error("branch is busy"));
                else checkout.mockResolvedValueOnce({ status: "conflicts", name: "main", keptStash: "backup" });
            }
            await latestCommitGraphProvider!.emitBranchAction({ action: "checkout", branchName: "main", allRepositories: true });
            if (mode === "cancel") {
                expect(checkout).toHaveBeenCalledTimes(1);
                expect(showInformationMessage).toHaveBeenCalledWith(expect.stringContaining("repo-a: cancelled · repo-b: not attempted"));
            } else if (mode === "failure") {
                expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("repo-a: switched (changes in Stash) · repo-b: failed\nbranch is busy"));
            } else {
                expect(showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("repo-a: switched (changes in Stash) · repo-b: switched with conflicts"));
            }
        } finally { checkout.mockRestore(); }
    });

    it("updates and pushes common local branches in all repositories", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        executorRun.mockClear();
        showInformationMessage.mockClear();
        showErrorMessage.mockClear();
        await latestCommitGraphProvider!.emitBranchAction({
            action: "updateBranch",
            branchName: "main",
            allRepositories: true,
        });

        expect(
            executorRun.mock.calls.filter(
                ([args]) =>
                    args[0] === "fetch" &&
                    args[1] === "origin" &&
                    args[2] === "refs/heads/main" &&
                    args.includes("--recurse-submodules=no"),
            ),
        ).toHaveLength(2);
        expect(
            executorRun.mock.calls.filter(
                ([args]) =>
                    args[0] === "merge" && args[1] === "--ff-only" && args[2] === "cab12345",
            ),
        ).toHaveLength(2);
        expect(showInformationMessage).toHaveBeenCalledWith(
            "Updated main in 2 repositories.",
        );
        expect(showErrorMessage).not.toHaveBeenCalled();

        executorRun.mockClear();
        showInformationMessage.mockClear();
        showErrorMessage.mockClear();
        await latestCommitGraphProvider!.emitBranchAction({
            action: "pushBranch",
            branchName: "main",
            allRepositories: true,
        });

        expect(gitOpsState.push).toHaveBeenCalledTimes(2);
        expect(gitOpsState.push).toHaveBeenCalledWith("main");
        expect(showInformationMessage).toHaveBeenCalledWith(
            "Pushed main in 2 repositories.",
        );
        expect(showErrorMessage).not.toHaveBeenCalled();
    });

    it.each(["Merge", "Rebase", "Cancel"])("uses the divergence picker for each repository during bulk Update (%s)", async choice => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        executorRun.mockImplementation(async args => {
            if (args[0] === "merge" && args[1] === "--ff-only") throw new Error("diverged");
            if (args[0] === "rev-list" && args[1] === "--left-right") return "1 1";
            return defaultExecutorRunImpl(args);
        });
        showQuickPick.mockImplementation(async items => items.find(item => item.label === choice));
        await latestCommitGraphProvider!.emitBranchAction({ action: "updateBranch", branchName: "main", allRepositories: true });
        const picks = showQuickPick.mock.calls.filter(([, options]) => options?.title?.includes("Update main"));
        expect(picks.map(([, options]) => options.title.split(" · ")[0])).toEqual(
            choice === "Cancel" ? ["repo-a"] : ["repo-a", "repo-b"],
        );
        for (const [items] of picks) expect(items.map(item => item.label)).toEqual(["Merge", "Rebase"]);
        const writes = executorRun.mock.calls.map(([args]) => args).filter(args =>
            args[0] === "rebase" || (args[0] === "merge" && args[1] === "--no-ff"));
        expect(writes.map(args => args[0])).toEqual(choice === "Cancel" ? [] : [choice.toLowerCase(), choice.toLowerCase()]);
    });

    it("prefills and selects the current branch when creating from the branch popup", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        showInputBox.mockClear();
        await latestCommitGraphProvider!.emitBranchPopupAction({
            action: "newBranch",
            root: "/repo-a",
        });
        await waitForAsync();

        expect(showInputBox).toHaveBeenCalledWith(
            expect.objectContaining({
                prompt: "New branch from current branch",
                value: "main",
                valueSelection: [0, "main".length],
            }),
        );
    });

    it("opens the worktrees dialog from the branch popup action", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        await latestCommitGraphProvider!.emitBranchPopupAction({
            action: "worktrees",
            root: "/repo-a",
        });
        await waitForAsync();

        expect(latestCommitGraphProvider!.setRepositoryWorktrees).toHaveBeenCalledWith(
            "/repo-a",
            [{ path: "/repo-a", head: "feed1234", branch: "main", detached: false }],
        );
        expect(latestCommitGraphProvider!.openWorktreesDialog).toHaveBeenCalledWith("/repo-a", {});
    });

    it("opens the new worktree dialog from the worktrees dialog create action", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        await latestCommitGraphProvider!.emitBranchPopupAction({
            action: "newWorktree",
            root: "/repo-b",
        });
        await waitForAsync();

        expect(latestCommitGraphProvider!.openWorktreeDialog).toHaveBeenCalledWith(
            expect.objectContaining({
                repository: expect.objectContaining({ root: "/repo-b" }),
                branch: expect.objectContaining({ name: "main" }),
                defaultProjectName: "repo-b-main",
            }),
        );
    });

    it("opens a batch form with bases and path previews for All repositories", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        await latestCommitGraphProvider!.emitBranchPopupAction({ action: "newWorktree", allRepositories: true });
        const [, repos] = latestCommitGraphProvider!.openBatchWorktrees.mock.calls[0];
        expect(repos.map((repo: { targetPrefix: string }) => repo.targetPrefix)).toEqual(["/repo-a-", "/repo-b-"]);
        expect(repos[0].branches).toContainEqual(expect.objectContaining({ name: "main", isCurrent: true }));
    });

    it.each(["workspace", "replaced", "codex"])("retries a partial worktree batch safely (%s)", async mode => {
        const { activate } = await import("../../src/extension");
        const { RepositoryContextService } = await import("../../src/services/RepositoryContextService");
        const { GitExecutor } = await vi.importActual<typeof import("../../src/git/executor")>("../../src/git/executor");
        const { GitOps } = await vi.importActual<typeof import("../../src/git/operations")>("../../src/git/operations");
        const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-batch-")));
        const storage = path.join(parent, "storage");
        const state = new Map<string, unknown>();
        try {
            await activate({
                extensionUri: { fsPath: "/ext", path: "/ext" }, globalStorageUri: { fsPath: storage }, subscriptions: [],
                globalState: { get: (key: string) => state.get(key), update: async (key: string, value: unknown) => { state.set(key, value); } },
            } as never);
            const repos = [];
            for (const [name, base] of [["client", "main"], ["server", "develop"]]) {
                const root = path.join(parent, name);
                await fs.mkdir(root);
                const executor = new GitExecutor(root);
                await executor.run(["init", "-b", base]);
                await executor.run(["-c", "user.name=Test", "-c", "user.email=test@example.org",
                    "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "test: ✅ Initialize fixture"]);
                repos.push({ root, executor, gitOps: new GitOps(executor), info: { root, name, relativePath: name }, uri: { fsPath: root } });
            }
            const repoList = vi.spyOn(RepositoryContextService.prototype, "listRepositories").mockReturnValue(repos as never);
            try {
                const view = latestCommitGraphProvider!;
                await view.emitBranchPopupAction({ action: "newWorktree", allRepositories: true });
                const id = view.openBatchWorktrees.mock.calls[0][0];
                const [client, server] = repos;
                const branch = "feat/drawing";
                const targets = [{ root: client.root, base: "main" }, { root: server.root, base: "develop" }];
                const clientPath = client.root + "-feat-drawing", serverPath = server.root + "-feat-drawing";
                await fs.mkdir(serverPath);
                await view.batchWorktrees.fireAsync({ id, branch, targets });
                expect(view.setBatchWorktreeResult.mock.lastCall![0].errors[server.root]).toMatch(/already exists/);
                await expect(fs.stat(clientPath)).rejects.toMatchObject({ code: "ENOENT" });
                await fs.rmdir(serverPath);

                const refDir = path.join(server.root, ".git/refs/heads/feat");
                await fs.mkdir(refDir);
                const lock = path.join(refDir, "drawing.lock");
                await fs.writeFile(lock, "");
                await view.batchWorktrees.fireAsync({ id, branch, targets });
                const partial = view.setBatchWorktreeResult.mock.lastCall![0];
                expect(partial.created).toEqual({ [client.root]: clientPath });
                expect(partial.errors[server.root]).toBeTruthy();
                await fs.unlink(lock);

                if (mode === "replaced") {
                    await client.executor.run(["worktree", "remove", clientPath]);
                    await client.executor.run(["worktree", "add", clientPath, branch]);
                }
                if (mode === "codex") {
                    const codex = await import("../../src/services/codexWorktree");
                    const threadId = "01900000-0000-7000-8000-000000000010";
                    const start = vi.spyOn(codex, "startWorktreeCodexChat").mockResolvedValue(threadId);
                    const open = vi.spyOn(codex, "openCodexChat").mockRejectedValueOnce(new Error("Codex unavailable"))
                        .mockResolvedValue(undefined);
                    const fallback = executeCommandFallback.getMockImplementation();
                    let workspaceAttempts = 0;
                    executeCommandFallback.mockImplementation(async (...args: unknown[]) => {
                        if (args[0] === "vscode.openFolder" && ++workspaceAttempts === 1) throw new Error("VS Code window unavailable");
                        return fallback?.();
                    });
                    try {
                        await view.batchWorktrees.fireAsync({ id, branch, targets: [targets[1]], destination: "codex" });
                        const created = { [client.root]: clientPath, [server.root]: serverPath };
                        expect(view.setBatchWorktreeResult.mock.lastCall![0]).toMatchObject({ created, message: "VS Code window unavailable" });
                        expect(start).not.toHaveBeenCalled();
                        await view.batchWorktrees.fireAsync({ id, branch, targets: [], destination: "codex" });
                        expect(view.setBatchWorktreeResult.mock.lastCall![0]).toMatchObject({ created, message: "Codex unavailable" });
                        expect(start.mock.calls).toEqual([[storage, [clientPath, serverPath], clientPath]]);
                        const openWorkspaceIndex = executeCommandFallback.mock.calls.findLastIndex(([cmd]) => cmd === "vscode.openFolder");
                        const [, workspaceUri, forceNewWindow] = executeCommandFallback.mock.calls[openWorkspaceIndex];
                        expect(forceNewWindow).toBe(true);
                        expect(executeCommandFallback.mock.invocationCallOrder[openWorkspaceIndex]).toBeLessThan(start.mock.invocationCallOrder[0]);
                        expect(JSON.parse(await fs.readFile(workspaceUri.fsPath, "utf8")).folders)
                            .toEqual([{ name: "client", path: clientPath }, { name: "server", path: serverPath }]);
                        await view.batchWorktrees.fireAsync({ id, branch, targets: [], destination: "codex" });
                        expect(view.setBatchWorktreeResult.mock.lastCall![0]).toMatchObject({ opened: true, created, errors: {} });
                        expect(start).toHaveBeenCalledTimes(1);
                        expect(open.mock.calls).toEqual([[threadId], [threadId]]);
                        expect(workspaceAttempts).toBe(2);
                        await view.emitBranchPopupAction({ action: "newWorktree", allRepositories: true });
                        expect(view.openBatchWorktrees.mock.lastCall![2]).toEqual([client.root, server.root]);
                    } finally {
                        executeCommandFallback.mockImplementation(fallback ?? (async () => undefined));
                        start.mockRestore();
                        open.mockRestore();
                    }
                    return;
                }
                await view.batchWorktrees.fireAsync({ id, branch, targets: [targets[1]] });
                if (mode === "replaced") {
                    expect(view.setBatchWorktreeResult.mock.lastCall![0].message).toContain("A worktree from this batch changed");
                    await expect(fs.stat(serverPath)).rejects.toMatchObject({ code: "ENOENT" });
                    expect(executeCommandFallback).not.toHaveBeenCalledWith("vscode.openFolder", expect.anything(), true);
                    return;
                }
                expect(view.setBatchWorktreeResult.mock.lastCall![0]).toMatchObject({
                    opened: true, created: { [server.root]: serverPath, [client.root]: clientPath }, errors: {},
                });
                const opens = executeCommandFallback.mock.calls.filter(([cmd]) => cmd === "vscode.openFolder");
                expect(opens).toHaveLength(1);
                const workspacePath: string = opens[0][1].fsPath;
                const generatedWorkspace = await fs.readFile(workspacePath, "utf8");
                expect(JSON.parse(generatedWorkspace).folders.map((f: { path: string }) => f.path))
                    .toEqual([clientPath, serverPath]);
                const { worktreeGroupsFor, worktreeMarker } = await import("../../src/services/worktreeGroups");
                const shared = await worktreeGroupsFor(storage, [clientPath, serverPath, client.root]);
                expect(shared[clientPath][0]).toEqual(shared[serverPath][0]);
                expect(shared[serverPath][0].roots).toEqual([clientPath, serverPath]);
                expect(shared[client.root]).toBeUndefined();
                for (const target of [clientPath, serverPath]) {
                    expect((await new GitExecutor(target).run(["branch", "--show-current"])).trim()).toBe(branch);
                }
                // Editing the VS Code workspace does not change which repositories a group chat can access.
                await fs.writeFile(workspacePath, JSON.stringify({ folders: [{ name: "client", path: client.root }] }));
                expect((await worktreeGroupsFor(storage, [serverPath]))[serverPath][0].roots).toEqual([clientPath, serverPath]);
                await fs.writeFile(workspacePath, generatedWorkspace);
                await view.emitDeleteWorktree({ repoRoot: server.root, path: serverPath, marker: await worktreeMarker(serverPath) });
                expect(view.setWorktreeDeleteResult.mock.lastCall![0]).toMatchObject({ success: true, path: serverPath });
                expect(JSON.parse(await fs.readFile(workspacePath, "utf8")).folders).toEqual([{ name: "client", path: clientPath }]);
                expect(await worktreeGroupsFor(storage, [clientPath])).toEqual({});
                await server.executor.run(["worktree", "add", serverPath, branch]);
                expect(await worktreeGroupsFor(storage, [clientPath])).toEqual({});
                await view.emitDeleteWorktree({ repoRoot: client.root, path: clientPath, marker: await worktreeMarker(clientPath) });
                expect(view.setWorktreeDeleteResult.mock.lastCall![0]).toMatchObject({ success: true, path: clientPath });
                await expect(fs.stat(path.dirname(workspacePath))).rejects.toMatchObject({ code: "ENOENT" });
                expect((await new GitExecutor(serverPath).run(["branch", "--show-current"])).trim()).toBe(branch);
            } finally { repoList.mockRestore(); }
        } finally { await fs.rm(parent, { recursive: true, force: true }); }
    });

    it("opens all repository worktrees from the top-level branch popup action", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        let worktreeListCall = 0;
        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "worktree" && args[1] === "list") {
                worktreeListCall += 1;
                const root = worktreeListCall === 1 ? "/repo-a" : "/repo-b";
                return ["worktree " + root, "HEAD feed1234", "branch refs/heads/main", ""].join(
                    "\n",
                );
            }
            return defaultExecutorRunImpl(args);
        });
        await activate(context);

        await latestCommitGraphProvider!.emitBranchPopupAction({
            action: "worktrees",
        });
        await waitForAsync();

        expect(latestCommitGraphProvider!.setRepositoryWorktrees).toHaveBeenCalledWith(
            "/repo-a",
            [{ path: "/repo-a", head: "feed1234", branch: "main", detached: false }],
        );
        expect(latestCommitGraphProvider!.setRepositoryWorktrees).toHaveBeenCalledWith(
            "/repo-b",
            [{ path: "/repo-b", head: "feed1234", branch: "main", detached: false }],
        );
        expect(latestCommitGraphProvider!.openWorktreesDialog).toHaveBeenCalledWith(undefined, {});
    });

    it("deletes a linked worktree with git worktree remove", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        let registered = true;
        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "worktree" && args[1] === "remove") registered = false;
            if (registered && args[0] === "worktree" && args[1] === "list") {
                return [
                    "worktree /repo-a",
                    "HEAD feed1234",
                    "branch refs/heads/main",
                    "",
                    "worktree /repo-a-feature",
                    "HEAD a1b2c3d4",
                    "branch refs/heads/feature-local",
                    "",
                ].join("\n");
            }
            return defaultExecutorRunImpl(args);
        });
        await activate(context);

        await latestCommitGraphProvider!.emitDeleteWorktree({
            repoRoot: "/repo-a",
            path: "/repo-a-feature",
        });
        await waitForAsync();

        expect(executorRun).toHaveBeenCalledWith([
            "worktree",
            "remove",
            "/repo-a-feature",
        ]);
        expect(latestCommitGraphProvider!.setWorktreeDeleteResult).toHaveBeenCalledWith({
            success: true,
            path: "/repo-a-feature",
        });
    });

    it.each(["success", "git failure", "cleanup failure", "dirty forced", "dirty canceled", "force failure", "locked failure", "Finder residue", "force residue", "other files", "empty residue", "replaced path", "recreated directory", "stale row", "generated", "edited generated"] as const)(
        "cleans up only the deleted worktree workspace: %s",
        async (outcome) => {
            const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-workspace-delete-"));
            const worktreePath = path.join(parent, "feature");
            const workspacePath = `${worktreePath}.code-workspace`;
            const sourceWorkspacePath = path.join(parent, "main.code-workspace");
            const workspaceContent = '{ "folders": [{ "path": "feature" }] }\n';
            try {
                await fs.writeFile(sourceWorkspacePath, "original workspace");
                if (outcome === "cleanup failure") {
                    await fs.mkdir(workspacePath);
                } else {
                    await fs.writeFile(workspacePath, workspaceContent);
                }
                const finderResidue = outcome === "Finder residue" || outcome === "force residue";
                if (finderResidue || outcome === "other files" || outcome === "locked failure" || outcome === "empty residue") {
                    await fs.mkdir(worktreePath);
                    if (outcome !== "empty residue") await fs.writeFile(path.join(worktreePath, ".DS_Store"), "metadata");
                    if (outcome === "other files") await fs.writeFile(path.join(worktreePath, "notes.txt"), "keep");
                } else if (outcome === "replaced path") {
                    await fs.mkdir(path.join(parent, "outside"));
                    await fs.writeFile(path.join(parent, "outside/.DS_Store"), "keep");
                    await fs.symlink(path.join(parent, "outside"), worktreePath, "dir");
                }
                if (outcome !== "replaced path") {
                    await fs.mkdir(worktreePath, { recursive: true });
                    await fs.writeFile(path.join(worktreePath, ".git"), "gitdir: fixture");
                }
                const { worktreeMarker } = await import("../../src/services/worktreeGroups");
                const marker = await worktreeMarker(worktreePath).catch(() => undefined);
                if (outcome === "stale row") {
                    await fs.rename(path.join(worktreePath, ".git"), path.join(parent, "previous-git-marker"));
                    await fs.writeFile(path.join(worktreePath, ".git"), "gitdir: replacement");
                }
                if (outcome === "generated" || outcome === "edited generated") {
                    const { copyWorktreeWorkspaceFile } = await import("../../src/services/worktreeService");
                    const template = path.join(parent, "template.code-workspace");
                    await fs.writeFile(template, workspaceContent);
                    await fs.unlink(workspacePath);
                    await copyWorktreeWorkspaceFile(template, worktreePath, worktreePath);
                    if (outcome === "edited generated") await fs.appendFile(workspacePath, "// Keep this edit\n");
                }
                let registered = true;
                executorRun.mockImplementation(async (args: string[]) => {
                    if (registered && args[0] === "worktree" && args[1] === "list") {
                        return [
                            "worktree /repo-a",
                            "HEAD feed1234",
                            "branch refs/heads/main",
                            "",
                            `worktree ${worktreePath}`,
                            "HEAD a1b2c3d4",
                            "branch refs/heads/feature-local",
                            "",
                        ].join("\n");
                    }
                    if (args[0] === "worktree" && args[1] === "remove") {
                        expect(await fs.stat(workspacePath)).toBeDefined();
                        if (outcome === "git failure") throw new Error("Worktree is dirty");
                        if (outcome === "locked failure") throw new Error("Worktree is locked");
                        if (outcome === "dirty forced" || outcome === "dirty canceled" || outcome === "force failure" || outcome === "force residue") {
                            if (args[2] !== "--force") {
                                throw new Error(`fatal: '${worktreePath}' contains modified or untracked files, use --force to delete it`);
                            }
                            if (outcome === "force failure") throw new Error("Force removal failed");
                        }
                        if (outcome !== "replaced path") await fs.unlink(path.join(worktreePath, ".git"));
                        registered = false;
                        if (outcome === "recreated directory") {
                            await fs.rename(worktreePath, path.join(parent, "old"));
                            await fs.mkdir(worktreePath);
                            await fs.writeFile(path.join(worktreePath, ".DS_Store"), "new");
                        }
                        if (finderResidue) throw new Error("failed to delete: Directory not empty");
                    }
                    return defaultExecutorRunImpl(args);
                });
                const { activate } = await import("../../src/extension");
                const context = {
                    extensionUri: { fsPath: "/ext", path: "/ext" },
                    subscriptions: [],
                } as unknown as MockExtensionContext;
                await activate(context);
                if (outcome === "dirty forced" || outcome === "force failure" || outcome === "force residue") {
                    showWarningMessage.mockResolvedValueOnce("Force Delete Worktree");
                } else if (outcome === "dirty canceled") {
                    showWarningMessage.mockResolvedValueOnce(undefined);
                }

                await latestCommitGraphProvider!.emitDeleteWorktree({
                    repoRoot: "/repo-a",
                    path: worktreePath,
                    marker,
                });

                if (outcome === "stale row") {
                    expect(executorRun).not.toHaveBeenCalledWith(["worktree", "remove", worktreePath]);
                    expect(latestCommitGraphProvider!.setWorktreeDeleteResult).toHaveBeenCalledWith({
                        success: false, message: "The worktree changed. Reopen Worktrees and try again.",
                    });
                    executeCommandFallback.mockClear();
                    for (const codexAction of [undefined, "openInCodex"]) {
                        await latestCommitGraphProvider!.emitOpenWorktree({
                            repoRoot: "/repo-a", path: worktreePath, marker, codexAction,
                        });
                    }
                    expect(executeCommandFallback).not.toHaveBeenCalledWith("vscode.openFolder", expect.anything(), true);
                    expect(executeCommandFallback).not.toHaveBeenCalledWith("intelligit.openInCodex", expect.anything(), undefined);
                    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Failed to open worktree: The worktree changed."));
                    return;
                }
                if (outcome === "recreated directory") {
                    expect(await fs.readFile(path.join(worktreePath, ".DS_Store"), "utf8")).toBe("new");
                }
                expect(await fs.readFile(sourceWorkspacePath, "utf8")).toBe("original workspace");
                if (outcome === "git failure" || outcome === "locked failure" || outcome === "dirty canceled" || outcome === "force failure") {
                    expect(await fs.readFile(workspacePath, "utf8")).toBe(workspaceContent);
                    expect(latestCommitGraphProvider!.setWorktreeDeleteResult).toHaveBeenCalledWith({
                        success: false,
                        message: outcome === "git failure" ? "Worktree is dirty"
                            : outcome === "locked failure" ? "Worktree is locked"
                            : outcome === "dirty canceled" ? "Deletion canceled. Worktree and local files were kept."
                            : "Force removal failed",
                    });
                } else {
                    expect(latestCommitGraphProvider!.setWorktreeDeleteResult).toHaveBeenCalledWith({
                        success: true,
                        path: worktreePath,
                    });
                    if (outcome === "generated") {
                        await expect(fs.stat(workspacePath)).rejects.toMatchObject({ code: "ENOENT" });
                    } else if (outcome === "cleanup failure") {
                        expect((await fs.stat(workspacePath)).isDirectory()).toBe(true);
                    } else if (outcome === "edited generated") {
                        expect(await fs.readFile(workspacePath, "utf8")).toContain("// Keep this edit");
                    } else {
                        expect(await fs.readFile(workspacePath, "utf8")).toBe(workspaceContent);
                    }
                }
                if (finderResidue || outcome === "empty residue") {
                    await expect(fs.lstat(worktreePath)).rejects.toMatchObject({code: "ENOENT"});
                } else if (outcome === "other files" || outcome === "replaced path") {
                    const kept = outcome === "other files" ? path.join(worktreePath, "notes.txt") : path.join(parent, "outside/.DS_Store");
                    expect(await fs.readFile(kept, "utf8")).toBe("keep");
                    expect(showWarningMessage).toHaveBeenCalledWith(expect.stringContaining(`directory kept at ${worktreePath}`));
                } else if (outcome === "locked failure") {
                    expect(await fs.readFile(path.join(worktreePath, ".DS_Store"), "utf8")).toBe("metadata");
                }
                if (outcome === "dirty forced" || outcome === "dirty canceled" || outcome === "force failure" || outcome === "force residue") {
                    expect(showWarningMessage).toHaveBeenCalledWith(
                        expect.stringContaining("has modified or untracked files"),
                        expect.objectContaining({ modal: true, detail: expect.stringContaining(worktreePath) }),
                        "Force Delete Worktree",
                    );
                    expect(executorRun).toHaveBeenCalledWith(["worktree", "remove", worktreePath]);
                    if (outcome === "dirty canceled") {
                        expect(executorRun).not.toHaveBeenCalledWith(["worktree", "remove", "--force", worktreePath]);
                    } else {
                        expect(executorRun).toHaveBeenCalledWith(["worktree", "remove", "--force", worktreePath]);
                    }
                } else {
                    expect(executorRun).not.toHaveBeenCalledWith(["worktree", "remove", "--force", worktreePath]);
                }
            } finally {
                await fs.rm(parent, { recursive: true, force: true });
            }
        },
    );

    it("blocks deleting the current worktree", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        await latestCommitGraphProvider!.emitDeleteWorktree({
            repoRoot: "/repo-a",
            path: "/repo-a",
        });
        await waitForAsync();

        expect(executorRun).not.toHaveBeenCalledWith(["worktree", "remove", "/repo-a"]);
        expect(latestCommitGraphProvider!.setWorktreeDeleteResult).toHaveBeenCalledWith({
            success: false,
            message: "A worktree open in this window cannot be deleted.",
        });
    });

    it("selects a worktree location through the VS Code folder picker", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        await latestCommitGraphProvider!.emitChooseWorktreeLocation({ currentLocation: "/repos" });
        await waitForAsync();

        expect(showOpenDialog).toHaveBeenCalledWith(
            expect.objectContaining({
                canSelectFolders: true,
                defaultUri: expect.objectContaining({ fsPath: "/repos" }),
            }),
        );
        expect(latestCommitGraphProvider!.setWorktreeLocationSelected).toHaveBeenCalledWith("/tmp");
    });

    it("routes the Copilot creation tool to the named repository and opens the result", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as never);
        const [, tool] = registerLmTool.mock.calls.at(-1)! as unknown as [string, {
            invoke(options: { input: object }, token: object): Promise<{ content: { value: string }[] }>;
        }];
        const token = { isCancellationRequested: false };
        await expect(tool.invoke({ input: { repoRoot: "/closed", fromBranch: "main" } }, token)).rejects.toThrow("Repository was not found");
        const input = { repoRoot: "/repo-a", fromBranch: "main", newBranch: "codex/demo" };
        const result = await tool.invoke({ input }, token);
        const target = "/repo-a-codex-demo";
        expect(executorRun).toHaveBeenCalledWith(["worktree", "add", "--no-track", "-b", "codex/demo", target, "refs/heads/main"]);
        expect(JSON.parse(result.content[0].value)).toMatchObject({ path: target, workspacePath: null });
        expect(executeCommandFallback).toHaveBeenCalledWith("vscode.openFolder", expect.objectContaining({ fsPath: target }), true);
    });

    it("creates a new-branch worktree and opens it in a new VS Code window", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        executeCommandFallback.mockClear();

        const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-worktree-"));
        const target = path.join(parent, "repo-a-feature-worktree");
        await latestCommitGraphProvider!.emitCreateWorktree({
            repoRoot: "/repo-a",
            branchName: "main",
            createBranch: true,
            newBranchName: "feature/worktree",
            projectName: "repo-a-feature-worktree",
            location: parent,
        });
        await waitForAsync();

        expect(executorRun).toHaveBeenCalledWith([
            "worktree",
            "add",
            "--no-track",
            "-b",
            "feature/worktree",
            target,
            "refs/heads/main",
        ]);
        expect(latestCommitGraphProvider!.setWorktreeCreateResult).toHaveBeenCalledWith({
            success: true,
            path: target,
        });
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "vscode.openFolder",
            expect.objectContaining({ fsPath: target }),
            true,
        );
    });

    it("reports a registered worktree when post-checkout exits with an error", async () => {
        const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-hook-worktree-"));
        const target = path.join(parent, "checkout");
        try {
            const { activate } = await import("../../src/extension");
            await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
            let created = false;
            executorRun.mockImplementation(async args => {
                if (args[0] === "worktree" && args[1] === "add") {
                    await fs.mkdir(target);
                    await fs.writeFile(path.join(target, ".git"), "gitdir: fixture");
                    created = true;
                    throw new Error("post-checkout exited with status 1");
                }
                if (created && args[0] === "worktree" && args[1] === "list") {
                    return [`worktree ${target}`, "HEAD feed1234", "branch refs/heads/feature/new", "", ""].join("\0");
                }
                if (args.join(" ") === "rev-parse --verify refs/heads/main") return "feed1234";
                return defaultExecutorRunImpl(args);
            });
            await latestCommitGraphProvider!.emitCreateWorktree({
                repoRoot: "/repo-a", branchName: "main", createBranch: true, newBranchName: "feature/new",
                location: parent, projectName: path.basename(target),
            });
            expect(latestCommitGraphProvider!.setWorktreeCreateResult).toHaveBeenCalledWith({ success: true, path: target });
            expect(showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("post-checkout exited"));
        } finally {
            await fs.rm(parent, { recursive: true, force: true });
        }
    });

    it("copies, rewrites, and opens a saved workspace for a new worktree", async () => {
        const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-workspace-copy-"));
        const sourceWorkspacePath = path.join(parent, "repo-a.code-workspace");
        const relativeRepoPath = path.relative(parent, "/repo-a").replace(/\\/g, "/");
        await fs.writeFile(
            sourceWorkspacePath,
            [
                "{",
                "  // Preserve workspace comments.",
                '  "folders": [',
                `    { "path": ${JSON.stringify(relativeRepoPath)} },`,
                `    { "path": ${JSON.stringify(`${relativeRepoPath}/src`)} },`,
                "  ],",
                '  "settings": {',
                '    "go.gopath": "/repo-a:/Users/me/go",',
                '    "go.goroot": "/Users/me/go/go1.19.2",',
                "  },",
                "}",
            ].join("\n"),
        );
        workspaceFile = {
            scheme: "file",
            fsPath: sourceWorkspacePath,
            path: sourceWorkspacePath,
        };

        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        executeCommandFallback.mockClear();

        const target = path.join(parent, "repo-a-feature-workspace");
        executorRun.mockImplementation(async args => {
            if (args[0] === "worktree" && args[1] === "add") {
                await fs.mkdir(target);
                await fs.writeFile(path.join(target, ".git"), "gitdir: fixture");
            }
            return defaultExecutorRunImpl(args);
        });
        await latestCommitGraphProvider!.emitCreateWorktree({
            repoRoot: "/repo-a",
            branchName: "main",
            createBranch: true,
            newBranchName: "feature/workspace",
            projectName: path.basename(target),
            location: parent,
        });
        await waitForAsync();

        const targetWorkspacePath = `${target}.code-workspace`;
        const targetWorkspace = await fs.readFile(targetWorkspacePath, "utf8");
        expect(targetWorkspace).toContain("// Preserve workspace comments.");
        expect(targetWorkspace).toContain(`"path": ${JSON.stringify(path.basename(target))}`);
        expect(targetWorkspace).toContain(
            `"path": ${JSON.stringify(`${path.basename(target)}/src`)}`,
        );
        expect(targetWorkspace).toContain(`${target}:/Users/me/go`);
        expect(targetWorkspace).toContain('"go.goroot": "/Users/me/go/go1.19.2"');
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "vscode.openFolder",
            expect.objectContaining({ fsPath: targetWorkspacePath }),
            true,
        );
    });

    it.each([true, false])("opens a sibling workspace only when it contains the selected worktree (%s)", async containsWorktree => {
        const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-workspace-open-"));
        const worktreePath = path.join(parent, "repo-a-feature");
        const worktreeWorkspacePath = `${worktreePath}.code-workspace`;
        await fs.writeFile(worktreeWorkspacePath, JSON.stringify({
            folders: [{ path: containsWorktree ? path.basename(worktreePath) : "different-project" }],
        }));
        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "worktree" && args[1] === "list") {
                return [
                    "worktree /repo-a",
                    "HEAD feed1234",
                    "branch refs/heads/main",
                    "",
                    `worktree ${worktreePath}`,
                    "HEAD a1b2c3d4",
                    "branch refs/heads/feature-local",
                    "",
                ].join("\n");
            }
            return defaultExecutorRunImpl(args);
        });

        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        executeCommandFallback.mockClear();

        await latestCommitGraphProvider!.emitOpenWorktree({
            repoRoot: "/repo-a",
            path: worktreePath,
        });

        expect(executeCommandFallback).toHaveBeenCalledWith(
            "vscode.openFolder",
            expect.objectContaining({ fsPath: containsWorktree ? worktreeWorkspacePath : worktreePath }),
            true,
        );
    });

    it("creates a worktree from an unchecked-out local branch without -b", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-worktree-"));
        const target = path.join(parent, "repo-a-feature-local");
        await latestCommitGraphProvider!.emitCreateWorktree({
            repoRoot: "/repo-a",
            branchName: "feature-local",
            createBranch: false,
            projectName: "repo-a-feature-local",
            location: parent,
        });
        await waitForAsync();

        expect(executorRun).toHaveBeenCalledWith([
            "worktree",
            "add",
            target,
            "feature-local",
        ]);
    });

    it.each([true, false])("creates a local worktree from a remote ref (custom name: %s)", async createBranch => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-worktree-"));
        const target = path.join(parent, "repo-a-remote-main");
        await latestCommitGraphProvider!.emitCreateWorktree({
            repoRoot: "/repo-a",
            branchName: "origin/feature-remote",
            createBranch,
            newBranchName: "remote/main-worktree",
            projectName: "repo-a-remote-main",
            location: parent,
        });
        await waitForAsync();

        expect(executorRun).toHaveBeenCalledWith([
            "fetch",
            "--recurse-submodules=no",
            "--progress",
            "--", "origin", "+refs/heads/feature-remote:refs/remotes/origin/feature-remote",
        ]);
        expect(executorRun).toHaveBeenCalledWith([
            "worktree",
            "add",
            createBranch ? "--no-track" : "--track",
            "-b",
            createBranch ? "remote/main-worktree" : "feature-remote",
            target,
            "refs/remotes/origin/feature-remote",
        ]);
    });

    it("keeps the worktree dialog open when creation fails", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "worktree" && args[1] === "add") {
                throw new Error("worktree failed");
            }
            return defaultExecutorRunImpl(args);
        });
        executeCommandFallback.mockClear();

        const parent = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-worktree-"));
        await latestCommitGraphProvider!.emitCreateWorktree({
            repoRoot: "/repo-a",
            branchName: "feature-local",
            createBranch: false,
            projectName: "repo-a-fail",
            location: parent,
        });
        await waitForAsync();

        expect(latestCommitGraphProvider!.setWorktreeCreateResult).toHaveBeenCalledWith({
            success: false,
            message: "worktree failed",
        });
        expect(executeCommandFallback).not.toHaveBeenCalledWith(
            "vscode.openFolder",
            expect.anything(),
            true,
        );
    });

    it("opens the native merge editor without writing or staging the file", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        await registeredCommands.get("intelligit.openMergeConflict")?.({ filePath: "src/conflicted.ts" });
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "git.openMergeEditor", expect.objectContaining({ fsPath: "/repo-a/src/conflicted.ts" }),
        );
        const vscode = await import("vscode");
        expect(vscode.window.createWebviewPanel).not.toHaveBeenCalledWith(
            "intelligit.mergeEditor", expect.anything(), expect.anything(), expect.anything(),
        );
        expect(writeFile).not.toHaveBeenCalled();
        expect(gitOpsState.stageFile).not.toHaveBeenCalled();
        expect(gitOpsState.commit).not.toHaveBeenCalled();
    });

    it("falls back to the source file if the native merge editor fails", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        executeCommandFallback.mockRejectedValueOnce(new Error("merge editor unavailable"));
        await registeredCommands.get("intelligit.openMergeConflict")?.({ filePath: "src/conflicted.ts" });
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "vscode.open", expect.objectContaining({ fsPath: "/repo-a/src/conflicted.ts" }),
        );
        expect(showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("Opening the file instead"));
        expect(writeFile).not.toHaveBeenCalled();
    });

    it("opens conflict files in the repository from the command context uri", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        await registeredCommands.get("intelligit.openMergeConflict")?.({
            filePath: "src/repo-b-conflicted.ts",
            uri: {
                scheme: "file",
                fsPath: "/repo-b/src/repo-b-conflicted.ts",
                path: "/repo-b/src/repo-b-conflicted.ts",
            },
        });

        expect(currentRepositoryRoot).toBe("/repo-b");
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "git.openMergeEditor", expect.objectContaining({ fsPath: "/repo-b/src/repo-b-conflicted.ts" }),
        );
        expect(latestCommitGraphProvider!.setRepositoryContext).toHaveBeenCalledWith(
            expect.objectContaining({ root: "/repo-b" }),
        );
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();
    });

    it("opens conflict session when refresh detects new unresolved conflicts", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();

        gitOpsState.getConflictedFiles.mockResolvedValue(["src/conflicted.ts"]);
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([
            {
                path: "src/conflicted.ts",
                code: "UU",
                ours: "Modified",
                theirs: "Modified",
            },
        ]);

        await registeredCommands.get("intelligit.mergeConflictsRefresh")?.();

        const vscode = await import("vscode");
        const createWebviewPanelMock = vi.mocked(vscode.window.createWebviewPanel);
        expect(createWebviewPanelMock).toHaveBeenCalledWith(
            "intelligit.mergeConflictSession",
            "Conflicts",
            expect.any(Number),
            expect.objectContaining({ enableScripts: true }),
        );
        expect(showWarningMessage).toHaveBeenCalledWith(
            "Detected 1 unresolved merge conflict file. Opened Conflicts session.",
        );
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();
    });

    it("restores a conflict session when a rebase awaits completion after activation", async () => {
        gitOpsState.getReplayedCommitHash.mockResolvedValue("abcd123");
        gitOpsState.isRebaseInProgress.mockResolvedValue(true);
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);

        const vscode = await import("vscode");
        const createWebviewPanelMock = vi.mocked(vscode.window.createWebviewPanel);
        expect(createWebviewPanelMock).toHaveBeenCalledWith(
            "intelligit.mergeConflictSession",
            "Conflicts",
            expect.any(Number),
            expect.objectContaining({ enableScripts: true }),
        );

        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();
        await registeredCommands.get("intelligit.openConflictSession")?.();
        expect(createWebviewPanelMock).toHaveBeenCalledTimes(2);

        expect(latestWebviewPanel?.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: "setSessionData", data: expect.objectContaining({ operation: "rebase", replayedCommit: "abcd123" }),
        }));
        await latestWebviewPanel?.emitMessage({ type: "acceptAndFinish" });
        expect(gitOpsState.continueRebase).toHaveBeenCalled();
    });

    it.each(["merge", "rebase"])("refreshes native resolutions and finishes %s only on request", async (operation) => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([
            { path: "src/conflicted.ts", code: "UU", ours: "Modified", theirs: "Modified" },
        ]);
        await registeredCommands.get("intelligit.openConflictSession")?.();
        const session = latestWebviewPanel!;
        await session.emitMessage({ type: "openMerge", filePath: "src/conflicted.ts" });
        expect(executeCommandFallback).toHaveBeenCalledWith("git.openMergeEditor", expect.anything());
        await session.emitMessage({ type: "acceptAndFinish" });
        expect(gitOpsState.commit).not.toHaveBeenCalled();
        expect(gitOpsState.continueRebase).not.toHaveBeenCalled();
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([]);
        gitOpsState.isMergeInProgress.mockResolvedValue(operation === "merge");
        gitOpsState.isRebaseInProgress.mockResolvedValue(operation === "rebase");
        gitOpsState.getPendingCommitMessage.mockResolvedValue("Merge branch 'master' into alpha");
        if (operation === "merge") {
            await session.emitViewState(true);
        } else {
            const watcher = fsWatchPaths.indexOf("/repo-a/.git");
            expect(watcher).toBeGreaterThanOrEqual(0);
            fsWatchCallbacks[watcher]!("change", "index");
            await new Promise((resolve) => setTimeout(resolve, 400));
        }
        await waitForAsync();
        expect(session.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: "setSessionData", data: expect.objectContaining({ files: [expect.objectContaining({ path: "src/conflicted.ts", resolved: true })] }),
        }));
        expect(gitOpsState.commit).not.toHaveBeenCalled();
        expect(gitOpsState.continueRebase).not.toHaveBeenCalled();
        await session.emitMessage({ type: "acceptAndFinish" });
        if (operation === "merge") expect(gitOpsState.commit).toHaveBeenCalledWith("Merge branch 'master' into alpha", false);
        else expect(gitOpsState.continueRebase).toHaveBeenCalled();
        expect(gitOpsState.stageFile).not.toHaveBeenCalled();
    });

    it("opens existing merge conflicts instead of starting another merge", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        gitOpsState.isMergeInProgress.mockResolvedValue(true);
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([
            {
                path: "src/conflicted.ts",
                code: "UU",
                ours: "Modified",
                theirs: "Modified",
            },
        ]);

        await registeredCommands.get("intelligit.mergeIntoCurrent")?.({
            branch: { name: "feature-local", isRemote: false },
        });

        const vscode = await import("vscode");
        const createWebviewPanelMock = vi.mocked(vscode.window.createWebviewPanel);
        expect(executorRun).not.toHaveBeenCalledWith(["merge", "feature-local"]);
        expect(createWebviewPanelMock).toHaveBeenCalledWith(
            "intelligit.mergeConflictSession",
            "Conflicts",
            expect.any(Number),
            expect.objectContaining({ enableScripts: true }),
        );
        expect(showWarningMessage).toHaveBeenCalledWith(
            "Merge is already in progress with 1 unresolved conflict file. Opened Conflicts session.",
        );
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();
    });

    it("commits an existing merge instead of starting another merge when conflicts are resolved", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        gitOpsState.isMergeInProgress.mockResolvedValue(true);
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([]);
        gitOpsState.getPendingCommitMessage.mockResolvedValue(
            "Merge branch 'master' into alpha",
        );

        await registeredCommands.get("intelligit.mergeIntoCurrent")?.({
            branch: { name: "feature-local", isRemote: false },
        });

        expect(executorRun).not.toHaveBeenCalledWith(["merge", "feature-local"]);
        expect(gitOpsState.commit).toHaveBeenCalledWith(
            "Merge branch 'master' into alpha",
            false,
        );
        expect(showInformationMessage).toHaveBeenCalledWith("Merge committed successfully.");
    });

    it("opens conflict session when merge fails with unresolved conflicts", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "merge" && args[1] === "feature-local") {
                throw new Error("merge conflict");
            }
            return defaultExecutorRunImpl(args);
        });
        gitOpsState.getConflictedFiles.mockResolvedValue(["src/conflicted.ts"]);
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([
            {
                path: "src/conflicted.ts",
                code: "UU",
                ours: "Modified",
                theirs: "Modified",
            },
        ]);

        await registeredCommands.get("intelligit.mergeIntoCurrent")?.({
            branch: { name: "feature-local", isRemote: false },
        });

        const vscode = await import("vscode");
        const createWebviewPanelMock = vi.mocked(vscode.window.createWebviewPanel);
        expect(createWebviewPanelMock).toHaveBeenCalledWith(
            "intelligit.mergeConflictSession",
            "Conflicts",
            expect.any(Number),
            expect.objectContaining({ enableScripts: true }),
        );
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();
    });

    it("retains resolved files and selects the next unresolved session conflict", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();

        const a = { path: "src/a.ts", code: "UU", ours: "Modified", theirs: "Modified" } as const;
        const b = { path: "src/b.ts", code: "UU", ours: "Modified", theirs: "Modified" } as const;
        const c = { path: "src/c.ts", code: "UU", ours: "Modified", theirs: "Modified" } as const;
        gitOpsState.getConflictFilesDetailed
            .mockResolvedValueOnce([a, b, c])
            .mockResolvedValueOnce([a, b, c])
            .mockResolvedValueOnce([a, c])
            .mockResolvedValueOnce([a, c])
            .mockResolvedValueOnce([a, c]);

        await registeredCommands.get("intelligit.openConflictSession")?.();
        await latestWebviewPanel?.emitMessage({ type: "acceptYours", filePath: "src/b.ts" });

        expect(gitOpsState.acceptConflictSide).toHaveBeenCalledWith("src/b.ts", "ours");
        expect(latestWebviewPanel?.webview.postMessage).toHaveBeenLastCalledWith({
            type: "setSessionData",
            data: expect.objectContaining({
                selectedPath: "src/c.ts",
                files: [
                    expect.objectContaining({ ...a, resolved: false }),
                    expect.objectContaining({ ...b, resolved: true }),
                    expect.objectContaining({ ...c, resolved: false }),
                ],
            }),
        });
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();
    });

    it("opens a conflicted file in the native editor without changing the index or file", async () => {
        const { activate } = await import("../../src/extension");
        const { openMergeInOverlay } = await import("../../src/services/DiffOverlayController");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        const file = {
            path: "src/mixed.ts",
            code: "UU",
            ours: "Modified",
            theirs: "Modified",
        } as const;
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([file]);
        await registeredCommands.get("intelligit.openConflictSession")?.();
        const sessionPanel = latestWebviewPanel;
        await latestWebviewPanel?.emitMessage({ type: "openMerge", filePath: file.path });
        await latestWebviewPanel?.emitMessage({ type: "ready" });

        expect(executeCommandFallback).toHaveBeenCalledWith(
            "git.openMergeEditor", expect.objectContaining({ fsPath: "/repo-a/src/mixed.ts" }),
        );
        expect(openMergeInOverlay).toHaveBeenCalledWith(
            expect.objectContaining({ fsPath: "/repo-a/src/mixed.ts" }), expect.any(Function),
        );
        expect(writeFile).not.toHaveBeenCalled();
        expect(gitOpsState.stageFile).not.toHaveBeenCalled();
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();
        (sessionPanel as { dispose?: () => void } | undefined)?.dispose?.();
    });

    it.each([
        ["DU", "Keep Working File"],
        ["UD", "Delete File"],
        ["DU", undefined],
    ] as const)("asks before resolving %s with %s", async (code, choice) => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        const filePath = "src/test[1].ts";
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([{
            path: filePath, code, ours: code === "DU" ? "Deleted" : "Modified",
            theirs: code === "UD" ? "Deleted" : "Modified",
        }]);
        await registeredCommands.get("intelligit.openConflictSession")?.();
        showWarningMessage.mockResolvedValueOnce(choice);
        await latestWebviewPanel?.emitMessage({ type: "openMerge", filePath });
        expect(showWarningMessage).toHaveBeenCalledWith(expect.stringContaining(filePath),
            { modal: true }, "Keep Working File", "Delete File");
        expect(gitOpsState.stageFile.mock.calls).toEqual(choice === "Keep Working File" ? [[":(literal)" + filePath]] : []);
        expect(gitOpsState.deleteFile.mock.calls).toEqual(choice === "Delete File" ? [[":(literal)" + filePath]] : []);
    });

    it.each(["merge", "rebase"])("aborts an active %s from the conflict session", async operation => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        (latestWebviewPanel as { dispose?: () => void } | undefined)?.dispose?.();
        gitOpsState.isMergeInProgress.mockResolvedValue(operation === "merge");
        gitOpsState.isRebaseInProgress.mockResolvedValue(operation === "rebase");
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([
            {
                path: "src/conflicted.ts",
                code: "UU",
                ours: "Modified",
                theirs: "Modified",
            },
        ]);

        await registeredCommands.get("intelligit.openConflictSession")?.();
        await latestWebviewPanel?.emitMessage({ type: "abort" });

        expect(showWarningMessage).toHaveBeenCalledWith(
            `Abort ${operation}?`,
            { modal: true },
            "Abort",
        );
        expect(gitOpsState.abortMerge).toHaveBeenCalledTimes(operation === "merge" ? 1 : 0);
        expect(gitOpsState.abortRebase).toHaveBeenCalledTimes(operation === "rebase" ? 1 : 0);
        expect(showInformationMessage).toHaveBeenCalledWith(operation === "rebase" ? "Rebase aborted." : "Merge aborted.");
    });

    it("replaces the conflict list when Finish stops at a later rebase commit", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        const conflict = { path: "first.go", code: "UU", ours: "Modified", theirs: "Modified" } as const;
        gitOpsState.isRebaseInProgress.mockResolvedValue(true);
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([conflict]);
        await registeredCommands.get("intelligit.openConflictSession")?.();
        const panel = latestWebviewPanel!;
        await panel.emitMessage({ type: "ready" });
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([]);
        gitOpsState.continueRebase.mockImplementationOnce(async () => {
            gitOpsState.getReplayedCommitHash.mockResolvedValue("beef123");
            gitOpsState.getConflictFilesDetailed.mockResolvedValue([{ ...conflict, path: "second.go" }]);
            throw new Error("could not apply beef123");
        });

        await panel.emitMessage({ type: "acceptAndFinish" });
        expect(panel.webview.postMessage).toHaveBeenLastCalledWith({
            type: "setSessionData",
            data: expect.objectContaining({
                replayedCommit: "beef123",
                files: [expect.objectContaining({ path: "second.go", resolved: false })],
            }),
        });
        expect(showInformationMessage).not.toHaveBeenCalledWith("Rebase continued successfully.");
        expect(showWarningMessage).toHaveBeenCalledWith("Rebase stopped at the next conflicting commit.");
        panel.dispose();
    });

    it("finishes the merge only after the conflict session accepts it", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        const file = {
            path: "src/final.ts",
            code: "UU",
            ours: "Modified",
            theirs: "Modified",
        } as const;
        gitOpsState.getConflictFilesDetailed.mockResolvedValue([file]);
        await registeredCommands.get("intelligit.openConflictSession")?.();

        gitOpsState.getConflictFilesDetailed.mockResolvedValue([]);
        gitOpsState.isMergeInProgress.mockResolvedValue(true);
        gitOpsState.getPendingCommitMessage.mockResolvedValue("Merge feature into main");
        await latestWebviewPanel?.emitMessage({ type: "acceptAndFinish" });

        expect(gitOpsState.commit).toHaveBeenCalledWith("Merge feature into main", false);
        expect(showInformationMessage).toHaveBeenCalledWith("Merge committed successfully.");
    });

    it("stops branch deletion if it acquired another commit during the confirmation", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        showWarningMessage.mockImplementationOnce(async () => {
            executorRun.mockImplementation(async args => args.join(" ") === "rev-parse --verify refs/heads/feature-unmerged"
                ? "feed1234" : defaultExecutorRunImpl(args));
            return "Delete Anyway";
        });
        await registeredCommands.get("intelligit.deleteBranch")?.({
            branch: { name: "feature-unmerged", hash: "a1b2c3d4", isRemote: false },
        });
        expect(executorRun).not.toHaveBeenCalledWith(["branch", "-D", "feature-unmerged"]);
        expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("changed. Run Delete again."));
    });

    it.each([
        ["cherryPick", "Cherry-pick", "cherry-pick"],
        ["revertCommit", "Revert", "revert"],
        ["checkoutRevision", "Checkout", "checkout"],
        ["rebaseCurrentOnto", "Rebase", "rebase"],
        ["mergeIntoCurrent", "Merge", "merge"],
    ])("refuses %s when HEAD switches branches while confirming", async (action, confirm, gitCommand) => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        let branch = "main";
        executorRun.mockImplementation(async args =>
            args.join(" ") === "rev-parse HEAD --symbolic-full-name HEAD"
                ? `feed1234\nrefs/heads/${branch}` : defaultExecutorRunImpl(args));
        showWarningMessage.mockImplementationOnce(async () => {
            branch = "other";
            return confirm;
        });
        if (action === "rebaseCurrentOnto" || action === "mergeIntoCurrent") {
            await registeredCommands.get(`intelligit.${action}`)?.({
                branch: { name: "feature-local", hash: "a1b2c3d4", isRemote: false },
            });
        } else {
            await latestCommitGraphProvider!.emitCommitAction({ action, hash: "a1b2c3d4" });
        }
        expect(executorRun).not.toHaveBeenCalledWith(expect.arrayContaining([gitCommand]));
        expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("branch or commit changed"));
    });

    it("offers restore action after deleting local branch", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        showInformationMessage.mockImplementation(async (message?: string) => {
            if (typeof message === "string" && message.startsWith("Deleted: feature-local")) {
                return "Restore";
            }
            return undefined;
        });
        await registeredCommands.get("intelligit.deleteBranch")?.({
            branch: {
                name: "feature-local",
                hash: "a1b2c3d4",
                isRemote: false,
                isCurrent: false,
                upstream: "origin/feature-local",
                remote: "origin",
            },
        });

        expect(executorRun).toHaveBeenCalledWith(["branch", "-d", "feature-local"]);
        expect(executorRun).toHaveBeenCalledWith(["branch", "feature-local", "a1b2c3d4"]);
        expect(showInformationMessage).toHaveBeenCalledWith(
            "Deleted: feature-local",
            "Restore",
            "Delete Tracked Branch",
        );
    });

    it("supports delete tracked branch action after deleting local branch", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        executorRun.mockImplementation(async args => {
            if (args[0] === "for-each-ref" && args[2] === "refs/heads/feature-local") {
                return ["refs/heads/feature-local", "team/review", "refs/heads/feature-local", ""].join("\0");
            }
            return defaultExecutorRunImpl(args);
        });

        showInformationMessage.mockImplementation(async (message?: string) => {
            if (typeof message === "string" && message.startsWith("Deleted: feature-local")) {
                return "Delete Tracked Branch";
            }
            return undefined;
        });
        await registeredCommands.get("intelligit.deleteBranch")?.({
            branch: {
                name: "feature-local",
                hash: "a1b2c3d4",
                isRemote: false,
                isCurrent: false,
                upstream: "remotes/team/review/feature-local",
                remote: "origin",
            },
        });

        expect(executorRun).toHaveBeenCalledWith(["branch", "-d", "feature-local"]);
        expect(executorRun).toHaveBeenCalledWith(["push", "--delete", "--", "team/review", "refs/heads/feature-local"]);
        expect(withProgress).toHaveBeenCalledWith(
            expect.objectContaining({
                location: 15,
                title: expect.stringContaining("Deleting tracked branch team/review/feature-local"),
            }),
            expect.any(Function),
        );
        expect(showInformationMessage).toHaveBeenCalledWith(
            "Deleted: feature-local",
            "Restore",
            "Delete Tracked Branch",
        );
    });

    it("deletes remote branch even when remote field is missing", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        await registeredCommands.get("intelligit.deleteBranch")?.({
            branch: {
                name: "origin/feature-fallback",
                isRemote: true,
            },
        });

        expect(executorRun).toHaveBeenCalledWith([
            "push",
            "--delete",
            "--",
            "origin",
            "refs/heads/feature-fallback",
        ]);
        expect(withProgress).toHaveBeenCalledWith(
            expect.objectContaining({
                location: 15,
                title: expect.stringContaining("Deleting remote branch origin/feature-fallback"),
            }),
            expect.any(Function),
        );
    });

    it("defaults reset to mixed and only hard-resets after explicit confirmation", async () => {
        const { handleCommitContextAction } = await import("../../src/commands/commitCommands");
        const reset = () => handleCommitContextAction({
            editHistoryMessage: vi.fn(), action: "resetCurrentToHere", hash: "abcd1234", executor: { run: executorRun } as never,
            gitOps: gitOpsState as never, repoRoot: "/repo-a", refreshAll: async () => {},
        });
        await reset();
        expect(executorRun).toHaveBeenCalledWith(["reset", "--mixed", "abcd1234"]);
        showQuickPick.mockImplementationOnce(async items => items[1]);
        showWarningMessage.mockResolvedValueOnce(undefined);
        await reset();
        expect(executorRun).not.toHaveBeenCalledWith(["reset", "--hard", "abcd1234"]);
        showQuickPick.mockImplementationOnce(async items => items[1]);
        showWarningMessage.mockResolvedValueOnce("Discard Changes and Reset");
        await reset();
        expect(executorRun).toHaveBeenCalledWith(["reset", "--hard", "abcd1234"]);
    });

    it("handles commit context actions forwarded from commit graph", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);

        const emitCommitAction = async (payload: { action: string; hash: string }) => {
            latestCommitGraphProvider!.emitCommitAction(payload);
            await waitForAsync();
        };
        await emitCommitAction({ action: "copyRevision", hash: "a1b2c3d4" });
        await emitCommitAction({ action: "createPatch", hash: "a1b2c3d4" });
        await emitCommitAction({ action: "cherryPick", hash: "deadbee" });
        await emitCommitAction({ action: "checkoutRevision", hash: "a1b2c3d4" });
        await emitCommitAction({ action: "resetCurrentToHere", hash: "a1b2c3d4" });
        await emitCommitAction({ action: "revertCommit", hash: "deadbee" });
        await emitCommitAction({ action: "newBranch", hash: "a1b2c3d4" });
        await emitCommitAction({ action: "newTag", hash: "a1b2c3d4" });
        await emitCommitAction({ action: "undoCommit", hash: "a1b2c3d4" });
        await emitCommitAction({ action: "editCommitMessage", hash: "feed1234" });
        await emitCommitAction({ action: "dropCommit", hash: "a1b2c3d4" });
        await emitCommitAction({
            action: "interactiveRebaseFromHere",
            hash: "a1b2c3d4",
        });
        await latestCommitGraphProvider!.emitBranchAction({
            action: "checkout",
            branchName: "main",
        });
        await waitForAsync();
        latestCommitGraphProvider!.emitCommitSelected("a1b2c3d4");
        await waitForAsync();
        latestCommitGraphProvider!.emitBranchFilterChanged("main");
        await waitForAsync();

        expect(clipboardWriteText).toHaveBeenCalledWith("a1b2c3d");
        expect(showSaveDialog).toHaveBeenCalled();
        expect(executorRun).toHaveBeenCalledWith(
            expect.arrayContaining(["format-patch", "-1", "--stdout", "a1b2c3d4"]),
        );
        expect(showErrorMessage).not.toHaveBeenCalledWith(
            "Invalid commit hash received for commit action.",
        );
    });

    it("opens project branch comparison from an Explorer resource", async () => {
        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "diff" && args.includes("src/changed.ts")) {
                return [
                    "@@ -1 +1 @@",
                    "-old",
                    "+new",
                    "@@ -10 +10 @@",
                    "-old",
                    "+new",
                ].join("\n");
            }
            if (args[0] === "diff" && args.includes("src/next.ts")) {
                return "@@ -1 +1 @@\n-old\n+new";
            }
            return defaultExecutorRunImpl(args);
        });
        const { activate } = await import("../../src/extension");
        const vscode = await import("vscode");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: mockDisposables,
        } as unknown as MockExtensionContext;
        await activate(context);

        showQuickPick.mockImplementationOnce(async (items: Array<Record<string, unknown>>) => {
            return items.find((item) => item.refName === "feature-local");
        });

        await registeredCommands.get("intelligit.compareProjectWithBranch")?.({
            scheme: "file",
            fsPath: "/repo-a",
            path: "/repo-a",
        });
        await waitForAsync();

        expect(showQuickPick).toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({ title: "Compare Working Tree with Branch" }),
        );
        expect(showQuickPick.mock.calls.at(-2)?.[0]).toEqual(
            expect.arrayContaining([expect.objectContaining({ refName: "main" })]),
        );
        expect(executeCommandFallback).toHaveBeenCalledWith("intelligit.projectBranchComparison.focus");
        expect(vscode.window.createWebviewPanel).not.toHaveBeenCalled();
        expect(gitOpsState.getBranchComparisonFiles).toHaveBeenCalledWith("feature-local", {
            kind: "working-tree",
            label: "Working Tree",
        });
        expect(comparisonView?.webview.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "update",
                branchName: "feature-local",
                targetLabel: "Working Tree",
            }),
        );

        await comparisonView?.emitMessage({ type: "openDiff", path: "src/changed.ts" });
        await waitForAsync();

        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith(
            "src/changed.ts",
            "feature-local",
        );
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "vscode.diff",
            expect.anything(),
            expect.objectContaining({ fsPath: "/repo-a/src/changed.ts" }),
            expect.stringContaining("feature-local"),
            expect.objectContaining({ viewColumn: -1, preview: true }),
        );
        expect(executeCommandFallback).not.toHaveBeenCalledWith("vscode.setEditorLayout", expect.anything());
        expect(comparisonView?.webview.postMessage).toHaveBeenCalledWith({
            type: "setActiveFile",
            path: "src/changed.ts",
        });
        await waitForAsync();
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.hasNext",
            true,
        );
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.hasPrevious",
            false,
        );
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Diff File Position")?.text).toBe("1/2 files");
        executeCommandFallback.mockClear();
        gitOpsState.getFileContentAtRef.mockClear();

        await registeredCommands.get("intelligit.nextDiffFile")?.();
        await waitForAsync();

        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith(
            "src/next.ts",
            "feature-local",
        );
        expect(executeCommandFallback).not.toHaveBeenCalledWith(
            "workbench.action.compareEditor.nextChange",
        );
        expect(comparisonView?.webview.postMessage).toHaveBeenCalledWith({
            type: "setActiveFile",
            path: "src/next.ts",
        });
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.hasNext",
            false,
        );
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.hasPrevious",
            true,
        );
        expect(executeCommandFallback).not.toHaveBeenCalledWith(
            "vscode.setEditorLayout",
            expect.anything(),
        );
        expect(createdStatusBarItems.find((item) => item.name === "IntelliGit Diff File Position")?.text).toBe("2/2 files");
        executeCommandFallback.mockClear();

        await registeredCommands.get("intelligit.previousDiffFile")?.();
        await waitForAsync();

        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith(
            "src/changed.ts",
            "feature-local",
        );
        expect(comparisonView?.webview.postMessage).toHaveBeenCalledWith({
            type: "setActiveFile",
            path: "src/changed.ts",
        });
        expect(executeCommandFallback).not.toHaveBeenCalledWith(
            "workbench.action.compareEditor.previousChange",
        );
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.hasPrevious",
            false,
        );
        expect(executeCommandFallback).not.toHaveBeenCalledWith(
            "vscode.setEditorLayout",
            expect.anything(),
        );
        executeCommandFallback.mockClear();

        editorTabGroups = [{}];
        await comparisonView?.emitMessage({ type: "openDiff", path: "src/next.ts" });
        await waitForAsync();

        expect(executeCommandFallback).not.toHaveBeenCalledWith("vscode.setEditorLayout", expect.anything());

    });

    it("compares the current branch with a different selected branch", async () => {
        const { activate } = await import("../../src/extension");
        const vscode = await import("vscode");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: mockDisposables,
        } as unknown as MockExtensionContext;
        await activate(context);

        showQuickPick.mockImplementationOnce(async (items: Array<Record<string, unknown>>) => {
            expect(items).not.toEqual(
                expect.arrayContaining([expect.objectContaining({ refName: "main" })]),
            );
            return items.find((item) => item.refName === "feature-local");
        });

        await registeredCommands.get("intelligit.compareCurrentBranchWithBranch")?.({
            scheme: "file",
            fsPath: "/repo-a",
            path: "/repo-a",
        });
        await waitForAsync();

        expect(showQuickPick).toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({ title: "Compare Current Branch with Branch" }),
        );
        expect(executeCommandFallback).toHaveBeenCalledWith("intelligit.projectBranchComparison.focus");
        expect(vscode.window.createWebviewPanel).not.toHaveBeenCalled();
        expect(gitOpsState.getBranchComparisonFiles).toHaveBeenCalledWith("feature-local", {
            kind: "current-branch",
            label: "main",
        });

        await comparisonView?.emitMessage({ type: "openAllDiffs" });
        await waitForAsync();
        expect(openBranchComparisonChangesMock).toHaveBeenCalledWith(
            expect.arrayContaining([expect.objectContaining({ path: "src/changed.ts" })]),
            "feature-local",
            { kind: "current-branch", label: "main" },
            "/repo-a",
            expect.anything(),
            "feature-local",
        );

        await comparisonView?.emitMessage({ type: "openDiff", path: "src/changed.ts" });
        await waitForAsync();

        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith(
            "src/changed.ts",
            "feature-local",
        );
        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith("src/changed.ts", "HEAD");
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "vscode.diff",
            expect.anything(),
            expect.anything(),
            expect.stringContaining("feature-local ↔ main"),
            expect.objectContaining({ viewColumn: -1, preview: true }),
        );
    });

    it.each([
        ["intelligit.compareProjectWithBranch", "working-tree"],
        ["intelligit.compareCurrentBranchWithBranch", "current-branch"],
    ])("chooses a common ancestor after the branch in %s", async (command, kind) => {
        const base = "a".repeat(40);
        const head = "b".repeat(40);
        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "rev-parse" && args.includes("--end-of-options")) {
                return args.at(-1) === "HEAD^{commit}" ? head : "c".repeat(40);
            }
            if (args[0] === "merge-base" && args[1] === "--all") return base;
            return defaultExecutorRunImpl(args);
        });
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: mockDisposables } as MockExtensionContext);
        showQuickPick.mockImplementationOnce(async (items) => items.find((item) => item.refName === "feature-local"));
        showQuickPick.mockImplementationOnce(async (items, options) => {
            expect(options).toEqual(expect.objectContaining({ title: "feature-local · 选择比较方式" }));
            expect(items[0]).toEqual(expect.objectContaining({ label: "直接比较", fromMergeBase: false }));
            return items.find((item) => item.fromMergeBase === true);
        });
        await registeredCommands.get(command)?.({ scheme: "file", fsPath: "/repo-a", path: "/repo-a" });
        await vi.waitFor(() => expect(comparisonView?.webview.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: "update", branchName: expect.stringContaining("共同祖先"),
                scopeLabel: kind === "working-tree" ? "从共同祖先比较 · 包含未提交修改" : "本分支已提交改动 · 不含工作区修改" }),
        ));
        expect(gitOpsState.getBranchComparisonFiles).toHaveBeenCalledWith(base,
            kind === "working-tree" ? { kind, label: "Working Tree" }
                : expect.objectContaining({ kind, ref: head }));
        await comparisonView?.emitMessage({ type: "openAllDiffs" });
        await waitForAsync();
        expect(openBranchComparisonChangesMock).toHaveBeenLastCalledWith(expect.any(Array), base,
            kind === "working-tree" ? { kind, label: "Working Tree" } : expect.objectContaining({ kind, ref: head }),
            "/repo-a", expect.anything(), expect.stringContaining("共同祖先"));
    });

    it.each(["intelligit.compareProjectWithBranch", "intelligit.compareCurrentBranchWithBranch"])(
        "cancels %s without opening a panel when comparison mode is dismissed", async (command) => {
            const { activate } = await import("../../src/extension");
            const vscode = await import("vscode");
            await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: mockDisposables } as MockExtensionContext);
            vi.mocked(vscode.window.createWebviewPanel).mockClear();
            showQuickPick.mockImplementationOnce(async (items) => items[0]);
            showQuickPick.mockResolvedValueOnce(undefined);
            await registeredCommands.get(command)?.();
            expect(comparisonView).toBeUndefined();
        },
    );

    it("pins branch changes across the list, individual diffs and compact diff until refresh", async () => {
        const base = "a".repeat(40);
        let head = "b".repeat(40);
        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "rev-parse" && args.includes("--end-of-options")) {
                return args.at(-1) === "HEAD^{commit}" ? head : "c".repeat(40);
            }
            if (args[0] === "merge-base" && args[1] === "--all") return base;
            return defaultExecutorRunImpl(args);
        });
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: mockDisposables } as MockExtensionContext);
        showQuickPick.mockImplementationOnce(async (items) => items.find((item) => item.refName === "feature-local"));
        showQuickPick.mockImplementationOnce(async (items) => items.find((item) => item.fromMergeBase === true));
        await registeredCommands.get("intelligit.compareCurrentBranchWithBranch")?.({
            scheme: "file", fsPath: "/repo-b", path: "/repo-b",
        });
        await waitForAsync();
        expect(gitOpsState.getBranchComparisonFiles).toHaveBeenLastCalledWith(base,
            expect.objectContaining({ kind: "current-branch", ref: "b".repeat(40) }));
        await vi.waitFor(() => expect(comparisonView?.webview.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: "update", files: expect.arrayContaining([
                expect.objectContaining({ path: "src/changed.ts" }),
            ]) }),
        ));
        head = "d".repeat(40);
        await comparisonView?.emitMessage({ type: "openDiff", path: "src/changed.ts" });
        await waitForAsync();
        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith("src/changed.ts", base);
        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith("src/changed.ts", "b".repeat(40));
        await comparisonView?.emitMessage({ type: "openAllDiffs" });
        await waitForAsync();
        expect(openBranchComparisonChangesMock).toHaveBeenLastCalledWith(expect.any(Array), base,
            expect.objectContaining({ ref: "b".repeat(40) }), "/repo-b", expect.anything(), expect.stringContaining("共同祖先"));
        await comparisonView?.emitMessage({ type: "refresh" });
        await waitForAsync();
        expect(gitOpsState.getBranchComparisonFiles).toHaveBeenLastCalledWith(base,
            expect.objectContaining({ ref: head }));
    });

    it("replays comparison loading state and ignores a refresh finishing after the panel closes", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: mockDisposables } as MockExtensionContext);
        let finish!: () => void;
        gitOpsState.getBranchComparisonFiles.mockImplementationOnce(() => new Promise(resolve => {
            finish = () => resolve([]);
        }));
        showQuickPick.mockImplementation(async items => items.find(item => item.refName === "feature-local" || item.fromMergeBase === false));
        await registeredCommands.get("intelligit.compareProjectWithBranch")?.({ scheme: "file", fsPath: "/repo-a", path: "/repo-a" });
        await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
        const panel = comparisonView!;
        await panel.emitMessage({ type: "ready" });
        expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "update", refreshing: true }));
        await panel.emitMessage({ type: "close" });
        panel.webview.postMessage.mockClear();
        finish();
        await waitForAsync();
        expect(panel.webview.postMessage).not.toHaveBeenCalled();
    });

    it("replays an initial project comparison refresh error when the webview becomes ready", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: mockDisposables,
        } as unknown as MockExtensionContext;
        await activate(context);
        gitOpsState.getBranchComparisonFiles.mockRejectedValueOnce(
            new Error("comparison refresh failed"),
        );
        showQuickPick.mockImplementationOnce(async (items: Array<Record<string, unknown>>) => {
            return items.find((item) => item.refName === "feature-local");
        });

        await registeredCommands.get("intelligit.compareProjectWithBranch")?.({
            scheme: "file",
            fsPath: "/repo-a",
            path: "/repo-a",
        });
        await waitForAsync();

        expect(showErrorMessage).toHaveBeenCalledWith("comparison refresh failed");
        comparisonView?.webview.postMessage.mockClear();
        await comparisonView?.emitMessage({ type: "ready" });

        expect(comparisonView?.webview.postMessage).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                type: "update",
                branchName: "feature-local",
                targetLabel: "Working Tree",
            }),
        );
        expect(comparisonView?.webview.postMessage).toHaveBeenNthCalledWith(2, {
            type: "error",
            message: "comparison refresh failed",
        });
    });

    it("keeps Commit review navigation when a comparison of the same working file is still open", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: mockDisposables } as MockExtensionContext);
        showQuickPick.mockImplementation(async items => items.find(item => item.refName === "feature-local" || item.fromMergeBase === false));
        await registeredCommands.get("intelligit.compareProjectWithBranch")?.({ scheme: "file", fsPath: "/repo-a", path: "/repo-a" });
        await waitForAsync();
        const panel = comparisonView!;
        await panel.emitMessage({ type: "openDiff", path: "src/changed.ts" });
        await waitForAsync();
        const uri = { scheme: "file", fsPath: "/repo-a/src/changed.ts", path: "/repo-a/src/changed.ts" };
        const original = { scheme: "intelligit-diff", query: "ref=HEAD&path=src%2Fchanged.ts&repoRoot=%2Frepo-a" };
        editorTabGroups = [{ activeTab: { input: new MockTextDiff(original, uri) } }];
        activeTextEditor = { document: { uri } };
        for (const listener of activeEditorListeners) await listener(activeTextEditor);
        await registeredCommands.get("intelligit.nextDiffFile")?.();
        expect(latestCommitPanelProvider!.navigateFile).toHaveBeenCalledWith("next", activeTextEditor);
        panel.dispose();
    });

    it("keeps comparisons in one sidebar and falls back when the active comparison closes", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: mockDisposables,
        } as unknown as MockExtensionContext;
        await activate(context);
        showQuickPick.mockImplementation(async (items: Array<Record<string, unknown>>) => {
            return items.find((item) => item.refName === "feature-local" || item.fromMergeBase === false);
        });

        await registeredCommands.get("intelligit.compareProjectWithBranch")?.({
            scheme: "file",
            fsPath: "/repo-a",
            path: "/repo-a",
        });
        await waitForAsync();
        const workingTreePanel = comparisonView!;
        await workingTreePanel.emitMessage({ type: "openDiff", path: "src/changed.ts" });
        await waitForAsync();

        await registeredCommands.get("intelligit.compareCurrentBranchWithBranch")?.({
            scheme: "file",
            fsPath: "/repo-a",
            path: "/repo-a",
        });
        await waitForAsync();
        const currentBranchPanel = comparisonView!;
        await currentBranchPanel.emitMessage({ type: "openDiff", path: "src/changed.ts" });
        await waitForAsync();

        activeTextEditor = {
            document: {
                uri: {
                    scheme: "file",
                    fsPath: "/repo-a/src/changed.ts",
                    path: "/repo-a/src/changed.ts",
                },
            },
        };
        for (const listener of activeEditorListeners) listener(activeTextEditor);
        await waitForAsync();
        gitOpsState.getFileContentAtRef.mockClear();

        await registeredCommands.get("intelligit.nextDiffFile")?.();
        await waitForAsync();

        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith(
            "src/next.ts",
            "feature-local",
        );
        expect(gitOpsState.getFileContentAtRef).not.toHaveBeenCalledWith("src/next.ts", "HEAD");

        expect(currentBranchPanel).toBe(workingTreePanel);
        expect(currentBranchPanel).toHaveProperty("badge.value", 2);
        await currentBranchPanel.emitMessage({ type: "activate", id: "2" });
        await currentBranchPanel.emitMessage({ type: "close", id: "2" });
        expect(currentBranchPanel).toHaveProperty("badge.value", 1);
        gitOpsState.getFileContentAtRef.mockClear();
        await registeredCommands.get("intelligit.previousDiffFile")?.();
        await waitForAsync();

        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith(
            "src/changed.ts",
            "feature-local",
        );
        expect(gitOpsState.getFileContentAtRef).not.toHaveBeenCalledWith(
            "src/changed.ts",
            "HEAD",
        );
    });

    it("opens renamed project comparison files against the old path on the compared branch", async () => {
        gitOpsState.getBranchComparisonFiles.mockResolvedValueOnce([
            {
                repoId: ".",
                repoRoot: "/repo-a",
                path: "src/new.ts",
                oldPath: "src/old.ts",
                status: "R",
                additions: 2,
                deletions: 1,
            },
        ]);
        const { activate } = await import("../../src/extension");
        const vscode = await import("vscode");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: mockDisposables,
        } as unknown as MockExtensionContext;
        await activate(context);

        showQuickPick.mockImplementationOnce(async (items: Array<Record<string, unknown>>) => {
            return items.find((item) => item.refName === "feature-local");
        });

        await registeredCommands.get("intelligit.compareProjectWithBranch")?.({
            scheme: "file",
            fsPath: "/repo-a",
            path: "/repo-a",
        });
        await waitForAsync();

        await comparisonView?.emitMessage({ type: "openDiff", path: "src/new.ts" });
        await waitForAsync();

        expect(gitOpsState.getFileContentAtRef).toHaveBeenCalledWith(
            "src/old.ts",
            "feature-local",
        );
        expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
            expect.objectContaining({
                scheme: "intelligit-diff",
                query: expect.stringContaining("path=src%2Fold.ts"),
            }),
        );
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "vscode.diff",
            expect.anything(),
            expect.objectContaining({ fsPath: "/repo-a/src/new.ts" }),
            expect.stringContaining("feature-local"),
            expect.objectContaining({ viewColumn: -1, preview: true }),
        );
    });

    it.each([false, true])("pushes up to the selected commit only if it still belongs to the source branch (%s)", async branchRewritten => {
        const { activate } = await import("../../src/extension");
        gitOpsState.getBranches.mockResolvedValueOnce([
            {
                name: "main",
                hash: "feed1234",
                isRemote: false,
                isCurrent: true,
                upstream: "origin/main",
                remote: "origin",
                ahead: 2,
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
        ]);
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);

        if (branchRewritten) showWarningMessage.mockImplementationOnce(async () => {
            executorRun.mockImplementation(async args => {
                if (args[0] === "merge-base" && args[1] === "--is-ancestor") throw new Error("not ancestor");
                return defaultExecutorRunImpl(args);
            });
            return "Push";
        });
        await latestCommitGraphProvider!.emitCommitAction({
            action: "pushAllUpToHere",
            hash: "a1b2c3d4",
        });
        await waitForAsync();

        expect(executorRun).toHaveBeenCalledWith([
            "merge-base",
            "--is-ancestor",
            "a1b2c3d4",
            "refs/heads/main",
        ]);
        const pushArgs = ["push", "--", "origin", "a1b2c3d4:refs/heads/main"];
        if (branchRewritten) {
            expect(executorRun).not.toHaveBeenCalledWith(pushArgs);
            expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("no longer in 'main'"));
            return;
        }
        expect(executorRun).toHaveBeenCalledWith(pushArgs);
        expect(withProgress).toHaveBeenCalledWith(
            expect.objectContaining({
                location: 15,
                title: expect.stringContaining("Pushing commits up to a1b2c3d4"),
            }),
            expect.any(Function),
        );
        expect(showInformationMessage).toHaveBeenCalledWith("Pushed commits up to a1b2c3d4.");
    });

    it("rejects stale file menu repositories before touching their same-named files", async () => {
        const { activate } = await import("../../src/extension");
        await activate({ extensionUri: { fsPath: "/ext", path: "/ext" }, subscriptions: [] } as unknown as MockExtensionContext);
        const target = { repoRoot: "/closed-repository", filePath: "src/a.ts" };
        await registeredCommands.get("intelligit.fileRollback")?.(target);
        await registeredCommands.get("intelligit.fileShelve")?.(target);
        await expect(registeredCommands.get("intelligit.fileDelete")?.(target)).rejects.toThrow("no longer available");
        expect(gitOpsState.rollbackFiles).not.toHaveBeenCalled();
        expect(gitOpsState.shelveSave).not.toHaveBeenCalled();
        expect(deleteFileWithFallback).not.toHaveBeenCalled();
    });

    it("routes all commit changes to the requested repository and rejects a closed repository", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        const repository = repositoryEntries[0];
        await latestCommitGraphProvider!.emitOpenCommitChanges({
            commitHash: "a1b2c3d4",
            repoRoot: repository.root,
        });
        expect(openCommitChangesMock).toHaveBeenCalledWith(
            "a1b2c3d4", repository.root, repository.executor,
        );
        openCommitChangesMock.mockClear();
        await latestCommitGraphProvider!.emitOpenCommitChanges({
            commitHash: "a1b2c3d4",
            repoRoot: "/closed-repository",
        });
        expect(openCommitChangesMock).not.toHaveBeenCalled();
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Failed to open commit changes: Repository is no longer open.",
        );
    });

    it("opens commit diff when commit graph requests file diff", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);

        executeCommandFallback.mockClear();
        latestCommitGraphProvider!.emitOpenCommitFileDiff({
            commitHash: "a1b2c3d4",
            filePath: "src/feature.ts",
        });
        await waitForAsync();
        await waitForAsync();

        const diffCall = executeCommandFallback.mock.calls.find(
            (call) => call[0] === "vscode.diff",
        );
        expect(diffCall).toBeDefined();
        expect(diffCall?.[1]).toMatchObject({ scheme: "intelligit-diff" });
        expect(diffCall?.[2]).toMatchObject({ scheme: "intelligit-diff" });
        expect(diffCall?.[3]).toBe("src/feature.ts (parent1 ↔ a1b2c3d4)");
    });

    it("keeps commit diff navigation available when switching back to an older diff tab", async () => {
        gitOpsState.getCommitDetail.mockImplementation(async (hash: string) => ({
            repoId: ".",
            repoRoot: "/repo-a",
            hash,
            shortHash: hash.slice(0, 7),
            message: "msg",
            body: "",
            author: "Mahesh",
            email: "m@example.com",
            date: "2026-02-19T00:00:00Z",
            parentHashes: ["parent1"],
            refs: [],
            files:
                hash === "a1b2c3d4"
                    ? [
                          { path: "src/a.ts", status: "M", additions: 1, deletions: 1 },
                          { path: "src/b.ts", status: "M", additions: 1, deletions: 1 },
                      ]
                    : [
                          { path: "src/c.ts", status: "M", additions: 1, deletions: 1 },
                          { path: "src/d.ts", status: "M", additions: 1, deletions: 1 },
                      ],
        }));
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);

        latestCommitGraphProvider!.emitOpenCommitFileDiff({
            commitHash: "a1b2c3d4",
            filePath: "src/a.ts",
            repoRoot: "/repo-a",
        });
        await waitForAsync();
        const firstDiffEditor = activeTextEditor;
        expect(firstDiffEditor?.document.uri.query).toContain("originalPath=src%2Fa.ts");

        latestCommitGraphProvider!.emitCommitSelected("feed1234");
        await waitForAsync();

        activeTextEditor = firstDiffEditor;
        executeCommandFallback.mockClear();
        for (const listener of activeEditorListeners) await listener(activeTextEditor);
        await waitForAsync();

        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.active",
            true,
        );
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.hasNext",
            true,
        );

        latestCommitGraphProvider!.emitOpenCommitFileDiff({
            commitHash: "feed1234",
            filePath: "src/c.ts",
            repoRoot: "/repo-a",
        });
        await waitForAsync();
        expect(activeTextEditor?.document.uri.query).toContain("originalPath=src%2Fc.ts");

        activeTextEditor = firstDiffEditor;
        executeCommandFallback.mockClear();
        for (const listener of activeEditorListeners) await listener(activeTextEditor);
        await waitForAsync();

        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.active",
            true,
        );
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.hasNext",
            true,
        );
    });

    it("marks next unavailable for the final commit diff file opened at the top", async () => {
        gitOpsState.getCommitDetail.mockResolvedValue({
            repoId: ".",
            repoRoot: "/repo-a",
            hash: "a1b2c3d4",
            shortHash: "a1b2c3d",
            message: "msg",
            body: "",
            author: "Mahesh",
            email: "m@example.com",
            date: "2026-02-19T00:00:00Z",
            parentHashes: ["parent1"],
            refs: [],
            files: [
                { path: "src/a.ts", status: "M", additions: 1, deletions: 1 },
                { path: "src/b.ts", status: "M", additions: 1, deletions: 1 },
            ],
        });
        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "diff" && args.includes("src/b.ts")) {
                return "@@ -10 +10 @@\n-old\n+new";
            }
            return defaultExecutorRunImpl(args);
        });
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);
        executeCommandFallback.mockClear();

        latestCommitGraphProvider!.emitOpenCommitFileDiff({
            commitHash: "a1b2c3d4",
            filePath: "src/b.ts",
            repoRoot: "/repo-a",
        });
        await waitForAsync();
        await new Promise((resolve) => setTimeout(resolve, 90));
        await waitForAsync();

        expect(activeTextEditor?.selection.active.line).toBe(0);
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.hasPrevious",
            true,
        );
        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.diffNavigation.hasNext",
            false,
        );
    });

    it("opens the source checkout recorded by the commit diff even when another repo is current", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);

        activeTextEditor = {
            document: {
                uri: {
                    scheme: "intelligit-diff",
                    path: "/__intelligit_text_diff__/1/feature.ts",
                    fsPath: "/__intelligit_text_diff__/1/feature.ts",
                    query: "ref=a1b2c3d4&id=1&path=src%2Ffeature.ts&intelligitCommitDiff=1&originalPath=src%2Ffeature.ts&sourceFsPath=%2Frepo-b%2Fsrc%2Ffeature.ts",
                },
            },
        };

        await registeredCommands.get("intelligit.openCommitDiffSource")?.();

        const source = expect.objectContaining({ fsPath: "/repo-b/src/feature.ts", scheme: "file" });
        expect(fsStat).toHaveBeenCalledWith(source);
        expect(showTextDocument).toHaveBeenCalledWith(source);
    });

    it("updates commit diff toolbar context when the source file is missing", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);

        fsStat.mockRejectedValueOnce(new Error("missing"));
        activeTextEditor = {
            document: {
                uri: {
                    scheme: "intelligit-diff",
                    path: "/__intelligit_text_diff__/2/deleted.ts",
                    fsPath: "/__intelligit_text_diff__/2/deleted.ts",
                    query: "ref=a1b2c3d4&id=2&path=src%2Fdeleted.ts&intelligitCommitDiff=1&originalPath=src%2Fdeleted.ts&sourceFsPath=%2Frepo-a%2Fsrc%2Fdeleted.ts",
                },
            },
        };

        executeCommandFallback.mockClear();
        for (const listener of activeEditorListeners) await listener(activeTextEditor);
        await waitForAsync();

        expect(executeCommandFallback).toHaveBeenCalledWith(
            "setContext",
            "intelligit.commitDiffSourceExists",
            false,
        );
    });

    it("opens source directly for function declarations in IntelliGit commit git diff editors", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        await activate(context);

        openTextDocument.mockClear();
        executeCommandFallback.mockClear();

        const sourceUri = {
            scheme: "file",
            path: "/repo-a/src/feature.ts",
            fsPath: "/repo-a/src/feature.ts",
        };
        openTextDocument.mockResolvedValueOnce({
            uri: sourceUri,
            lineCount: 1,
            lineAt: () => ({
                text: "func productMetricNoAdsTransactionIDs(list []productMetricNoAdsRecord) {",
            }),
        });

        await registeredDefinitionProvider?.provideDefinition(
            {
                uri: {
                    scheme: "intelligit-diff",
                    path: "/__intelligit_text_diff__/1/feature.ts",
                    fsPath: "/__intelligit_text_diff__/1/feature.ts",
                    query: "ref=93af1295&id=1&path=src%2Ffeature.ts&intelligitCommitDiff=1&originalPath=src%2Ffeature.ts&sourceFsPath=%2Frepo-a%2Fsrc%2Ffeature.ts",
                },
                getWordRangeAtPosition: () => ({
                    start: { line: 0, character: 5 },
                    end: { line: 0, character: 38 },
                }),
                getText: () => "productMetricNoAdsTransactionIDs",
            },
            new MockPosition(0, 5),
        );

        expect(openTextDocument).toHaveBeenCalledWith(sourceUri);
    });

    it("routes definitions from both sides of a multi-file commit diff to current source", async () => {
        const { activate } = await import("../../src/extension");
        const { openCommitChanges } = await vi.importActual<typeof import("../../src/services/multiDiffService")>(
            "../../src/services/multiDiffService",
        );
        await activate({
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext);
        const commit = "a".repeat(40);
        const parent = "b".repeat(40);
        const executor = {
            run: vi.fn(async (args: string[]) => {
                if (args[0] === "rev-parse") return commit;
                if (args[0] === "rev-list") return `${commit} ${parent}`;
                if (args[0] === "diff") return "M\0src/feature.go\0";
                throw new Error(`Unexpected Git command: ${args.join(" ")}`);
            }),
        };
        executeCommandFallback.mockClear();
        await openCommitChanges(commit, "/repo-a", executor as never);
        const changesCall = executeCommandFallback.mock.calls.find(([command]) => command === "vscode.changes");
        expect(changesCall).toBeDefined();
        const [, original, modified] = changesCall![2][0];
        const sourceUri = {
            scheme: "file", path: "/repo-a/src/feature.go", fsPath: "/repo-a/src/feature.go",
        };
        const definitions = [{ uri: sourceUri, range: new MockRange(new MockPosition(10, 0), new MockPosition(10, 5)) }];

        for (const uri of [original, modified]) {
            openTextDocument.mockResolvedValueOnce({
                uri: sourceUri,
                lineCount: 1,
                lineAt: () => ({ text: "helper()" }),
            });
            executeCommandFallback.mockResolvedValueOnce(definitions);
            const result = await registeredDefinitionProvider?.provideDefinition({
                uri,
                getWordRangeAtPosition: () => new MockRange(new MockPosition(20, 0), new MockPosition(20, 6)),
                getText: () => "helper",
            }, new MockPosition(20, 0));
            expect(openTextDocument).toHaveBeenLastCalledWith(sourceUri);
            expect(executeCommandFallback).toHaveBeenLastCalledWith(
                "vscode.executeDefinitionProvider", sourceUri, new MockPosition(0, 0),
            );
            expect(result).toEqual(definitions);
        }
    });

    it("prompts merge parent selection before opening commit file diff", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        showQuickPick.mockResolvedValueOnce({ parentNumber: 2 });
        await activate(context);

        executeCommandFallback.mockClear();
        latestCommitGraphProvider!.emitOpenCommitFileDiff({
            commitHash: "deadbee",
            filePath: "src/feature.ts",
        });
        await waitForAsync();
        await waitForAsync();

        expect(showQuickPick).toHaveBeenCalled();
        const diffCall = executeCommandFallback.mock.calls.find(
            (call) => call[0] === "vscode.diff",
        );
        expect(diffCall).toBeDefined();
        expect(diffCall?.[1]).toMatchObject({ scheme: "intelligit-diff" });
        expect(diffCall?.[2]).toMatchObject({ scheme: "intelligit-diff" });
        expect(diffCall?.[3]).toBe("src/feature.ts (parent2 ↔ deadbee)");
    });

    it("covers activation guards and debounced refresh sources", async () => {
        const { activate, deactivate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        workspaceFolders = undefined;
        await activate(context);
        expect(registeredCommands.has("intelligit.ssh.connect")).toBe(true);
        expect([...registeredCommands.keys()].filter(id => !id.startsWith("intelligit.ssh.")))
            .toEqual(["intelligit.previewJson", "intelligit.openRecentProject", "intelligit.showTodo"]);
        await registeredCommands.get("intelligit.openRecentProject")!();
        expect(executeCommandFallback).toHaveBeenCalledWith("workbench.action.openRecent");
        expect(registerWebviewViewProvider).toHaveBeenCalledTimes(4);
        expect(registerWebviewViewProvider).toHaveBeenNthCalledWith(
            1,
            "intelligit.commitGraph",
            expect.anything(),
        );
        expect(registerWebviewViewProvider).toHaveBeenNthCalledWith(
            2,
            "intelligit.commitPanel",
            expect.anything(),
        );
        registerWebviewViewProvider.mockClear();

        workspaceFolders = [{ uri: { fsPath: "/repo", path: "/repo" } }];
        gitOpsState.isRepository.mockResolvedValueOnce(false);
        await activate(context);
        expect(registeredCommands.size).toBeGreaterThan(0);

        vi.useFakeTimers();
        try {
            await activate(context);

            gitOpsState.getCommitDetail.mockRejectedValueOnce(new Error("detail failed"));
            latestCommitGraphProvider!.emitCommitSelected("a1b2c3d4");
            await waitForAsync();
            expect(showErrorMessage).toHaveBeenCalledWith(
                expect.stringContaining("Failed to load commit: detail failed"),
            );

            executorRun.mockImplementation(async (args: string[]) => {
                if (args[0] === "reset" && args[1] === "--mixed") throw new Error("reset failed");
                return defaultExecutorRunImpl(args);
            });
            const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
            try {
                latestCommitGraphProvider!.emitCommitAction({
                    action: "resetCurrentToHere",
                    hash: "a1b2c3d4",
                });
                await waitForAsync();
            } finally {
                consoleErrorSpy.mockRestore();
            }
            expect(showErrorMessage).toHaveBeenCalledWith(
                expect.stringContaining("Reset failed: reset failed"),
            );

            await latestCommitGraphProvider!.emitBranchAction({
                action: "checkout",
                branchName: "missing-branch",
            });

            textDocListeners.forEach((listener) => listener());
            saveDocListeners.forEach((listener) => listener());
            createFileListeners.forEach((listener) => listener());
            deleteFileListeners.forEach((listener) => listener());
            renameFileListeners.forEach((listener) => listener());
            fsWatchCallbacks[0]?.("change", "HEAD");
            fsWatchCallbacks[0]?.("change", "FETCH_HEAD");
            fsWatchCallbacks[1]?.();

            vi.advanceTimersByTime(1200);
            await waitForAsync();

            expect(latestCommitPanelProvider!.refresh).toHaveBeenCalled();
            expect(latestCommitGraphProvider!.refresh).toHaveBeenCalled();
            deactivate();
        } finally {
            vi.useRealTimers();
        }
    });

    it("refreshes branch metadata when a linked worktree ref changes", async () => {
        const { activate, deactivate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;

        fsStatSync.mockImplementation((target: unknown) => ({
            isFile: () => String(target) === "/repo-a/.git",
        }));
        fsReadFileSync.mockImplementation((target: unknown) => {
            if (String(target) === "/repo-a/.git") {
                return "gitdir: /common/.git/worktrees/repo-a\n";
            }
            if (String(target) === "/common/.git/worktrees/repo-a/commondir") {
                return "../..\n";
            }
            throw new Error("ENOENT");
        });

        vi.useFakeTimers();
        try {
            await activate(context);

            const stashLog = fileSystemWatchers.find(item =>
                item.pattern.baseUri?.fsPath === "/common/.git" && item.pattern.pattern === "logs/refs/stash");
            expect(stashLog).toBeDefined();
            for (const event of [stashLog!.create, stashLog!.change, stashLog!.delete]) {
                latestCommitPanelProvider!.refresh.mockClear();
                await event.fireAsync({ fsPath: "/common/.git/logs/refs/stash" });
                vi.advanceTimersByTime(350);
                await waitForAsync();
                expect(latestCommitPanelProvider!.refresh).toHaveBeenCalled();
            }
            for (const dir of ["/common/.git", "/common/.git/worktrees/repo-a"]) {
                const tables = fileSystemWatchers.find(item =>
                    item.pattern.baseUri?.fsPath === dir && item.pattern.pattern === "reftable/tables.list");
                expect(tables).toBeDefined();
                latestCommitPanelProvider!.refresh.mockClear();
                latestCommitGraphProvider!.refresh.mockClear();
                await tables!.change.fireAsync({ fsPath: `${dir}/reftable/tables.list` });
                vi.advanceTimersByTime(600);
                await waitForAsync();
                expect(latestCommitPanelProvider!.refresh).toHaveBeenCalled();
                expect(latestCommitGraphProvider!.refresh).toHaveBeenCalled();
            }
            const refsWatcherIndex = fsWatchPaths.indexOf("/common/.git/refs");
            expect(refsWatcherIndex).toBeGreaterThanOrEqual(0);

            const updatedBranches = [
                {
                    name: "main",
                    hash: "feed5678",
                    isRemote: false,
                    isCurrent: true,
                    upstream: "origin/main",
                    ahead: 1,
                    behind: 0,
                },
            ];
            gitOpsState.getBranches.mockResolvedValue(updatedBranches);
            fsWatchCallbacks[refsWatcherIndex]?.("change", "heads/main");

            vi.advanceTimersByTime(600);
            await waitForAsync();

            expect(latestCommitGraphProvider!.setBranches).toHaveBeenLastCalledWith(
                updatedBranches,
            );
            deactivate();
        } finally {
            vi.useRealTimers();
        }
    });

    it("refreshes external worktree creation, changes and removal from the common git directory", async () => {
        fsStatSync.mockImplementation((target: unknown) => ({
            isFile: () => String(target) === "/repo-a/.git",
        }));
        fsReadFileSync.mockImplementation((target: unknown) => {
            if (String(target) === "/repo-a/.git") return "gitdir: /common/.git/worktrees/repo-a\n";
            if (String(target) === "/common/.git/worktrees/repo-a/commondir") return "../..\n";
            throw new Error("ENOENT");
        });
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        vi.useFakeTimers();
        try {
            await activate(context);
            const watcher = fileSystemWatchers.find((item) =>
                item.pattern.baseUri?.fsPath === "/common/.git" &&
                item.pattern.pattern === "worktrees{,/**}",
            );
            expect(watcher).toBeDefined();
            for (const event of [watcher!.create, watcher!.change, watcher!.delete]) {
                for (const filename of ["index", "index.lock", "HEAD.lock"]) {
                    latestCommitGraphProvider!.refresh.mockClear();
                    latestCommitPanelProvider!.refresh.mockClear();
                    await event.fireAsync({ fsPath: `/common/.git/worktrees/external/${filename}` });
                    vi.advanceTimersByTime(600);
                    await waitForAsync();
                    expect(latestCommitGraphProvider!.refresh).not.toHaveBeenCalled();
                    expect(latestCommitPanelProvider!.refresh).not.toHaveBeenCalled();
                }
                for (const suffix of ["", "/HEAD", "/gitdir", "/locked"]) {
                    latestCommitGraphProvider!.refresh.mockClear();
                    await event.fireAsync({ fsPath: `/common/.git/worktrees/external${suffix}` });
                    vi.advanceTimersByTime(600);
                    await waitForAsync();
                    expect(latestCommitGraphProvider!.refresh).toHaveBeenCalled();
                }
            }
            latestCommitGraphProvider!.refresh.mockClear();
            latestCommitPanelProvider!.refresh.mockClear();
            const gitDirWatcherIndex = fsWatchPaths.indexOf("/common/.git/worktrees/repo-a");
            expect(gitDirWatcherIndex).toBeGreaterThanOrEqual(0);
            fsWatchCallbacks[gitDirWatcherIndex]!("change", "index");
            vi.advanceTimersByTime(600);
            await waitForAsync();
            expect(latestCommitPanelProvider!.refresh).toHaveBeenCalled();
            expect(latestCommitGraphProvider!.refresh).not.toHaveBeenCalled();
            for (const subscription of context.subscriptions) subscription.dispose();
            expect(watcher!.dispose).toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it("covers commit-context guarded/error branches", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        const emitCommitAction = async (payload: { action: string; hash: string }) => {
            latestCommitGraphProvider!.emitCommitAction(payload);
            await waitForAsync();
        };

        await emitCommitAction({ action: "copyRevision", hash: "not-a-hash" });

        gitOpsState.getBranches.mockResolvedValueOnce([
            {
                name: "origin/main",
                hash: "feed1234",
                isRemote: true,
                isCurrent: false,
                remote: "origin",
                ahead: 0,
                behind: 0,
            },
        ]);
        await registeredCommands.get("intelligit.refresh")?.();

        showWarningMessage.mockResolvedValueOnce("Cherry-pick");
        showQuickPick.mockResolvedValueOnce(undefined);
        await emitCommitAction({ action: "cherryPick", hash: "deadbee" });

        showInputBox.mockResolvedValueOnce("-bad-branch-name");
        await emitCommitAction({ action: "newBranch", hash: "a1b2c3d4" });
        showInputBox.mockResolvedValueOnce("bad..tag");
        await emitCommitAction({ action: "newTag", hash: "a1b2c3d4" });

        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce([]);
        await emitCommitAction({ action: "pushAllUpToHere", hash: "a1b2c3d4" });

        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce([]);
        await emitCommitAction({ action: "undoCommit", hash: "a1b2c3d4" });
        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce(["deadbee"]);
        await emitCommitAction({ action: "undoCommit", hash: "deadbee" });

        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce([]);
        await emitCommitAction({ action: "editCommitMessage", hash: "a1b2c3d4" });
        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce(["deadbee"]);
        await emitCommitAction({ action: "editCommitMessage", hash: "deadbee" });
        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce(["a1b2c3d4"]);
        await emitCommitAction({ action: "editCommitMessage", hash: "a1b2c3d4" });

        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce([]);
        await emitCommitAction({ action: "dropCommit", hash: "a1b2c3d4" });
        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce(["deadbee"]);
        await emitCommitAction({ action: "dropCommit", hash: "deadbee" });

        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce([]);
        await emitCommitAction({ action: "interactiveRebaseFromHere", hash: "a1b2c3d4" });
        gitOpsState.getUnpushedCommitHashes.mockResolvedValueOnce(["deadbee"]);
        await emitCommitAction({ action: "interactiveRebaseFromHere", hash: "deadbee" });

        expect(showErrorMessage).toHaveBeenCalledWith(
            "Invalid commit hash received for commit action.",
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Invalid branch name '-bad-branch-name'"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Invalid tag name 'bad..tag'"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Push All up to Here is available only for unpushed commits.",
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Undo Commit is available only for unpushed commits.",
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Undo Commit is not available for merge commits.",
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Edit Commit Message is available only for unpushed commits.",
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Edit Commit Message is not available for merge commits.",
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Drop Commit is available only for unpushed commits.",
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Drop Commit is not available for merge commits.",
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Interactive Rebase from Here is available only for unpushed commits.",
        );
        expect(createTerminal).not.toHaveBeenCalled();
    });

    it("covers branch/file command failure and fallback branches", async () => {
        const { activate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);

        executorRun.mockImplementation(async (args: string[]) => {
            if (args[0] === "switch" && args.at(-1) === "broken-branch")
                throw new Error("checkout boom");
            if (args[0] === "rebase" && args[1] === "fail-rebase") throw new Error("rebase boom");
            if (args[0] === "merge" && args[1] === "fail-merge") throw new Error("merge boom");
            if (args[0] === "fetch") throw new Error("fetch boom");
            if (args[0] === "branch" && args[1] === "-m" && args[2] === "fail-rename") {
                throw new Error("rename boom");
            }
            if (args[0] === "branch" && args[1] === "-d" && args[2] === "feature-force-fail") {
                throw new Error("branch is not fully merged");
            }
            if (args[0] === "branch" && args[1] === "-D" && args[2] === "feature-force-fail") {
                throw new Error("force delete failed");
            }
            if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") {
                throw new Error("rev-parse failed");
            }
            return defaultExecutorRunImpl(args);
        });

        await registeredCommands.get("intelligit.checkout")?.({
            branch: { name: "origin/feature-local", isRemote: true },
        });
        await registeredCommands.get("intelligit.checkout")?.({
            branch: { name: "origin/topic/new", isRemote: true },
        });
        await registeredCommands.get("intelligit.checkout")?.({
            branch: { name: "broken-branch", isRemote: false },
        });

        gitOpsState.getBranches.mockResolvedValueOnce([
            { name: "topic", hash: "a1", isRemote: false, isCurrent: false, ahead: 0, behind: 0 },
        ]);
        await registeredCommands.get("intelligit.refresh")?.();
        executorRun.mockImplementationOnce(async args =>
            args.join(" ") === "branch --show-current" ? "" : defaultExecutorRunImpl(args));
        await registeredCommands.get("intelligit.checkoutAndRebase")?.({
            branch: { name: "topic", isRemote: false },
        });

        gitOpsState.getBranches.mockResolvedValueOnce([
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
            {
                name: "origin/force-fail",
                hash: "abc123",
                isRemote: true,
                isCurrent: false,
                remote: "origin",
                ahead: 0,
                behind: 0,
            },
        ]);
        await registeredCommands.get("intelligit.refresh")?.();
        await registeredCommands.get("intelligit.checkoutAndRebase")?.({
            branch: { name: "main", isRemote: false },
        });

        await registeredCommands.get("intelligit.rebaseCurrentOnto")?.({
            branch: { name: "fail-rebase", isRemote: false },
        });
        await registeredCommands.get("intelligit.mergeIntoCurrent")?.({
            branch: { name: "fail-merge", isRemote: false },
        });
        await registeredCommands.get("intelligit.updateBranch")?.({
            branch: { name: "main", isRemote: false, isCurrent: false, remote: "origin" },
        });

        gitOpsState.push.mockResolvedValueOnce("").mockRejectedValueOnce(new Error("No remote configured for branch topic."))
            .mockRejectedValueOnce(new Error("push boom"));
        await registeredCommands.get("intelligit.pushBranch")?.({
            branch: { name: "main", isRemote: false, isCurrent: true },
        });
        await registeredCommands.get("intelligit.pushBranch")?.({
            branch: { name: "topic", isRemote: false, isCurrent: false },
        });
        await registeredCommands.get("intelligit.pushBranch")?.({
            branch: { name: "force-fail", isRemote: false, isCurrent: true, remote: "origin" },
        });

        showInputBox.mockResolvedValueOnce("renamed-branch");
        await registeredCommands.get("intelligit.renameBranch")?.({
            branch: { name: "fail-rename", isRemote: false },
        });

        await registeredCommands.get("intelligit.deleteBranch")?.({
            branch: { name: "main", isRemote: false },
        });
        await registeredCommands.get("intelligit.deleteBranch")?.({
            branch: { name: "feature-force-fail", isRemote: false },
        });

        gitOpsState.rollbackFiles.mockRejectedValueOnce(new Error("rollback failed"));
        await registeredCommands.get("intelligit.fileRollback")?.({ filePath: "src/a.ts" });
        gitOpsState.shelveSave.mockRejectedValueOnce(new Error("shelve failed"));
        await registeredCommands.get("intelligit.fileShelve")?.({ filePath: "src/a.ts" });
        gitOpsState.getFileHistory.mockRejectedValueOnce(new Error("history failed"));
        await registeredCommands.get("intelligit.fileShowHistory")?.({ filePath: "src/a.ts" });
        deleteFileWithFallback.mockResolvedValueOnce(false);
        await registeredCommands.get("intelligit.fileDelete")?.({ filePath: "src/a.ts" });

        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Checkout failed: checkout boom"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith("No current branch found.");
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Merge failed: merge boom"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Update failed: fetch boom"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            "Push failed: No remote configured for branch topic.",
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Push failed: push boom"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Rename failed: rename boom"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Delete failed: force delete failed"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Rollback failed: rollback failed"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Shelve failed: shelve failed"),
        );
        expect(showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining("Show history failed: history failed"),
        );
    });

    it("handles fs.watch setup failures and exposes deactivate", async () => {
        const fs = await import("fs");
        const watchMock = vi.mocked(fs.watch as unknown as (...args: unknown[]) => unknown);
        watchMock
            .mockImplementationOnce(() => {
                throw new Error("watch .git failed");
            })
            .mockImplementationOnce(() => {
                throw new Error("watch refs failed");
            });

        const { activate, deactivate } = await import("../../src/extension");
        const context = {
            extensionUri: { fsPath: "/ext", path: "/ext" },
            subscriptions: [],
        } as unknown as MockExtensionContext;
        await activate(context);
        deactivate();
        expect(watchMock).toHaveBeenCalled();
    });
});

describe("Go implementation hints", () => {
    let hints: import("../../src/services/GoImplementationHints").GoImplementationHints;
    const uri = { scheme: "file", path: "/service.go", toString: () => "file:///service.go" };
    const range = new MockRange(new MockPosition(29, 4), new MockPosition(29, 25));
    const method = { kind: 5, selectionRange: range, range, children: [] };
    const symbols = [{ kind: 10, children: [method] }];
    const location = {
        uri: { scheme: "file", toString: () => "file:///impl.go" },
        range: new MockRange(new MockPosition(8, 16), new MockPosition(8, 37)),
    };
    const token = { isCancellationRequested: false, onCancellationRequested: vi.fn() };
    const provide = (requestedRange = { contains: () => true } as unknown as vscode.Range) => hints.provideInlayHints(
        implementationEditors[0].document as unknown as vscode.TextDocument, requestedRange, token,
    );
    const labelOf = (hint: vscode.InlayHint) => (hint.label as vscode.InlayHintLabelPart[])[0];
    const emitDiagnostics = (changedUri = uri) => {
        for (const listener of implementationDiagnostics) listener({ uris: [changedUri as vscode.Uri] });
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        registeredCommands.clear();
        implementationDiagnostics.clear();
        implementationEditors.splice(0, implementationEditors.length, {
            document: {
                uri, languageId: "go", version: 1, isClosed: false,
                lineAt: (line: number) => ({ range: new MockRange(new MockPosition(line, 0), new MockPosition(line, 80)) }),
            },
            setDecorations: vi.fn(),
        });
        token.isCancellationRequested = false;
        const { GoImplementationHints } = await import("../../src/services/GoImplementationHints");
        hints = new GoImplementationHints();
    });

    afterEach(() => {
        hints.dispose();
        implementationEditors.length = 0;
        executeCommandFallback.mockReset();
        vi.useRealTimers();
    });

    it("registers only for Go files and links the method to its implementation preview", async () => {
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([location] as never);
        const lenses = await provide();
        expect(registerInlayHintsProvider).toHaveBeenCalledWith({ language: "go", scheme: "file" }, hints);
        expect(lenses).toHaveLength(1);
        expect(labelOf(lenses[0]).value).toBe("1 个实现");
        expect(lenses[0].position).toEqual(new MockPosition(29, 80));
        expect(lenses[0].paddingLeft).toBe(true);
        expect(registerCodeLensProvider).not.toHaveBeenCalled();
        expect(createTextEditorDecorationType).not.toHaveBeenCalled();
        expect(labelOf(lenses[0]).command).toMatchObject({
            title: "转到实现",
            command: "editor.action.peekLocations",
            arguments: [uri, range.start, [location], "peek"],
        });
        expect(executeCommandFallback).toHaveBeenNthCalledWith(
            2, "vscode.executeImplementationProvider", uri, range.start,
        );
        const command = labelOf(lenses[0]).command!;
        const vscodeApi = await import("vscode");
        await vscodeApi.commands.executeCommand(command.command, ...command.arguments!);
        expect(executeCommandFallback).toHaveBeenLastCalledWith(
            "editor.action.peekLocations", uri, range.start, [location], "peek",
        );
    });

    it("normalizes location links, removes duplicates, and includes all distinct implementations", async () => {
        const otherRange = new MockRange(new MockPosition(42, 8), new MockPosition(42, 29));
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([
            location, location,
            { targetUri: location.uri, targetSelectionRange: otherRange, targetRange: otherRange },
        ] as never);
        const [lens] = await provide();
        expect(labelOf(lens).value).toBe("2 个实现");
        expect(labelOf(lens).command?.arguments?.[2]).toEqual([location, { uri: location.uri, range: otherRange }]);
    });

    it("only returns inline hints inside the requested range when scrolling", async () => {
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([location] as never);
        expect(await provide({ contains: (position: vscode.Position) => position.line < 29 } as vscode.Range)).toEqual([]);
        const visible = await provide({ contains: (position: vscode.Position) => position.line === 29 } as vscode.Range);
        expect(visible).toHaveLength(1);
        expect(visible[0].position).toEqual(new MockPosition(29, 80));
        expect(executeCommandFallback).toHaveBeenCalledTimes(2);
    });

    it("places a multiline method's hint after its final line while navigating from the method name", async () => {
        executeCommandFallback.mockResolvedValueOnce([
            { kind: 10, children: [{ ...method, range: new MockRange(range.start, new MockPosition(31, 20)) }] },
        ] as never).mockResolvedValueOnce([location] as never);
        const [hint] = await provide();
        expect(hint.position).toEqual(new MockPosition(31, 80));
        expect(labelOf(hint).command?.arguments?.[1]).toEqual(range.start);
        expect(hint.textEdits).toBeUndefined();
    });

    it("shows no inline hint when there are no implementations", async () => {
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([] as never);
        expect(await provide()).toEqual([]);
        expect(implementationEditors[0].setDecorations).not.toHaveBeenCalled();
    });

    it("does not query concrete methods or ordinary functions", async () => {
        executeCommandFallback.mockResolvedValueOnce([method, { kind: 11, children: [] }] as never);
        expect(await provide()).toEqual([]);
        expect(executeCommandFallback).toHaveBeenCalledTimes(1);
    });

    it.each(["edit", "cancel", "dispose"])("discards an in-flight response after %s", async (reason) => {
        let release!: (value: unknown) => void;
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockImplementationOnce(
            () => new Promise((resolve) => { release = resolve; }) as Promise<undefined>,
        );
        const pending = provide();
        await vi.waitFor(() => expect(release).toBeTypeOf("function"));
        if (reason === "edit") implementationEditors[0].document.version++;
        if (reason === "cancel") token.isCancellationRequested = true;
        if (reason === "dispose") hints.dispose();
        release([location]);
        expect(await pending).toEqual([]);
        if (reason !== "cancel") expect(implementationEditors[0].setDecorations).not.toHaveBeenCalled();
    });

    it("keeps inline hints stable through repeated unchanged diagnostics", async () => {
        vi.useFakeTimers();
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([location] as never);
        const original = await provide();
        const refresh = vi.fn();
        hints.onDidChangeInlayHints(refresh);
        for (let i = 0; i < 3; i++) {
            executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([location] as never);
            emitDiagnostics();
            expect(await provide()).toEqual(original);
            await vi.advanceTimersByTimeAsync(300);
        }
        expect(refresh).not.toHaveBeenCalled();
        expect(implementationEditors[0].setDecorations).not.toHaveBeenCalled();
        expect(await provide()).toEqual(original);
    });

    it("retains the display during refresh, then removes it when the last implementation disappears", async () => {
        vi.useFakeTimers();
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([location] as never);
        const original = await provide();
        const refresh = vi.fn();
        hints.onDidChangeInlayHints(refresh);
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([] as never);
        emitDiagnostics();
        expect(await provide()).toEqual(original);
        expect(implementationEditors[0].setDecorations).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(300);
        expect(await provide()).toEqual([]);
        expect(implementationEditors[0].setDecorations).not.toHaveBeenCalled();
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("ignores diagnostics and edits unrelated to Go", async () => {
        vi.useFakeTimers();
        const vscodeApi = await import("vscode");
        const changeListener = vi.mocked(vscodeApi.workspace.onDidChangeTextDocument).mock.calls.at(-1)![0];
        emitDiagnostics({ ...uri, path: "/notes.ts" });
        changeListener({
            document: { languageId: "typescript" }, contentChanges: [{}],
        } as vscode.TextDocumentChangeEvent);
        changeListener({
            document: { languageId: "go" }, contentChanges: [],
        } as unknown as vscode.TextDocumentChangeEvent);
        await vi.advanceTimersByTimeAsync(300);
        expect(executeCommandFallback).not.toHaveBeenCalled();
        expect(implementationEditors[0].setDecorations).not.toHaveBeenCalled();
    });

    it("preserves cached hints when a background refresh fails", async () => {
        vi.useFakeTimers();
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([location] as never);
        const original = await provide();
        const refresh = vi.fn();
        hints.onDidChangeInlayHints(refresh);
        executeCommandFallback.mockRejectedValueOnce(new Error("gopls is restarting"));
        emitDiagnostics();
        await vi.advanceTimersByTimeAsync(300);
        expect(await provide()).toEqual(original);
        expect(refresh).not.toHaveBeenCalled();
        expect(implementationEditors[0].setDecorations).not.toHaveBeenCalled();
    });

    it("queries the new method position after an edit instead of returning old cached locations", async () => {
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockResolvedValueOnce([location] as never);
        await provide();
        implementationEditors[0].document.version++;
        const movedRange = new MockRange(new MockPosition(32, 4), new MockPosition(32, 25));
        executeCommandFallback.mockResolvedValueOnce([
            { kind: 10, children: [{ ...method, selectionRange: movedRange, range: movedRange }] },
        ] as never).mockResolvedValueOnce([location] as never);
        const [lens] = await provide();
        expect(lens.position).toEqual(new MockPosition(32, 80));
        expect(labelOf(lens).command?.arguments?.[1]).toEqual(movedRange.start);
        expect(executeCommandFallback).toHaveBeenLastCalledWith(
            "vscode.executeImplementationProvider", uri, movedRange.start,
        );
    });

    it("shares an in-flight lookup with a diagnostic refresh without clearing the display", async () => {
        vi.useFakeTimers();
        let release!: (value: unknown) => void;
        executeCommandFallback.mockResolvedValueOnce(symbols as never).mockImplementationOnce(
            () => new Promise((resolve) => { release = resolve; }) as Promise<undefined>,
        );
        const pending = provide();
        await vi.advanceTimersByTimeAsync(0);
        emitDiagnostics();
        await vi.advanceTimersByTimeAsync(300);
        expect(executeCommandFallback).toHaveBeenCalledTimes(2);
        release([location]);
        const lenses = await pending;
        await vi.advanceTimersByTimeAsync(0);
        expect(lenses).toHaveLength(1);
        expect(await provide()).toEqual(lenses);
        expect(implementationEditors[0].setDecorations).not.toHaveBeenCalled();
    });

    it("handles unavailable language services without leaving a marker", async () => {
        executeCommandFallback.mockRejectedValueOnce(new Error("gopls is starting"));
        expect(await provide()).toEqual([]);
        expect(implementationEditors[0].setDecorations).not.toHaveBeenCalled();
    });
});
