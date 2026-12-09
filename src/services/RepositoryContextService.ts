import * as fs from "fs/promises";
import * as path from "path";
import * as vscode from "vscode";
import { DiscoveryIgnore, type IgnoreScope } from "../git/discoveryIgnore";
import { GitExecutor } from "../git/executor";
import { GitOps } from "../git/operations";
import type { RepositoryContextInfo } from "../types";

export type RepositoryEntry = {
    root: string;
    uri: vscode.Uri;
    info: RepositoryContextInfo;
    executor: GitExecutor;
    gitOps: GitOps;
};

const IGNORED_DIRECTORY_NAMES = new Set([
    ".git",
    "node_modules",
    ".hg",
    ".svn",
]);

const REPOSITORY_COLOR_PALETTE = [
    "#4CAF50",
    "#2196F3",
    "#FF9800",
    "#E91E63",
    "#9C27B0",
    "#00BCD4",
    "#FF5722",
    "#8BC34A",
    "#3F51B5",
    "#FFC107",
];

export class RepositoryContextService {
    private repositories: RepositoryEntry[] = [];
    private currentRepositoryRoot: string | null = null;
    private readonly _onDidChangeCurrentRepository = new vscode.EventEmitter<
        RepositoryEntry | null
    >();

    readonly onDidChangeCurrentRepository = this._onDidChangeCurrentRepository.event;

    private refreshVersion = 0;

    constructor(private readonly getWorkspaceRoots: () => string[]) {}

    // Explicit repository roots can populate the views before nested discovery finishes.
    async initialize(): Promise<boolean> {
        if (await this.refreshRepositories(true)) return true;
        await this.refreshRepositories();
        return false;
    }

    async refreshRepositories(explicitRootsOnly = false): Promise<RepositoryEntry | null> {
        const version = ++this.refreshVersion;
        const workspaceRoots = this.getWorkspaceRoots();
        const discoveredRoots = explicitRootsOnly
            ? (await Promise.all([...new Set(workspaceRoots.map(root => path.resolve(root)))].map(async root => {
                const marker = await fs.stat(path.join(root, ".git")).catch(() => undefined);
                return marker?.isDirectory() || marker?.isFile() ? root : null;
            }))).filter((root): root is string => root !== null)
            : await discoverGitRepositories(workspaceRoots);

        const nextRepositories = new Map<string, RepositoryEntry>();
        for (const root of discoveredRoots) {
            const info = buildRepositoryContextInfo(workspaceRoots[0], root);
            const existing = this.repositories.find((entry) => entry.root === root && entry.info.repoId === info.repoId);
            if (existing) {
                nextRepositories.set(root, existing);
                continue;
            }

            const executor = new GitExecutor(root, true);
            const gitOps = new GitOps(executor, undefined, {
                repoId: info.repoId,
                repoRoot: info.root,
            });
            if (!(await gitOps.isRepository())) continue;

            nextRepositories.set(root, {
                root,
                uri: vscode.Uri.file(root),
                info,
                executor,
                gitOps,
            });
        }

        if (version !== this.refreshVersion) return this.getCurrentRepository();
        const previousRoot = this.currentRepositoryRoot;
        this.repositories = Array.from(nextRepositories.values()).sort((a, b) =>
            a.root.localeCompare(b.root),
        );

        const nextCurrent =
            this.findByRoot(previousRoot) ??
            this.getRepositoryForUri(vscode.window.activeTextEditor?.document.uri) ??
            this.repositories[0] ??
            null;

        this.currentRepositoryRoot = nextCurrent?.root ?? null;
        if (nextCurrent?.root !== previousRoot) {
            this._onDidChangeCurrentRepository.fire(nextCurrent);
        }
        return nextCurrent;
    }

    async followActiveEditor(editor: vscode.TextEditor | undefined): Promise<boolean> {
        const repo = this.getRepositoryForUri(editor?.document.uri);
        if (!repo || repo.root === this.currentRepositoryRoot) {
            return false;
        }
        this.currentRepositoryRoot = repo.root;
        this._onDidChangeCurrentRepository.fire(repo);
        return true;
    }

    switchRepository(root: string): boolean {
        const repo = this.findByRoot(root);
        if (!repo || repo.root === this.currentRepositoryRoot) {
            return false;
        }
        this.currentRepositoryRoot = repo.root;
        this._onDidChangeCurrentRepository.fire(repo);
        return true;
    }

    listRepositories(): RepositoryEntry[] {
        return [...this.repositories];
    }

    getCurrentRepository(): RepositoryEntry | null {
        return this.findByRoot(this.currentRepositoryRoot) ?? null;
    }

