// Chakra UI v2 theme provides consistent theming that adapts to light/dark VS Code themes.

import { extendTheme } from "@chakra-ui/react";
import { SYSTEM_FONT_STACK } from "../../../utils/constants";

const theme = extendTheme({
    config: {
        initialColorMode: "system",
        useSystemColorMode: true,
    },
    fonts: {
        heading: SYSTEM_FONT_STACK,
        body: SYSTEM_FONT_STACK,
        mono: "var(--vscode-editor-font-family, var(--vscode-font-family))",
    },
    styles: {
        global: {
            "*, *::before, *::after": {
                boxSizing: "border-box",
                margin: 0,
                padding: 0,
            },
            "button:focus-visible, select:focus-visible, [role=treeitem]:focus-visible": {
                outline: "1px solid var(--vscode-focusBorder)",
                outlineOffset: "-1px",
            },
            "input[type=checkbox]:focus-visible + span": {
                outline: "1px solid var(--vscode-focusBorder)",
                outlineOffset: "1px",
            },
            '[role=treeitem][aria-selected="true"]': {
                boxShadow: "inset 0 0 0 1px var(--vscode-contrastActiveBorder, transparent)",
            },
            "html, body, #root": {
                width: "100%",
                height: "100%",
                overflow: "hidden",
                fontFamily: SYSTEM_FONT_STACK,
                fontSize: "var(--vscode-font-size, 13px)",
                color: "var(--vscode-foreground)",
                background: "var(--vscode-sideBar-background, var(--vscode-editor-background))",
            },
        },
    },
    components: {
        Button: {
            variants: {
                primary: {
                    bg: "var(--vscode-button-background)",
                    color: "var(--vscode-button-foreground)",
                    border: "1px solid var(--vscode-contrastBorder, transparent)",
                    fontWeight: 600,
                    borderRadius: "6px",
                    minH: "26px",
                    h: "26px",
                    px: "10px",
                    _hover: { bg: "var(--vscode-button-hoverBackground)" },
                },
                secondary: {
                    bg: "var(--vscode-button-secondaryBackground)",
                    color: "var(--vscode-button-secondaryForeground)",
                    border: "1px solid var(--vscode-contrastBorder, var(--vscode-button-border, transparent))",
                    borderRadius: "6px",
                    minH: "26px",
                    h: "26px",
                    px: "10px",
                    _hover: {
                        bg: "var(--vscode-button-secondaryHoverBackground)",
                    },
                },
                toolbarGhost: {
                    bg: "none",
                    color: "var(--vscode-icon-foreground, #b9c0cf)",
                    borderRadius: "5px",
                    padding: "4px",
                    minW: "24px",
                    h: "24px",
                    _hover: {
                        bg: "var(--vscode-toolbar-hoverBackground)",
                        color: "var(--vscode-foreground)",
                    },
                },
            },
        },
    },
});

export default theme;
