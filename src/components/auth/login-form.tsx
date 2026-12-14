"use client";

import { useRef, useState } from "react";

export function LoginForm({ kiteOnly = false, initialError = "" }: { kiteOnly?: boolean; initialError?: string }) {
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  return <main className="flex min-h-screen items-center justify-center px-4 py-10">
    <section className="panel w-full max-w-sm p-6 sm:p-8" aria-labelledby="login-title">
      <p className="text-sm font-bold tracking-tight">Trade<span className="text-accent">Terminal</span></p>
      <h1 id="login-title" className="mt-5 text-2xl font-semibold">Sign in</h1>
      <p className="mt-2 text-sm text-muted">{kiteOnly ? "Sign in once with your approved Kite account to access the terminal and connect market data." : "Private terminal access. Connect your Kite account after signing in."}</p>
      <form className="mt-6 space-y-4" onSubmit={async (event) => {
        event.preventDefault();
        if (pending.current) return;
        const form = event.currentTarget;
        const fields = new FormData(form);
        pending.current = true; setBusy(true); setError("");
        try {
          const response = await fetch(kiteOnly ? "/api/kite/session" : "/api/auth/login", {
            method: "POST", cache: "no-store",
            ...(!kiteOnly ? { headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ email: fields.get("email"), password: fields.get("password") }) } : {}),
            signal: AbortSignal.timeout(30_000),
          });
          const body: unknown = await response.json();
          if (kiteOnly) {
            if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "Unable to start Kite sign-in.");
            if (!body || typeof body !== "object" || !("url" in body) || typeof body.url !== "string" ||
              new URL(body.url).origin !== "https://kite.zerodha.com") throw new Error("Invalid Kite login destination.");
            window.location.assign(body.url);
            return;
          }
          if (!response.ok || !body || typeof body !== "object" || !("authenticated" in body) || body.authenticated !== true) {
            throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "Unable to sign in.");
          }
          form.reset();
          window.location.replace("/");
        } catch (error) {
          setError(error instanceof Error ? error.message : "Unable to sign in. Retry when the server is available.");
        } finally { pending.current = false; setBusy(false); }
      }}>
        {!kiteOnly && <><label className="field-label block">Email
          <input name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={254} className="field mt-2 w-full" disabled={busy} />
        </label>
        <label className="field-label block">Password
          <input name="password" type="password" autoComplete="current-password" required maxLength={256} className="field mt-2 w-full" disabled={busy} />
        </label></>}
        {error && <p role="alert" className="break-words text-sm text-negative">{error}</p>}
        <button type="submit" className="secondary-button w-full justify-center" disabled={busy}>{busy ? "Signing in..." : kiteOnly ? "Sign in with Kite" : "Sign in"}</button>
      </form>
      <p className="mt-5 text-xs text-muted">No public registration. Sessions expire after eight hours.</p>
      {kiteOnly && <p className="mt-2 text-xs text-muted">Your Zerodha password and TOTP are entered only on Kite. Daily Kite login is still required.</p>}
    </section>
  </main>;
}
