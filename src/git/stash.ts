import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { GitExecutor } from "./executor";

const stashRef = "refs/stash";
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const lineEnding = process.platform === "win32" ? /\r?\n$/ : /\n$/;

export async function saveSelectedStash(
    executor: GitExecutor, args: string[], selected: string[], keepIndex: boolean,
): Promise<string> {
    const index = (await executor.run(["rev-parse", "--path-format=absolute", "--git-path", "index"])).replace(lineEnding, "");
    if (!path.isAbsolute(index)) throw new Error("Could not locate the selected worktree's Git index.");
    const lock = index + ".lock";
    const handle = await fs.open(lock, "wx").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") throw new Error("Another Git operation is updating this worktree's index. Try again.");
        throw error;
    });
    let temporaryDir: string | undefined;
    let published = false;
    try {
        const head = (await executor.run(["rev-parse", "--verify", "HEAD"])).trim();
        const changes = (await executor.run(["diff", "--cached", "--name-status", "--no-renames", "-z", head, "--"]))
            .split("\0");
        const staged: string[] = [];
        for (let i = 0; i + 1 < changes.length; i += 2) {
            if (changes[i] === "U") throw new Error("Resolve merge conflicts before creating a stash.");
            staged.push(changes[i + 1]);
        }
        const selectedStaged = new Set(staged.filter(file => selected.some(selection =>
            file === selection || file.startsWith(selection + "/"))));
        const otherStaged = staged.filter(file => !selectedStaged.has(file));

        // Git saves the entire alternate index even when stash push has a pathspec.
        temporaryDir = await fs.mkdtemp(path.join(tmpdir(), "intelligit-stash-index-"));
        const stashIndex = path.join(temporaryDir, "stash-index");
        const pathspecFile = path.join(temporaryDir, "paths");
        const runForPaths = async (command: string[], paths: Iterable<string>, targetIndex: string) => {
            await fs.writeFile(pathspecFile, Array.from(paths).join("\0") + "\0");
            return executor.runWithStderr(["--literal-pathspecs", ...command,
                `--pathspec-from-file=${pathspecFile}`, "--pathspec-file-nul"], targetIndex);
        };
        await fs.copyFile(index, stashIndex);
        if (otherStaged.length) {
            await runForPaths(["reset", "--quiet", head], otherStaged, stashIndex);
        }
        let keepTree: string | undefined;
        if (selectedStaged.size) {
            if (keepIndex) {
                keepTree = (await executor.runWithStderr(["write-tree"], stashIndex)).split(/\r?\n/, 1)[0];
                if (!objectId.test(keepTree)) throw new Error("Could not save the selected staged contents.");
            } else {
                const finalIndex = path.join(temporaryDir, "final-index");
                await fs.copyFile(index, finalIndex);
                await runForPaths(["reset", "--quiet", head], selectedStaged, finalIndex);
                await handle.chmod((await fs.stat(index)).mode & 0o777);
                await handle.writeFile(await fs.readFile(finalIndex));
            }
        }

        const result = await runForPaths(args, selected, stashIndex);
        if (keepTree) {
            // Native --keep-index can fail after creating a stash when the
            // selection also includes untracked files. Restore staged paths only.
            try {
                await runForPaths(["restore", `--source=${keepTree}`, "--worktree"], selectedStaged, stashIndex);
            } catch (error) {
                throw new Error(`Stash saved, but the selected staged files could not be restored: ${String(error)}`);
            }
        } else if (selectedStaged.size) {
            await handle.close();
            await fs.rename(lock, index);
            published = true;
        }
        return result;
    } finally {
        await handle.close();
        try {
            if (!published) await fs.unlink(lock);
        } finally {
            if (temporaryDir) await fs.rm(temporaryDir, { recursive: true, force: true });
        }
    }
}

function stashEntry(lines: string[], hash: string): number {
    const matches = lines.flatMap((line, index) => line.split(" ", 2)[1] === hash ? [index] : []);
    if (matches.length !== 1) throw new Error("Stash changed or is no longer available. Refresh the stash list.");
    return matches[0];
}

