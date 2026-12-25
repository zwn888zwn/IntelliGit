// Tab switcher between Commit and Shelf tabs. Uses Chakra UI Tabs
// with custom styling to match the VS Code sidebar appearance.

import React from "react";
import { Tabs, TabList, Tab, TabPanels, TabPanel } from "@chakra-ui/react";

interface Props {
    stashCount: number;
    onShowStash?: () => void;
    commitContent: React.ReactNode;
    shelfContent: React.ReactNode;
}

const sharedTabStyles = {
    px: "10px",
    minH: "26px",
    border: "1px solid transparent",
    borderRadius: "6px",
    fontSize: "12px",
    fontWeight: 500,
    color: "var(--vscode-foreground)",
    _hover: { bg: "var(--vscode-toolbar-hoverBackground)" },
    _selected: {
        color: "var(--vscode-inputOption-activeForeground, var(--vscode-foreground))",
        bg: "var(--vscode-inputOption-activeBackground)",
        borderColor: "var(--vscode-inputOption-activeBorder, var(--vscode-focusBorder))",
    },
} as const;

export function TabBar({
    stashCount, onShowStash,
    commitContent,
    shelfContent,
}: Props): React.ReactElement {
    const tabs: Array<{ key: string; label: string; content: React.ReactNode }> = [
        { key: "commit", label: "Commit", content: commitContent },
        {
            key: "shelf",
            label: `Stash${stashCount > 0 ? ` (${stashCount})` : ""}`,
            content: shelfContent,
        },
    ];

    return (
        <Tabs onChange={index => { if (index === 1) onShowStash?.(); }} variant="unstyled" display="flex" flexDirection="column" h="100%">
            <TabList
                borderBottom="1px solid var(--vscode-panel-border, #444)"
                flexShrink={0}
                alignItems="center" gap="4px" p="5px 8px"
            >
                {tabs.map((tab) => (
                    <Tab key={tab.key} {...sharedTabStyles}>
                        {tab.label}
                    </Tab>
                ))}
            </TabList>
            <TabPanels flex={1} overflow="hidden" display="flex" flexDirection="column">
                {tabs.map((tab) => (
                    <TabPanel
                        key={tab.key}
                        p={0}
                        flex={1}
                        display="flex"
                        flexDirection="column"
                        overflow="hidden"
                    >
                        {tab.content}
                    </TabPanel>
                ))}
            </TabPanels>
        </Tabs>
    );
}
