import "../shared/initTooltips";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Box, ChakraProvider, Flex, IconButton, Input } from "@chakra-ui/react";
import { VscAdd, VscChevronDown, VscClose, VscRefresh, VscSearch } from "react-icons/vsc";
import theme from "../commit-panel/theme";
import { getVsCodeApi } from "../shared/vscodeApi";
import { buildFileTree, collectDirPaths, countFiles, type TreeEntry } from "../shared/fileTree";
import { ThemeIconFontFaces, TreeFileIcon, TreeFolderIcon } from "../shared/components";
import { StatusBadge } from "../commit-panel/components/StatusBadge";
import { SYSTEM_FONT_STACK } from "../../../utils/constants";
import { GIT_STATUS_COLORS, TEST_FILE_ROW_BACKGROUND } from "../shared/tokens";
import { getLeafName, getParentPath, isTestFilePath, resolveFolderIcon } from "../shared/utils";
import { OpenChangesButton } from "../shared/components/OpenChangesButton";
import type { ProjectComparisonFile } from "../../../types";
import type {
    ComparisonTab,
    ProjectComparisonInbound,
    ProjectComparisonOutbound,
    ProjectComparisonState,
    ProjectComparisonViewState,
} from "./types";

const INDENT_BASE = 6;
const INDENT_STEP = 16;

const initialState: ProjectComparisonState = {
    branchName: "",
    targetLabel: "",
    repository: null,
    files: [],
    iconFonts: [],
    isRefreshing: true,
    error: null,
};

