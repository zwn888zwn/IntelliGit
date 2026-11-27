import { describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
const input = vi.hoisted(() => vi.fn());
vi.mock("vscode", () => ({
    window: { showInputBox: input },
    CancellationError: class extends Error {},
}));
import { HostCredentials, type HostFields } from "../../src/services/ssh/hostCredentials";
import { unsealPassword } from "../../src/services/ssh/passwordVault";
import { renderConfig, validateHosts } from "../../src/services/ssh/hosts";
import type { SecretStorage } from "vscode";

function device() {
    const data = new Map<string, string>();
    return new HostCredentials({
        get: async (k: string) => data.get(k),
        store: async (k: string, v: string) => data.set(k, v),
        delete: async (k: string) => data.delete(k),
    } as unknown as SecretStorage);
}
describe("SSH password portability", () => {
    const fields: HostFields = {
        name: "demo",
        group: "test",
        target: "test@localhost",
        auth: "password",
        storage: "sync",
        password: randomBytes(20).toString("hex"),
    };
    it("unlocks on another device, binds the ciphertext to the destination and keeps ssh_config clean", async () => {
        const a = device(),
            b = device(),
            phrase = randomBytes(18).toString("hex");
        input.mockResolvedValue(phrase);
        const host = await a.prepare(fields, undefined, []);
        const serialized = JSON.stringify(host);
        expect(serialized).not.toContain(fields.password);
        expect(serialized).not.toContain(phrase);
        const [synced] = validateHosts(JSON.parse("[" + serialized + "]"));
        expect(renderConfig("", [synced])).not.toContain(host.encryptedPassword);
        input.mockResolvedValueOnce("incorrect passphrase");
        await expect(b.read(synced)).rejects.toThrow();
        expect(await b.read(synced)).toBe(fields.password);
        input.mockClear();
        expect(await b.read(synced)).toBe(fields.password);
        expect(input).not.toHaveBeenCalled();
        await expect(
            unsealPassword(host.encryptedPassword!, phrase, "other@server"),
        ).rejects.toThrow();
        expect(
            (await a.prepare({ ...fields, password: "", group: "new" }, host, [host]))
                .encryptedPassword,
        ).toBe(host.encryptedPassword);
    });
    it("stores local credentials separately and honors per-connection prompting", async () => {
        const a = device(),
            b = device(),
            host = await a.prepare({ ...fields, storage: "local" }, undefined, []);
        expect(host.encryptedPassword).toBeUndefined();
        expect(JSON.stringify(host)).not.toContain(fields.password);
        input.mockReset().mockResolvedValue("other");
        expect(await a.read(host)).toBe(fields.password);
        expect(await b.read(host)).toBe("other");
        const ask = await a.prepare({ ...fields, password: "", storage: "ask" }, host, [host]);
        await a.retire(host, ask);
        expect(ask.localPasswordId).toBeUndefined();
        expect(await a.read(ask)).toBe("other");
        expect(await a.read(host)).toBe("other");
    });
});
