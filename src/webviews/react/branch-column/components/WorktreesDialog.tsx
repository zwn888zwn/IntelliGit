import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LuCircleCheck, LuMessageSquare } from "react-icons/lu";
import type { CommitGraphInbound, CommitGraphOutbound, WorktreeGroups, WorktreePathPayload, WorktreeChatSummary } from "../../commitGraphTypes";
import { getVsCodeApi } from "../../shared/vscodeApi";
import type { GitWorktree, RepositoryContextInfo } from "../../../../types";
import { SYSTEM_FONT_STACK } from "../../../../utils/constants";
import { ContextMenu, type MenuItem } from "../../shared/components/ContextMenu";

interface WorktreeDeleteResult {
    seq: number;
    success: boolean;
    path?: string;
    message?: string;
}

export interface WorktreeDialogItem {
    repoRoot: string;
    repositoryName: string;
    repositoryRoot: string;
    repositoryColor?: string;
    worktree: GitWorktree;
}

export interface WorktreeDialogRepository {
    root: string;
    name: string;
    color?: string;
}

interface Props {
    repository: RepositoryContextInfo | null;
    items: WorktreeDialogItem[];
    groups?: WorktreeGroups;
    repositories?: WorktreeDialogRepository[];
    allRepositories?: boolean;
    repositoryCount?: number;
    deleteResult?: WorktreeDeleteResult | null;
    onCreate?: (repoRoot?: string) => void;
    onOpen: (payload: WorktreePathPayload) => void;
    onDelete: (repoRoot: string, path: string, marker?: string) => void;
    onClose: () => void;
}

interface RowMenuState {
    x: number;
    y: number;
    item: WorktreeDialogItem;
}

let nextChatRequest = 0;

const MENU_ITEMS: MenuItem[] = [
    { label: "Open", action: "open" },
    { label: "Open in Codex", action: "openInCodex" },
    { label: "Resume Codex", action: "resumeCodex" },
    { label: "Delete...", action: "delete" },
];

