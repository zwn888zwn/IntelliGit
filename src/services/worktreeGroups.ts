import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { WorktreeGroupMenu } from "../webviews/react/commitGraphTypes";

interface Member { name: string; path: string; marker?: string }

export async function worktreeMarker(root: string): Promise<string> {
    const info = await fs.lstat(path.join(root, ".git"), { bigint: true });
    if (!info.isFile()) throw new Error("Expected a linked Git worktree: " + root);
    return [info.dev, info.ino, info.birthtimeNs].join(":");
}
export interface WorktreeGroup extends WorktreeGroupMenu { roots: string[] }

const pathKey = (value: string) => process.platform === "win32" ? path.normalize(value).toLowerCase() : path.normalize(value);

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
            const { folders } = JSON.parse(raw);
            if (!Array.isArray(folders) || folders.length < 2 || !folders.every(m =>
                m && typeof m.name === "string" && typeof m.path === "string" && path.isAbsolute(m.path))) continue;
            const members: Member[] = folders;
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
