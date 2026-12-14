"use client";

import { Button } from "../ui/controls";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./icons";
import { KiteConnection } from "./kite-connection";
import { TerminalSessionControls } from "../auth/terminal-session-controls";
import { IndexTicker } from "./index-ticker";

export function Header({ connected, onConnectionChange, terminalExpiresAt }: {
  connected: boolean;
  onConnectionChange: (connected: boolean) => void;
  terminalExpiresAt: string;
}) {
  const pathname = usePathname();
  const workspaces = [
    { href: "/", label: "Stocks", icon: "chart" },
    { href: "/screener", label: "NIFTY 100 screener", icon: "search" },
    { href: "/fno", label: "Futures & options", icon: "layers" },
    { href: "/risk", label: "Risk & performance", icon: "shield" },
  ] as const;
  const currentWorkspace = workspaces.find(workspace => workspace.href === pathname);
  function toggleTheme() {
    const next = document.documentElement.classList.contains("dark") ? "light" : "dark";
    document.documentElement.classList.toggle("dark", next === "dark");
    try { localStorage.setItem("terminal-theme", next); } catch {
      // The selected theme still works when browser storage is disabled.
    }
  }

  return (
    <>
      <aside className="app-sidebar" aria-label="Workspace sidebar">
        <Link href="/" className="app-brand" aria-label="TradeTerminal home">
          <span className="app-brand-mark"><Icon name="chart" className="size-5" /></span>
          <span><span className="block text-base font-semibold tracking-tight">TradeTerminal</span><span className="text-[11px] text-muted">Your market workspace</span></span>
        </Link>
        <div className="mx-5 border-t border-line" />
        <nav aria-label="Trading workspaces" className="space-y-1 px-3 py-6">
          <p className="eyebrow mb-3 px-3">Workspace</p>
          {workspaces.map(workspace => <Link key={workspace.href} href={workspace.href} aria-current={pathname === workspace.href ? "page" : undefined} className="app-nav-link">
            <Icon name={workspace.icon} className="size-[18px] shrink-0" />{workspace.label}
          </Link>)}
        </nav>
        <div className="mt-auto p-4">
          <div className="rounded-xl border border-line bg-background p-4">
            <Icon name="shield" className="mb-3 size-5 text-accent" />
            <p className="text-xs font-semibold">Trade with perspective</p>
            <p className="mt-2 text-xs leading-relaxed text-muted">Technical insights support your research. They are not investment advice.</p>
          </div>
          <p className="mt-4 px-2 text-[10px] text-muted">Powered by Kite Connect</p>
        </div>
      </aside>
      <header className="app-topbar">
        <div className="flex min-h-16 items-center justify-between gap-2 px-4 py-3 sm:px-6 lg:px-8">
          <Link href="/" className="flex items-center gap-2.5 xl:hidden" aria-label="TradeTerminal home">
            <span className="app-brand-mark size-9"><Icon name="chart" className="size-5" /></span>
            <span className="hidden text-sm font-semibold tracking-tight sm:block">TradeTerminal</span>
          </Link>
          <div className="hidden xl:block"><p className="eyebrow">Market workspace</p><p className="mt-1 text-sm font-medium">{currentWorkspace?.label ?? "Overview"}</p></div>
          <div className="flex min-w-0 items-center gap-1 sm:gap-3">
            <KiteConnection connected={connected} onConnectionChange={onConnectionChange} />
            <span className="hidden h-6 border-l border-line sm:block" aria-hidden="true" />
            <Button type="button" className="icon-button" onClick={toggleTheme} aria-label="Toggle light/dark theme">
              <Icon name="sun" className="hidden size-[18px] dark:block" />
              <Icon name="moon" className="size-[18px] dark:hidden" />
            </Button>
            <TerminalSessionControls expiresAt={terminalExpiresAt} />
          </div>
        </div>
        <div className="border-t border-line px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <p className="eyebrow hidden items-center gap-2 sm:flex"><Icon name="chart" className="size-3.5" />Market overview</p>
            <IndexTicker connected={connected} onConnectionChange={onConnectionChange} />
          </div>
        </div>
        <div className="overflow-x-auto border-t border-line px-2 py-1 xl:hidden">
          <nav aria-label="Mobile trading workspaces" className="flex w-max min-w-full gap-1">
            {workspaces.map(workspace => <Link key={workspace.href} href={workspace.href} aria-current={pathname === workspace.href ? "page" : undefined} className="app-nav-link shrink-0 text-xs">
              <Icon name={workspace.icon} className="size-4" />{workspace.label}
            </Link>)}
          </nav>
        </div>
      </header>
    </>
  );
}