function App(): React.ReactElement {
    const vscode = getVsCodeApi<ProjectComparisonOutbound, Record<string, unknown>>();
    const [state, setState] = useState<ProjectComparisonState>(initialState);
    const [activePath, setActivePath] = useState<string | null>(null);
    const [filterText, setFilterText] = useState("");
    const [treeState, setTreeState] = useState({ expandedDirs: [] as string[], seenDirs: [] as string[] });
    const [restoredTree, setRestoredTree] = useState<typeof treeState>();
    const [empty, setEmpty] = useState(false);
    const [tabs, setTabs] = useState<ComparisonTab[]>([]);
    const [id, setId] = useState("");
    const restored = useRef<string>();
    const pendingScroll = useRef<number | undefined>();
    const treeContainer = useRef<HTMLDivElement>(null);
    const saveTreeState = useCallback((next: typeof treeState) => {
        setTreeState((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    }, []);
    const saveViewState = useCallback(() => {
        if (!id || empty || pendingScroll.current !== undefined) return;
        const viewState: ProjectComparisonViewState = {
            filterText, activePath, ...treeState, scrollTop: treeContainer.current?.scrollTop ?? 0,
        };
        vscode.postMessage({ type: "viewState", id, state: viewState });
    }, [vscode, id, empty, filterText, activePath, treeState]);
    useEffect(saveViewState, [saveViewState]);
    const filterNeedle = filterText.trim().toLowerCase();
    const filteredFiles = useMemo(
        () =>
            filterNeedle
                ? state.files.filter((file) => file.path.toLowerCase().includes(filterNeedle))
                : state.files,
        [state.files, filterNeedle],
    );

    useEffect(() => {
        const listener = (event: MessageEvent<ProjectComparisonInbound>): void => {
            const message = event.data;
            if (message.type === "empty") {
                restored.current = undefined;
                setId("");
                setEmpty(true);
                setState(initialState);
                return;
            }
            if (message.type === "update") {
                setEmpty(false);
                setTabs(message.tabs);
                if (message.id !== restored.current) {
                    restored.current = message.id;
                    setId(message.id);
                    const saved = message.viewState;
                    setFilterText(saved?.filterText ?? "");
                    setActivePath(saved?.activePath ?? null);
                    const tree = { expandedDirs: saved?.expandedDirs ?? [], seenDirs: saved?.seenDirs ?? [] };
                    setTreeState(tree);
                    setRestoredTree(tree);
                    pendingScroll.current = saved?.scrollTop ?? 0;
                }
                setState((prev) => ({
                    ...prev,
                    branchName: message.branchName,
                    targetLabel: message.targetLabel,
                    scopeLabel: message.scopeLabel,
                    repository: message.repository,
                    files: message.files,
                    isRefreshing: message.refreshing ?? false,
                    folderIcon: message.folderIcon,
                    folderExpandedIcon: message.folderExpandedIcon,
                    folderIconsByName: message.folderIconsByName,
                    iconFonts: message.iconFonts ?? prev.iconFonts,
                    error: null,
                }));
                return;
            }
            if (message.type === "refreshing") {
                setState((prev) => ({ ...prev, isRefreshing: message.active }));
                return;
            }
            if (message.type === "setActiveFile") {
                setActivePath(message.path);
                return;
            }
            if (message.type === "error") {
                setState((prev) => ({ ...prev, error: message.message }));
            }
        };
        window.addEventListener("message", listener);
        vscode.postMessage({ type: "ready" });
        return () => window.removeEventListener("message", listener);
    }, [vscode]);

    React.useLayoutEffect(() => {
        if (!state.files.length || pendingScroll.current === undefined || !treeContainer.current) return;
        treeContainer.current.scrollTop = pendingScroll.current;
        pendingScroll.current = undefined;
    }, [state.files, filterText]);

    const openDiff = useCallback(
        (file: ProjectComparisonFile) => {
            setActivePath(file.path);
            vscode.postMessage({ type: "openDiff", id, path: file.path });
        },
        [vscode, id],
    );

    const start = (committed: boolean) => vscode.postMessage({ type: "newComparison", committed });
    if (empty) {
        return (
            <Flex direction="column" gap="8px" p="16px" fontSize="12px">
                <Box color="var(--vscode-descriptionForeground)" mb="4px">Compare against a branch</Box>
                {["Working Tree", "Current Branch"].map((label, index) => (
                    <Box key={label} as="button" py="5px" px="8px" borderRadius="6px"
                        bg={index ? "var(--vscode-button-secondaryBackground)" : "var(--vscode-button-background)"}
                        color={index ? "var(--vscode-button-secondaryForeground)" : "var(--vscode-button-foreground)"}
                        _hover={{ filter: "brightness(1.1)" }}
                        onClick={() => start(index === 1)}>Compare {label}…</Box>
                ))}
            </Flex>
        );
    }

    if (!id) return <Box p="12px" color="var(--vscode-descriptionForeground)">Loading…</Box>;

    return (
        <Flex direction="column" h="100%" bg="var(--vscode-sideBar-background, var(--vscode-editor-background))">
            <ThemeIconFontFaces fonts={state.iconFonts} />
            <Header state={state} tabs={tabs} id={id} />
            <Flex
                align="center"
                gap="6px"
                px="10px"
                py="6px"
                borderBottom="1px solid var(--vscode-panel-border)"
            >
                <Box flex={1} minW={0} position="relative">
                    <Box as="span" position="absolute" top="6px" left="7px" zIndex={1}
                        color="var(--vscode-descriptionForeground)" pointerEvents="none"><VscSearch size={14} /></Box>
                    <Input
                        type="text"
                        aria-label="Filter files by name or path"
                        placeholder="Filter files by name or path..."
                        value={filterText}
                        onChange={(event) => setFilterText(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Escape") {
                                event.preventDefault();
                                setFilterText("");
                            }
                        }}
                        flex={1}
                        minW={0}
                        h="26px"
                        pl="27px" pr="6px"
                        fontSize="12px"
                        borderRadius="6px"
                        borderColor="var(--vscode-input-border, transparent)"
                        bg="var(--vscode-input-background)"
                        color="var(--vscode-input-foreground)"
                        _placeholder={{ color: "var(--vscode-input-placeholderForeground)" }}
                        _focusVisible={{ borderColor: "var(--vscode-focusBorder)", boxShadow: "none" }}
                    />
                </Box>
                {filterText && (
                    <Box
                        as="button"
                        type="button"
                        aria-label="Clear file filter"
                        title="Clear (Escape)"
                        onClick={() => setFilterText("")}
                        w="24px"
                        h="24px"
                        flexShrink={0}
                        borderRadius="6px"
                        color="var(--vscode-icon-foreground)"
                        _hover={{ bg: "var(--vscode-toolbar-hoverBackground)" }}
                    >
                        <VscClose size={14} />
                    </Box>
                )}
                <Box fontSize="11px" color="var(--vscode-descriptionForeground)" flexShrink={0} sx={{fontVariantNumeric: "tabular-nums"}}>
                    {state.files.length || (!state.isRefreshing && !state.error) ? `${filteredFiles.length} / ${state.files.length}` : null}
                </Box>
            </Flex>
            {state.error && (
                <Box
                    px="10px"
                    py="6px"
                    fontSize="12px"
                    color="var(--vscode-errorForeground)"
                    borderBottom="1px solid var(--vscode-panel-border)"
                >
                    {state.error}
                </Box>
            )}
            <Box key={id} ref={treeContainer} onScroll={saveViewState} flex={1} overflow="auto" role="tree" aria-label="Project comparison files">
                {state.error && !state.files.length ? null : filteredFiles.length === 0 ? (
                    <Box
                        color="var(--vscode-descriptionForeground)"
                        fontSize="12px"
                        p="10px 12px"
                        textAlign="center"
                    >
                        {state.isRefreshing
                            ? "Loading..."
                            : state.files.length === 0
                              ? "No differences"
                              : "No matching files"}
                    </Box>
                ) : (
                    <ComparisonTree
                        files={filteredFiles}
                        filterNeedle={filterNeedle}
                        activePath={activePath}
                        folderIcon={state.folderIcon}
                        folderExpandedIcon={state.folderExpandedIcon}
                        folderIconsByName={state.folderIconsByName}
                        onOpenDiff={openDiff}
                        restoredState={restoredTree}
                        onStateChange={saveTreeState}
                    />
                )}
            </Box>
        </Flex>
    );
}

function Header({ state, tabs, id }: {
    state: ProjectComparisonState;
    tabs: ComparisonTab[];
    id: string;
}): React.ReactElement {
    const vscode = getVsCodeApi<ProjectComparisonOutbound, Record<string, unknown>>();
    const repo = state.repository?.relativePath || state.repository?.name;
    const title = `${state.branchName} ↔ ${state.targetLabel}`;
    return (
        <Box px="8px" py="5px" borderBottom="1px solid var(--vscode-panel-border)" fontFamily={SYSTEM_FONT_STACK}>
            <Flex align="center" gap="4px">
                {tabs.length > 1 ? (
                    <Box flex={1} minW={0} position="relative">
                        <select value={id} aria-label="Active comparison" title={title}
                            onChange={event => vscode.postMessage({ type: "activate", id: event.target.value })}
                            style={{ width: "100%", appearance: "none", cursor: "pointer", textOverflow: "ellipsis", color: "var(--vscode-dropdown-foreground)", background: "var(--vscode-dropdown-background)",
                                border: "1px solid var(--vscode-dropdown-border, transparent)", borderRadius: 6, height: 26, paddingInline: "8px 24px", fontSize: 12, fontFamily: SYSTEM_FONT_STACK }}>
                            {tabs.map(tab => <option key={tab.id} value={tab.id}>{tab.label} · {tab.repo}</option>)}
                        </select>
                        <Box as="span" position="absolute" pointerEvents="none" top="6px" right="6px"
                            color="var(--vscode-icon-foreground)"><VscChevronDown size={14} /></Box>
                    </Box>
                ) : (
                    <Box flex={1} minW={0} isTruncated title={title} fontWeight={600} fontSize="12px">
                        {state.branchName ? title : "Compare"}
                    </Box>
                )}
                <IconButton variant="toolbarGhost" size="sm" aria-label="Refresh" title="Refresh" icon={<VscRefresh />}
                    isDisabled={state.isRefreshing} onClick={() => vscode.postMessage({ type: "refresh", id })} />
                <OpenChangesButton disabled={state.isRefreshing || !state.files.length} title="Open All Changes"
                    onClick={() => vscode.postMessage({ type: "openAllDiffs", id })} />
                <IconButton variant="toolbarGhost" size="sm" icon={<VscAdd />} aria-label="New comparison" title="Compare Working Tree with Branch…"
                    onClick={() => vscode.postMessage({ type: "newComparison", committed: false })} />
                {id && <IconButton variant="toolbarGhost" size="sm" icon={<VscClose />} aria-label="Close comparison" title="Close this comparison"
                    onClick={() => vscode.postMessage({ type: "close", id })} />}
            </Flex>
            {repo && <Box fontSize="11px" px="2px" mt="2px" color="var(--vscode-descriptionForeground)" overflowWrap="anywhere">
                {repo}{state.scopeLabel && ` · ${state.scopeLabel}`}
            </Box>}
        </Box>
    );
}

function ComparisonTree({
    files,
    filterNeedle,
    activePath,
    folderIcon,
    folderExpandedIcon,
    folderIconsByName,
    onOpenDiff,
    restoredState,
    onStateChange,
}: {
    files: ProjectComparisonFile[];
    filterNeedle: string;
    activePath: string | null;
    folderIcon?: ProjectComparisonState["folderIcon"];
    folderExpandedIcon?: ProjectComparisonState["folderExpandedIcon"];
    folderIconsByName?: ProjectComparisonState["folderIconsByName"];
    onOpenDiff: (file: ProjectComparisonFile) => void;
    restoredState?: { expandedDirs: string[]; seenDirs: string[] };
    onStateChange: (state: { expandedDirs: string[]; seenDirs: string[] }) => void;
}): React.ReactElement {
    const tree = useMemo(() => buildFileTree(files), [files]);
    const [expandedDirs, setExpandedDirs] = useState(() => new Set(restoredState?.expandedDirs));
    const seenDirsRef = useRef(new Set(restoredState?.seenDirs));
    const previousPath = useRef(activePath);

    useEffect(() => {
        onStateChange({ expandedDirs: [...expandedDirs], seenDirs: [...seenDirsRef.current] });
    }, [expandedDirs, onStateChange]);

    useEffect(() => {
        const allDirs = collectDirPaths(tree);
        setExpandedDirs((prev) => {
            const next = new Set(prev);
            let changed = false;
            for (const dir of allDirs) {
                if (filterNeedle || !seenDirsRef.current.has(dir)) {
                    seenDirsRef.current.add(dir);
                    next.add(dir);
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [tree, filterNeedle]);

    useEffect(() => {
        if (activePath === previousPath.current) return;
        previousPath.current = activePath;
        if (!activePath) return;
        setExpandedDirs((prev) => {
            const next = new Set(prev);
            const parts = activePath.split("/");
            for (let i = 1; i < parts.length; i++) {
                next.add(parts.slice(0, i).join("/"));
            }
            return next;
        });
    }, [activePath]);

    const toggleDir = useCallback((dirPath: string) => {
        setExpandedDirs((prev) => {
            const next = new Set(prev);
            if (next.has(dirPath)) next.delete(dirPath);
            else next.add(dirPath);
            return next;
        });
    }, []);

    return (
        <Box py="4px">
            {tree.map((entry) => (
                <TreeEntryRow
                    key={entry.type === "folder" ? `d:${entry.path}` : `f:${entry.file.path}`}
                    entry={entry}
                    depth={0}
                    activePath={activePath}
                    expandedDirs={expandedDirs}
                    folderIcon={folderIcon}
                    folderExpandedIcon={folderExpandedIcon}
                    folderIconsByName={folderIconsByName}
                    onToggleDir={toggleDir}
                    onOpenDiff={onOpenDiff}
                />
            ))}
        </Box>
    );
}

function TreeEntryRow({
    entry,
    depth,
    activePath,
    expandedDirs,
    folderIcon,
    folderExpandedIcon,
    folderIconsByName,
    onToggleDir,
    onOpenDiff,
}: {
    entry: TreeEntry<ProjectComparisonFile>;
    depth: number;
    activePath: string | null;
    expandedDirs: Set<string>;
    folderIcon?: ProjectComparisonState["folderIcon"];
    folderExpandedIcon?: ProjectComparisonState["folderExpandedIcon"];
    folderIconsByName?: ProjectComparisonState["folderIconsByName"];
    onToggleDir: (dirPath: string) => void;
    onOpenDiff: (file: ProjectComparisonFile) => void;
}): React.ReactElement {
    if (entry.type === "file") {
        return (
            <ComparisonFileRow
                file={entry.file}
                depth={depth}
                isActive={activePath === entry.file.path}
                onOpenDiff={onOpenDiff}
            />
        );
    }

    const isExpanded = expandedDirs.has(entry.path);
    const resolvedIcon = resolveFolderIcon(
        entry.path || entry.name,
        isExpanded,
        folderIconsByName,
        folderIcon,
        folderExpandedIcon,
    );
    const fileCount = countFiles(entry.children);
    return (
        <>
            <Flex
                align="center"
                gap="4px"
                minH="22px"
                lineHeight="22px"
                pl={`${INDENT_BASE + depth * INDENT_STEP}px`}
                pr="6px"
                fontSize="13px"
                fontFamily={SYSTEM_FONT_STACK}
                cursor="pointer"
                mx="4px"
            borderRadius="5px"
            role="treeitem"
                aria-expanded={isExpanded}
                aria-level={depth + 1}
                tabIndex={0}
                whiteSpace="nowrap"
                title={entry.path}
                _hover={{ bg: "var(--vscode-list-hoverBackground)" }}
                onClick={() => onToggleDir(entry.path)}
                onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onToggleDir(entry.path);
                        return;
                    }
                    if (event.key === "ArrowRight") {
                        event.preventDefault();
                        if (!isExpanded) onToggleDir(entry.path);
                        return;
                    }
                    if (event.key === "ArrowLeft") {
                        event.preventDefault();
                        if (isExpanded) onToggleDir(entry.path);
                    }
                }}
            >
                <Box
                    as="span"
                    fontSize="11px"
                    w="14px"
                    textAlign="center"
                    flexShrink={0}
                    opacity={0.7}
                    transform={isExpanded ? "rotate(90deg)" : undefined}
                    transition="transform 0.15s ease"
                >
                    &#9654;
                </Box>
                <TreeFolderIcon isExpanded={isExpanded} icon={resolvedIcon} />
                <Box as="span" flex={1} minW={0} overflow="hidden" textOverflow="ellipsis">
                    {entry.name}
                </Box>
                <Box
                    as="span"
                    ml="6px"
                    flexShrink={0}
                    fontSize="11px"
                    color="var(--vscode-descriptionForeground)"
                >
                    {fileCount} {fileCount === 1 ? "file" : "files"}
                </Box>
            </Flex>
            {isExpanded &&
                entry.children.map((child) => (
                    <TreeEntryRow
                        key={child.type === "folder" ? `d:${child.path}` : `f:${child.file.path}`}
                        entry={child}
                        depth={depth + 1}
                        activePath={activePath}
                        expandedDirs={expandedDirs}
                        folderIcon={folderIcon}
                        folderExpandedIcon={folderExpandedIcon}
                        folderIconsByName={folderIconsByName}
                        onToggleDir={onToggleDir}
                        onOpenDiff={onOpenDiff}
                    />
                ))}
        </>
    );
}

function ComparisonFileRow({
    file,
    depth,
    isActive,
    onOpenDiff,
}: {
    file: ProjectComparisonFile;
    depth: number;
    isActive: boolean;
    onOpenDiff: (file: ProjectComparisonFile) => void;
}): React.ReactElement {
    const rowRef = useRef<HTMLDivElement>(null);
    const fileName = getLeafName(file.path);
    const dir = getParentPath(file.path);
    const statusColor = GIT_STATUS_COLORS[file.status] ?? "var(--vscode-foreground)";
    const rowBackground = isTestFilePath(file.path) ? TEST_FILE_ROW_BACKGROUND : undefined;

    React.useLayoutEffect(() => {
        if (!isActive || typeof rowRef.current?.scrollIntoView !== "function") return;
        rowRef.current.scrollIntoView({ block: "nearest" });
    }, [isActive]);

    return (
        <Flex
            ref={rowRef}
            align="center"
            gap="4px"
            minH="22px"
            lineHeight="22px"
            pl={`${INDENT_BASE + depth * INDENT_STEP}px`}
            pr="6px"
            fontSize="13px"
            fontFamily={SYSTEM_FONT_STACK}
            cursor="pointer"
            mx="4px"
            borderRadius="5px"
            role="treeitem"
            aria-selected={isActive}
            aria-level={depth + 1}
            tabIndex={0}
            bg={isActive ? "var(--vscode-list-activeSelectionBackground)" : rowBackground}
            color={isActive ? "var(--vscode-list-activeSelectionForeground)" : undefined}
            title={file.oldPath && file.oldPath !== file.path ? `${file.oldPath} -> ${file.path}` : file.path}
            _hover={{
                bg: isActive
                    ? "var(--vscode-list-activeSelectionBackground)"
                    : "var(--vscode-list-hoverBackground)",
            }}
            onClick={() => onOpenDiff(file)}
            onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                onOpenDiff(file);
            }}
        >
            <Box as="span" w="14px" flexShrink={0} />
            <TreeFileIcon status={file.status} icon={file.icon} />
            <Box
                as="span"
                flex={1}
                minW={0}
                overflow="hidden"
                textOverflow="ellipsis"
                whiteSpace="nowrap"
                color={isActive ? "inherit" : statusColor}
                textDecoration={file.status === "D" ? "line-through" : undefined}
            >
                {fileName}
            </Box>
            {depth === 0 && dir && (
                <Box as="span" color="var(--vscode-descriptionForeground)" fontSize="11px" ml="3px">
                    {dir}
                </Box>
            )}
            {(file.additions > 0 || file.deletions > 0) && (
                <Box as="span" ml="auto" fontSize="11px" flexShrink={0}>
                    {file.additions > 0 && (
                        <Box
                            as="span"
                            color="var(--vscode-gitDecoration-addedResourceForeground, #2ea043)"
                            mr="3px"
                        >
                            +{file.additions}
                        </Box>
                    )}
                    {file.deletions > 0 && (
                        <Box
                            as="span"
                            color="var(--vscode-gitDecoration-deletedResourceForeground, #f85149)"
                        >
                            -{file.deletions}
                        </Box>
                    )}
                </Box>
            )}
            <StatusBadge status={file.status} />
        </Flex>
    );
}

const root = createRoot(document.getElementById("root")!);
root.render(
    <ChakraProvider theme={theme}>
        <App />
    </ChakraProvider>,
);
