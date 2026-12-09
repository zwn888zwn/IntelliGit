import "../shared/initTooltips";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Box, ChakraProvider, Flex, Input } from "@chakra-ui/react";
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
    ProjectComparisonInbound,
    ProjectComparisonOutbound,
    ProjectComparisonState,
    ProjectComparisonViewState,
} from "./types";

const INDENT_BASE = 10;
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
    const restored = useRef(false);
    const pendingScroll = useRef<number | undefined>();
    const treeContainer = useRef<HTMLDivElement>(null);
    const saveTreeState = useCallback((next: typeof treeState) => {
        setTreeState((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    }, []);
    const saveViewState = useCallback(() => {
        if (!restored.current) return;
        const viewState: ProjectComparisonViewState = {
            filterText, activePath, ...treeState, scrollTop: treeContainer.current?.scrollTop ?? 0,
        };
        vscode.postMessage({ type: "viewState", state: viewState });
    }, [vscode, filterText, activePath, treeState]);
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
            if (message.type === "update") {
                if ("viewState" in message && !restored.current) {
                    restored.current = true;
                    const saved = message.viewState;
                    if (saved) {
                        setFilterText(saved.filterText);
                        setActivePath(saved.activePath);
                        const tree = { expandedDirs: saved.expandedDirs, seenDirs: saved.seenDirs };
                        setTreeState(tree);
                        setRestoredTree(tree);
                        pendingScroll.current = saved.scrollTop;
                    }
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

    useEffect(() => {
        if (!state.files.length || pendingScroll.current === undefined || !treeContainer.current) return;
        treeContainer.current.scrollTop = pendingScroll.current;
        pendingScroll.current = undefined;
    }, [state.files, filterText]);

    const openDiff = useCallback(
        (file: ProjectComparisonFile) => {
            setActivePath(file.path);
            vscode.postMessage({ type: "openDiff", path: file.path });
        },
        [vscode],
    );

    return (
        <Flex direction="column" h="100%" bg="var(--vscode-editor-background)">
            <ThemeIconFontFaces fonts={state.iconFonts} />
            <Header
                state={state}
                onRefresh={() => vscode.postMessage({ type: "refresh" })}
                onOpenAllDiffs={() => vscode.postMessage({ type: "openAllDiffs" })}
            />
            <Flex
                align="center"
                gap="6px"
                px="10px"
                py="6px"
                borderBottom="1px solid var(--vscode-panel-border)"
            >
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
                    px="6px"
                    fontSize="12px"
                    borderRadius="3px"
                    borderColor="var(--vscode-input-border, transparent)"
                    bg="var(--vscode-input-background)"
                    color="var(--vscode-input-foreground)"
                    _placeholder={{ color: "var(--vscode-input-placeholderForeground)" }}
                    _focusVisible={{ borderColor: "var(--vscode-focusBorder)", boxShadow: "none" }}
                />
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
                        borderRadius="3px"
                        color="var(--vscode-icon-foreground)"
                        _hover={{ bg: "var(--vscode-toolbar-hoverBackground)" }}
                    >
                        &#215;
                    </Box>
                )}
                <Box fontSize="11px" color="var(--vscode-descriptionForeground)" flexShrink={0}>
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
            <Box ref={treeContainer} onScroll={saveViewState} flex={1} overflow="auto" role="tree" aria-label="Project comparison files">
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

function Header({
    state,
    onRefresh,
    onOpenAllDiffs,
}: {
    state: ProjectComparisonState;
    onRefresh: () => void;
    onOpenAllDiffs: () => void;
}): React.ReactElement {
    const repoLabel = state.repository?.relativePath ?? state.repository?.name ?? "";
    return (
        <Flex
            align="center"
            gap="8px"
            px="10px"
            py="7px"
            minH="34px"
            borderBottom="1px solid var(--vscode-panel-border)"
            fontFamily={SYSTEM_FONT_STACK}
        >
            <Box flex={1} minW={0} overflow="hidden" textOverflow="ellipsis" whiteSpace="nowrap" title={`${state.branchName} ↔ ${state.targetLabel}`}>
                <Box as="span" fontWeight={600}>
                    {state.branchName || "Branch"} {"\u2194"} {state.targetLabel || "Current"}
                </Box>
                {repoLabel && (
                    <Box
                        as="span"
                        ml="8px"
                        color="var(--vscode-descriptionForeground)"
                        fontSize="12px"
                    >
                        {repoLabel}
                    </Box>
                )}
                {state.scopeLabel && <Box fontSize="11px" mt="3px" whiteSpace="normal" color="var(--vscode-descriptionForeground)">{state.scopeLabel}</Box>}
            </Box>
            <Box
                as="button"
                type="button"
                aria-label="Refresh"
                title="Refresh"
                onClick={onRefresh}
                disabled={state.isRefreshing}
                w="26px"
                h="24px"
                border="0"
                borderRadius="3px"
                bg="transparent"
                color="var(--vscode-icon-foreground)"
                cursor={state.isRefreshing ? "default" : "pointer"}
                opacity={state.isRefreshing ? 0.55 : 1}
                _hover={{ bg: "var(--vscode-toolbar-hoverBackground)" }}
            >
                &#8635;
            </Box>
            <OpenChangesButton
                onClick={onOpenAllDiffs}
                disabled={state.isRefreshing || state.files.length === 0}
                title="Open All Changes"
            />
        </Flex>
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
    const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
    const seenDirsRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        if (!restoredState) return;
        seenDirsRef.current = new Set(restoredState.seenDirs);
        setExpandedDirs(new Set(restoredState.expandedDirs));
    }, [restoredState]);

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

    useEffect(() => {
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
                color={statusColor}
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
