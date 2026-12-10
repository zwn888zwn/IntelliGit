import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { WorktreeGroupMenu } from "../webviews/react/commitGraphTypes";

interface Member { name: string; path: string; marker?: string | null }

export async function worktreeMarker(root: string): Promise<string> {
    const info = await fs.lstat(path.join(root, ".git"), { bigint: true });
    if (!info.isFile()) throw new Error("Expected a linked Git worktree: " + root);
    return [info.dev, info.ino, info.birthtimeNs].join(":");
}
export interface WorktreeGroup extends WorktreeGroupMenu { roots: string[] }

const pathKey = (value: string) => process.platform === "win32" ? path.normalize(value).toLowerCase() : path.normalize(value);

function readMembers(raw: string): Member[] {
    const { folders } = JSON.parse(raw);
    if (!Array.isArray(folders) || !folders.every(member =>
        member && typeof member.name === "string" && typeof member.path === "string" && path.isAbsolute(member.path))) return [];
    return folders;
}

function workspaceContents(members: Member[]): string {
    return JSON.stringify({ folders: members.map(({ name, path }) => ({ name, path })) }, null, 2) + "\n";
}

/** Reconcile only IntelliGit's generated workspace files after Git removed a member. */
export async function cleanupBatchWorkspaces(storage: string, deletedPath: string, deletedMarker: string): Promise<void> {
    const batches = path.join(storage, "workspaces");
    const directories = await fs.readdir(batches, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
    });
    const deletedKey = pathKey(deletedPath);
    for (const entry of directories) {
        if (!entry.isDirectory() || !entry.name.startsWith("batch-")) continue;
        const directory = path.join(batches, entry.name);
        const records = path.join(directory, "members.json");
        const files = await fs.readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return [];
            throw error;
        });
        const workspaceFiles = files.filter(file => file.isFile() && /^worktrees-.*\.code-workspace$/.test(file.name));
        if (workspaceFiles.length > 1) continue;
        const workspace = workspaceFiles.length ? path.join(directory, workspaceFiles[0].name) : undefined;
        const recordsEntry = files.find(file => file.name === "members.json");
        if ((recordsEntry && !recordsEntry.isFile()) || (!recordsEntry && !workspace)) continue;
        let hasRecords = !!recordsEntry;
        const source = hasRecords ? records : workspace!;
        const snapshot = await fs.readFile(source, "utf8").catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return "";
            throw error;
        });
        let members: Member[];
        try { members = readMembers(snapshot); } catch { continue; }
        const removed = members.find(member => pathKey(member.path) === deletedKey);
        if (!removed || new Set(members.map(member => pathKey(member.path))).size !== members.length) continue;
        if (hasRecords && removed.marker !== deletedMarker) continue;
        if (!hasRecords && snapshot !== workspaceContents(members)) continue;

        // Two VS Code windows can finish deleting different members of the same batch.
        const lock = path.join(directory, "workspace-cleanup.lock");
        let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
        for (let attempt = 0; ; attempt++) {
            try {
                handle = await fs.open(lock, "wx");
                break;
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code === "ENOENT") break;
                if (code !== "EEXIST" || attempt >= 20) throw error;
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
        if (!handle) continue;
        let published = false;
        try {
            // The lock also gives us a same-directory temporary file for atomic replacement.
            const workspaceText = workspace && await fs.readFile(workspace, "utf8").catch((error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return undefined;
                throw error;
            });
            if (!hasRecords) {
                const recordInfo = await fs.lstat(records).catch((error: NodeJS.ErrnoException) => {
                    if (error.code === "ENOENT") return null;
                    throw error;
                });
                if (recordInfo) {
                    if (!recordInfo.isFile()) continue;
                    members = readMembers(await fs.readFile(records, "utf8"));
                    if (!members.some(member => pathKey(member.path) === deletedKey && member.marker === deletedMarker)) continue;
                    hasRecords = true;
                }
            }
            const legacyBirth = !hasRecords && workspace
                ? (await fs.lstat(workspace, { bigint: true })).birthtimeNs : undefined;
            if (legacyBirth !== undefined && BigInt(deletedMarker.split(":").at(-1)!) > legacyBirth) continue;
            const remaining: Member[] = [];
            for (const member of members) {
                if (pathKey(member.path) === deletedKey) continue;
                const info = await fs.lstat(path.join(member.path, ".git"), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
                    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
                    throw error;
                });
                if (!info?.isFile()) continue;
                const marker = [info.dev, info.ino, info.birthtimeNs].join(":");
                if (hasRecords ? member.marker === marker : legacyBirth !== undefined && info.birthtimeNs <= legacyBirth) {
                    remaining.push({ ...member, marker });
                }
            }
            if (workspace && workspaceText !== undefined) {
                let generated = false;
                try {
                    const folders = readMembers(workspaceText);
                    generated = workspaceText === workspaceContents(folders) && folders.every(folder =>
                        members.some(member => member.path === folder.path && member.name === folder.name));
                } catch { /* User-edited workspace. */ }
                if (generated && remaining.length) {
                    if (!hasRecords) {
                        const original = members.map(member =>
                            pathKey(member.path) === deletedKey ? { ...member, marker: deletedMarker } :
                                remaining.find(item => item.path === member.path) ?? member);
                        await fs.writeFile(records, JSON.stringify({ folders: original }), { flag: "wx" });
                    }
                    await handle.writeFile(workspaceContents(remaining));
                    await handle.close();
                    if ((await fs.lstat(workspace)).isFile() && await fs.readFile(workspace, "utf8") === workspaceText) {
                        await fs.rename(lock, workspace);
                        published = true;
                    }
                    continue;
                }
                if (generated) {
                    if (!(await fs.lstat(workspace)).isFile() || await fs.readFile(workspace, "utf8") !== workspaceText) continue;
                    await fs.unlink(workspace);
                }
            }
            if (!remaining.length && hasRecords) await fs.unlink(records).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== "ENOENT") throw error;
            });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        } finally {
            await handle.close();
            if (!published) await fs.rm(lock, { force: true });
            await fs.rmdir(directory).catch((error: NodeJS.ErrnoException) => {
                if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code ?? "")) throw error;
            });
        }
    }
}

