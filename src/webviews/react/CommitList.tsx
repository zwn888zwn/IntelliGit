import { COMMIT_HISTORY_LOADING } from "../../utils/constants";
import { TooltipSurface, useTooltipDelay } from "./shared/TooltipSurface";
// Renders the commit graph canvas alongside a scrollable commit list.
// Layout: [Graph lanes] [Commit message + inline ref badges] [Author] [Date] [Hash].
// Includes text search and a branch-filter picker in the toolbar.

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LuChevronDown, LuFolderGit2, LuGitBranch, LuPanelLeftClose, LuPanelLeftOpen, LuSearch, LuX } from "react-icons/lu";
import type { Commit, PipelineStatus, RepositoryContextInfo } from "../../types";
import { computeGraph, LANE_WIDTH, ROW_HEIGHT } from "./graph";
import { ContextMenu } from "./shared/components/ContextMenu";
import { getCommitMenuItems } from "./commit-list/commitMenu";
import { PANEL_SURFACE } from "./shared/panelStyles";
import { CommitRow } from "./commit-list/CommitRow";
import { useCommitGraphCanvas } from "./commit-list/useCommitGraphCanvas";
import { isCommitAction, type CommitAction } from "./commitGraphTypes";
import {
    AUTHOR_COL_WIDTH,
    BRANCH_SCOPE_STYLE,
    CANVAS_STYLE,
    contentContainerStyle,
    DATE_COL_WIDTH,
    FILTER_BAR_STYLE,
    FILTER_CLEAR_BUTTON_STYLE,
    FILTER_ICON_STYLE,
    FILTER_INPUT_STYLE,
    FILTER_INPUT_WRAP_STYLE,
    HASH_COL_WIDTH,
    headerRowStyle,
    LOADING_MORE_STYLE,
    META_COL_GAP,
    ROOT_STYLE,
    ROW_SIDE_PADDING,
    SCROLL_VIEWPORT_STYLE,
} from "./commit-list/styles";

const MIN_PREFIX_LENGTH = 7;
const MAX_GRAPH_WIDTH = 240;
const PRELOAD_ROWS = 80;
const MIN_MESSAGE_WIDTH = 48;
const IDEA_GRAPH_TEXT_LANE_LIMIT = 6;
const IDEA_GRAPH_TEXT_GAP = 2;
const REPOSITORY_SCOPE_MIN_WIDTH = 520;
const BRANCH_SCOPE_MIN_WIDTH = 680;
const CURRENT_BRANCH_ROW_BACKGROUND =
    "color-mix(in srgb, var(--vscode-list-activeSelectionBackground) 30%, transparent)";

function commitGraphKey(repoRoot: string, hash: string): string {
    return `${repoRoot}\u0000${hash}`;
}

interface Props {
    initialHistoryPending?: boolean;
    commits: Commit[];
    pipelineStatuses?: Record<string, PipelineStatus | undefined>;
    onPipelineCommitsChange?: (commits: Array<{ repoRoot: string; hash: string }>) => void;
    repositories: RepositoryContextInfo[];
    repository: RepositoryContextInfo | null | undefined;
    selectedHash: string | null;
    currentCommitRefs?: Array<{ repoRoot: string; hash: string }>;
    revealHash?: string | null;
    scrollToTopSignal?: number;
    filterText: string;
    hasMore: boolean;
    unpushedHashes: Set<string>;
    selectedBranch: string | null;
    historyRoots?: string[] | null;
    onChooseProjectFilter?: () => void;
    onChooseBranchFilter?: () => void;
    onClearBranchFilter?: () => void;
    repoRailExpanded: boolean;
    onToggleRepoRail: () => void;
    onSelectCommit: (hash: string) => void;
    onRevealCommit?: (hash: string) => void;
    onFilterText: (text: string) => void;
    onLoadMore: () => void | Promise<void>;
    onCommitAction: (action: CommitAction, hash: string, hashes?: string[]) => void;
}

