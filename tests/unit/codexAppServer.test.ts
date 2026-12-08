import { describe, expect, it } from "vitest";
import { win32 } from "node:path";
import { windowsCodexExecutables } from "../../src/services/codexAppServer";

describe("Windows Codex CLI discovery", () => {
    const prefix = "C:\\Users\\Test User\\AppData\\Roaming\\npm";
    it.each([
        ["x64", "x86_64-pc-windows-msvc"],
        ["arm64", "aarch64-pc-windows-msvc"],
    ])("finds direct, nested and hoisted native %s binaries", (arch, target) => {
        const files = windowsCodexExecutables(prefix, arch);
        const packages = win32.join(prefix, "node_modules", "@openai");
        const platform = "codex-win32-" + arch;
        expect(files[0]).toBe(win32.join(prefix, "codex.exe"));
        expect(files).toContain(win32.join(packages, "codex", "node_modules", "@openai", platform, "vendor", target, "bin", "codex.exe"));
        expect(files).toContain(win32.join(packages, platform, "vendor", target, "bin", "codex.exe"));
        expect(files).toContain(win32.join(packages, "codex", "vendor", target, "codex", "codex.exe"));
    });
});
