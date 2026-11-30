import { createHash } from "node:crypto";
import { upstoxAccountIdentity } from "../upstox/identity.ts";

export async function paperAccountIdentity(token: string, signal: AbortSignal) {
  const userId = await upstoxAccountIdentity(token, signal);
  return createHash("sha256").update(`upstox-paper:v1:${userId}`).digest("hex");
}