export function CommitList({
    initialHistoryPending = false,
    commits,
    pipelineStatuses,
    onPipelineCommitsChange,
    repositories,
    repository,
    selectedHash,
    currentCommitRefs = [],
    revealHash,
    scrollToTopSignal,
    filterText,
    hasMore,
    unpushedHashes,
    selectedBranch,
    historyRoots = null,
    onChooseProjectFilter,
    onChooseBranchFilter,
    onClearBranchFilter,
    repoRailExpanded,
    onToggleRepoRail,
    onSelectCommit,
    onRevealCommit,
    onFilterText,
    onLoadMore,
    onCommitAction,
}: Props): React.ReactElement {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const viewportRef = useRef<HTMLDivElement>(null);
    const [contextMenu, setContextMenu] = useState<{ x: number; y: number; commit: Commit } | null>(
        null,
    );
    const jumpDelay = useTooltipDelay();
    const hideJumpTooltip = () => { jumpDelay.cancel(); setJumpTooltip(null); };
    const [jumpTooltip, setJumpTooltip] = useState<{
        targetHash: string;
        left: number;
        top: number;
    } | null>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);
    const [viewportWidth, setViewportWidth] = useState(0);
    const [scrollbarWidth, setScrollbarWidth] = useState(0);
    const [selection, setSelection] = useState<string[] | null>(null);
    const selectionAnchor = useRef<string | null>(null);
    const selectionFocus = useRef<string | null>(null);

    useEffect(() => {
        setSelection(null);
        selectionAnchor.current = null;
    }, [repository?.root, selectedBranch, filterText, scrollToTopSignal]);

    useEffect(() => {
        if (selectedHash !== selectionFocus.current) {
            setSelection(null);
            selectionAnchor.current = selectedHash;
        }
    }, [selectedHash]);

    const graph = useMemo(() => computeGraph(commits), [commits]);
    const graphRows = graph.rows;
    const orderedCommits = useMemo(() => {
        if (!graph.orderedHashes?.length) return commits;
        const lookup = new Map(commits.map((commit) => [commit.hash, commit]));
        return graph.orderedHashes
            .map((hash) => lookup.get(hash))
            .filter((commit): commit is Commit => Boolean(commit));
    }, [commits, graph.orderedHashes]);
    const showPipelineColumn = commits.some((commit) => Boolean(pipelineStatuses?.[commitGraphKey(commit.repoRoot, commit.hash)]));
    const metadataWidth = AUTHOR_COL_WIDTH + DATE_COL_WIDTH + HASH_COL_WIDTH + 3 * META_COL_GAP + ROW_SIDE_PADDING + 2 + (showPipelineColumn ? 24 : 0);
    const railExpanded = repoRailExpanded && (viewportWidth === 0 || viewportWidth >= 700);
    const graphBudget = viewportWidth > 0 ? Math.max(24, viewportWidth - (repositories.length > 1 ? (railExpanded ? 168 : 10) : 0) - metadataWidth - 8) : MAX_GRAPH_WIDTH;
    const graphWidth = Math.min(graph.recommendedWidth, MAX_GRAPH_WIDTH, graphBudget);
    const hasRepositoryRail = repositories.length > 1;
    const shownRoots = selectedBranch && repository ? [repository.root] : historyRoots;
    const projectLabel = shownRoots === null ? "All projects" : shownRoots.length === 1
        ? repositories.find(repo => repo.root === shownRoots[0])?.name ?? "1 project"
        : `${shownRoots.length} projects`;
    const repoRailWidth = hasRepositoryRail ? (railExpanded ? 168 : 10) : 0;
    const graphTextFloor = Math.min(
        graphWidth,
        IDEA_GRAPH_TEXT_LANE_LIMIT * LANE_WIDTH + IDEA_GRAPH_TEXT_GAP,
    );
    const headerGraphWidth = repoRailWidth + graphTextFloor;
    const showMessageHeader = viewportWidth === 0 || viewportWidth - repoRailWidth - graphTextFloor - metadataWidth - 6 >= MIN_MESSAGE_WIDTH;
    const repositoryLookup = useMemo(
        () => new Map(repositories.map((item) => [item.root, item])),
        [repositories],
    );
    const commitByHash = useMemo(
        () => new Map(commits.map((commit) => [commit.hash, commit])),
        [commits],
    );
    const currentBranchCommitKeys = useMemo(() => {
        const commitByKey = new Map<string, Commit>();
        for (const commit of orderedCommits) {
            commitByKey.set(commitGraphKey(commit.repoRoot, commit.hash), commit);
            commitByKey.set(commitGraphKey(commit.repoRoot, commit.shortHash), commit);
        }
        const visited = new Set<string>();
        const reachable = new Set<string>();

        for (const currentRef of currentCommitRefs) {
            const pending = [currentRef.hash];
            while (pending.length > 0) {
                const hash = pending.pop();
                if (!hash) continue;

                const key = commitGraphKey(currentRef.repoRoot, hash);
                if (visited.has(key)) continue;
                visited.add(key);

                const commit = commitByKey.get(key);
                if (!commit) continue;

                reachable.add(commitGraphKey(commit.repoRoot, commit.hash));
                pending.push(...commit.parentHashes);
            }
        }

        return reachable;
    }, [currentCommitRefs, orderedCommits]);
    const jumpTargetCommit = jumpTooltip ? commitByHash.get(jumpTooltip.targetHash) ?? null : null;
    const visibleArrowMarkers = graph.arrowMarkers;
    const hasMeasuredWidth = viewportWidth > 0;
    const showRepositoryScope = !hasMeasuredWidth || viewportWidth >= REPOSITORY_SCOPE_MIN_WIDTH;
    const showBranchScope = !hasMeasuredWidth || viewportWidth >= BRANCH_SCOPE_MIN_WIDTH;

    const handleJumpNavigate = useCallback(
        (targetHash: string, targetRowIndex: number) => {
            const viewport = viewportRef.current;
            if (!viewport) return;
            onSelectCommit(targetHash);
            const centeredTop = Math.max(
                0,
                targetRowIndex * ROW_HEIGHT - (viewport.clientHeight - ROW_HEIGHT) / 2,
            );
            viewport.scrollTop = centeredTop;
            setScrollTop(centeredTop);
            setJumpTooltip(null);
        },
        [onSelectCommit],
    );

    useCommitGraphCanvas({
        canvasRef,
        viewportRef,
        rows: graphRows,
        currentCommitRefs,
        graphWidth,
        graphOffset: repoRailWidth,
    });

    useEffect(() => {
        const viewport = viewportRef.current;
        if (!viewport) return;

        const updateSize = () => {
            setViewportHeight(viewport.clientHeight);
            setViewportWidth(viewport.clientWidth);
            setScrollbarWidth(Math.max(0, viewport.offsetWidth - viewport.clientWidth));
        };
        updateSize();

        const observer = new ResizeObserver(updateSize);
        observer.observe(viewport);
        window.addEventListener("resize", updateSize);

        return () => {
            observer.disconnect();
            window.removeEventListener("resize", updateSize);
        };
    }, []);

    const unpushedLookup = useMemo(() => {
        const exact = new Set(unpushedHashes);
        const prefixes = new Set<string>();
        // Build prefix lookup so truncated hashes match full hashes (and vice versa).
        for (const hash of unpushedHashes) {
            const start = Math.min(MIN_PREFIX_LENGTH, hash.length);
            for (let i = start; i <= hash.length; i++) {
                prefixes.add(hash.slice(0, i));
            }
        }
        return { exact, prefixes };
    }, [unpushedHashes]);

    const isUnpushedCommit = useCallback(
        (hash: string): boolean => {
            if (unpushedLookup.prefixes.has(hash)) return true;
            const start = Math.min(MIN_PREFIX_LENGTH, hash.length);
            for (let i = start; i <= hash.length; i++) {
                if (unpushedLookup.exact.has(hash.slice(0, i))) return true;
            }
            return false;
        },
        [unpushedLookup],
    );

    const selectedCommits = orderedCommits.filter((commit) => selection?.includes(commit.hash));
    const squashHashes = new Set(selectedCommits.map((commit) => commit.hash));
    const selectedHead = currentCommitRefs.find((ref) =>
        selectedCommits.some(
            (commit) =>
                commit.repoRoot === ref.repoRoot &&
                (commit.hash === ref.hash || commit.shortHash === ref.hash),
        ),
    );
    let squashCursor = selectedCommits.find(
        (commit) => commit.hash === selectedHead?.hash || commit.shortHash === selectedHead?.hash,
    );
    let squashLength = 0;
    while (squashCursor && squashLength < selectedCommits.length) {
        squashLength++;
        const parent = squashCursor.parentHashes[0];
        squashCursor = selectedCommits.find(
            (commit) =>
                squashHashes.has(commit.hash) &&
                (commit.hash === parent || commit.shortHash === parent),
        );
    }
    const canSquashSelection =
        selectedCommits.length > 1 && squashLength === selectedCommits.length;

    const handleRowSelect = useCallback(
        (hash: string, event: React.MouseEvent) => {
            const anchor = orderedCommits.findIndex(
                (commit) => commit.hash === selectionAnchor.current,
            );
            const target = orderedCommits.findIndex((commit) => commit.hash === hash);
            if (event.shiftKey && anchor >= 0 && target >= 0) {
                setSelection(
                    orderedCommits
                        .slice(Math.min(anchor, target), Math.max(anchor, target) + 1)
                        .map((commit) => commit.hash),
                );
            } else if (event.metaKey || event.ctrlKey) {
                setSelection((previous) => {
                    const current = previous ?? (selectedHash ? [selectedHash] : []);
                    return current.includes(hash)
                        ? current.filter((item) => item !== hash)
                        : [...current, hash];
                });
                selectionAnchor.current = hash;
            } else {
                setSelection([hash]);
                selectionAnchor.current = hash;
            }
            selectionFocus.current = hash;
            onSelectCommit(hash);
        },
        [orderedCommits, selectedHash, onSelectCommit],
    );

    const handleRowContextMenu = useCallback(
        (event: React.MouseEvent, commit: Commit) => {
            event.preventDefault();
            if (!selection?.includes(commit.hash)) {
                setSelection([commit.hash]);
                selectionAnchor.current = commit.hash;
                selectionFocus.current = commit.hash;
                onSelectCommit(commit.hash);
            }
            setContextMenu({ x: event.clientX, y: event.clientY, commit });
        },
        [selection, onSelectCommit],
    );

    const closeContextMenu = useCallback(() => setContextMenu(null), []);

    const handleContextMenuAction = useCallback(
        (action: string) => {
            if (!contextMenu) return;
            if (!isCommitAction(action)) return;
            onCommitAction(
                action,
                contextMenu.commit.hash,
                action === "squashCommits" && selectedCommits.length > 1
                    ? selectedCommits.map((commit) => commit.hash)
                    : undefined,
            );
        },
        [contextMenu, onCommitAction, selectedCommits],
    );

    const maybeLoadMore = useCallback(
        (visibleEnd: number) => {
            if (!hasMore) return;
            if (visibleEnd < Math.max(0, orderedCommits.length - PRELOAD_ROWS)) return;
            void onLoadMore();
        },
        [hasMore, onLoadMore, orderedCommits.length],
    );

    const handleScroll = useCallback(
        (event: React.UIEvent<HTMLDivElement>) => {
            const viewport = event.currentTarget;
            const nextScrollTop = viewport.scrollTop;
            setScrollTop(nextScrollTop);
            setJumpTooltip(null);

            if (viewport.clientHeight <= 0) return;
            const overscan = 8;
            const nextVisibleEnd = Math.min(
                orderedCommits.length,
                Math.ceil((nextScrollTop + viewport.clientHeight) / ROW_HEIGHT) + overscan,
            );
            maybeLoadMore(nextVisibleEnd);
        },
        [maybeLoadMore, orderedCommits.length],
    );

    const visibleRange = useMemo(() => {
        if (orderedCommits.length === 0) {
            return { start: 0, end: 0 };
        }
        if (viewportHeight <= 0) {
            return { start: 0, end: Math.min(orderedCommits.length, 40) };
        }
        const overscan = 8;
        const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - overscan);
        const end = Math.min(
            orderedCommits.length,
            Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + overscan,
        );
        if (end <= start) {
            return {
                start: Math.max(0, Math.min(orderedCommits.length - 1, start)),
                end: Math.min(orderedCommits.length, Math.max(1, start + 1)),
            };
        }
        return { start, end };
    }, [orderedCommits.length, scrollTop, viewportHeight]);

    const visibleCommits = useMemo(
        () => orderedCommits.slice(visibleRange.start, visibleRange.end),
        [orderedCommits, visibleRange.end, visibleRange.start],
    );

    useEffect(() => {
        // Report the rendered range (visible rows plus eight rows on either side).
        // The host cancels the previous scan immediately and debounces the next one.
        onPipelineCommitsChange?.(viewportHeight > 0
                ? visibleCommits.map(({ repoRoot, hash }) => ({ repoRoot, hash }))
                : []);
    }, [visibleCommits, viewportHeight, onPipelineCommitsChange]);

    useEffect(() => () => {
        onPipelineCommitsChange?.([]);
    }, [onPipelineCommitsChange]);

    useEffect(() => {
        maybeLoadMore(visibleRange.end);
    }, [maybeLoadMore, visibleRange.end]);

    useLayoutEffect(() => {
        if (scrollToTopSignal === undefined) return;
        const viewport = viewportRef.current;
        if (!viewport) return;

        viewport.scrollTop = 0;
        setScrollTop(0);
    }, [scrollToTopSignal]);

    useEffect(() => {
        if (!revealHash) return;
        const viewport = viewportRef.current;
        if (!viewport) return;
        const index = orderedCommits.findIndex((commit) => commit.hash === revealHash);
        if (index < 0) return;

        const targetTop =
            index === 0
                ? 0
                : Math.max(0, index * ROW_HEIGHT - (viewport.clientHeight - ROW_HEIGHT) / 2);
        viewport.scrollTop = targetTop;
        setScrollTop(targetTop);
    }, [orderedCommits, revealHash]);

    return (
        <div style={ROOT_STYLE}>
            <style>{`@keyframes intelligit-pipeline-spin { to { transform: rotate(360deg); } }
                .intelligit-pipeline-running { animation: intelligit-pipeline-spin 1s linear infinite; }
                @media (prefers-reduced-motion: reduce) { .intelligit-pipeline-running { animation: none; } }`}</style>
            <div style={FILTER_BAR_STYLE}>
                {hasRepositoryRail && onChooseProjectFilter ? (
                    <button type="button" aria-label="Filter commit history by project"
                        title={`Filter commit history by project: ${projectLabel}`} onClick={onChooseProjectFilter}
                        style={{ ...BRANCH_SCOPE_STYLE, display: "inline-flex", alignItems: "center", gap: 6,
                            maxWidth: 240, minWidth: 38, height: 24, padding: "2px 8px", borderRadius: 5,
                            border: "1px solid var(--vscode-dropdown-border, var(--vscode-panel-border))",
                            background: "transparent", color: "var(--vscode-dropdown-foreground)", cursor: "pointer" }}>
                        <LuFolderGit2 size={14} style={{ flexShrink: 0 }} />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{projectLabel}</span>
                        <LuChevronDown size={12} style={{ flexShrink: 0 }} />
                    </button>
                ) : showRepositoryScope && repository !== undefined && (
                    <span
                        style={{ ...BRANCH_SCOPE_STYLE, maxWidth: hasRepositoryRail ? 240 : 160, display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600, color: "var(--vscode-foreground)" }}
                        title={
                            repository
                                ? `Repository: ${repository.relativePath ?? repository.root}`
                                : "No repository selected"
                        }
                    >
                        <LuFolderGit2 size={14} style={{ flexShrink: 0, color: repository?.color }} />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                            {repository?.name ?? "No repository"}
                        </span>
                    </span>
                )}
                {onChooseBranchFilter ? (
                    <button
                        type="button"
                        aria-label="Filter commits by branch"
                        title={`Filter commits by branch: ${selectedBranch ?? "All branches"}`}
                        onClick={onChooseBranchFilter}
                        style={{
                            ...BRANCH_SCOPE_STYLE,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            minWidth: 80,
                            height: 24,
                            maxWidth: 240,
                            flexShrink: 1,
                            background: "transparent",
                            color: "var(--vscode-dropdown-foreground)",
                            border: "1px solid color-mix(in srgb, var(--vscode-focusBorder) 35%, transparent)",
                            borderRadius: 5,
                            padding: "2px 8px",
                            cursor: "pointer",
                        }}
                    >
                        <LuGitBranch size={13} style={{ flexShrink: 0, color: "var(--vscode-textLink-foreground)" }} />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                            {selectedBranch ?? "All branches"}
                        </span>
                        <LuChevronDown size={12} style={{ flexShrink: 0 }} />
                    </button>
                ) : showBranchScope && (
                    <span
                        style={BRANCH_SCOPE_STYLE}
                        title={
                            selectedBranch ? `Branch: ${selectedBranch}` : "Branch: All branches"
                        }
                    >
                        Branch: {selectedBranch ?? "All branches"}
                    </span>
                )}
                {selectedBranch && onClearBranchFilter && (
                    <button
                        type="button"
                        aria-label="Clear branch filter"
                        title="Show all branches"
                        onClick={onClearBranchFilter}
                        style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                            width: 18,
                            height: 18,
                            padding: 0,
                            border: "none",
                            borderRadius: 3,
                            background: "transparent",
                            color: "var(--vscode-descriptionForeground)",
                            cursor: "pointer",
                        }}
                    >
                        <LuX size={14} />
                    </button>
                )}
                <div className="intelligit-search-field" style={FILTER_INPUT_WRAP_STYLE}>
                    <LuSearch size={14} style={FILTER_ICON_STYLE} />
                    <input
                        type="text"
                        aria-label="Search commits"
                        placeholder="Text or hash"
                        value={filterText}
                        onChange={(event) => onFilterText(event.target.value)}
                        style={FILTER_INPUT_STYLE}
                    />
                    {filterText.length > 0 && (
                        <button
                            type="button"
                            aria-label="Clear commit search"
                            title="Clear"
                            onClick={() => onFilterText("")}
                            style={FILTER_CLEAR_BUTTON_STYLE}
                        >
                            <LuX size={12} />
                        </button>
                    )}
                </div>
            </div>

            <div style={{ ...headerRowStyle(headerGraphWidth), paddingRight: ROW_SIDE_PADDING + scrollbarWidth }}>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{showMessageHeader ? "Commit" : null}</span>
                <span data-column-header="author" style={{ width: AUTHOR_COL_WIDTH, marginLeft: META_COL_GAP, flexShrink: 0 }}>Author</span>
                <span data-column-header="date" style={{ width: DATE_COL_WIDTH, marginLeft: META_COL_GAP, flexShrink: 0 }}>Date</span>
                <span data-column-header="hash" style={{ width: HASH_COL_WIDTH, marginLeft: META_COL_GAP, flexShrink: 0 }}>Hash</span>
                {showPipelineColumn && (
                    <span style={{ width: 22, marginLeft: 2, textAlign: "center", flexShrink: 0 }} title="Pipeline / checks">CI</span>
                )}
            </div>

            <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
                {initialHistoryPending && repository !== null && (
                    <div className="intelligit-initial-loading" role="status">{COMMIT_HISTORY_LOADING}</div>
                )}
                <div
                    ref={viewportRef}
                    data-testid="commit-list-viewport"
                    style={SCROLL_VIEWPORT_STYLE}
                    onScroll={handleScroll}
                >
                    <div style={contentContainerStyle(orderedCommits.length + (hasMore ? 1 : 0))}>
                        <canvas ref={canvasRef} style={CANVAS_STYLE} />

                        {hasRepositoryRail && (
                            <div
                                style={{
                                    position: "absolute",
                                    left: 0,
                                    top: 0,
                                    transform: `translateY(${visibleRange.start * ROW_HEIGHT}px)`,
                                    width: repoRailWidth,
                                    zIndex: 3,
                                }}
                            >
                                {visibleCommits.map((commit, offset) => {
                                    const repo = repositoryLookup.get(commit.repoRoot);
                                    const top = offset * ROW_HEIGHT;
                                    return (
                                        <button
                                            key={`repo-rail:${commit.repoRoot}:${commit.hash}:${top}`}
                                            type="button"
                                            title={repo?.root ?? commit.repoRoot}
                                            onClick={onToggleRepoRail}
                                            style={{
                                                position: "absolute",
                                                left: 0,
                                                top,
                                                width: repoRailWidth,
                                                height: ROW_HEIGHT,
                                                border: "none",
                                                borderRight: "1px solid rgba(255,255,255,0.08)",
                                                borderLeft: `${railExpanded ? 2 : 4}px solid ${repo?.color ?? "#666"}`,
                                                background: railExpanded
                                                    ? PANEL_SURFACE
                                                    : "transparent",
                                                color: "var(--vscode-foreground)",
                                                padding: railExpanded ? "0 8px" : 0,
                                                textAlign: "left",
                                                overflow: "hidden",
                                                cursor: "pointer",
                                            }}
                                        >
                                            {railExpanded && (
                                                <span
                                                    style={{
                                                        display: "block",
                                                        overflow: "hidden",
                                                        textOverflow: "ellipsis",
                                                        whiteSpace: "nowrap",
                                                        fontSize: "11px",
                                                        fontWeight: 500,
                                                    }}
                                                >
                                                    {repo?.name ?? commit.repoId}
                                                </span>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {repository === null && orderedCommits.length === 0 && (
                            <div
                                style={{
                                    ...LOADING_MORE_STYLE,
                                    position: "absolute",
                                    left: 0,
                                    right: 0,
                                    top: 0,
                                }}
                            >
                                No git repository found in this workspace.
                            </div>
                        )}

                        <div
                            style={{
                                position: "absolute",
                                left: 0,
                                right: 0,
                                top: 0,
                                transform: `translateY(${visibleRange.start * ROW_HEIGHT}px)`,
                                zIndex: 2,
                            }}
                        >
                            {visibleCommits.map((commit, offset) => {
                                const idx = visibleRange.start + offset;
                                const messageIndent = Math.min(graphWidth, Math.max(
                                    graphTextFloor, graphRows[idx]?.occupiedWidth ?? 40,
                                ));
                                // Use this row's occupied lanes, not the widest graph elsewhere in history.
                                const showMessage = viewportWidth === 0 || viewportWidth - repoRailWidth - messageIndent - metadataWidth - 6 >= MIN_MESSAGE_WIDTH;
                                const isCurrentBranchCommit = currentBranchCommitKeys.has(
                                    commitGraphKey(commit.repoRoot, commit.hash),
                                );
                                return (
                                    <div
                                        key={`${commit.repoRoot}:${commit.hash}:${idx}`}
                                        style={{
                                            height: ROW_HEIGHT,
                                            background: isCurrentBranchCommit
                                                ? CURRENT_BRANCH_ROW_BACKGROUND
                                                : "transparent",
                                        }}
                                    >
                                        <CommitRow
                                            commit={commit}
                                            rowLeftOffset={repoRailWidth}
                                            showMessage={showMessage}
                                            messageIndent={messageIndent}
                                            isSelected={
                                                selection
                                                    ? selection.includes(commit.hash)
                                                    : selectedHash === commit.hash
                                            }
                                            isUnpushed={isUnpushedCommit(commit.hash)}
                                            laneColor={graphRows[idx]?.nodeColor}
                                            showPipeline={showPipelineColumn}
                                            pipeline={pipelineStatuses?.[commitGraphKey(commit.repoRoot, commit.hash)]}
                                            onSelect={handleRowSelect}
                                            onContextMenu={handleRowContextMenu}
                                        />
                                    </div>
                                );
                            })}
                        </div>

                        <div
                            style={{
                                position: "absolute",
                                left: repoRailWidth,
                                top: 0,
                                width: graphWidth,
                                overflow: "hidden",
                                height: orderedCommits.length * ROW_HEIGHT,
                                zIndex: 5,
                                pointerEvents: "none",
                            }}
                        >
                            {visibleArrowMarkers
                                .filter(
                                    (arrow) =>
                                        arrow.rowIndex >= visibleRange.start &&
                                        arrow.rowIndex < visibleRange.end,
                                )
                                .map((arrow) => {
                                    const targetCommit = commitByHash.get(arrow.targetHash);
                                    const buttonSize = 18;
                                    const left =
                                        (arrow.position * LANE_WIDTH + LANE_WIDTH / 2) -
                                        buttonSize / 2;
                                    const top =
                                        arrow.rowIndex * ROW_HEIGHT +
                                        ROW_HEIGHT * (arrow.direction === "down" ? 0.66 : 0.34) -
                                        buttonSize / 2;
                                    return (
                                        <button
                                            key={`arrow:${arrow.direction}:${arrow.rowIndex}:${arrow.edgeId}`}
                                            type="button"
                                            aria-label={
                                                targetCommit
                                                    ? `Jump to '${targetCommit.shortHash} ${targetCommit.message}'`
                                                    : `Load and jump to '${arrow.targetHash.slice(0, 8)}'`
                                            }
                                            onMouseEnter={() =>
                                                targetCommit
                                                    ? jumpDelay.show(() => setJumpTooltip({
                                                          targetHash: arrow.targetHash,
                                                          left: repoRailWidth + left + buttonSize + 6,
                                                          top: top - 4,
                                                      }))
                                                    : undefined
                                            }
                                            onMouseLeave={hideJumpTooltip}
                                            onPointerDown={hideJumpTooltip}
                                            onContextMenu={hideJumpTooltip}
                                            onClick={(event) => {
                                                event.preventDefault();
                                                event.stopPropagation();
                                                if (targetCommit) {
                                                    handleJumpNavigate(
                                                        arrow.targetHash,
                                                        arrow.targetRowIndex,
                                                    );
                                                    return;
                                                }
                                                onRevealCommit?.(arrow.targetHash);
                                            }}
                                            style={{
                                                position: "absolute",
                                                left,
                                                top,
                                                width: buttonSize,
                                                height: buttonSize,
                                                border: "none",
                                                padding: 0,
                                                background: "transparent",
                                                color: arrow.color,
                                                cursor: "pointer",
                                                pointerEvents: "auto",
                                            }}
                                        >
                                            <svg
                                                width={buttonSize}
                                                height={buttonSize}
                                                viewBox="0 0 18 18"
                                                fill="none"
                                                aria-hidden="true"
                                                style={{
                                                    transform:
                                                        arrow.direction === "up"
                                                            ? "rotate(180deg)"
                                                            : "none",
                                                }}
                                            >
                                                <path
                                                    d="M9 2.5V13"
                                                    stroke="currentColor"
                                                    strokeWidth="2.4"
                                                    strokeLinecap="round"
                                                />
                                                <path
                                                    d="M4.5 8.5L9 13L13.5 8.5"
                                                    stroke="currentColor"
                                                    strokeWidth="2.4"
                                                    strokeLinecap="round"
                                                    strokeLinejoin="round"
                                                />
                                            </svg>
                                        </button>
                                    );
                                })}
                        </div>

                        {hasMore && (
                            <div
                                style={{
                                    ...LOADING_MORE_STYLE,
                                    position: "absolute",
                                    left: 0,
                                    right: 0,
                                    top: orderedCommits.length * ROW_HEIGHT,
                                }}
                            >
                                Loading more...
                            </div>
                        )}

                        {jumpTooltip && jumpTargetCommit && (
                            <TooltipSurface
                                style={{
                                    position: "absolute",
                                    left: jumpTooltip.left,
                                    top: jumpTooltip.top,
                                    zIndex: 8,
                                    pointerEvents: "none",
                                    maxWidth: 320,

                                    whiteSpace: "normal",
                                    wordBreak: "break-word",
                                }}
                            >
                                <div
                                    style={{
                                        opacity: 0.7,
                                        fontFamily: "var(--vscode-editor-font-family, monospace)",
                                        marginBottom: 2,
                                    }}
                                >
                                    {jumpTargetCommit.shortHash}
                                </div>
                                <div>{jumpTargetCommit.message}</div>
                            </TooltipSurface>
                        )}
                    </div>
                </div>

                {hasRepositoryRail && (
                    <button
                        type="button"
                        aria-label={
                            repoRailExpanded ? "Collapse repository rail" : "Expand repository rail"
                        }
                        title={
                            repoRailExpanded ? "Collapse repository rail" : "Expand repository rail"
                        }
                        onClick={onToggleRepoRail}
                        style={{
                            position: "absolute",
                            left: 0,
                            bottom: 8,
                            width: repoRailExpanded ? 22 : repoRailWidth,
                            height: 22,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            padding: 0,
                            border: "none",
                            borderRadius: 4,
                            background: "rgba(255,255,255,0.06)",
                            color: "var(--vscode-foreground)",
                            zIndex: 4,
                            cursor: "pointer",
                        }}
                    >
                        {repoRailExpanded ? (
                            <LuPanelLeftClose size={12} />
                        ) : (
                            <LuPanelLeftOpen size={12} />
                        )}
                    </button>
                )}
            </div>

            {contextMenu && (
                <ContextMenu
                    x={contextMenu.x}
                    y={contextMenu.y}
                    items={
                        selectedCommits.length > 1
                            ? [
                                  {
                                      label: `Squash ${selectedCommits.length} Commits...`,
                                      action: "squashCommits",
                                      disabled:
                                          !canSquashSelection ||
                                          selectedCommits.some(
                                              (commit) =>
                                                  !isUnpushedCommit(commit.hash) ||
                                                  commit.parentHashes.length !== 1 ||
                                                  commit.repoRoot !== contextMenu.commit.repoRoot,
                                          ),
                                  },
                              ]
                            : getCommitMenuItems(
                                  contextMenu.commit,
                                  isUnpushedCommit(contextMenu.commit.hash),
                                  currentCommitRefs.some(ref => ref.repoRoot === contextMenu.commit.repoRoot &&
                                      (ref.hash === contextMenu.commit.hash || ref.hash === contextMenu.commit.shortHash)),
                              )
                    }
                    onSelect={handleContextMenuAction}
                    onClose={closeContextMenu}
                    minWidth={280}
                />
            )}
        </div>
    );
}