    getRepositoryForUri(uri: vscode.Uri | undefined): RepositoryEntry | null {
        if (!uri || uri.scheme !== "file") return null;
        const match = this.repositories
            .filter((entry) => isPathInsideRepository(uri.fsPath, entry.root))
            .sort((a, b) => b.root.length - a.root.length)[0];
        return match ?? null;
    }

    getCurrentRepositoryInfo(): RepositoryContextInfo | null {
        return this.getCurrentRepository()?.info ?? null;
    }

    getRepositoryInfoByRoot(root: string): RepositoryContextInfo | null {
        return this.findByRoot(root)?.info ?? null;
    }

    requireCurrentRepository(): RepositoryEntry {
        const repo = this.getCurrentRepository();
        if (!repo) {
            throw new Error("No git repository found in the current workspace.");
        }
        return repo;
    }

    private findByRoot(root: string | null): RepositoryEntry | null {
        if (!root) return null;
        return this.repositories.find((entry) => entry.root === root) ?? null;
    }
}

export function createRepositoryScopedGitOps(service: RepositoryContextService): GitOps {
    return new Proxy({} as GitOps, {
        get(_target, prop, _receiver) {
            const value = (service.requireCurrentRepository().gitOps as unknown as Record<
                PropertyKey,
                unknown
            >)[prop];
            return typeof value === "function" ? value.bind(service.requireCurrentRepository().gitOps) : value;
        },
    });
}

export function createRepositoryScopedExecutor(service: RepositoryContextService): GitExecutor {
    return new Proxy({} as GitExecutor, {
        get(_target, prop, _receiver) {
            const value = (service.requireCurrentRepository().executor as unknown as Record<
                PropertyKey,
                unknown
            >)[prop];
            return typeof value === "function"
                ? value.bind(service.requireCurrentRepository().executor)
                : value;
        },
    });
}

async function discoverGitRepositories(workspaceRoots: string[]): Promise<string[]> {
    const results: string[] = [];
    const roots = new Set(workspaceRoots.map(root => path.resolve(root)));
    const ignore = new DiscoveryIgnore();
    type Directory = { dir: string; scope?: IgnoreScope };
    const pending: Directory[] = [...roots].map(dir => ({ dir }));
    try {
        while (pending.length > 0) {
            const children = new Map<IgnoreScope, string[]>();
            await Promise.all(pending.splice(0, 32).map(async ({ dir, scope }) => {
                let entries;
                try {
                    entries = await fs.readdir(dir, { withFileTypes: true, encoding: "utf8" });
                } catch {
                    return;
                }
                if (entries.some(entry => entry.name === ".git")) {
                    results.push(dir);
                    scope = undefined; // A nested worktree has its own ignore rules.
                }
                const candidates = entries
                    .filter(entry => entry.isDirectory() && !IGNORED_DIRECTORY_NAMES.has(entry.name))
                    .map(entry => path.join(dir, entry.name))
                    .filter(child => !roots.has(child));
                if (candidates.length === 0) return;
                try {
                    scope ??= await ignore.workspaceScope(dir);
                } catch (error) {
                    console.warn("Cannot read Git ignore rules for", dir, error);
                    return;
                }
                const group = children.get(scope);
                if (group) {
                    for (const child of candidates) group.push(child);
                } else {
                    children.set(scope, candidates);
                }
            }));
            await Promise.all([...children].map(async ([scope, dirs]) => {
                try {
                    for (const dir of await ignore.filter(scope, dirs)) pending.push({ dir, scope });
                } catch (error) {
                    // A worktree can be removed during discovery. Keep other roots available.
                    console.warn("Cannot check Git ignore rules for", scope.root, error);
                }
            }));
        }
        return results;
    } finally {
        await ignore.dispose();
    }
}

function buildRepositoryContextInfo(workspaceRoot: string, repoRoot: string): RepositoryContextInfo {
    const relativePath = path.relative(workspaceRoot, repoRoot);
    const normalizedRelative = relativePath && relativePath !== "." ? relativePath : undefined;
    const repoId = normalizedRelative ?? ".";
    return {
        repoId,
        name: path.basename(repoRoot) || repoRoot,
        root: repoRoot,
        relativePath: normalizedRelative,
        color: REPOSITORY_COLOR_PALETTE[stableColorIndex(repoId) % REPOSITORY_COLOR_PALETTE.length],
    };
}

function stableColorIndex(value: string): number {
    let hash = 0;
    for (let i = 0; i < value.length; i++) {
        hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
    }
    return hash;
}

export function isPathInsideRepository(filePath: string, repoRoot: string): boolean {
    const relative = path.relative(repoRoot, filePath);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
