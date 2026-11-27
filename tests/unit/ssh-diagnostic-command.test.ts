import { expect, it } from "vitest";
import { diagnosticCommand } from "../../src/services/ssh/diagnosticCommand";
import { execFileSync } from "node:child_process";
it("preserves quoted filenames, shell punctuation and grep expressions as literal arguments", () => {
    expect(diagnosticCommand('tail -n 5 "app log" | grep -Ei "time(out|d out)"', "/srv/a b")).toBe(
        "cd '/srv/a b' && 'tail' '-n' '5' 'app log' | 'grep' '-Ei' 'time(out|d out)'",
    );
    expect(diagnosticCommand("journalctl -u nginx --since '1 hour ago'")).toContain(
        "'journalctl' '--no-pager' '-u'",
    );
    if (process.platform !== "win32") {
        const command = diagnosticCommand('grep -F "a\'b | token"');
        expect(
            execFileSync("/bin/sh", ["-c", command], {
                input: "a'b | token\nother\n",
                encoding: "utf8",
            }),
        ).toBe("a'b | token\n");
    }
});
it("validates every pipeline stage and working directory before running", () => {
    for (const command of [
        "",
        "tail -f service.log",
        "pwd || uptime",
        "ls && pwd",
        "ls | sh",
        "journalctl --rotate",
        "hostname newname",
        "ls > change",
        "pwd\nls",
        'cat "unclosed',
    ]) {
        expect(() => diagnosticCommand(command)).toThrow();
    }
    expect(() => diagnosticCommand("pwd", "relative")).toThrow();
});