export function WorktreesDialog({
    repository,
    items, groups = {},
    repositories = [],
    allRepositories = false,
    repositoryCount = 0,
    deleteResult,
    onCreate,
    onOpen,
    onDelete,
    onClose,
}: Props): React.ReactElement {
    const [chatSummaries, setChatSummaries] = useState<Record<string, WorktreeChatSummary>>({});
    const pathsKey = JSON.stringify([...new Set(items.map(item => item.worktree.path))].sort());
    useEffect(() => {
        const paths: string[] = JSON.parse(pathsKey);
        if (!paths.length) return;
        let requestId: number;
        const refresh = () => {
            requestId = ++nextChatRequest;
            getVsCodeApi<CommitGraphOutbound>().postMessage({ type: "getWorktreeChats", paths, requestId });
        };
        const receive = ({ data }: MessageEvent<CommitGraphInbound>) => {
            if (data?.type === "worktreeChats" && data.requestId === requestId) setChatSummaries(data.summaries);
        };
        window.addEventListener("message", receive);
        window.addEventListener("focus", refresh);
        refresh();
        return () => {
            window.removeEventListener("focus", refresh);
            window.removeEventListener("message", receive);
        };
    }, [pathsKey]);
    const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null);
    const [confirmItem, setConfirmItem] = useState<WorktreeDialogItem | null>(null);
    const [pendingDeleteKey, setPendingDeleteKey] = useState<string | null>(null);
    const [requestedRepository, setRequestedRepository] = useState("");
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [selectedKey, setSelectedKey] = useState<string | null>(null);
    const backdropRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!deleteResult) return;
        if (deleteResult.success) {
            setConfirmItem(null);
            setPendingDeleteKey(null);
            setErrorMessage(null);
            return;
        }
        setPendingDeleteKey(null);
        setErrorMessage(deleteResult.message ?? "Failed to delete worktree.");
    }, [deleteResult]);

    const repositoryOptions = useMemo(() => {
        const byRoot = new Map<string, WorktreeDialogRepository>();
        for (const repo of repositories) byRoot.set(repo.root, repo);
        if (repository) {
            byRoot.set(repository.root, {
                root: repository.root,
                name: repository.name,
                color: repository.color,
            });
        }
        for (const item of items) {
            if (!byRoot.has(item.repoRoot)) {
                byRoot.set(item.repoRoot, {
                    root: item.repoRoot,
                    name: item.repositoryName,
                    color: item.repositoryColor,
                });
            }
        }
        return Array.from(byRoot.values()).sort((left, right) =>
            left.name.localeCompare(right.name),
        );
    }, [items, repositories, repository]);

    const showRepositoryFilter = allRepositories && repositoryOptions.length > 1;
    const repositoryFilter = showRepositoryFilter && repositoryOptions.some(repo => repo.root === requestedRepository)
        ? requestedRepository : "";
    const createRepoRoot = showRepositoryFilter ? repositoryFilter || undefined : repository?.root ?? repositoryOptions[0]?.root;

    const sortedItems = useMemo(
        () =>
            [...items].sort((left, right) => {
                if (allRepositories) {
                    const repoCompare = left.repositoryName.localeCompare(right.repositoryName);
                    if (repoCompare !== 0) return repoCompare;
                }
                const leftCurrent = isCurrentWorktree(left.repositoryRoot, left.worktree.path)
                    ? -1
                    : 0;
                const rightCurrent = isCurrentWorktree(right.repositoryRoot, right.worktree.path)
                    ? -1
                    : 0;
                if (leftCurrent !== rightCurrent) return leftCurrent - rightCurrent;
                return getWorktreeName(left.worktree.path).localeCompare(
                    getWorktreeName(right.worktree.path),
                );
            }),
        [allRepositories, items],
    );
    const searchTerms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const visibleItems = sortedItems.filter((item) => {
        if (repositoryFilter && item.repoRoot !== repositoryFilter) return false;
        const text = `${item.repositoryName} ${item.worktree.branch ?? "Detached HEAD"} ${item.worktree.path}`.toLowerCase();
        return searchTerms.every((term) => text.includes(term));
    });
    const selectedItem = visibleItems.find((item) => getWorktreeKey(item) === selectedKey)
        ?? visibleItems[0];
    const activeKey = selectedItem ? getWorktreeKey(selectedItem) : null;

    useEffect(() => {
        listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')
            ?.scrollIntoView?.({ block: "nearest" });
    }, [activeKey]);

    const openRow = (
        item: WorktreeDialogItem,
        options?: Pick<WorktreePathPayload, "codexAction" | "resumeTarget" | "groupId">,
    ) => onOpen({
        repoRoot: item.repoRoot, path: item.worktree.path, marker: item.worktree.marker, ...options,
    });

    const handleListKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
        if (confirmItem || rowMenu || (event.target as HTMLElement).tagName === "BUTTON") return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!selectedItem) return;
            const index = visibleItems.indexOf(selectedItem);
            const nextIndex = Math.max(0, Math.min(
                visibleItems.length - 1,
                index + (event.key === "ArrowDown" ? 1 : -1),
            ));
            setSelectedKey(getWorktreeKey(visibleItems[nextIndex]));
            if (event.currentTarget.getAttribute("role") === "grid") {
                listRef.current?.querySelectorAll<HTMLElement>('[role="row"]')[nextIndex]?.focus();
            }
        } else if (event.key === "Enter" && selectedItem) {
            event.preventDefault();
            openRow(selectedItem);
        }
    };
    const subtitle = allRepositories
        ? repositoryCount > 0
            ? `${repositoryCount} ${repositoryCount === 1 ? "repository" : "repositories"}`
            : "All repositories"
        : repository?.name ?? "Repository";

    const rowGroups = rowMenu ? groups[rowMenu.item.worktree.path] ?? [] : [];
    const menuItems = MENU_ITEMS.flatMap(item => {
        if (!rowMenu || !rowGroups.length) return [item];
        const repository = rowMenu.item.repositoryName;
        if (item.action === "openInCodex") return [
            { ...item, label: "Open this Worktree in Codex · " + repository },
            ...rowGroups.map(group => ({
                action: "group:" + group.id,
                label: `Open group in Codex (${group.names.length}) · ${group.names.join(" + ")} · Start in ${repository}`,
            })),
        ];
        if (item.action === "resumeCodex") return [item, ...rowGroups.map(group => ({
            action: "resume-group:" + group.id,
            label: "Resume group in Codex · " + group.names.join(" + "),
        }))];
        return [item];
    });
    const handleMenuAction = (action: string): void => {
        if (!rowMenu) return;
        if (action.startsWith("resume-group:")) {
            openRow(rowMenu.item, { codexAction: "resumeGroupInCodex", groupId: action.slice("resume-group:".length) });
            return;
        }
        if (action.startsWith("group:")) {
            openRow(rowMenu.item, { codexAction: "openGroupInCodex", groupId: action.slice(6) });
            return;
        }
        if (action === "openInCodex" || action === "resumeCodex") {
            openRow(rowMenu.item, { codexAction: action });
            return;
        }
        if (action === "open") {
            openRow(rowMenu.item);
            return;
        }
        if (
            action === "delete" &&
            !isCurrentWorktree(rowMenu.item.repositoryRoot, rowMenu.item.worktree.path)
        ) {
            setConfirmItem(rowMenu.item);
            setErrorMessage(null);
        }
    };

    return createPortal(
        <div ref={backdropRef} style={BACKDROP_STYLE} role="presentation" onMouseDown={onClose}>
            <section
                aria-label="Worktrees"
                className="intelligit-menu-surface"
                onMouseDown={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                    if (event.key === "Escape" && !confirmItem && !rowMenu) {
                        event.stopPropagation();
                        onClose();
                    }
                }}
                style={DIALOG_STYLE}
            >
                <div style={HEADER_STYLE}>
                    <strong style={TITLE_STYLE}>Worktrees</strong>
                    <span style={SUBTITLE_STYLE} title={subtitle}>{subtitle}</span>
                    <input
                        autoFocus
                        aria-label="Search worktrees"
                        placeholder="Search repository, branch, or path..."
                        value={query}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setSelectedKey(null);
                            setRowMenu(null);
                        }}
                        onKeyDown={handleListKeyDown}
                        style={{
                            flex: "1 1 160px",
                            minWidth: 90,
                            height: 26,
                            padding: "2px 8px",
                            borderRadius: 6,
                            color: "var(--vscode-input-foreground)",
                            background: "var(--vscode-input-background)",
                            border: "1px solid var(--vscode-input-border, transparent)",
                        }}
                    />
                    <div style={HEADER_ACTIONS_STYLE}>
                        {showRepositoryFilter && (
                            <select
                                aria-label="Filter worktrees by repository"
                                value={repositoryFilter}
                                onChange={(event) => {
                                    setRequestedRepository(event.target.value);
                                    setRowMenu(null);
                                    setSelectedKey(null);
                                }}
                                style={REPOSITORY_SELECT_STYLE}
                            >
                                <option value="">All</option>
                                {repositoryOptions.map((repo) => (
                                    <option key={repo.root} value={repo.root}>
                                        {repo.name}
                                    </option>
                                ))}
                            </select>
                        )}
                        {onCreate && repositoryOptions.length > 0 && (
                            <button
                                type="button"
                                onClick={() => onCreate(createRepoRoot)}
                                style={NEW_BUTTON_STYLE}
                            >
                                {createRepoRoot ? "New Worktree..." : "New Worktrees..."}
                            </button>
                        )}
                        <button type="button" onClick={onClose} style={CLOSE_BUTTON_STYLE}>
                            Close
                        </button>
                    </div>
                </div>

                <div ref={listRef} className="intelligit-compact-scrollbar" role="grid" aria-label="Worktree list"
                    style={LIST_STYLE} onKeyDown={handleListKeyDown}>
                    {visibleItems.length === 0 ? (
                        <div style={EMPTY_STYLE}>{query.trim() ? "No matching worktrees." : "No worktrees found."}</div>
                    ) : (
                        visibleItems.map((item) => {
                            const { worktree } = item;
                            const chats = chatSummaries[worktree.path];
                            const current = isCurrentWorktree(item.repositoryRoot, worktree.path);
                            const branchName = worktree.branch ?? "Detached HEAD";
                            return (
                                <div
                                    key={getWorktreeKey(item)}
                                    role="row"
                                    aria-selected={getWorktreeKey(item) === activeKey}
                                    tabIndex={getWorktreeKey(item) === activeKey ? 0 : -1}
                                    onFocus={() => setSelectedKey(getWorktreeKey(item))}
                                    onClick={(event) => {
                                        setSelectedKey(getWorktreeKey(item));
                                        if (event.detail >= 2) openRow(item);
                                    }}
                                    onContextMenu={(event) => {
                                        event.preventDefault();
                                        setRowMenu({
                                            x: event.clientX,
                                            y: event.clientY,
                                            item,
                                        });
                                    }}
                                    style={{
                                        ...ROW_STYLE,
                                        background: getWorktreeKey(item) === activeKey
                                            ? "var(--vscode-list-inactiveSelectionBackground)"
                                            : undefined,
                                    }}
                                >
                                    <div style={IDENTITY_STYLE}>
                                        {allRepositories && (
                                            <span style={REPOSITORY_STYLE}>
                                                <span style={{
                                                    ...REPOSITORY_SWATCH_STYLE,
                                                    background: item.repositoryColor ?? "var(--vscode-charts-blue, #58a6ff)",
                                                }} />
                                                {item.repositoryName}
                                            </span>
                                        )}
                                        <strong data-worktree-field="branch">{branchName}</strong>
                                        {current && (
                                            <span role="img" aria-label="Current worktree" title="当前工作树" style={CURRENT_MARK_STYLE}>
                                                <LuCircleCheck size={14} aria-hidden="true" />
                                            </span>
                                        )}
                                        {chats && (
                                            <span style={CHAT_GROUP_STYLE}>
                                                <button type="button" style={CHAT_COUNT_STYLE}
                                                    aria-label={`Choose from ${chats.count} Codex chats`}
                                                    title="Choose a Codex chat"
                                                    onClick={event => {
                                                        event.stopPropagation();
                                                        openRow(item, { codexAction: "resumeCodex", resumeTarget: "picker" });
                                                    }}>
                                                    <LuMessageSquare size={12} aria-hidden="true" /> {chats.count}
                                                </button>
                                                <button type="button" style={CHAT_TITLE_STYLE} title={chats.title}
                                                    aria-label={`Resume Codex chat: ${chats.title}`}
                                                    onClick={event => {
                                                        event.stopPropagation();
                                                        openRow(item, { codexAction: "resumeCodex", resumeTarget: { threadId: chats.threadId } });
                                                    }}>
                                                    {chats.title}
                                                </button>
                                            </span>
                                        )}
                                        <span data-worktree-field="path" style={PATH_STYLE}>{worktree.path}</span>
                                    </div>
                                    <span style={ACTION_CELL_STYLE}>
                                        <button
                                            type="button"
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                openRow(item);
                                            }}
                                            style={ROW_OPEN_BUTTON_STYLE}
                                        >
                                            Open
                                        </button>
                                        <button
                                            type="button"
                                            disabled={current}
                                            title={
                                                current
                                                    ? "Current worktree cannot be deleted"
                                                    : "Delete worktree"
                                            }
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                if (!current) {
                                                    setConfirmItem(item);
                                                    setErrorMessage(null);
                                                }
                                            }}
                                            style={{
                                                ...ROW_DELETE_BUTTON_STYLE,
                                                opacity: current ? 0.42 : 1,
                                                cursor: current ? "not-allowed" : "pointer",
                                            }}
                                        >
                                            Delete...
                                        </button>
                                    </span>
                                </div>
                            );
                        })
                    )}
                </div>

                {errorMessage && <div style={ERROR_STYLE}>{errorMessage}</div>}

                {rowMenu && (
                    <ContextMenu
                        portalContainer={backdropRef.current}
                        x={rowMenu.x}
                        y={rowMenu.y}
                        minWidth={190}
                        items={menuItems.map((item) =>
                            item.action === "delete" &&
                            isCurrentWorktree(
                                rowMenu.item.repositoryRoot,
                                rowMenu.item.worktree.path,
                            )
                                ? { ...item, disabled: true }
                                : item,
                        )}
                        onSelect={handleMenuAction}
                        onClose={() => setRowMenu(null)}
                    />
                )}
            </section>
            {confirmItem && (
                <div style={CONFIRM_BACKDROP_STYLE} role="presentation" onMouseDown={(event) => event.stopPropagation()}>
                    <div className="intelligit-menu-surface intelligit-compact-scrollbar"
                        style={CONFIRM_STYLE} role="alertdialog" aria-label="Delete Worktree">
                        <div style={CONFIRM_TITLE_STYLE}>Delete Worktree</div>
                        <div style={CONFIRM_TEXT_STYLE}>
                            Delete worktree at
                            <br />
                            `{confirmItem.worktree.path}`?
                        </div>
                        <div style={CONFIRM_BUTTON_ROW_STYLE}>
                            <button
                                type="button"
                                onClick={() => setConfirmItem(null)}
                                disabled={pendingDeleteKey === getWorktreeKey(confirmItem)}
                                style={SECONDARY_BUTTON_STYLE}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setPendingDeleteKey(getWorktreeKey(confirmItem));
                                    setErrorMessage(null);
                                    onDelete(
                                        confirmItem.repoRoot,
                                        confirmItem.worktree.path,
                                        confirmItem.worktree.marker,
                                    );
                                }}
                                disabled={pendingDeleteKey === getWorktreeKey(confirmItem)}
                                style={{
                                    ...PRIMARY_BUTTON_STYLE,
                                    opacity:
                                        pendingDeleteKey === getWorktreeKey(confirmItem)
                                            ? 0.65
                                            : 1,
                                }}
                            >
                                {pendingDeleteKey === getWorktreeKey(confirmItem)
                                    ? "Deleting..."
                                    : "Delete Worktree"}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>,
        document.body,
    );
}

