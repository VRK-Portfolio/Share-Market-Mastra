import { scrypt, timingSafeEqual } from "node:crypto";
import { compare, hash } from "bcryptjs";

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error); else resolve(key);
    });
  });
}
const legacyHashPattern = /^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/;
export const bcryptHashPattern = /^\$2[aby]\$(?:0[4-9]|1[0-4])\$[./A-Za-z0-9]{53}$/;
export const passwordHashPattern = /^(?:scrypt:[a-f0-9]{32}:[a-f0-9]{128}|\$2[aby]\$(?:0[4-9]|1[0-4])\$[./A-Za-z0-9]{53})$/;
export async function hashTerminalPassword(password: string) {
  if (Buffer.byteLength(password, "utf8") > 72) throw new Error("Passwords must not exceed 72 UTF-8 bytes.");
  return hash(password, 12);
}
export async function verifyTerminalPassword(password: string, hash: string) {
  if (!passwordHashPattern.test(hash)) throw new Error("Terminal password hash is not configured correctly.");
  if (!legacyHashPattern.test(hash)) {
    return Buffer.byteLength(password, "utf8") <= 72 && await compare(password, hash);
  }
  const [, salt, expected] = hash.split(":");
  return timingSafeEqual(await derive(password, salt), Buffer.from(expected, "hex"));
}
