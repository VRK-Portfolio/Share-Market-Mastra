"use client";

import { useRef, useState } from "react";

export function LoginForm({ loginFailed = false }: { loginFailed?: boolean }) {
  const [error, setError] = useState(loginFailed ? "Upstox login failed or was declined. Check the registered redirect URL and try again." : "");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function login() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/upstox/auth", { method: "POST", cache: "no-store", signal: AbortSignal.timeout(20_000) });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
        ? body.error : "Unable to start Upstox login.");
      if (!body || typeof body !== "object" || !("url" in body) || typeof body.url !== "string") throw new Error("Upstox login URL is unavailable.");
      const url = new URL(body.url);
      if (url.origin !== "https://api.upstox.com" || url.pathname !== "/v2/login/authorization/dialog") throw new Error("Invalid Upstox authorization URL.");
      window.location.assign(url.href);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to sign in with Upstox.");
    } finally { pending.current = false; setBusy(false); }
  }
  return <main className="flex min-h-screen items-center justify-center px-4 py-10">
    <section className="panel w-full max-w-sm p-6 sm:p-8" aria-labelledby="login-title">
      <p className="text-sm font-bold tracking-tight">Trade<span className="text-accent">Terminal</span></p>
      <h1 id="login-title" className="mt-5 text-2xl font-semibold">Sign in with Upstox</h1>
      <p className="mt-2 text-sm text-muted">Use your Upstox account to open the dashboard. No separate terminal username or password is required.</p>
      <button type="button" className="secondary-button mt-6 w-full justify-center" disabled={busy} onClick={login}>
        {busy ? "Opening Upstox..." : "Continue with Upstox"}
      </button>
      {error && <p role="alert" className="mt-4 break-words text-sm text-negative">{error}</p>}
      <p className="mt-5 text-xs text-muted">You stay signed in while your saved Upstox session is valid. Sign in again only after disconnecting or when Upstox expires or revokes access.</p>
    </section>
  </main>;
}