function getWorktreeName(worktreePath: string): string {
    const trimmed = worktreePath.replace(/[\\/]+$/g, "");
    const parts = trimmed.split(/[\\/]+/);
    return parts[parts.length - 1] || trimmed || "worktree";
}

function getWorktreeKey(item: WorktreeDialogItem): string {
    return `${item.repoRoot}:${item.worktree.path}`;
}

function isCurrentWorktree(repoRoot: string | undefined, worktreePath: string): boolean {
    if (!repoRoot) return false;
    return normalizePath(repoRoot) === normalizePath(worktreePath);
}

function normalizePath(value: string): string {
    return value.replace(/[\\/]+$/g, "");
}

const BACKDROP_STYLE: React.CSSProperties = {
    position: "fixed",
    inset: 0,
    zIndex: 10000,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: SYSTEM_FONT_STACK,
};

const DIALOG_STYLE: React.CSSProperties = {
    width: "min(960px, calc(100vw - 36px))",
    maxHeight: "min(460px, calc(100vh - 12px))",
    display: "flex",
    flexDirection: "column",
    position: "relative",
    overflow: "hidden",
};

const HEADER_STYLE: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    padding: "5px 8px",
    borderBottom: "1px solid var(--vscode-panel-border, rgba(255,255,255,0.1))",
};

