"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Icon } from "./icons";

type ConnectionRequest = { accessToken: string } | { method: "API_KEY" };

async function sessionRequest(method: "GET" | "POST" | "DELETE", connection?: ConnectionRequest) {
  const response = await fetch(method === "GET" ? "/api/groww/session/status" : "/api/groww/session", {
    method,
    cache: "no-store",
    headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
    body: method === "POST" ? JSON.stringify(connection) : undefined,
    signal: AbortSignal.timeout(35_000),
  });
  const data: unknown = await response.json();
  if (!response.ok) {
    const message = data && typeof data === "object" && "error" in data && typeof data.error === "string"
      ? data.error
      : `Groww session request failed (${response.status}).`;
    throw new Error(message);
  }
  if (!data || typeof data !== "object" || !("connected" in data) || typeof data.connected !== "boolean") {
    throw new Error("Unexpected Groww session response.");
  }
  return data.connected;
}

export function GrowwConnection({ connected, onConnectionChange }: {
  connected: boolean;
  onConnectionChange: (connected: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const sessionRevision = useRef(0);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [accessToken, setAccessToken] = useState("");
  const [error, setError] = useState("");
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    let active = true;
    async function refresh() {
      if (pending.current) return;
      const revision = sessionRevision.current;
      try {
        const result = await sessionRequest("GET");
        if (active && revision === sessionRevision.current) {
          onConnectionChange(result);
          setError("");
        }
      } catch (error) {
        if (active && revision === sessionRevision.current) setError(error instanceof Error ? error.message : "Unable to check Groww connection.");
      } finally {
        if (active) setChecking(false);
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [onConnectionChange]);

  function close() {
    dialog.current?.close();
    setAccessToken("");
  }

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await establish({ accessToken: accessToken.trim() });
  }

  async function establish(connection: ConnectionRequest) {
    if (pending.current) return;
    pending.current = true;
    sessionRevision.current += 1;
    setError("");
    setBusy(true);
    try {
      onConnectionChange(await sessionRequest("POST", connection));
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to connect to Groww.");
    } finally {
      setAccessToken("");
      setBusy(false);
      pending.current = false;
    }
  }

  async function disconnect() {
    if (pending.current) return;
    pending.current = true;
    sessionRevision.current += 1;
    setBusy(true);
    setError("");
    try {
      onConnectionChange(await sessionRequest("DELETE"));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to disconnect from Groww.");
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        {connected && <span role="status" className="text-xs font-medium text-positive">Groww connected</span>}
        <button
          type="button"
          className="secondary-button text-xs"
          disabled={checking || busy}
          onClick={connected ? disconnect : () => { setError(""); setModalOpen(true); dialog.current?.showModal(); }}
        >
          <Icon name={connected ? "logout" : "link"} className="size-4" />
          {checking ? "Checking Groww..." : busy ? "Please wait..." : connected ? "Disconnect" : "Connect Groww"}
        </button>
      </div>
      {error && !modalOpen && <p role="alert" className="max-w-72 text-xs text-negative">{error}</p>}
      <dialog
        ref={dialog}
        aria-labelledby="groww-title"
        aria-describedby="groww-description"
        className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-line bg-panel p-6 text-foreground shadow-xl backdrop:bg-black/50"
        onCancel={(event) => { if (busy) event.preventDefault(); }}
        onClose={() => { setAccessToken(""); setModalOpen(false); }}
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id="groww-title" className="text-lg font-semibold">Connect to Groww</h2>
          <button type="button" className="icon-button" aria-label="Close Groww connection" disabled={busy} onClick={close}>
            <Icon name="close" className="size-4" />
          </button>
        </div>
        <p id="groww-description" className="mb-5 text-sm leading-6 text-muted">
          Approve today&apos;s API access in Groww, then connect. Your server uses its API key and secret to generate and verify the token. No daily token copy/paste.
        </p>
        <div className="flex flex-wrap gap-3">
          <a className="secondary-button text-sm" href="https://groww.in/trade-api/api-keys" target="_blank" rel="noreferrer">Approve access in Groww</a>
          <button type="button" className="primary-button text-sm" disabled={busy}
            onClick={() => { void establish({ method: "API_KEY" }); }}>{busy ? "Connecting..." : "Connect Groww"}</button>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-negative">{error}</p>}
        <details className="workspace-details mt-4 text-xs">
          <summary>One-time server setup</summary>
          <p className="mt-2 leading-relaxed text-muted">Create an API key and secret on Groww&apos;s API Keys page. Set GROWW_API_KEY and GROWW_API_SECRET in your server&apos;s .env file and restart the app. Keep GROWW_SESSION_SECRET as a separate random secret of at least 32 characters. Never paste these secrets into chat or browser code.</p>
          <p className="mt-2 text-muted">Groww still requires daily approval. Generated tokens stay in the existing encrypted, HttpOnly session cookie; this does not place any order.</p>
        </details>
        <details className="workspace-details mt-3 text-xs">
          <summary>Manual access token (fallback)</summary>
        <form onSubmit={connect} className="space-y-4">
          <div>
            <label htmlFor="groww-access-token" className="field-label mb-2">Access token</label>
            <input
              id="groww-access-token"
              type="password"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              maxLength={3000}
              value={accessToken}
              disabled={busy}
              onChange={(event) => setAccessToken(event.target.value)}
              className="field w-full"
              placeholder="Paste access token (without Bearer)"
            />
          </div>
          <div className="flex justify-end gap-3">
            <button type="button" className="secondary-button text-sm" disabled={busy} onClick={close}>Cancel</button>
            <button type="submit" className="primary-button text-sm" disabled={busy || !accessToken.trim()}>
              {busy ? "Connecting..." : "Connect with token"}
            </button>
          </div>
        </form>
        </details>
      </dialog>
    </div>
  );
}
