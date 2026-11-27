import * as vscode from "vscode";
import { createHash, randomUUID } from "node:crypto";
import { sealPassword, unsealPassword } from "./passwordVault";
import { validateHosts, type SshHost } from "./hosts";

export type PasswordStorage = "ask" | "local" | "sync";
export interface HostFields {
    name: string;
    target: string;
    group: string;
    auth: "system" | "password";
    storage: PasswordStorage;
    password: string;
}
const unlockKey = "ssh.passwordSync.passphrase";
const localKey = (host: SshHost) =>
    "ssh.password." +
    host.localPasswordId +
    "." +
    createHash("sha256").update(host.target).digest("hex");

export class HostCredentials {
    constructor(private readonly secrets: vscode.SecretStorage) {}

    private async unlock(existing?: SshHost) {
        const cached = await this.secrets.get(unlockKey);
        const check = async (phrase: string) => {
            if (existing?.encryptedPassword)
                await unsealPassword(existing.encryptedPassword, phrase, existing.target);
        };
        if (cached) {
            try {
                await check(cached);
                return cached;
            } catch {
                /* A synced vault can use another passphrase. */
            }
        }
        const phrase = await vscode.window.showInputBox({
            title: existing ? "解锁同步密码" : "设置密码同步口令",
            password: true,
            ignoreFocusOut: true,
            prompt: existing
                ? "输入加密这些密码时使用的同步口令"
                : "在其他电脑上用这个口令解密。请妥善保管。",
            validateInput: (text) =>
                text.length < 12 ? "同步口令至少需要 12 个字符。" : undefined,
        });
        if (!phrase) throw new vscode.CancellationError();
        if (existing) {
            try {
                await check(phrase);
            } catch (cause) {
                throw new Error("无法解密，请检查同步口令和主机地址。", { cause });
            }
        } else {
            const again = await vscode.window.showInputBox({
                title: "确认同步口令",
                password: true,
                ignoreFocusOut: true,
            });
            if (again === undefined) throw new vscode.CancellationError();
            if (again !== phrase) throw new Error("两次输入的同步口令不一致。");
        }
        await this.secrets.store(unlockKey, phrase);
        return phrase;
    }
    async read(host: SshHost) {
        if (host.encryptedPassword)
            return unsealPassword(host.encryptedPassword, await this.unlock(host), host.target);
        if (host.localPasswordId) {
            const secret = await this.secrets.get(localKey(host));
            if (secret !== undefined) return secret;
        }
        const value = await vscode.window.showInputBox({
            title: "SSH 登录 · " + host.name,
            prompt: host.target,
            password: true,
            ignoreFocusOut: true,
        });
        if (!value) throw new vscode.CancellationError();
        return value;
    }
    async rememberLogin(host: SshHost, password: string) {
        if (host.localPasswordId && (await this.secrets.get(localKey(host))) === undefined) {
            await this.secrets.store(localKey(host), password);
        }
    }
    async prepare(fields: HostFields, previous: SshHost | undefined, all: SshHost[]) {
        const [next] = validateHosts([
            {
                name: fields.name.trim(),
                target: fields.target.trim().replace(/^ssh\s+/, ""),
                group: fields.group.trim(),
                auth: fields.auth === "password" ? "password" : undefined,
            },
        ]);
        if (next.auth !== "password" || fields.storage === "ask") return next;
        let password = fields.password;
        if (!password) {
            if (previous?.auth !== "password" || next.target !== previous.target)
                throw new Error("请输入此主机的登录密码。");
            if (fields.storage === "sync" && previous.encryptedPassword)
                return { ...next, encryptedPassword: previous.encryptedPassword };
            if (fields.storage === "local" && previous.localPasswordId)
                return { ...next, localPasswordId: previous.localPasswordId };
            password = await this.read(previous);
        }
        if (fields.storage === "sync") {
            const phrase = await this.unlock(all.find((h) => h.encryptedPassword));
            next.encryptedPassword = await sealPassword(password, phrase, next.target);
        } else {
            next.localPasswordId = randomUUID();
            await this.secrets.store(localKey(next), password);
        }
        return next;
    }
    async retire(host: SshHost | undefined, keep?: SshHost) {
        if (host?.localPasswordId && host.localPasswordId !== keep?.localPasswordId)
            await this.secrets.delete(localKey(host));
    }
}
