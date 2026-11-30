import { holdingsResponseSchema, positionsResponseSchema } from "./portfolio-schemas.ts";
import { upstoxErrorResponse, requireUpstoxSession } from "./client.ts";
import { loadPortfolio } from "./api.ts";
import { sessionResponseHeaders } from "./session.ts";

export async function fetchPortfolio(request: Request, resource: "holdings" | "positions") {
  const token = requireUpstoxSession(request);
  if (token instanceof Response) return token;

  let segment: string | null = null;
  if (resource === "positions") {
    segment = new URL(request.url).searchParams.get("segment");
    if (segment !== null) {
      if (segment !== "CASH" && segment !== "FNO") {
        return Response.json(
          { error: "The positions segment must be CASH or FNO, or omitted for all segments." },
          { status: 400, headers: sessionResponseHeaders },
        );
      }
    }
  }

  try {
    const data = await loadPortfolio(token, resource, AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]));
    const schema = resource === "holdings" ? holdingsResponseSchema : positionsResponseSchema;
    const result = schema.safeParse(data);
    if (!result.success) {
      console.error(`Upstox returned an unsuccessful or invalid ${resource} response.`);
      return Response.json(
        { error: `Upstox returned an unsuccessful or invalid ${resource} response. Please try again.` },
        { status: 502, headers: sessionResponseHeaders },
      );
    }
    if (resource === "positions" && segment) {
      const positions = positionsResponseSchema.parse(result.data);
      positions.payload.positions = positions.payload.positions.filter(item => item.segment === segment);
      return Response.json(positions, { headers: sessionResponseHeaders });
    }
    return Response.json(result.data, { headers: sessionResponseHeaders });
  } catch (error) {
    return upstoxErrorResponse(error, `Unable to fetch Upstox ${resource}. Please try again.`);
  }
}
