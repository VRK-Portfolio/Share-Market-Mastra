import { createHash } from "node:crypto";
import { z } from "zod";
import { GrowwHttpError } from "./client.ts";

export const accessTokenSchema = z.string().regex(/^[\x21-\x7E]{1,3000}$/);
export const connectionRequestSchema = z.union([
  z.object({ method: z.literal("API_KEY") }).strict(),
  z.object({ accessToken: accessTokenSchema }).strict(),
]);

export async function generateGrowwAccessToken(signal: AbortSignal) {
  const apiKey = process.env.GROWW_API_KEY?.trim();
  const apiSecret = process.env.GROWW_API_SECRET?.trim();
  if (!apiKey || !apiSecret) {
    throw new GrowwHttpError(503, "Set GROWW_API_KEY and GROWW_API_SECRET once in the server's .env file, then restart the app. Approve daily API access in Groww before connecting.");
  }
  if (!/^[\x21-\x7E]{1,3000}$/.test(apiKey)) {
    throw new GrowwHttpError(503, "GROWW_API_KEY is invalid. Copy the API key (not an access token or Bearer prefix) into the server's .env file and restart the app.");
  }
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const checksum = createHash("sha256").update(apiSecret + timestamp).digest("hex");
  const response = await fetch("https://api.groww.in/v1/token/api/access", {
    method: "POST",
    headers: {
      Accept: "application/json", "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`, "X-API-VERSION": "1.0",
    },
    body: JSON.stringify({ key_type: "approval", checksum, timestamp }),
    cache: "no-store", signal,
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      // Rejected API credentials do not invalidate an existing access-token session.
      throw new GrowwHttpError(403, "Groww rejected API-key authentication. Verify your server's API key/secret, approve today's API access at groww.in/trade-api/api-keys, then click Connect Groww again.");
    }
    if (response.status === 429) {
      throw new GrowwHttpError(429, "Groww's token-generation limit was reached. Wait before connecting again; Groww documents a 150-request daily limit. No automatic retry was made.");
    }
    throw new GrowwHttpError(502, "Groww could not generate an access token. Check its API status and your daily approval, then try connecting again.");
  }
  const body: unknown = await response.json();
  const result = z.object({ token: accessTokenSchema, isActive: z.boolean().optional() }).safeParse(body);
  if (!result.success) {
    throw new GrowwHttpError(502, "Groww returned an invalid token-generation response. Check your API key/secret and daily approval; no app session was created.");
  }
  if (result.data.isActive === false) {
    throw new GrowwHttpError(403, "Groww returned an inactive token. Approve today's API access in Groww, then connect again.");
  }
  return result.data.token;
}
