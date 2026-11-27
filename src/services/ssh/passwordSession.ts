import {
    Client,
    type ClientChannel,
    type FileEntryWithStats,
    type SFTPWrapper,
    type Stats,
} from "ssh2";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import * as os from "node:os";
import * as vscode from "vscode";
import { diagnosticCommand } from "./diagnosticCommand";
import { parseTarget, type SshHost } from "./hosts";

const call = <T>(run: (done: (error: Error | undefined | null, result: T) => void) => void) =>
    new Promise<T>((resolve, reject) => run((err, value) => (err ? reject(err) : resolve(value))));

export class PasswordSession {
    private readonly client = new Client();
    private files?: Promise<SFTPWrapper>;
    private closed = false;

    async connect(host: SshHost, password: string, state: vscode.Memento, onClose?: () => void) {
        const { hostname, user = os.userInfo().username, port = 22 } = parseTarget(host.target);
        const endpoint = hostname + ":" + port;
        const key = "ssh.fingerprint." + endpoint;
        await new Promise<void>((resolve, reject) => {
            this.client.once("ready", resolve).once("close", () => {
                this.closed = true;
                onClose?.();
                reject(new Error("SSH 连接已断开。"));
            });
            this.client.on("error", reject);
            this.client.connect({
                host: hostname,
                username: user,
                port,
                password,
                readyTimeout: 90000,
                keepaliveInterval: 20000,
                hostVerifier: (raw: Buffer, verify: (valid: boolean) => void) => {
                    const fingerprint =
                        "SHA256:" +
                        createHash("sha256").update(raw).digest("base64").replace(/=+$/, "");
                    const known = state.get<string>(key);
                    if (known === fingerprint) {
                        verify(true);
                        return;
                    }
                    const title = known ? "SSH 主机指纹已更改" : "首次连接 SSH 主机";
                    const detail = [endpoint, fingerprint, known && "原指纹：" + known]
                        .filter(Boolean)
                        .join("\n");
                    void (async () => {
                        const ok = await vscode.window.showWarningMessage(
                            `${title} · ${host.name}\n${detail}`,
                            "已核对，信任",
                        );
                        if (ok !== "已核对，信任") return false;
                        await state.update(key, fingerprint);
                        return true;
                    })().then(verify, () => verify(false));
                },
            });
        });
    }
    dispose() {
        this.client.destroy();
    }
    async diagnose(
        input: string,
        cwd: string | undefined,
        cancelled: AbortSignal,
        write?: (bytes: Buffer) => void,
    ) {
        const command = diagnosticCommand(input, cwd);
        const signal = AbortSignal.any([cancelled, AbortSignal.timeout(30_000)]);
        signal.throwIfAborted();
        if (this.closed) throw new Error("SSH 会话已断开。");
        return new Promise<{ output: string; exitCode: number | null; truncated: boolean }>(
            (resolve, reject) => {
                const chunks: Buffer[] = [];
                let channel: ClientChannel | undefined,
                    count = 0,
                    finished = false;
                const cleanup = () => {
                    finished = true;
                    signal.removeEventListener("abort", abort);
                    this.client.off("close", disconnected);
                };
                const fail = (err: Error) => {
                    if (!finished) {
                        cleanup();
                        reject(err);
                    }
                };
                const disconnected = () => fail(new Error("SSH 会话已断开。"));
                const abort = () => {
                    fail(signal.reason);
                    channel?.close();
                };
                const complete = (code: number | null, truncated: boolean) => {
                    if (finished) return;
                    cleanup();
                    resolve({
                        output: Buffer.concat(chunks).toString("utf8"),
                        exitCode: code,
                        truncated,
                    });
                };
                const collect = (chunk: Buffer) => {
                    if (finished) return;
                    const remaining = 32768 - count;
                    const part = chunk.subarray(0, remaining);
                    chunks.push(part);
                    write?.(part);
                    count += Math.min(chunk.length, remaining);
                    if (chunk.length > remaining) {
                        complete(null, true);
                        channel?.close();
                    }
                };
                signal.addEventListener("abort", abort, { once: true });
                this.client.once("close", disconnected);
                try {
                    this.client.exec(command, (err, stream) => {
                        if (err) {
                            fail(err);
                            return;
                        }
                        channel = stream;
                        stream.on("error", fail);
                        if (finished) {
                            stream.close();
                            return;
                        }
                        stream.on("data", collect);
                        stream.stderr.on("data", collect);
                        stream.once("close", (code?: number) => complete(code ?? null, false));
                        stream.end();
                    });
                } catch (error) {
                    fail(error as Error);
                }
            },
        );
    }
    terminal(): vscode.Pseudoterminal {
        const output = new vscode.EventEmitter<string>(),
            close = new vscode.EventEmitter<void>();
        const decoder = new StringDecoder("utf8");
        let stream: ClientChannel | undefined,
            size: vscode.TerminalDimensions | undefined,
            closed = false;
        const finish = () => {
            if (closed) return;
            closed = true;
            this.client.off("close", finish);
            output.fire(decoder.end());
            close.fire();
            output.dispose();
            close.dispose();
        };
        return {
            onDidWrite: output.event,
            onDidClose: close.event,
            open: (initial) => {
                if (this.closed) {
                    finish();
                    return;
                }
                size = initial;
                this.client.once("close", finish);
                this.client.shell(
                    { term: "xterm-256color", cols: size?.columns, rows: size?.rows },
                    (error, channel) => {
                        if (error) {
                            output.fire(error.message + "\r\n");
                            finish();
                            return;
                        }
                        if (closed) {
                            channel.close();
                            return;
                        }
                        stream = channel;
                        if (size) stream.setWindow(size.rows, size.columns, 0, 0);
                        channel.on("data", (data: Buffer) => output.fire(decoder.write(data)));
                        channel.on("error", finish).on("close", finish);
                    },
                );
            },
            close: () => {
                stream?.close();
                finish();
            },
            handleInput: (data) => {
                stream?.write(data);
            },
            setDimensions: (dimensions) => {
                size = dimensions;
                stream?.setWindow(size.rows, size.columns, 0, 0);
            },
        };
    }
    private sftp() {
        this.files ??= call<SFTPWrapper>((done) => this.client.sftp(done)).catch((error) => {
            this.files = undefined;
            throw error;
        });
        return this.files;
    }
    async list(directory: string, signal: AbortSignal) {
        const sftp = await this.sftp();
        const dir = await call<string>((done) => sftp.realpath(directory, done));
        const names = await call<FileEntryWithStats[]>((done) => sftp.readdir(dir, done));
        signal.throwIfAborted();
        return {
            directory: dir,
            entries: names
                .filter(
                    (f) =>
                        f.filename &&
                        !f.filename.includes("/") &&
                        f.filename !== "." &&
                        f.filename !== "..",
                )
                .map((f) => ({ name: f.filename, directory: f.attrs.isDirectory() }))
                .sort(
                    (a, b) =>
                        Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
                ),
        };
    }
    async deleteFiles(paths: string[], signal: AbortSignal) {
        const sftp = await this.sftp();
        for (const file of paths) {
            signal.throwIfAborted();
            try {
                await call<void>((done) => sftp.unlink(file, done));
            } catch (error) {
                throw new Error(
                    `${file} · ${error instanceof Error ? error.message : String(error)}`,
                    { cause: error },
                );
            }
        }
    }
    async download(remote: string, local: string, signal: AbortSignal) {
        const sftp = await this.sftp();
        const tmp = await fs.mkdtemp(path.join(path.dirname(local), ".intelligit-"));
        try {
            const file = path.join(tmp, "download");
            await pipeline(
                sftp.createReadStream(remote),
                createWriteStream(file, { flags: "wx" }),
                { signal },
            );
            signal.throwIfAborted();
            await fs.rename(file, local);
        } finally {
            await fs.rm(tmp, { recursive: true, force: true });
        }
    }
    async upload(local: string, remote: string, replace: boolean, signal: AbortSignal) {
        const sftp = await this.sftp();
        const tmp = path.posix.join(path.posix.dirname(remote), ".intelligit-" + randomUUID());
        try {
            await pipeline(
                createReadStream(local),
                sftp.createWriteStream(tmp, { flags: "wx", mode: 0o600 }),
                { signal },
            );
            signal.throwIfAborted();
            if (replace) {
                const attrs = await call<Stats>((done) => sftp.lstat(remote, done));
                if (!attrs.isFile() || (attrs.mode & 0o7000) !== 0) {
                    throw new Error("无法安全保留目标文件权限，已停止覆盖。");
                }
                await call<void>((done) => sftp.chmod(tmp, attrs.mode & 0o777, done));
                signal.throwIfAborted();
            }
            await call<void>((done) =>
                replace
                    ? sftp.ext_openssh_rename(tmp, remote, done)
                    : sftp.rename(tmp, remote, done),
            );
        } catch (error) {
            if (!this.closed) await call<void>((done) => sftp.unlink(tmp, done)).catch(() => {});
            throw error;
        }
    }
}
