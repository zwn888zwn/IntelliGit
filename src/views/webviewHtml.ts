import * as vscode from "vscode";
import { randomBytes } from "crypto";
import { SYSTEM_FONT_STACK } from "../utils/constants";

interface WebviewShellOptions {
    extensionUri: vscode.Uri;
    webview: vscode.Webview;
    scriptFile: string;
    styleFiles?: string[];
    title: string;
    backgroundVar?: string;
    loadingLabel?: string;
}

export function buildWebviewShellHtml({
    extensionUri,
    webview,
    scriptFile,
    styleFiles = [],
    title,
    loadingLabel,
    backgroundVar = "var(--vscode-editor-background)",
}: WebviewShellOptions): string {
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", scriptFile));
    const styleUris = styleFiles.map((styleFile) =>
        webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", styleFile)),
    );
    const nonce = createNonce();
    const styleLinks = styleUris
        .map((styleUri) => `    <link rel="stylesheet" href="${styleUri}">`)
        .join("\n");

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:;">
    <title>${title}</title>
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        html, body, #root {
            width: 100%; height: 100%; overflow: hidden;
            font-family: ${SYSTEM_FONT_STACK};
            font-size: 13px;
            color: var(--vscode-foreground);
            background: ${backgroundVar};
        }
        ${loadingLabel ? `
        .intelligit-initial-loading {
            position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
            gap: 8px; color: var(--vscode-descriptionForeground); pointer-events: none;
        }
        .intelligit-initial-loading::before {
            content: ""; width: 12px; height: 12px; border: 2px solid currentColor;
            border-right-color: transparent; border-radius: 50%; animation: intelligit-loading-turn 0.9s linear infinite;
        }
        @keyframes intelligit-loading-turn { to { transform: rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) { .intelligit-initial-loading::before { animation: none; } }` : ""}
    </style>
${styleLinks ? `${styleLinks}\n` : ""}
</head>
<body>
    <div id="root">${loadingLabel ? `<div class="intelligit-initial-loading" role="status">${loadingLabel.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</div>` : ""}</div>
    <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function createNonce(): string {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const bytes =
        typeof globalThis.crypto?.getRandomValues === "function"
            ? globalThis.crypto.getRandomValues(new Uint8Array(32))
            : randomBytes(32);
    let r = "";
    for (let i = 0; i < 32; i++) r += chars.charAt(bytes[i] % chars.length);
    return r;
}