export async function stashRefFormat(executor: GitExecutor): Promise<"files" | "reftable"> {
    const format = (await executor.run(["rev-parse", "--show-ref-format"])).trim();
    if (format === "files" || format === "--show-ref-format") return "files";
    if (format === "reftable") return "reftable";
    throw new Error(`Unsupported Git reference format '${format}'.`);
}

/** Drop by commit identity while holding the same ref lock as native Git stash writers. */
export async function dropStash(executor: GitExecutor, hash: string): Promise<string> {
    if (!objectId.test(hash)) throw new Error("Invalid stash commit ID.");
    const format = await stashRefFormat(executor);
    const commonDir = (await executor.run(["rev-parse", "--path-format=absolute", "--git-common-dir"])).replace(lineEnding, "");
    if (!path.isAbsolute(commonDir)) throw new Error("Could not locate the shared stash ref and reflog.");
    if (format === "reftable") {
        await dropReftableStash(executor, commonDir, hash);
        return `Dropped stash (${hash})`;
    }
    const refFile = path.join(commonDir, stashRef);
    const logFile = path.join(commonDir, "logs", stashRef);
    // Preserve raw reflog bytes, including the original committer encoding.
    const readLines = async () => {
        const info = await fs.lstat(logFile).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") throw new Error("Stash is no longer available. Refresh the stash list.");
            throw error;
        });
        if (!info.isFile()) throw new Error("Expected a regular stash reflog file.");
        const log = await fs.readFile(logFile, "latin1");
        if (!log.endsWith("\n")) throw new Error("The stash reflog is empty or malformed.");
        const lines = log.slice(0, -1).split("\n");
        if (lines.some(line => {
            const [oldId, newId] = line.split(" ", 2);
            return !objectId.test(oldId) || !objectId.test(newId) ||
                oldId.length !== hash.length || newId.length !== hash.length;
        })) throw new Error("The stash reflog has an invalid object ID.");
        return lines;
    };

    const refLock = refFile + ".lock";
    const refHandle = await fs.open(refLock, "wx").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") throw new Error("Another Git operation is updating the stash. Try again.");
        if (error.code === "ENOENT") throw new Error("Stash is no longer available. Refresh the stash list.");
        throw error;
    });
    const logLock = logFile + ".lock";
    let logLocked = false;
    let refRenamed = false;
    let lastEntry = false;
    try {
        const refInfo = await fs.lstat(refFile).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return null; // the stash ref may be packed
            throw error;
        });
        if (refInfo && !refInfo.isFile()) throw new Error("Expected a regular stash reference file.");
        const lines = await readLines();
        const index = stashEntry(lines, hash);
        const top = lines.at(-1)!.split(" ", 2)[1];
        const current = (refInfo
            ? await fs.readFile(refFile, "ascii")
            : await executor.run(["rev-parse", "--verify", stashRef])).trim();
        if (current !== top) throw new Error("The stash ref and reflog disagree. Refresh the stash list.");
        lastEntry = lines.length === 1;
        if (!lastEntry) {
            const deletingTop = index === lines.length - 1;
            const previous = lines[index].split(" ", 1)[0];
            lines.splice(index, 1);
            // Mirror git reflog delete --rewrite --updateref.
            if (!deletingTop) lines[index] = previous + lines[index].slice(previous.length);
            const logMode = (await fs.stat(logFile)).mode & 0o777;
            const logHandle = await fs.open(logLock, "wx", logMode);
            logLocked = true;
            try {
                await logHandle.chmod(logMode);
                await logHandle.writeFile(lines.join("\n") + "\n", "latin1");
                if (deletingTop) {
                    if (refInfo) await refHandle.chmod(refInfo.mode & 0o777);
                    await refHandle.writeFile(lines.at(-1)!.split(" ", 2)[1] + "\n");
                }
            } finally {
                await logHandle.close();
            }
            await fs.rename(logLock, logFile);
            logLocked = false;
            if (deletingTop) {
                await refHandle.close();
                await fs.rename(refLock, refFile);
                refRenamed = true;
            }
        }
    } finally {
        await refHandle.close();
        try {
            if (logLocked) await fs.unlink(logLock);
        } finally {
            if (!refRenamed) await fs.unlink(refLock);
        }
    }

    if (lastEntry) {
        // Let Git delete both loose and packed refs. Verify the full reflog
        // after Git has obtained its own transaction lock.
        await executor.deleteRefIf(stashRef, hash, async () => {
            const lines = await readLines();
            if (lines.length !== 1 || stashEntry(lines, hash) !== 0) {
                throw new Error("Another Git operation changed the stash. Try again.");
            }
        });
    }
    return `Dropped stash (${hash})`;
}

