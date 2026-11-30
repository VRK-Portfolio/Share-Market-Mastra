import { fetchPortfolio } from "../../../../lib/upstox/portfolio.ts";

export async function GET(request: Request) {
  return fetchPortfolio(request, "positions");
}
