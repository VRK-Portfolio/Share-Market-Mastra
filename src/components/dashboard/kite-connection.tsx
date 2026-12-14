"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

export function KiteConnection({ connected, onConnectionChange }: {
  connected: boolean; onConnectionChange: (connected: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const revision = useRef(0);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let loginFailed = new URLSearchParams(window.location.search).has("kite_error");
    if (loginFailed) {
      const url = new URL(window.location.href);
      url.searchParams.delete("kite_error");
      window.history.replaceState(null, "", url);
    }
    async function refresh() {
      if (pending.current) return;
      const current = revision.current;
      try {
        const response = await fetch("/api/kite/session/status", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
        const body: unknown = await response.json();
        if (!response.ok || !body || typeof body !== "object" || !("connected" in body) || typeof body.connected !== "boolean") {
          throw new Error("Unable to check Kite connection.");
        }
        if (active && current === revision.current) {
          onConnectionChange(body.connected);
          if (loginFailed) {
            setError("Kite connection failed or expired. Start Connect Kite again and approve the login.");
            loginFailed = false;
          }
        }
      } catch (error) {
        if (active && current === revision.current) setError(error instanceof Error ? error.message : "Unable to check Kite connection.");
      } finally { if (active) setChecking(false); }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, [onConnectionChange]);

  async function mutate(method: "POST" | "DELETE") {
    if (pending.current) return;
    pending.current = true; revision.current++; setBusy(true); setError("");
    try {
      const response = await fetch("/api/kite/session", { method, cache: "no-store", signal: AbortSignal.timeout(20_000) });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "Kite connection request failed.");
      if (method === "POST") {
        if (!body || typeof body !== "object" || !("url" in body) || typeof body.url !== "string" ||
          new URL(body.url).origin !== "https://kite.zerodha.com") throw new Error("Invalid Kite login destination.");
        window.location.assign(body.url);
      } else {
        onConnectionChange(false);
        window.dispatchEvent(new Event("kite-disconnect"));
      }
    } catch (error) { setError(error instanceof Error ? error.message : "Kite connection failed."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <div className="flex flex-col items-end gap-1">
    <div className="flex items-center gap-2">
      {connected && <span role="status" className="text-xs font-medium text-positive">Kite connected</span>}
      <button type="button" className="secondary-button text-xs" disabled={checking || busy}
        onClick={connected ? () => { void mutate("DELETE"); } : () => { setError(""); dialog.current?.showModal(); }}>
        <Icon name={connected ? "logout" : "link"} className="size-4" />
        {checking ? "Checking Kite..." : busy ? "Please wait..." : connected ? "Disconnect" : "Connect Kite"}
      </button>
    </div>
    {error && <p role="alert" className="max-w-72 text-xs text-negative">{error}</p>}
    <dialog ref={dialog} aria-labelledby="kite-title"
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-line bg-panel p-6 text-foreground shadow-xl backdrop:bg-black/50">
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 id="kite-title" className="text-lg font-semibold">Connect to Kite</h2>
        <button type="button" className="icon-button" aria-label="Close Kite connection" disabled={busy} onClick={() => dialog.current?.close()}><Icon name="close" className="size-4" /></button>
      </div>
      <p className="mb-5 text-sm leading-6 text-muted">Sign in securely with Zerodha. Your password and TOTP are entered only on Kite. Live and historical data require the Connect subscription.</p>
      <button type="button" className="primary-button text-sm" disabled={busy} onClick={() => { void mutate("POST"); }}>{busy ? "Connecting..." : "Continue to Kite"}</button>
      <details className="workspace-details mt-4 text-xs"><summary>One-time server setup</summary>
        <p className="mt-2 leading-relaxed text-muted">Set KITE_API_KEY, KITE_API_SECRET, KITE_SESSION_SECRET and KITE_REDIRECT_URI on the server. Register the same callback URL in your Kite developer app. Daily Kite login is required.</p>
      </details>
    </dialog>
  </div>;
}
