import { randomBytes } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { hashTerminalPassword } from "../src/lib/auth/password.ts";
import nextEnv from "@next/env";
import { terminalEmailSchema, terminalUsers } from "../src/lib/auth/users.ts";
import { closePaperDatabase } from "../src/lib/paper/database.ts";

nextEnv.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });

async function credentials() {
  if (!process.stdin.isTTY) {
    let input = "";
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 4096) throw new Error("Setup input is too large.");
    }
    return JSON.parse(input);
  }
  let muted = false;
  const output = new Writable({ write(chunk, encoding, callback) {
    if (!muted) process.stdout.write(chunk, encoding);
    callback();
  } });
  const prompt = createInterface({ input: process.stdin, output, terminal: true });
  try {
    const email = await prompt.question("Terminal email: ");
    const name = await prompt.question("Display name: ");
    process.stdout.write("Administrator password (hidden): ");
    muted = true;
    const password = await prompt.question("");
    muted = false;
    process.stdout.write("\n");
    return { email, name, password };
  } finally { prompt.close(); }
}
try {
  const migrate = process.argv.includes("--migrate-existing");
  const input = migrate ? { email: "trader@example.com", name: "Sample trader" } : await credentials();
  const email = terminalEmailSchema.parse(input?.email);
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 100 ||
    (!migrate && (typeof input.password !== "string" || input.password.length < 12 || Buffer.byteLength(input.password, "utf8") > 72))) {
    throw new Error("Enter a display name and a password of at least 12 characters and at most 72 UTF-8 bytes.");
  }
  const passwordHash = migrate ? process.env.TERMINAL_ADMIN_PASSWORD_HASH?.trim() : await hashTerminalPassword(input.password);
  if (!passwordHash) throw new Error("No existing administrator hash to migrate. Run interactive setup instead.");
  let previous;
  try { previous = await readFile(".env", "utf8"); } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;
    previous = "";
  }
  if (process.env.TERMINAL_SESSION_SECRET && process.env.TERMINAL_SESSION_SECRET.length < 32) {
    throw new Error("TERMINAL_SESSION_SECRET must have at least 32 characters.");
  }
  const values = new Map(process.env.TERMINAL_SESSION_SECRET ? [] : [
    ["TERMINAL_SESSION_SECRET", randomBytes(48).toString("hex")],
  ]);
  const seen = new Set();
  const lines = previous.split(/\r?\n/).flatMap((line) => {
    const key = /^\s*(?:export\s+)?([A-Z_]+)\s*=/.exec(line)?.[1];
    if (!values.has(key)) return [line];
    if (seen.has(key)) return [];
    seen.add(key);
    return [`${key}=${values.get(key)}`];
  });
  for (const [key, value] of values) if (!seen.has(key)) lines.push(`${key}=${value}`);
  if (values.size) {
    await writeFile(".env", `${lines.join("\n").trimEnd()}\n`, { mode: 0o600 });
    await chmod(".env", 0o600);
  }
  await terminalUsers.save(email, input.name.trim(), passwordHash, !migrate);
  console.log(migrate
    ? "Created trader@example.com in MongoDB users with the existing terminal password hash. No default password was created. Legacy hashes upgrade to bcrypt at successful login."
    : "Terminal user saved in MongoDB users with a bcrypt password hash. Sign in with the configured email. Prior sessions for changed credentials are invalidated.");
} catch {
  console.error("Terminal login setup failed. Check email/name, password length (12+ characters, at most 72 UTF-8 bytes), MongoDB access and .env permissions. Migration never overwrites an existing user. Credentials are not logged.");
  process.exitCode = 1;
} finally {
  try { await closePaperDatabase(); } catch {
    console.error("MongoDB connection cleanup failed.");
    process.exitCode = 1;
  }
}
