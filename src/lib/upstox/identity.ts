import { createHash } from "node:crypto";
import { loadProfile } from "./api.ts";

export class UpstoxAccountInactiveError extends Error {}
const accounts = new Map<string, { userId: string; expiresAt: number }>();

export async function upstoxAccountIdentity(token: string, signal: AbortSignal) {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const cached = accounts.get(tokenHash);
  if (cached && cached.expiresAt > Date.now()) return cached.userId;
  const profile = await loadProfile(token, signal);
  if (!profile.data.is_active) throw new UpstoxAccountInactiveError("The Upstox account is not active.");
  if (accounts.size >= 200) {
    for (const [key, account] of accounts) if (account.expiresAt <= Date.now()) accounts.delete(key);
    if (accounts.size >= 200) accounts.delete(accounts.keys().next().value!);
  }
  accounts.set(tokenHash, { userId: profile.data.user_id, expiresAt: Date.now() + 30_000 });
  return profile.data.user_id;
}
