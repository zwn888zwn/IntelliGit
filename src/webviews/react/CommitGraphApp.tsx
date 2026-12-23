import "./shared/initTooltips";
// React app for the bottom-panel commit graph webview.
// Layout: [BranchColumn (resizable)] | [drag-handle] | [CommitList + search bar] | [drag-handle] | [CommitInfoPane].
// Branch filtering from the inline branch tree posts back to the extension host.

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createRoot } from "react-dom/client";
import { ChakraProvider } from "@chakra-ui/react";
import { BranchColumn } from "./BranchColumn";
import { BatchWorktreeDialog } from "./branch-column/components/BatchWorktreeDialog";
import { EditHistoryDialog } from "./commit-list/EditHistoryDialog";
import { CommitList } from "./CommitList";
import { fitGraphPaneWidths } from "./commit-list/panelLayout";
import type {
    Branch,
    Commit,
    CommitDetail,
    GitTag,
    GitWorktree,
    HistoryFilters,
    PipelineStatus,
    RepositoryContextInfo,
    ThemeFolderIconMap,
    ThemeIconFont,
    ThemeTreeIcon,
} from "../../types";
import type {
    BranchAction,
    BranchPopupAction,
    CommitAction,
    CommitGraphOutbound,
    CommitGraphInbound,
    BatchWorktreeResult,
    CreateWorktreePayload,
    OpenWorktreeDialogPayload,
    WorktreeGroups, WorktreePathPayload,
} from "./commitGraphTypes";
import { getVsCodeApi } from "./shared/vscodeApi";
import theme from "./commit-panel/theme";
import { CommitInfoPane } from "./commit-info/CommitInfoPane";
import { ThemeIconFontFaces } from "./shared/components";
import { GRAPH_PANEL_CSS, PANEL_SURFACE } from "./shared/panelStyles";

const vscode = getVsCodeApi<CommitGraphOutbound, unknown>();
const MIN_BRANCH_WIDTH = 80;
const MAX_BRANCH_WIDTH = 500;
const DEFAULT_BRANCH_WIDTH = 260;
const MIN_INFO_WIDTH = 120;
const MAX_INFO_WIDTH = 760;
const DEFAULT_INFO_WIDTH = 330;

function useColumnDrag(
    width: number,
    setWidth: React.Dispatch<React.SetStateAction<number>>,
    min: number,
    max: number,
    invert: boolean,
): (e: React.MouseEvent) => void {
    const draggingRef = useRef(false);
    const moveRef = useRef<((ev: MouseEvent) => void) | null>(null);
    const upRef = useRef<(() => void) | null>(null);
    const widthRef = useRef(width);
    widthRef.current = width;

    useEffect(() => {
        return () => {
            if (draggingRef.current) {
                if (moveRef.current) document.removeEventListener("mousemove", moveRef.current);
                if (upRef.current) document.removeEventListener("mouseup", upRef.current);
                document.body.style.cursor = "";
                document.body.style.userSelect = "";
                draggingRef.current = false;
            }
        };
    }, []);

    return useCallback(
        (e: React.MouseEvent) => {
            e.preventDefault();
            draggingRef.current = true;
            const startX = e.clientX;
            const startWidth = widthRef.current;

            const onMouseMove = (ev: MouseEvent) => {
                if (!draggingRef.current) return;
                const delta = invert ? startX - ev.clientX : ev.clientX - startX;
                setWidth(Math.max(min, Math.min(max, startWidth + delta)));
            };

            const onMouseUp = () => {
                draggingRef.current = false;
                moveRef.current = null;
                upRef.current = null;
                document.removeEventListener("mousemove", onMouseMove);
                document.removeEventListener("mouseup", onMouseUp);
                document.body.style.cursor = "";
                document.body.style.userSelect = "";
            };

            moveRef.current = onMouseMove;
            upRef.current = onMouseUp;
            document.addEventListener("mousemove", onMouseMove);
            document.addEventListener("mouseup", onMouseUp);
            document.body.style.cursor = "col-resize";
            document.body.style.userSelect = "none";
        },
        [setWidth, min, max, invert],
    );
}