const HEADER_ACTIONS_STYLE: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    gap: 6,
    minWidth: 0,
};

const TITLE_STYLE: React.CSSProperties = {
    fontSize: 14,
    fontWeight: 650,
};

const SUBTITLE_STYLE: React.CSSProperties = {
    maxWidth: "22%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: 12,
    color: "var(--vscode-descriptionForeground, #8d929b)",
};

const LIST_STYLE: React.CSSProperties = {
    overflow: "auto",
    padding: "3px 6px",
};

const ROW_STYLE: React.CSSProperties = {
    display: "grid",
    gridTemplateColumns:
        "minmax(0, 1fr) auto",
    alignItems: "center",
    minHeight: 26,
    gap: 8,
    padding: "1px 4px",
    borderRadius: 5,
    cursor: "default",
};

const IDENTITY_STYLE: React.CSSProperties = {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: "2px 8px",
    overflowWrap: "anywhere",
    whiteSpace: "normal",
};

const CHAT_GROUP_STYLE: React.CSSProperties = {
    display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0, maxWidth: "min(32ch, 100%)",
};

const CHAT_BUTTON_STYLE: React.CSSProperties = {
    border: 0, background: "transparent", color: "var(--vscode-textLink-foreground)",
    padding: "1px 2px", cursor: "pointer", font: "inherit", fontSize: 12,
};

