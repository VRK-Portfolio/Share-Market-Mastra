import { fetchPortfolio } from "../../../../lib/broker/portfolio.ts";

export async function GET(request: Request) {
  return fetchPortfolio(request, "positions");
}
