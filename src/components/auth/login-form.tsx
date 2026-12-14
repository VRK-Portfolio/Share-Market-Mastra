"use client";

import { Button, Input } from "../ui/controls";
import { Form, Label, Spinner, TextField } from "@heroui/react";

import { useRef, useState } from "react";
import { Icon } from "../dashboard/icons";

export function LoginForm({ kiteOnly = false, initialError = "" }: { kiteOnly?: boolean; initialError?: string }) {
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  return <main className="auth-layout">
    <aside className="auth-story" aria-label="About TradeTerminal">
      <div className="flex items-center gap-3">
        <span className="app-brand-mark"><Icon name="chart" className="size-5" /></span>
        <span className="text-lg font-semibold tracking-tight">TradeTerminal</span>
      </div>
      <div className="max-w-md">
        <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-blue-300">Markets, in perspective</p>
        <h2 className="mt-5 text-4xl font-semibold leading-tight tracking-tight xl:text-5xl">More clarity.<br />Better-informed decisions.</h2>
        <p className="mt-6 text-sm leading-7 text-slate-400">Bring your research, portfolio and trading insights into one focused workspace. Built for a thoughtful approach to the markets.</p>
        <div className="mt-10 space-y-5 border-t border-white/10 pt-8">
          {([
            { icon: "chart", title: "Research with context", text: "Charts, technical indicators and market insights." },
            { icon: "layers", title: "One connected workspace", text: "Stocks, derivatives and your Kite portfolio." },
            { icon: "shield", title: "Keep risk in view", text: "Practice and review with paper trading." },
          ] as const).map(feature => <div key={feature.title} className="flex items-start gap-4">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-blue-300"><Icon name={feature.icon} className="size-[18px]" /></span>
            <div><p className="text-sm font-medium text-slate-100">{feature.title}</p><p className="mt-1 text-xs leading-relaxed text-slate-400">{feature.text}</p></div>
          </div>)}
        </div>
      </div>
      <p className="text-xs text-slate-500">Independent research. Not investment advice.</p>
    </aside>
    <section className="auth-form-panel" aria-labelledby="login-title">
      <div className="mb-12 flex items-center gap-3 lg:hidden">
        <span className="app-brand-mark"><Icon name="chart" className="size-5" /></span>
        <span className="text-lg font-semibold tracking-tight">TradeTerminal</span>
      </div>
      <p className="eyebrow">Your private market workspace</p>
      <h1 id="login-title" className="mt-2 text-3xl font-semibold tracking-tight">Welcome back</h1>
      <p className="mt-3 text-sm leading-relaxed text-muted">{kiteOnly ? "Sign in with your approved Kite account to access your workspace and connect market data." : "Sign in to TradeTerminal to continue your research. Connect your Kite account after signing in."}</p>
      <Form className="mt-7 space-y-5" onSubmit={async (event) => {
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
        {!kiteOnly && <><TextField name="email" type="email" isRequired isDisabled={busy}>
          <Label className="field-label">Email</Label>
          <Input name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={254} className="field mt-2 w-full" disabled={busy} />
        </TextField>
        <TextField name="password" type="password" isRequired isDisabled={busy}>
          <Label className="field-label">Password</Label>
          <Input name="password" type="password" autoComplete="current-password" required maxLength={256} className="field mt-2 w-full" disabled={busy} />
        </TextField></>}
        {error && <p role="alert" className="break-words text-sm text-negative">{error}</p>}
        <Button type="submit" className="primary-button mt-2 w-full justify-center text-sm" disabled={busy}>{busy && <Spinner size="sm" aria-label="Signing in" />}{busy ? "Signing in..." : kiteOnly ? "Sign in with Kite" : "Sign in"}{!busy && <Icon name="arrow" className="size-4" />}</Button>
      </Form>
      <div className="mt-8 border-t border-line pt-5">
      <p className="flex items-center gap-2 text-xs font-medium text-muted"><Icon name="shield" className="size-4 shrink-0" />Private access. Secure by design.</p>
      <p className="mt-3 text-xs leading-relaxed text-muted">No public registration. Sessions expire after eight hours.</p>
      {kiteOnly && <p className="mt-2 text-xs text-muted">Your Zerodha password and TOTP are entered only on Kite. Daily Kite login is still required.</p>}
      </div>
    </section>
  </main>;
}
