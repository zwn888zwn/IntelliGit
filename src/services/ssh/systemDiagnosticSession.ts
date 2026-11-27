import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as os from "node:os";
import { diagnosticCommand } from "./diagnosticCommand";
import { configArgs, openSsh } from "./transport";

// One non-interactive OpenSSH process per diagnostic session. Only commands
// accepted by diagnosticCommand reach its stdin; each runs in its own subshell.
export class SystemDiagnosticSession {
    private readonly process;
    private pending?: { data: (bytes: Buffer) => void; fail: (error: Error) => void };
    private failure?: Error;
    private stderr = "";

    constructor(config: string, host: string, onClose: () => void) {
        this.process = spawn(
            openSsh("ssh"),
            [
                ...configArgs(config),
                "-T",
                "-a",
                "-x",
                "-o",
                "BatchMode=yes",
                "-o",
                "ClearAllForwardings=yes",
                "-o",
                "ConnectTimeout=12",
                "--",
                host,
                "sh -s",
            ],
            { cwd: os.homedir(), windowsHide: true },
        );
        const fail = (error: Error) => {
            if (this.failure) return;
            this.failure = error;
            this.pending?.fail(error);
            this.dispose();
            onClose();
        };
        this.process.stdout.on("data", (chunk: Buffer) => this.pending?.data(chunk));
        this.process.stderr.setEncoding("utf8").on("data", (s: string) => {
            this.stderr = (this.stderr + s).slice(-2048);
        });
        this.process.stdin.on("error", fail);
        this.process.on("error", fail);
        this.process.once("close", () => fail(new Error(this.stderr.trim() || "SSH 会话已断开。")));
    }

    async diagnose(
        input: string,
        cwd: string | undefined,
        cancelled: AbortSignal,
        write: (bytes: Buffer) => void,
    ) {
        const command = diagnosticCommand(input, cwd);
        const signal = AbortSignal.any([cancelled, AbortSignal.timeout(30_000)]);
        signal.throwIfAborted();
        if (this.failure) throw this.failure;
        if (this.pending) throw new Error("此会话正在执行命令。");
        // A random frame separates the exit status from arbitrary log bytes.
        const mark = Buffer.from("\0" + randomUUID() + ":");
        return new Promise<{ output: string; exitCode: number | null; truncated: boolean }>(
            (resolve, reject) => {
                let carry: Buffer = Buffer.alloc(0);
                const chunks: Buffer[] = [];
                let size = 0;
                let truncated = false;
                const cleanup = () => {
                    signal.removeEventListener("abort", abort);
                    this.pending = undefined;
                };
                const abort = () => {
                    cleanup();
                    this.dispose();
                    reject(signal.reason);
                };
                const collect = (bytes: Buffer) => {
                    const part = bytes.subarray(0, 32768 - size);
                    if (part.length) {
                        chunks.push(part);
                        write(part);
                        size += part.length;
                    }
                    if (part.length < bytes.length) truncated = true;
                };
                this.pending = {
                    fail: (error) => {
                        cleanup();
                        reject(error);
                    },
                    data: (chunk) => {
                        const bytes = Buffer.concat([carry, chunk]);
                        const index = bytes.indexOf(mark);
                        // Keep only a possible partial frame; ordinary output is visible immediately.
                        let end = index;
                        if (end < 0) {
                            end = bytes.lastIndexOf(0);
                            if (
                                end < 0 ||
                                !mark.subarray(0, bytes.length - end).equals(bytes.subarray(end))
                            )
                                end = bytes.length;
                        }
                        collect(bytes.subarray(0, end));
                        carry = bytes.subarray(end);
                        if (index >= 0 && carry.indexOf(0, mark.length) >= 0) {
                            const code = Number(
                                carry
                                    .subarray(mark.length, carry.indexOf(0, mark.length))
                                    .toString(),
                            );
                            cleanup();
                            resolve({
                                output: Buffer.concat(chunks).toString(),
                                exitCode: code,
                                truncated,
                            });
                        }
                    },
                };
                signal.addEventListener("abort", abort, { once: true });
                this.process.stdin.write(
                    `( ${command} ) </dev/null 2>&1\nprintf '\\000${mark.subarray(1).toString()}%d\\000' "$?"\n`,
                );
            },
        );
    }

    dispose() {
        this.process.stdin.end();
        this.process.kill();
    }
}
