import type {
    ProjectComparisonFile,
    RepositoryContextInfo,
    ThemeFolderIconMap,
    ThemeIconFont,
    ThemeTreeIcon,
} from "../../../types";

export type ProjectComparisonOutbound =
    | { type: "ready" }
    | { type: "newComparison"; committed: boolean }
    | { type: "activate"; id: string }
    | { type: "close"; id: string }
    | { type: "refresh"; id: string }
    | { type: "openDiff"; id: string; path: string }
    | { type: "openAllDiffs"; id: string }
    | { type: "viewState"; id: string; state: ProjectComparisonViewState };

export interface ProjectComparisonViewState {
    filterText: string;
    activePath: string | null;
    expandedDirs: string[];
    seenDirs: string[];
    scrollTop: number;
}

export interface ComparisonTab { id: string; label: string; repo: string }

export type ProjectComparisonInbound =
    | { type: "empty" }
    | {
          type: "update";
          id: string;
          tabs: ComparisonTab[];
          branchName: string;
          targetLabel: string;
          scopeLabel?: string;
          refreshing?: boolean;
          repository: RepositoryContextInfo;
          files: ProjectComparisonFile[];
          folderIcon?: ThemeTreeIcon;
          folderExpandedIcon?: ThemeTreeIcon;
          folderIconsByName?: ThemeFolderIconMap;
          iconFonts?: ThemeIconFont[];
          viewState?: ProjectComparisonViewState | null;
      }
    | { type: "refreshing"; active: boolean }
    | { type: "setActiveFile"; path: string | null }
    | { type: "error"; message: string };

export interface ProjectComparisonState {
    branchName: string;
    targetLabel: string;
    scopeLabel?: string;
    repository: RepositoryContextInfo | null;
    files: ProjectComparisonFile[];
    folderIcon?: ThemeTreeIcon;
    folderExpandedIcon?: ThemeTreeIcon;
    folderIconsByName?: ThemeFolderIconMap;
    iconFonts: ThemeIconFont[];
    isRefreshing: boolean;
    error: string | null;
}
