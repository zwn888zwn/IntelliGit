import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

const exec = promisify(execFile);
export const openSsh = (program: "ssh" | "sftp") => process.platform === "win32"
    ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", program + ".exe")
    : "/usr/bin/" + program;

export const configArgs = (file: string) => file === path.join(os.homedir(), ".ssh", "config") ? [] : ["-F", file];
const batchOptions = ["-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=12"];
export type RemoteEntry = { name: string; directory: boolean };
const shellLiteral = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";

// POSIX hosts: NUL framing keeps whitespace, Unicode, and newlines unambiguous.
// A single command lists the whole directory, without running stat for every file.
export function directoryCommand(directory: string) {
    if (directory !== "." && !directory.startsWith("/")) throw new Error("请输入远程绝对路径。");
    return `CDPATH=; cd ${shellLiteral(directory)} || exit 1
[ -r . ] && [ -x . ] || { echo 'Permission denied' >&2; exit 1; }
printf '%s\\0' "$PWD"
for f in ./* ./.[!.]* ./..?*; do
  if [ -d "$f" ]; then t=d; elif [ -f "$f" ]; then t=f; else continue; fi
  printf '%s%s\\0' "$t" "\${f#./}"
done`;
}

export function parseListing(bytes: Buffer) {
    const parts = bytes.toString("utf8").split("\0");
    const directory = parts.shift();
    if (!directory?.startsWith("/") || parts.pop() !== "") throw new Error("远程目录响应无效。");
    const entries: RemoteEntry[] = parts.map(record => {
        const name = record.slice(1);
        if (!/^[df]/.test(record) || !name || name === "." || name === ".." || name.includes("/")) {
            throw new Error("远程目录包含无效条目。");
        }
        return { name, directory: record[0] === "d" };
    });
    entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
    return { directory, entries };
}

export async function listDirectory(config: string, host: string, directory: string, signal: AbortSignal) {
    const result = await exec(openSsh("ssh"), [...configArgs(config), ...batchOptions, "-T", "--", host,
    `sh -c ${shellLiteral(directoryCommand(directory))}`], { encoding: "buffer", signal, cwd: os.homedir(), maxBuffer: 16 * 1024 * 1024 });
    return parseListing(result.stdout);
}

function batchPath(file: string) {
    if (/[\r\n\0]/.test(file)) throw new Error("系统 SFTP 不支持传输名称包含换行符的文件。");
    return '"' + file.replace(/["\\]/g, '\\$&') + '"';
}
function localPath(file: string) {
    return process.platform === "win32" ? file.replace(/\\/g, "/") : file;
}

export async function runSftp(args: string[], commands: string[], signal?: AbortSignal) {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
        const child = spawn(openSsh("sftp"), args, { cwd: os.homedir(), stdio: ["pipe", "ignore", "pipe"], signal, windowsHide: true });
        let error = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", text => { error = (error + text).slice(-4000); });
        child.on("error", reject);
        child.stdin.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") reject(e); });
        child.on("close", code => code === 0 ? resolve() : reject(new Error(error.trim() || `SFTP 退出（${code}）`)));
        child.stdin.end(commands.join("\n") + "\n");
    });
}
export const sftpArgs = (config: string, host: string) => ["-b", "-", ...configArgs(config), ...batchOptions, "--", host];

export async function download(args: string[], remote: string, local: string, signal: AbortSignal) {
    const tmp = await fs.mkdtemp(path.join(path.dirname(local), ".intelligit-"));
    try {
        const file = path.join(tmp, "download");
        await runSftp(args, [`get ${batchPath(remote)} ${batchPath(localPath(file))}`], signal);
        signal.throwIfAborted();
        await fs.rename(file, local);
    } finally { await fs.rm(tmp, { recursive: true, force: true }); }
}

export async function upload(args: string[], local: string, remote: string, replace: boolean, signal: AbortSignal) {
    const tmp = batchPath(path.posix.join(path.posix.dirname(remote), ".intelligit-" + randomUUID()));
    const dest = batchPath(remote);
    const put = `put ${batchPath(localPath(local))} ${tmp}`;
    // Hard-link publication fails atomically if another uploader created the file.
    const publish = replace ? [`rename ${tmp} ${dest}`] : [`ln ${tmp} ${dest}`, `rm ${tmp}`];
    try { await runSftp(args, [put, ...publish], signal); }
    catch (error) {
        await runSftp(args, ["-rm " + tmp], AbortSignal.timeout(12000)).catch(() => undefined);
        throw error;
    }
}
