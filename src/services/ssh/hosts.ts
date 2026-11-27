import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

export interface SshHost {
    name: string;
    target: string;
    group: string;
    auth?: "password";
    encryptedPassword?: string;
    localPasswordId?: string;
}

const alias = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u;
const marker = "# >>> IntelliGit SSH";
const endMarker = "# <<< IntelliGit SSH";

export function parseTarget(raw: string) {
    const target = raw.trim().replace(/^ssh\s+/, "");
    const match = /^(?:([A-Za-z0-9_][\w.-]*)@)?(\[[a-fA-F0-9:.%]+\]|[A-Za-z0-9_][A-Za-z0-9._-]*)(?::(\d+))?$/.exec(target);
    if (!match) throw new Error("请输入 user@host、host:port 或 user@[IPv6]:port。");
    const port = match[3] ? Number(match[3]) : undefined;
    if (port !== undefined && (port < 1 || port > 65535)) throw new Error("端口范围是 1–65535。");
    return { hostname: match[2].replace(/^\[|\]$/g, ""), user: match[1], port };
}

export function validateHosts(value: unknown): SshHost[] {
    if (!Array.isArray(value)) throw new Error("SSH 主机列表格式错误。");
    const names = new Set<string>();
    return value.map((host: SshHost) => {
        if (!host || typeof host.name !== "string" || !alias.test(host.name) ||
            typeof host.target !== "string" || typeof host.group !== "string") {
            throw new Error("主机别名可使用中英文、数字、下划线、短横线和点。");
        }
        if (names.has(host.name.toLowerCase())) throw new Error(`主机别名重复：${host.name}`);
        names.add(host.name.toLowerCase());
        parseTarget(host.target);
        const saved: SshHost = { name: host.name, target: host.target.trim(), group: host.group.trim() };
        if (host.auth === "password") {
            saved.auth = "password";
            if (host.localPasswordId !== undefined) {
                if (typeof host.localPasswordId !== "string" || !/^[0-9a-f-]{36}$/i.test(host.localPasswordId) || host.encryptedPassword !== undefined) throw new Error("无效的本机密码引用。");
                saved.localPasswordId = host.localPasswordId;
            }
            if (host.encryptedPassword !== undefined) {
                if (typeof host.encryptedPassword !== "string" || !/^v1\.[A-Za-z0-9+/]+=*$/.test(host.encryptedPassword) ||
                    host.encryptedPassword.length > 65536) throw new Error("无效的 SSH 密码密文。");
                saved.encryptedPassword = host.encryptedPassword;
            }
        }
        return saved;
    });
}

// Place the generated hosts before the first conditional block. Global directives
// keep their original scope, and an existing Host * remains a fallback.
export function renderConfig(original: string, hosts: SshHost[]): string {
    validateHosts(hosts);
    const lines = original.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const starts = lines.flatMap((line, index) => line.trim() === marker ? [index] : []);
    const ends = lines.flatMap((line, index) => line.trim() === endMarker ? [index] : []);
    if (starts.length !== ends.length || starts.length > 1 || starts[0] > ends[0]) {
        throw new Error("SSH 配置中的 IntelliGit 标记不完整，请检查配置文件。");
    }
    if (starts.length) lines.splice(starts[0], ends[0] - starts[0] + 1);
    if (!hosts.length) return lines.join("");

    const names = new Set(hosts.map(host => host.name.toLowerCase()));
    for (const line of lines) {
        const spec = /^\s*Host[\s=]+([^#]+)/i.exec(line)?.[1];
        if (spec?.trim().split(/\s+/).some(name => names.has(name.replace(/^"|"$/g, "").toLowerCase()))) {
            throw new Error("SSH 配置中已有同名 Host。请换一个主机别名。");
        }
    }
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    const block = [marker];
    for (const host of hosts) {
        const { hostname, user, port } = parseTarget(host.target);
        block.push(`Host ${host.name}`, `    HostName ${hostname}`);
        if (user) block.push(`    User ${user}`);
        if (port) block.push(`    Port ${port}`);
    }
    block.push(endMarker);
    const first = lines.findIndex(line => /^\s*(Host|Match)[\s=]/i.test(line));
    const at = first < 0 ? lines.length : first;
    if (at && !lines[at - 1].endsWith("\n")) lines[at - 1] += eol;
    lines.splice(at, 0, block.join(eol) + eol);
    return lines.join("");
}

async function readConfig(file: string) {
    try { return await fs.readFile(file, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
}

export async function syncConfig(config: string, hosts: SshHost[]) {
    let file = config;
    try { file = await fs.realpath(config); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        if (await fs.lstat(config).catch(() => undefined)) throw new Error("SSH 配置链接的目标不存在。", { cause: error });
    }
    const current = await readConfig(file);
    if (renderConfig(current, hosts) === current) return;
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const lock = file + ".intelligit-lock";
    for (let attempt = 0; ; attempt++) {
        try { await fs.mkdir(lock, { mode: 0o700 }); break; }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            if (attempt >= 40) throw new Error(`SSH 配置正在写入，请稍后重试：${lock}`, { cause: error });
            await delay(50);
        }
    }
    const temp = path.join(path.dirname(file), ".intelligit-" + randomUUID());
    try {
        const before = await readConfig(file);
        const after = renderConfig(before, hosts);
        if (before === after) return;
        const mode = (await fs.stat(file).catch(() => undefined))?.mode ?? 0o600;
        await fs.writeFile(temp, after, { flag: "wx", mode: mode & 0o777 });
        if (await readConfig(file) !== before) throw new Error("SSH 配置刚被其他程序修改，请重试。");
        await fs.rename(temp, file);
    } finally {
        try { await fs.rm(temp, { force: true }); } finally { await fs.rmdir(lock); }
    }
}
