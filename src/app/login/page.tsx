import { LoginForm } from "../../components/auth/login-form";
import { connection } from "next/server";
import { Suspense } from "react";
import { terminalLoginConfiguration } from "../../lib/auth/session";

export const metadata = { title: "Sign in | TradeTerminal", robots: { index: false, follow: false } };
type LoginProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };
async function ConfiguredLogin({ searchParams }: LoginProps) {
  await connection();
  let configuration;
  try {
    configuration = terminalLoginConfiguration();
  } catch {
    console.error("Terminal login configuration is invalid.");
    return <p role="alert" className="p-6 text-sm text-negative">Terminal login is unavailable. Check TERMINAL_LOGIN_MODE and the approved Kite account settings on the server.</p>;
  }
  const params = await searchParams;
  return <LoginForm kiteOnly={configuration.mode === "kite"} initialError={params.kite_error !== undefined
    ? "Kite sign-in failed or expired. Retry with the approved Kite account. If it persists, check the server account mapping." : ""} />;
}
export default function LoginPage(props: LoginProps) {
  return <Suspense fallback={<p className="p-6 text-sm text-muted">Loading sign in...</p>}><ConfiguredLogin {...props} /></Suspense>;
}