function App(): React.ReactElement {
    const panelRef = useRef<HTMLDivElement>(null);
    const [panelWidth, setPanelWidth] = useState(0);
    useEffect(() => {
        const panel = panelRef.current;
        if (!panel) return;
        const measure = () => setPanelWidth(panel.clientWidth);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(panel);
        return () => observer.disconnect();
    }, []);
    const [initialHistoryPending, setInitialHistoryPending] = useState(true);
    const [commits, setCommits] = useState<Commit[]>([]);
    const [pipelineStatuses, setPipelineStatuses] = useState<Record<string, PipelineStatus | undefined>>({});
    const handlePipelineCommitsChange = useCallback((commits: Array<{ repoRoot: string; hash: string }>) => {
        vscode.postMessage({ type: "setPipelineCommits", commits });
    }, []);
    const [branches, setBranches] = useState<Branch[]>([]);
    const [repositoryBranches, setRepositoryBranches] = useState<Record<string, Branch[]>>({});
    const [repositoryTags, setRepositoryTags] = useState<Record<string, GitTag[]>>({});
    const [repositoryWorktrees, setRepositoryWorktrees] = useState<Record<string, GitWorktree[]>>({});
    const [historyRoots, setHistoryRoots] = useState<string[] | null>(null);
    const [repositories, setRepositories] = useState<RepositoryContextInfo[]>([]);
    const [repository, setRepository] = useState<RepositoryContextInfo | null>();
    const [selectedHash, setSelectedHash] = useState<string | null>(null);
    const [revealHash, setRevealHash] = useState<string | null>(null);
    const [scrollToTopSignal, setScrollToTopSignal] = useState(0);
    const [selectedBranch, setSelectedBranch] = useState<string | null>(null);
    const [filteredBranch, setFilteredBranch] = useState<string | null>(null);
    const [hasMore, setHasMore] = useState(false);
    const [filterText, setFilterText] = useState("");
    const [filters, setFilters] = useState<HistoryFilters>({});
    const [authors, setAuthors] = useState<string[]>();
    const [authorsError, setAuthorsError] = useState<string>();
    const [selectedDetail, setSelectedDetail] = useState<CommitDetail | null>(null);
    const [branchFolderIcon, setBranchFolderIcon] = useState<ThemeTreeIcon | undefined>(undefined);
    const [branchFolderExpandedIcon, setBranchFolderExpandedIcon] = useState<
        ThemeTreeIcon | undefined
    >(undefined);
    const [commitFolderIcon, setCommitFolderIcon] = useState<ThemeTreeIcon | undefined>(undefined);
    const [commitFolderExpandedIcon, setCommitFolderExpandedIcon] = useState<
        ThemeTreeIcon | undefined
    >(undefined);
    const [commitFolderIconsByName, setCommitFolderIconsByName] = useState<
        ThemeFolderIconMap | undefined
    >(undefined);
    const [branchFolderIconsByName, setBranchFolderIconsByName] = useState<
        ThemeFolderIconMap | undefined
    >(undefined);
    const [batchDialog, setBatchDialog] = useState<Extract<CommitGraphInbound, { type: "openBatchWorktrees" }>>();
    const [batchBusy, setBatchBusy] = useState(false);
    const [batchResult, setBatchResult] = useState<BatchWorktreeResult>();
    const [historyEdit, setHistoryEdit] = useState<Extract<CommitGraphInbound, { type: "editHistory" }>>();
    const [branchPopupRequest, setBranchPopupRequest] = useState<{ seq: number } | null>(null);
    const [worktreeDialog, setWorktreeDialog] = useState<OpenWorktreeDialogPayload | null>(null);
    const [worktreesDialogScope, setWorktreesDialogScope] = useState<{ repoRoot?: string; groups?: WorktreeGroups } | null>(
        null,
    );
    const [worktreeLocationSelection, setWorktreeLocationSelection] = useState<{
        seq: number;
        location: string;
    } | null>(null);
    const [worktreeCreateError, setWorktreeCreateError] = useState<{
        success: false;
        message: string;
    } | null>(null);
    const [worktreeDeleteResult, setWorktreeDeleteResult] = useState<
        | { seq: number; success: true; path: string }
        | { seq: number; success: false; message: string }
        | null
    >(null);
    const [iconFonts, setIconFonts] = useState<ThemeIconFont[]>([]);
    const [branchWidth, setBranchWidth] = useState(() => {
        try {
            const w = (vscode.getState() as Record<string, unknown> | undefined)?.branchWidth;
            return typeof w === "number" ? w : DEFAULT_BRANCH_WIDTH;
        } catch {
            return DEFAULT_BRANCH_WIDTH;
        }
    });
    const [infoWidth, setInfoWidth] = useState(() => {
        try {
            const w = (vscode.getState() as Record<string, unknown> | undefined)?.infoWidth;
            return typeof w === "number" ? w : DEFAULT_INFO_WIDTH;
        } catch {
            return DEFAULT_INFO_WIDTH;
        }
    });
    const [repoRailExpanded, setRepoRailExpanded] = useState(() => {
        try {
            const value = (vscode.getState() as Record<string, unknown> | undefined)?.repoRailExpanded;
            return typeof value === "boolean" ? value : false;
        } catch {
            return false;
        }
    });
    const [unpushedHashes, setUnpushedHashes] = useState<Set<string>>(new Set());
    const loadingMore = useRef(false);
    const selectedHashRef = useRef<string | null>(null);
    const pendingRevealHash = useRef<string | null>(null);
    const pendingScrollToTop = useRef(false);
    const preserveSelectedBranchOnReveal = useRef(false);
    const fittedWidths = fitGraphPaneWidths(panelWidth, branchWidth, infoWidth);
    const onDividerMouseDown = useColumnDrag(
        fittedWidths.branch,
        setBranchWidth,
        MIN_BRANCH_WIDTH,
        MAX_BRANCH_WIDTH,
        false,
    );
    const onInfoDividerMouseDown = useColumnDrag(
        fittedWidths.info,
        setInfoWidth,
        MIN_INFO_WIDTH,
        MAX_INFO_WIDTH,
        true,
    );
    const currentCommitRefs = useMemo(() => {
        const refsByRepo = new Map<string, string>();
        for (const commit of commits) {
            if (commit.refs.some((ref) => ref === "HEAD" || ref.startsWith("HEAD ->"))) {
                refsByRepo.set(commit.repoRoot, commit.hash);
            }
        }
        const currentBranch = branches.find((branch) => branch.isCurrent);
        if (currentBranch && repository?.root) {
            refsByRepo.set(repository.root, currentBranch.hash);
        }
        return Array.from(refsByRepo, ([repoRoot, hash]) => ({ repoRoot, hash }));
    }, [branches, commits, repository?.root]);

    const findCommitByHash = useCallback(
        (items: Commit[], hash: string): Commit | null => {
            const normalizedHash = hash.trim().toLowerCase();
            if (!normalizedHash) return null;
            return (
                items.find((commit) => {
                    const fullHash = commit.hash.toLowerCase();
                    const shortHash = commit.shortHash.toLowerCase();
                    return (
                        fullHash === normalizedHash ||
                        shortHash === normalizedHash ||
                        fullHash.startsWith(normalizedHash) ||
                        shortHash.startsWith(normalizedHash)
                    );
                }) ?? null
            );
        },
        [],
    );

    useEffect(() => {
        const handler = (event: MessageEvent<CommitGraphInbound>) => {
            const data = event.data;
            switch (data.type) {
                case "editHistory":
                    setHistoryEdit(data);
                    break;
                case "closeHistoryEdit":
                    setHistoryEdit(undefined);
                    break;
                case "setPipelineStatuses": {
                    setPipelineStatuses((previous) => {
                        const next = data.reset ? {} : { ...previous };
                        for (const item of data.statuses) {
                            next[`${item.repoRoot}\u0000${item.hash}`] = item.pipeline;
                        }
                        return next;
                    });
                    break;
                }
                case "loadCommits":
                    setInitialHistoryPending(false);
                    loadingMore.current = false;
                    if (data.append) {
                        setCommits((prev) => [...prev, ...data.commits]);
                    } else {
                        setCommits(data.commits);
                        const pendingHash = pendingRevealHash.current;
                        const targetCommit = pendingHash
                            ? findCommitByHash(data.commits, pendingHash)
                            : null;
                        const previousSelectedCommit = selectedHashRef.current
                            ? findCommitByHash(data.commits, selectedHashRef.current)
                            : null;
                        const nextSelectedCommit = targetCommit ?? previousSelectedCommit;
                        if (nextSelectedCommit) {
                            selectedHashRef.current = nextSelectedCommit.hash;
                            setSelectedHash(nextSelectedCommit.hash);
                            vscode.postMessage({
                                type: "selectCommit",
                                hash: nextSelectedCommit.hash,
                                repoRoot: nextSelectedCommit.repoRoot,
                            });
                        } else {
                            selectedHashRef.current = null;
                            setSelectedHash(null);
                            setSelectedDetail(null);
                            setCommitFolderIcon(undefined);
                            setCommitFolderExpandedIcon(undefined);
                            setCommitFolderIconsByName(undefined);
                        }
                        if (pendingHash && !targetCommit) {
                            pendingRevealHash.current = null;
                            preserveSelectedBranchOnReveal.current = false;
                            setSelectedBranch(null);
                            setRevealHash(null);
                            setScrollToTopSignal((value) => value + 1);
                        }
                        if (pendingScrollToTop.current) {
                            setScrollToTopSignal((value) => value + 1);
                            pendingScrollToTop.current = false;
                        }
                    }
                    setHasMore(data.hasMore);
                    setUnpushedHashes(new Set(data.unpushedHashes ?? []));
                    break;
                case "setBranches":
                    setBranches(data.branches);
                    setBranchFolderIcon(data.folderIcon);
                    setBranchFolderExpandedIcon(data.folderExpandedIcon);
                    setBranchFolderIconsByName(data.folderIconsByName);
                    if (data.iconFonts) setIconFonts(data.iconFonts);
                    break;
                case "setRepositoryContext":
                    setRepository(data.repository);
                    break;
                case "setHistoryProjects":
                    setHistoryRoots(data.roots);
                    break;
                case "setRepositories":
                    setRepositories(data.repositories);
                    break;
                case "setRepositoryBranches":
                    setRepositoryBranches(data.branchesByRoot);
                    break;
                case "setRepositoryTags":
                    setRepositoryTags(data.tagsByRoot);
                    break;
                case "setRepositoryWorktrees":
                    setRepositoryWorktrees(data.worktreesByRoot);
                    break;
                case "setSelectedBranch":
                    setFilteredBranch(data.branch ?? null);
                    if (
                        data.branch === null &&
                        preserveSelectedBranchOnReveal.current &&
                        pendingRevealHash.current
                    ) {
                        break;
                    }
                    pendingRevealHash.current = null;
                    setRevealHash(null);
                    pendingScrollToTop.current = true;
                    setSelectedBranch(data.branch ?? null);
                    break;
                case "setHistoryAuthors":
                    setAuthors(data.authors);
                    setAuthorsError(data.error);
                    break;
                case "setHistoryFilters":
                    setFilters(data.filters);
                    pendingRevealHash.current = null;
                    setRevealHash(null);
                    pendingScrollToTop.current = true;
                    break;
                case "setFilterText":
                    setFilterText(data.text);
                    break;
                case "openBranchPopup":
                    setBranchPopupRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1 }));
                    break;
                case "openWorktreesDialog":
                    setWorktreesDialogScope({ repoRoot: data.repoRoot, groups: data.groups });
                    setWorktreeDeleteResult(null);
                    break;
                case "openBatchWorktrees":
                    setWorktreesDialogScope(null);
                    setBatchDialog(data);
                    setBatchResult(undefined);
                    setBatchBusy(false);
                    break;
                case "batchWorktreeResult":
                    setBatchResult(data.result);
                    setBatchBusy(false);
                    if (data.result.opened) setBatchDialog(undefined);
                    break;
                case "openWorktreeDialog":
                    setWorktreeDialog(data.payload);
                    setWorktreesDialogScope(null);
                    setWorktreeDeleteResult(null);
                    setWorktreeLocationSelection(null);
                    setWorktreeCreateError(null);
                    break;
                case "worktreeLocationSelected":
                    setWorktreeLocationSelection((prev) => ({
                        seq: (prev?.seq ?? 0) + 1,
                        location: data.location,
                    }));
                    break;
                case "worktreeCreateResult":
                    if (data.success) {
                        setWorktreeDialog(null);
                        setWorktreeCreateError(null);
                    } else {
                        setWorktreeCreateError(data);
                    }
                    break;
                case "worktreeDeleteResult":
                    setWorktreeDeleteResult((prev) =>
                        data.success
                            ? {
                                  seq: (prev?.seq ?? 0) + 1,
                                  success: true,
                                  path: data.path,
                              }
                            : {
                                  seq: (prev?.seq ?? 0) + 1,
                                  success: false,
                                  message: data.message,
                              },
                    );
                    break;
                case "setCommitDetail":
                    setSelectedDetail(data.detail);
                    setCommitFolderIcon(data.folderIcon);
                    setCommitFolderExpandedIcon(data.folderExpandedIcon);
                    setCommitFolderIconsByName(data.folderIconsByName);
                    if (data.iconFonts) setIconFonts(data.iconFonts);
                    break;
                case "clearCommitDetail":
                    setSelectedDetail(null);
                    setCommitFolderIcon(undefined);
                    setCommitFolderExpandedIcon(undefined);
                    setCommitFolderIconsByName(undefined);
                    break;
                case "revealCommit":
                    preserveSelectedBranchOnReveal.current = false;
                    pendingRevealHash.current = null;
                    selectedHashRef.current = data.hash;
                    setSelectedHash(data.hash);
                    if (data.repoRoot) {
                        vscode.postMessage({ type: "selectCommit", hash: data.hash, repoRoot: data.repoRoot });
                    }
                    setRevealHash(data.hash);
                    break;
                case "loadError":
                    setInitialHistoryPending(false);
                    preserveSelectedBranchOnReveal.current = false;
                    if (!loadingMore.current) {
                        setCommits([]);
                    }
                    loadingMore.current = false;
                    setHasMore(false);
                    console.error("[IntelliGit] Load error:", data.message);
                    break;
                case "error":
                    console.error("[IntelliGit] Extension error:", data);
                    break;
            }
        };

        window.addEventListener("message", handler);
        vscode.postMessage({ type: "ready" });
        return () => window.removeEventListener("message", handler);
    }, [findCommitByHash]);

    useEffect(() => {
        try {
            const prev = (vscode.getState() ?? {}) as Record<string, unknown>;
            vscode.setState({ ...prev, branchWidth, infoWidth, repoRailExpanded });
        } catch {
            /* ignore persistence errors */
        }
    }, [branchWidth, infoWidth, repoRailExpanded]);

    const handleSelectCommit = useCallback((hash: string) => {
        const selectedCommit = commits.find((commit) => commit.hash === hash) ?? null;
        if (!selectedCommit) return;
        selectedHashRef.current = hash;
        setSelectedHash(hash);
        setRevealHash(null);
        vscode.postMessage({ type: "selectCommit", hash, repoRoot: selectedCommit.repoRoot });
    }, [commits]);

    const handleRevealCommit = useCallback((hash: string) => {
        pendingRevealHash.current = hash;
        const selectedCommit = findCommitByHash(commits, hash);
        if (selectedCommit) {
            vscode.postMessage({
                type: "selectCommit",
                hash: selectedCommit.hash,
                repoRoot: selectedCommit.repoRoot,
            });
        }
        selectedHashRef.current = hash;
        setSelectedHash(hash);
        setRevealHash(hash);
        vscode.postMessage({ type: "revealCommit", hash });
    }, [commits, findCommitByHash]);

    const handleFilterText = useCallback((text: string) => {
        setFilterText(text);
        if (text.length > 0 && text.length < 3 && filterText.length < 3) return;
        loadingMore.current = false;
        pendingScrollToTop.current = true;
        vscode.postMessage({ type: "filterText", text: text.length < 3 ? "" : text });
    }, [filterText]);

    const handleLoadMore = useCallback(() => {
        if (loadingMore.current) return;
        loadingMore.current = true;
        vscode.postMessage({ type: "loadMore" });
    }, []);

    const handleSelectBranch = useCallback((name: string | null, hash?: string) => {
        loadingMore.current = false;
        if (hash) {
            setSelectedBranch(name);
            preserveSelectedBranchOnReveal.current = true;
            handleRevealCommit(hash);
            return;
        }
        setSelectedBranch(name);
        setFilteredBranch(name);
        pendingRevealHash.current = null;
        preserveSelectedBranchOnReveal.current = false;
        setRevealHash(null);
        if (name === null) {
            pendingScrollToTop.current = true;
        }
        vscode.postMessage({ type: "filterBranch", branch: name });
    }, [handleRevealCommit]);

    const handleBranchAction = useCallback((
        action: BranchAction,
        branchName: string,
        repoRoot?: string,
        allRepositories?: boolean,
    ) => {
        vscode.postMessage({ type: "branchAction", action, branchName, repoRoot, allRepositories });
    }, []);

    const handleBranchPopupAction = useCallback(
        (action: BranchPopupAction, root?: string, refName?: string, allRepositories?: boolean) => {
            vscode.postMessage({
                type: "branchPopupAction",
                action,
                root,
                refName,
                allRepositories,
            });
        },
        [],
    );

    const handleChooseWorktreeLocation = useCallback((currentLocation: string) => {
        vscode.postMessage({ type: "chooseWorktreeLocation", currentLocation });
    }, []);

    const handleCreateWorktree = useCallback((payload: CreateWorktreePayload) => {
        setWorktreeCreateError(null);
        vscode.postMessage({ type: "createWorktree", payload });
    }, []);

    const handleOpenWorktree = useCallback((payload: WorktreePathPayload) => {
        vscode.postMessage({ type: "openWorktree", payload });
    }, []);

    const handleDeleteWorktree = useCallback((payload: WorktreePathPayload) => {
        vscode.postMessage({ type: "deleteWorktree", payload });
    }, []);

    const handleCommitAction = useCallback(
        (action: CommitAction, hash: string, hashes?: string[]) => {
            const commit = commits.find((item) => item.hash === hash);
            if (!commit) return;
            vscode.postMessage({
                type: "commitAction",
                action,
                hash,
                repoRoot: commit.repoRoot,
                hashes,
            });
        },
        [commits],
    );

    const handleOpenDiff = useCallback((commitHash: string, filePath: string, repoRoot: string) => {
        vscode.postMessage({
            type: "openCommitFileDiff",
            commitHash,
            filePath,
            repoRoot,
        });
    }, []);
    const handleOpenChanges = useCallback((commitHash: string, repoRoot: string) => {
        vscode.postMessage({ type: "openCommitChanges", commitHash, repoRoot });
    }, []);

    return (
        <>
            {batchDialog && <BatchWorktreeDialog key={batchDialog.id} repos={batchDialog.repos} busy={batchBusy}
                selectedRoots={batchDialog.selectedRoots}
                result={batchResult?.id === batchDialog.id ? batchResult : undefined}
                close={() => setBatchDialog(undefined)} submit={(branch, targets, destination) => {
                    setBatchBusy(true);
                    vscode.postMessage({ type: "createBatchWorktrees", request: { id: batchDialog.id, branch, targets,
                        ...(destination && { destination }) } });
                }} />}
            {historyEdit && <EditHistoryDialog key={historyEdit.id} prompt={historyEdit.prompt} finish={message => {
                vscode.postMessage({ type: "finishHistoryEdit", id: historyEdit.id, message });
                setHistoryEdit(undefined);
            }} />}
            <ThemeIconFontFaces fonts={iconFonts} />
            <style>{GRAPH_PANEL_CSS}</style>
            <div ref={panelRef} className="intelligit-graph-panel" style={{ display: "flex", height: "100%", overflow: "hidden", minHeight: 0 }}>
                {/* Branch column */}
                <div data-testid="graph-branches-pane" style={{ width: fittedWidths.branch, flexShrink: 0, overflow: "hidden", background: PANEL_SURFACE }}>
                    <BranchColumn
                        branches={branches}
                        repositoryBranches={repositoryBranches}
                        repositoryTags={repositoryTags}
                        repositoryWorktrees={repositoryWorktrees}
                        repositories={repositories}
                        repository={repository ?? null}
                        selectedBranch={selectedBranch}
                        openPopupRequest={branchPopupRequest}
                        worktreeDialog={worktreeDialog}
                        worktreesDialogScope={worktreesDialogScope}
                        worktreeLocationSelection={worktreeLocationSelection}
                        worktreeCreateError={worktreeCreateError}
                        worktreeDeleteResult={worktreeDeleteResult}
                        onSelectBranch={handleSelectBranch}
                        onBranchAction={handleBranchAction}
                        onBranchPopupAction={handleBranchPopupAction}
                        onChooseWorktreeLocation={handleChooseWorktreeLocation}
                        onCreateWorktree={handleCreateWorktree}
                        onOpenWorktree={handleOpenWorktree}
                        onDeleteWorktree={handleDeleteWorktree}
                        onCloseWorktreeDialog={() => {
                            setWorktreeDialog(null);
                            setWorktreeCreateError(null);
                        }}
                        onCloseWorktreesDialog={() => {
                            setWorktreesDialogScope(null);
                            setWorktreeDeleteResult(null);
                        }}
                        folderIcon={branchFolderIcon}
                        folderExpandedIcon={branchFolderExpandedIcon}
                        folderIconsByName={branchFolderIconsByName}
                    />
                </div>

                {/* Resizable divider */}
                <div
                    data-testid="commit-graph-divider"
                    className="intelligit-panel-divider"
                    onMouseDown={onDividerMouseDown}
                    style={{
                        width: 4,
                        flexShrink: 0,
                        cursor: "col-resize",
                        background: "transparent",
                    }}
                />

                {/* Commit graph + files/details in one unified panel */}
                <div
                    style={{ flex: 1, overflow: "hidden", display: "flex", minWidth: 0, minHeight: 0 }}
                >
                    <div style={{ flex: 1, overflow: "hidden", minWidth: 0, minHeight: 0 }}>
                        <CommitList
                            initialHistoryPending={initialHistoryPending}
                            commits={commits}
                            pipelineStatuses={pipelineStatuses}
                            onPipelineCommitsChange={handlePipelineCommitsChange}
                            repositories={repositories}
                            repository={repository}
                            selectedHash={selectedHash}
                            currentCommitRefs={currentCommitRefs}
                            revealHash={revealHash}
                            scrollToTopSignal={scrollToTopSignal}
                            filterText={filterText}
                            hasMore={hasMore}
                            unpushedHashes={unpushedHashes}
                            selectedBranch={filteredBranch}
                            historyRoots={historyRoots}
                            onChooseProjectFilter={() => vscode.postMessage({ type: "chooseProjectFilter" })}
                            history={{
                                branches, branch: filteredBranch, filters, authors, error: authorsError,
                                send: message => {
                                    if (message.type === "getHistoryAuthors") {
                                        setAuthors(undefined);
                                        setAuthorsError(undefined);
                                    }
                                    vscode.postMessage(message);
                                },
                            }}
                            repoRailExpanded={repoRailExpanded}
                            onToggleRepoRail={() => setRepoRailExpanded((value) => !value)}
                            onSelectCommit={handleSelectCommit}
                            onRevealCommit={handleRevealCommit}
                            onFilterText={handleFilterText}
                            onLoadMore={handleLoadMore}
                            onCommitLink={(action, { hash, repoRoot }) =>
                                vscode.postMessage({ type: "commitLink", action, hash, repoRoot })}
                            onCommitAction={handleCommitAction}
                        />
                    </div>
                    <div
                        data-testid="commit-info-divider"
                        className="intelligit-panel-divider"
                        onMouseDown={onInfoDividerMouseDown}
                        style={{
                            width: 4,
                            flexShrink: 0,
                            cursor: "col-resize",
                            background: "transparent",
                        }}
                    />
                    <div
                        data-testid="graph-details-pane"
                        style={{
                            width: fittedWidths.info,
                            flexShrink: 0,
                            overflow: "hidden",
                            minHeight: 0,
                            background: PANEL_SURFACE,
                        }}
                    >
                        <CommitInfoPane
                            detail={selectedDetail}
                            folderIcon={commitFolderIcon}
                            folderExpandedIcon={commitFolderExpandedIcon}
                            folderIconsByName={commitFolderIconsByName}
                            onOpenDiff={handleOpenDiff}
                            onOpenChanges={handleOpenChanges}
                        />
                    </div>
                </div>
            </div>
        </>
    );
}

const root = createRoot(document.getElementById("root")!);
root.render(
    <ChakraProvider theme={theme}>
        <App />
    </ChakraProvider>,
);
