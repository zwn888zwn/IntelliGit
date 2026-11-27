import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { parseTarget, renderConfig, syncConfig, validateHosts } from "../../src/services/ssh/hosts";
import { directoryCommand, deleteFiles, download, parseFileMode, parseListing, upload } from "../../src/services/ssh/transport";

const host = { name: "Test_Peter", group: "zzTech", target: "ssh demo@192.0.2.1:2222" };
let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "intelligit-ssh-test-")); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe("SSH hosts", () => {
    it("accepts portable targets and rejects config directives and arguments", () => {
        expect(parseTarget("dev@[::1]:2200")).toEqual({ hostname: "::1", user: "dev", port: 2200 });
        for (const target of ["-oFoo=1", "user@host\nProxyCommand bad", "host:65536", "ssh -v host"]) {
            expect(() => parseTarget(target)).toThrow();
        }
        const duplicates = [host, {...host, name:"test_peter"}];
        const aliases = validateHosts(duplicates);
        expect(aliases[0].name).toBe(host.name);
        expect(aliases[1].name).toMatch(/^test_peter-[0-9a-f]{6}$/);
        expect(validateHosts(duplicates)).toEqual(aliases);
        const reserved = validateHosts([...duplicates, {...host, name:aliases[1].name}]);
        expect(reserved[1].name).not.toBe(aliases[1].name);
        expect(reserved[2].name).toBe(aliases[1].name);
    });
    it("rewrites just its own block and keeps CRLF and global settings", () => {
        const before = "# existing\r\nConnectTimeout 8\r\nHost *\r\n  ServerAliveInterval 5\r\n";
        const one = renderConfig(before, [host]);
        expect(renderConfig(one, [host])).toBe(one);
        expect(renderConfig(one, [])).toBe(before);

        expect(() => renderConfig("# >>> IntelliGit SSH\nHost unknown\n", [])).toThrow();
    });
    it("retains an existing local Host and gives synced hosts stable non-conflicting names", async () => {
        const file = path.join(root, "config");
        const original = 'Host "TEST_PETER" spare\n  HostName original.example\n';
        await fs.writeFile(file, original);
        const requested = [host, {...host, name:"build"}];
        const saved = await syncConfig(file, requested);
        expect(saved[0].name).toMatch(/^Test_Peter-[a-f0-9]{6}$/);
        expect(saved[1].name).toBe("build");
        expect(await syncConfig(file, requested)).toEqual(saved);
        expect(await syncConfig(file, saved)).toEqual(saved);
        const text = await fs.readFile(file, "utf8");
        expect(text).toContain(original);
        expect(text).toContain("Host " + saved[0].name + "\n");
        expect(text).toContain("Host build\n");
    });
    it("creates aliases readable by OpenSSH and serializes concurrent writes", async () => {
        const file = path.join(root, ".ssh/config");
        await Promise.all([syncConfig(file, [host]), syncConfig(file, [host])]);
        const config = await fs.readFile(file, "utf8");
        expect(config.match(/Host Test_Peter/g)).toHaveLength(1);
        if (process.platform !== "win32") {
            const result = execFileSync("/usr/bin/ssh", ["-G", "-F", file, "--", host.name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
            expect(result).toContain("hostname 192.0.2.1\n");
            expect(result).toContain("user demo\n");
            expect(result).toContain("port 2222\n");
        }
    });
});
it.skipIf(process.platform === "win32")("lists directories containing quotes and newlines literally", async () => {
    const directory = path.join(root, "two ' words");
    await fs.mkdir(directory);
    await fs.mkdir(path.join(directory, "folder"));
    await fs.writeFile(path.join(directory, "one\ntwo"), "content");
    await fs.writeFile(path.join(directory, ".hidden"), "");
    const listing = parseListing(execFileSync("/bin/sh", ["-c", directoryCommand(directory)]));
    expect(listing.directory).toBe(directory);
    expect(listing.entries).toContainEqual({ name: "one\ntwo", directory: false });
    expect(listing.entries).toContainEqual({ name: ".hidden", directory: false });
    expect(listing.entries[0]).toEqual({ name: "folder", directory: true });
});

const server = ["/usr/libexec/sftp-server", "/usr/lib/openssh/sftp-server"].find(existsSync);
it.skipIf(!server)("transfers exact bytes over OpenSSH SFTP and keeps good copies on failure", async () => {
    const args = ["-b", "-", "-D", server!];
    const signal = new AbortController().signal;
    const local = path.join(root, 'a [1] * "file"');
    const remote = path.join(root, "test?[2]");
    const dest = path.join(root, "download");
    const data = Buffer.from([0, 255, 13, 10, 84]);
    await fs.writeFile(local, data);
    await upload(args, local, remote, undefined, signal);
    await download(args, remote, dest, signal);
    expect(await fs.readFile(dest)).toEqual(data);
    await fs.writeFile(local, "other");
    await expect(upload(args, local, remote, undefined, signal)).rejects.toThrow();
    expect(await fs.readFile(remote)).toEqual(data);
    for (const mode of [0o755, 0o640]) {
        await fs.chmod(remote, mode);
        const permissions = parseFileMode(execFileSync("ls", ["-ld", remote], {encoding:"utf8"}));
        await upload(args, local, remote, permissions, signal);
        expect((await fs.stat(remote)).mode & 0o777).toBe(mode);
    }
    expect(await fs.readFile(remote, "utf8")).toBe("other");
    const link = path.join(root, "script-link");
    await fs.symlink(remote, link);
    expect(() => parseFileMode(execFileSync("ls", ["-ld", link], {encoding:"utf8"}))).toThrow();
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    await expect(download(args, remote + "missing", dest, signal)).rejects.toThrow();
    expect(await fs.readFile(dest)).toEqual(data);
    expect((await fs.readdir(root)).filter(name => name.startsWith(".intelligit-"))).toEqual([]);
});

it.skipIf(!server)("deletes only the selected SFTP files, including literal wildcard names", async () => {
    const paths = Array.from({length:10}, (_,i)=>path.join(root,`file ${i} [a]*?.txt`));
    const keep = path.join(root,"file 0 abc.txt");
    await Promise.all([...paths,keep].map(file => fs.writeFile(file, "")));
    await deleteFiles(["-b","-","-D",server!],paths,new AbortController().signal);
    expect(await fs.readdir(root)).toEqual([path.basename(keep)]);
});
