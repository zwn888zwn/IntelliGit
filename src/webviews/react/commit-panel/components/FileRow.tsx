// Single file row in the commit panel file tree. Shows checkbox, file type
// icon, filename (colored by status), stats (+/-), and status badge.

import React from "react";
import { Flex, Box } from "@chakra-ui/react";
import { VscCheckbox } from "./VscCheckbox";
import { SYSTEM_FONT_STACK } from "../../../../utils/constants";
import { FileTypeIcon } from "./FileTypeIcon";
import { StatusBadge } from "./StatusBadge";
import { IndentGuides, INDENT_BASE, INDENT_STEP } from "./IndentGuides";
import type { WorkingFile } from "../../../../types";
import { TEST_FILE_ROW_BACKGROUND } from "../../shared/tokens";
import { getLeafName, getParentPath, isTestFilePath } from "../../shared/utils";

interface Props {
    file: WorkingFile;
    depth: number;
    isChecked: boolean;
    isActive: boolean;
    groupByDir: boolean;
    onToggle: (file: WorkingFile) => void;
    onClick: (file: WorkingFile) => void;
}

function FileRowInner({
    file,
    depth,
    isChecked,
    isActive,
    groupByDir,
    onToggle,
    onClick,
}: Props): React.ReactElement {
    const padLeft = INDENT_BASE + depth * INDENT_STEP;
    const fileName = getLeafName(file.path);
    const dir = getParentPath(file.path);
    const rowBackground = isTestFilePath(file.path) ? TEST_FILE_ROW_BACKGROUND : undefined;

    return (
        <Flex
            align="center"
            gap="4px"
            pl={`${padLeft}px`}
            pr="6px"
            mx="4px"
            borderRadius="5px"
            minH="22px"
            lineHeight="22px"
            fontSize="13px"
            fontFamily={SYSTEM_FONT_STACK}
            cursor="pointer"
            position="relative"
            role="treeitem"
            aria-selected={isActive}
            bg={isActive ? "var(--vscode-list-activeSelectionBackground)" : rowBackground}
            color={isActive ? "var(--vscode-list-activeSelectionForeground)" : undefined}
            _hover={{
                bg: isActive
                    ? "var(--vscode-list-activeSelectionBackground)"
                    : "var(--vscode-list-hoverBackground)",
            }}
            data-vscode-context={JSON.stringify({
                webviewSection: "file",
                filePath: file.path,
                repoRoot: file.repoRoot,
                preventDefaultContextMenuItems: true,
            })}
            onClick={(e) => {
                if ((e.target as HTMLElement).tagName === "INPUT") return;
                onClick(file);
            }}
        >
            <IndentGuides treeDepth={depth} />
            <Box as="span" w="14px" flexShrink={0} />
            <VscCheckbox isChecked={isChecked} onChange={() => onToggle(file)} />
            <FileTypeIcon status={file.status} icon={file.icon} />
            <Box
                as="span"
                title={file.path}
                data-tooltip-overflow-only
                flex={1}
                minW={0}
                overflow="hidden"
                textOverflow="ellipsis"
                whiteSpace="nowrap"
                color={isActive ? "inherit" : "var(--vscode-foreground)"}
                textDecoration={file.status === "D" ? "line-through" : undefined}
            >
                {fileName}
            </Box>
            {!groupByDir && dir && (
                <Box
                    as="span"
                    title={dir}
                    data-tooltip-overflow-only
                    minW={0}
                    maxW="40%"
                    overflow="hidden"
                    textOverflow="ellipsis"
                    whiteSpace="nowrap"
                    color={isActive ? "inherit" : "var(--vscode-descriptionForeground)"}
                    fontSize="11px"
                    ml="3px"
                >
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

export const FileRow = React.memo(FileRowInner);