// Only read batches written by IntelliGit. An arbitrary multi-root window does not define a group.
export async function worktreeGroupsFor(storage: string, paths: string[]): Promise<Record<string, WorktreeGroup[]>> {
    const result: Record<string, WorktreeGroup[]> = {};
    const wanted = new Map(paths.map(p => [pathKey(p), p]));
    const batches = path.join(storage, "workspaces");
    let entries;
    try { entries = await fs.readdir(batches, { withFileTypes: true }); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return result;
        throw error;
    }
    for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith("batch-")) continue;
        const directory = path.join(batches, entry.name);
        try {
            // Older releases only wrote the workspace. Accept its original generated form.
            let file = path.join(directory, "members.json");
            try { await fs.access(file); }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
                const files = (await fs.readdir(directory)).filter(name => /^worktrees-.*\.code-workspace$/.test(name));
                if (files.length !== 1) continue;
                file = path.join(directory, files[0]);
            }
            const [raw, metadata] = await Promise.all([fs.readFile(file, "utf8"), fs.lstat(file)]);
            if (!metadata.isFile()) continue;
            const legacy = file.endsWith(".code-workspace");
            if (legacy && raw !== JSON.stringify(JSON.parse(raw), null, 2) + "\n") continue;
            const members = readMembers(raw);
            if (members.length < 2) continue;
            const roots = members.map(m => m.path);
            const keys = roots.map(pathKey);
            if (new Set(keys).size !== keys.length || !keys.some(k => wanted.has(k))) continue;
            // A removed and recreated worktree at the same pathname belongs to a different batch.
            if (legacy) {
                const markers = await Promise.all(roots.map(root => fs.lstat(path.join(root, ".git"))));
                if (markers.some(m => !m.isFile() || m.birthtimeMs > metadata.birthtimeMs)) continue;
            } else {
                const markers = await Promise.all(roots.map(worktreeMarker));
                if (!members.every((member, index) => member.marker === markers[index])) continue;
            }
            const group = {
                id: createHash("sha256").update(entry.name).update(raw).digest("hex"),
                names: members.map(m => m.name), roots,
            };
            for (const key of keys) {
                const location = wanted.get(key);
                if (location) (result[location] ??= []).push(group);
            }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("IntelliGit could not read worktree batch", directory, error);
        }
    }
    return result;
}