const CHAT_COUNT_STYLE: React.CSSProperties = {
    ...CHAT_BUTTON_STYLE, display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0,
};

const CHAT_TITLE_STYLE: React.CSSProperties = {
    ...CHAT_BUTTON_STYLE, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
};

const CURRENT_MARK_STYLE: React.CSSProperties = {
    color: "var(--vscode-charts-green, #7fd4cf)",
    display: "inline-flex",
    alignSelf: "center",
    flexShrink: 0,
};

const REPOSITORY_STYLE: React.CSSProperties = {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: 7,
    color: "var(--vscode-descriptionForeground)",
};

const REPOSITORY_SWATCH_STYLE: React.CSSProperties = {
    width: 10,
    height: 10,
    borderRadius: 2,
    flexShrink: 0,
};

const PATH_STYLE: React.CSSProperties = {
    maxWidth: "100%",
    fontSize: 12,
    overflowWrap: "anywhere",
    whiteSpace: "normal",
    color: "var(--vscode-descriptionForeground, #8d929b)",
};

const ACTION_CELL_STYLE: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
};

const REPOSITORY_SELECT_STYLE: React.CSSProperties = {
    minWidth: 130,
    maxWidth: 210,
    height: 26,
    borderRadius: 6,
    padding: "0 8px",
    border: "1px solid var(--vscode-input-border, color-mix(in srgb, var(--vscode-foreground) 18%, transparent))",
    background: "var(--vscode-dropdown-background, var(--vscode-input-background))",
    color: "var(--vscode-input-foreground, #d7d7d7)",
    fontSize: 12,
    fontFamily: SYSTEM_FONT_STACK,
    outline: "none",
};

