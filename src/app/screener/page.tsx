import { Suspense } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { sessionToken } from "../../lib/upstox/session";
import { Nifty100Screener } from "../../components/dashboard/nifty100-screener";

async function PrivateScreener() {
  await connection();
  const cookieStore = await cookies();
  let session;
  try {
    session = sessionToken(new Request("http://terminal.internal", { headers: { cookie: cookieStore.toString() } }));
  } catch {
    console.error("Upstox stock screener access could not be verified.");
    return <p role="alert" className="p-6 text-sm text-negative">Upstox access could not be verified. Check the server session configuration, then reload.</p>;
  }
  if (!session) redirect("/login");
  return <Nifty100Screener />;
}

export default function ScreenerPage() {
  return <Suspense fallback={<p className="p-6 text-sm text-muted">Verifying terminal access...</p>}><PrivateScreener /></Suspense>;
}
