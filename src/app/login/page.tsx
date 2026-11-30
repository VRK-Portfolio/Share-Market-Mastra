import { LoginForm } from "../../components/auth/login-form";
import { Suspense } from "react";

export const metadata = { title: "Sign in | TradeTerminal", robots: { index: false, follow: false } };
type LoginProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };
async function LoginContent({ searchParams }: LoginProps) {
  return <LoginForm loginFailed={(await searchParams).upstox === "error"} />;
}
export default function LoginPage(props: LoginProps) {
  return <Suspense fallback={<p className="p-6 text-sm text-muted">Loading Upstox login...</p>}><LoginContent {...props} /></Suspense>;
}