const ROW_BUTTON_BASE_STYLE: React.CSSProperties = {
    height: 24,
    borderRadius: 6,
    padding: "0 8px",
    border: "1px solid var(--vscode-button-secondaryBorder, color-mix(in srgb, var(--vscode-foreground) 18%, transparent))",
    fontSize: 12,
    fontFamily: SYSTEM_FONT_STACK,
};

const ROW_OPEN_BUTTON_STYLE: React.CSSProperties = {
    ...ROW_BUTTON_BASE_STYLE,
    color: "var(--vscode-button-foreground, #fff)",
    background: "var(--vscode-button-background, #3478f6)",
    borderColor: "var(--vscode-button-background, #3478f6)",
    cursor: "pointer",
};

const NEW_BUTTON_STYLE: React.CSSProperties = {
    height: 26,
    borderRadius: 6,
    padding: "0 10px",
    border: "1px solid var(--vscode-button-background, #3478f6)",
    background: "var(--vscode-button-background, #3478f6)",
    color: "var(--vscode-button-foreground, #fff)",
    fontSize: 12,
    fontFamily: SYSTEM_FONT_STACK,
    cursor: "pointer",
    whiteSpace: "nowrap",
};

const ROW_DELETE_BUTTON_STYLE: React.CSSProperties = {
    ...ROW_BUTTON_BASE_STYLE,
    color: "var(--vscode-button-secondaryForeground, #d7d7d7)",
    background: "var(--vscode-button-secondaryBackground, transparent)",
};

const EMPTY_STYLE: React.CSSProperties = {
    padding: "28px 12px",
    textAlign: "center",
    color: "var(--vscode-descriptionForeground, #8d929b)",
};

const ERROR_STYLE: React.CSSProperties = {
    padding: "0 18px 12px",
    color: "var(--vscode-errorForeground, #f48771)",
    fontSize: 12,
};

const CLOSE_BUTTON_STYLE: React.CSSProperties = {
    height: 26,
    borderRadius: 6,
    padding: "0 12px",
    border: "1px solid var(--vscode-button-secondaryBorder, color-mix(in srgb, var(--vscode-foreground) 18%, transparent))",
    color: "var(--vscode-button-secondaryForeground, #d7d7d7)",
    background: "var(--vscode-button-secondaryBackground, transparent)",
    cursor: "pointer",
    fontFamily: SYSTEM_FONT_STACK,
};

const CONFIRM_BACKDROP_STYLE: React.CSSProperties = {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
};

const CONFIRM_STYLE: React.CSSProperties = {
    width: "min(420px, calc(100% - 40px))",
    maxHeight: "calc(100% - 24px)",
    overflowY: "auto",
    padding: "20px 24px 18px",
};

const CONFIRM_TITLE_STYLE: React.CSSProperties = {
    fontSize: 17,
    fontWeight: 650,
    marginBottom: 10,
};

const CONFIRM_TEXT_STYLE: React.CSSProperties = {
    fontSize: 14,
    lineHeight: "20px",
    overflowWrap: "anywhere",
};

const CONFIRM_BUTTON_ROW_STYLE: React.CSSProperties = {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 12,
    marginTop: 22,
};

const BUTTON_BASE_STYLE: React.CSSProperties = {
    minWidth: 132,
    height: 34,
    borderRadius: 6,
    padding: "0 14px",
    fontSize: 14,
    fontWeight: 600,
    fontFamily: SYSTEM_FONT_STACK,
};

const SECONDARY_BUTTON_STYLE: React.CSSProperties = {
    ...BUTTON_BASE_STYLE,
    border: "1px solid var(--vscode-button-secondaryBorder, color-mix(in srgb, var(--vscode-foreground) 18%, transparent))",
    color: "var(--vscode-button-secondaryForeground, #d7d7d7)",
    background: "var(--vscode-button-secondaryBackground, transparent)",
    cursor: "pointer",
};

const PRIMARY_BUTTON_STYLE: React.CSSProperties = {
    ...BUTTON_BASE_STYLE,
    border: "1px solid var(--vscode-button-background, #3478f6)",
    color: "var(--vscode-button-foreground, #fff)",
    background: "var(--vscode-button-background, #3478f6)",
    cursor: "pointer",
};
