import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";

const saltSize = 16,
    ivSize = 12,
    tagSize = 16;
const derive = (passphrase: string, salt: Buffer) =>
    new Promise<Buffer>((resolve, reject) =>
        scrypt(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 << 20 }, (err, key) =>
            err ? reject(err) : resolve(key),
        ),
    );

export async function sealPassword(password: string, passphrase: string, target: string) {
    const salt = randomBytes(saltSize),
        iv = randomBytes(ivSize);
    const key = await derive(passphrase, salt);
    try {
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(Buffer.from(target));
        const data = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
        return "v1." + Buffer.concat([salt, iv, cipher.getAuthTag(), data]).toString("base64");
    } finally {
        key.fill(0);
    }
}

export async function unsealPassword(envelope: string, passphrase: string, target: string) {
    if (!/^v1\.[A-Za-z0-9+/]+=*$/.test(envelope) || envelope.length > 65536)
        throw new Error("密码密文格式无效。");
    const bytes = Buffer.from(envelope.slice(3), "base64");
    const body = saltSize + ivSize + tagSize;
    if (bytes.length <= body) throw new Error("密码密文不完整。");
    const key = await derive(passphrase, bytes.subarray(0, saltSize));
    try {
        const decipher = createDecipheriv(
            "aes-256-gcm",
            key,
            bytes.subarray(saltSize, saltSize + ivSize),
        );
        decipher.setAAD(Buffer.from(target));
        decipher.setAuthTag(bytes.subarray(saltSize + ivSize, body));
        return Buffer.concat([decipher.update(bytes.subarray(body)), decipher.final()]).toString(
            "utf8",
        );
    } finally {
        key.fill(0);
    }
}