async function dropReftableStash(executor: GitExecutor, commonDir: string, hash: string): Promise<void> {
    const liveTables = path.join(commonDir, "reftable");
    const manifest = path.join(liveTables, "tables.list");
    const lock = manifest + ".lock";
    const handle = await fs.open(lock, "wx").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") throw new Error("Another Git operation is updating the stash. Try again.");
        throw error;
    });
    const tableNames = (manifestContents: string) => {
        const names = manifestContents.trimEnd().split("\n");
        if (names.some(name => !/^0x[\da-f]+-0x[\da-f]+-[\da-f]+\.ref$/.test(name)) || new Set(names).size !== names.length) {
            throw new Error("Git's reftable manifest has invalid table names.");
        }
        return names;
    };
    let temporaryDir: string | undefined;
    let obsoleteTables: string[] = [];
    let published = false;
    const addedTables: string[] = [];
    try {
        const entries = (await executor.run(["stash", "list", "--format=%H"])).trim().split(/\r?\n/);
        const index = entries.indexOf(hash);
        if (index === -1 || index !== entries.lastIndexOf(hash)) {
            throw new Error("Stash changed or is no longer available. Refresh the stash list.");
        }
        if ((await executor.run(["rev-parse", "--verify", stashRef])).trim() !== entries[0]) {
            throw new Error("The stash ref and reflog disagree. Refresh the stash list.");
        }

        // Git's positional reflog deletion cannot accept an expected commit ID.
        // Edit a private copy while native writers are locked out, then publish
        // the new immutable tables through Git's atomic manifest replacement.
        const originalManifest = await fs.readFile(manifest, "ascii");
        const originalTables = tableNames(originalManifest);
        const originalNames = new Set(originalTables);
        temporaryDir = await fs.mkdtemp(path.join(commonDir, "intelligit-stash-"));
        const scratch = new GitExecutor(temporaryDir);
        const objectFormat = hash.length === 64 ? "sha256" : "sha1";
        await scratch.run(["init", "--quiet", "--bare", "--template=", "--ref-format=reftable", `--object-format=${objectFormat}`]);
        const scratchTables = path.join(temporaryDir, "reftable");
        const scratchManifest = path.join(scratchTables, "tables.list");
        for (const name of originalTables) {
            await fs.copyFile(path.join(liveTables, name), path.join(scratchTables, name), constants.COPYFILE_FICLONE);
        }
        await fs.writeFile(scratchManifest, originalManifest, "ascii");
        if (entries.length === 1) {
            await scratch.run(["update-ref", "--no-deref", "-d", stashRef, hash]);
        } else {
            await scratch.run(["reflog", "delete", "--rewrite", "--updateref", `${stashRef}@{${index}}`]);
        }
        const updatedManifest = await fs.readFile(scratchManifest, "ascii");
        if (updatedManifest === originalManifest) throw new Error("Git did not update the stash reflog.");
        const updatedTables = tableNames(updatedManifest);
        obsoleteTables = originalTables.filter(name => !updatedTables.includes(name));
        for (const name of updatedTables) {
            if (originalNames.has(name)) continue;
            const destination = path.join(liveTables, name);
            await fs.copyFile(path.join(scratchTables, name), destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
            addedTables.push(destination);
        }
        await handle.chmod((await fs.stat(manifest)).mode & 0o777);
        await handle.writeFile(updatedManifest, "ascii");
        await handle.close();
        await fs.rename(lock, manifest);
        published = true;
    } finally {
        await handle.close();
        try {
            if (published) {
                for (const name of obsoleteTables) await fs.unlink(path.join(liveTables, name)).catch(() => {});
            } else {
                try {
                    for (const file of addedTables) await fs.unlink(file).catch(() => {});
                } finally {
                    await fs.unlink(lock);
                }
            }
        } finally {
            if (temporaryDir) await fs.rm(temporaryDir, { recursive: true, force: true });
        }
    }
}
