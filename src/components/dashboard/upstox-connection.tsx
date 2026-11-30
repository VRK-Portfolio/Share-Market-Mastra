"use client";

import { useEffect, useState } from "react";
import { Icon } from "./icons";

export function UpstoxConnection({ connected, onConnectionChange }: {
  connected: boolean; onConnectionChange: (connected: boolean) => void;
}) {
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    let loginFailed = params.get("upstox") === "error";
    if (params.has("upstox")) {
      params.delete("upstox");
      window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}${window.location.hash}`);
    }
    async function refresh() {
      try {
        const response = await fetch("/api/upstox/session/status", { cache: "no-store" });
        const body: unknown = await response.json();
        if (!response.ok || !body || typeof body !== "object" || !("connected" in body) || typeof body.connected !== "boolean") {
          throw new Error("Unable to check the Upstox connection.");
        }
        if (active && !body.connected) { window.location.replace("/login"); return; }
        if (active) {
          onConnectionChange(body.connected);
          if (loginFailed) setError("Upstox login failed or was declined. Check the registered redirect URL and try again.");
        }
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : "Unable to check Upstox.");
      } finally { loginFailed = false; if (active) setChecking(false); }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    const timer = setInterval(refresh, 30_000);
    return () => { active = false; clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [onConnectionChange]);
  async function connectOrDisconnect() {
    if (!connected) { window.location.replace("/login"); return; }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/upstox/session", {
        method: "DELETE", cache: "no-store",
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
        ? body.error : "Upstox connection request failed.");
      if (!body || typeof body !== "object" || !("connected" in body) || body.connected !== false) throw new Error("Invalid Upstox disconnect response.");
      window.location.replace("/login");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to connect to Upstox."); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-col items-end gap-1">
    <div className="flex items-center gap-2">
      {connected && <span role="status" className="text-xs font-medium text-positive">Upstox connected</span>}
      <button type="button" className="secondary-button text-xs" disabled={checking || busy} onClick={connectOrDisconnect}>
        <Icon name={connected ? "logout" : "link"} className="size-4" />
        {checking ? "Checking Upstox..." : busy ? "Please wait..." : connected ? "Disconnect" : "Connect Upstox"}
      </button>
    </div>
    {error && <p role="alert" className="max-w-80 text-xs text-negative">{error}</p>}
  </div>;
}
