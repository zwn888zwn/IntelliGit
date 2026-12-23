import { PANEL_BORDER } from "../shared/panelStyles";

export const FILTER_CSS = `
.ig-log-filters, .ig-log-chip, .ig-log-chip button, .ig-log-option, .ig-log-search, .ig-log-actions {
    display: flex; align-items: center;
}
.ig-log-filters { gap: 3px; min-width: 0; flex-shrink: 2; }
.ig-log-chip {
    min-width: 40px; max-width: 190px; height: 24px;
    color: var(--vscode-foreground); border-radius: 5px;
}
.ig-log-chip button, .ig-log-popup button, .ig-log-popup input {
    font: inherit; color: inherit; background: none; border: 0; padding: 0;
}
.ig-log-chip button, .ig-log-option {
    height: 100%; min-width: 0; gap: 5px; cursor: pointer;
    padding: 0 6px; border-radius: 5px; white-space: nowrap;
}
.ig-log-chip button + button { padding: 0 3px; flex: none; }
.ig-log-chip button:hover, .ig-log-chip button[aria-expanded="true"], .ig-log-popup summary:hover {
    background: var(--vscode-toolbar-hoverBackground, #8882);
}
.ig-log-chip[data-active="true"] {
    color: var(--vscode-textLink-foreground);
    background: color-mix(in srgb, var(--vscode-focusBorder) 16%, transparent);
}
.ig-log-chip svg, .ig-log-option svg, .ig-log-option span:first-child { flex: none; }
.ig-log-chip span, .ig-log-option span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ig-log-popup {
    position: fixed; box-sizing: border-box; z-index: 1000; padding: 5px;
    display: flex; flex-direction: column; overflow: auto;
    max-width: calc(100vw - 12px); font-size: 13px; line-height: 1.4;
}
.ig-log-popup > * { flex-shrink: 0; }
.ig-log-popup .ig-log-items { overflow-y: auto; flex: 1 1 auto; min-height: 30px; }
.ig-log-popup .ig-log-option, .ig-log-popup summary {
    width: 100%; text-align: left; height: 25px; padding: 0 8px; gap: 8px;
    cursor: pointer; border-radius: 5px; line-height: 25px;
}
.ig-log-option[aria-pressed=true] { color: var(--vscode-textLink-foreground); }
.ig-log-popup .ig-log-option:hover, .ig-log-popup .ig-log-option:focus-visible {
    color: var(--vscode-menu-selectionForeground, white);
    background: var(--vscode-menu-selectionBackground, #094771);
}
.ig-log-search { height: 30px; padding: 0 8px; gap: 8px; border-bottom: 1px solid ${PANEL_BORDER}; margin-bottom: 4px; }
.ig-log-search input { outline: none !important; width: 100%; min-width: 0; }
.ig-log-popup .ig-log-items + button, .ig-log-popup > button:nth-child(5), .ig-log-actions {
    margin-top: 4px; border-top: 1px solid ${PANEL_BORDER}; padding-top: 4px;
}
.ig-log-popup summary, .ig-log-popup p, .ig-log-dates label { color: var(--vscode-descriptionForeground); }
.ig-log-popup p { padding: 4px 8px; margin: 0; }
.ig-log-actions { justify-content: flex-end; padding: 6px; gap: 8px; }
.ig-log-actions button {
    padding: 3px 12px; border-radius: 5px; cursor: pointer;
    background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
}
.ig-log-actions button:last-child { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.ig-log-actions button:disabled { opacity: .45; cursor: default; }
.ig-log-dates { display: grid; padding: 8px; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; }
.ig-log-dates input {
    width: 100%; margin-top: 4px; padding: 3px 5px; background: var(--vscode-input-background);
    color: var(--vscode-input-foreground); border: 1px solid ${PANEL_BORDER}; border-radius: 4px;
}
body.vscode-dark .ig-log-dates input { color-scheme: dark; }
@container history (max-width: 760px) {
    .ig-log-chip:not(:first-child) button:first-child > svg:first-child { display: none; }
    .ig-log-chip { max-width: 110px; }
    .ig-log-project { max-width: 144px !important; }
}
@container history (max-width: 560px) {
    .ig-log-chip { flex: none; min-width: 0; }
    .ig-log-filters { flex-shrink: 0; }
    .ig-log-chip button span, .ig-log-chip button svg:nth-child(3) { display: none; }
    .ig-log-chip:not(:first-child) button:first-child > svg:first-child { display: block; }
    .ig-log-project { max-width: 132px !important; }
}
@container history (max-width: 380px) {
    .ig-log-project span, .ig-log-project svg:last-child, .ig-log-chip button + button { display: none; }
    .ig-log-project { min-width: 24px !important; padding: 0 4px !important; }
    .ig-log-toolbar { gap: 3px !important; }
}
`;
