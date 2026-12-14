import { fundsResponseSchema, holdingsResponseSchema, positionsResponseSchema } from "./portfolio-schemas.ts";
import { brokerErrorResponse, brokerJson, requireBrokerSession } from "./client.ts";
import { sessionResponseHeaders } from "./session.ts";

export async function fetchPortfolio(request: Request, resource: "holdings" | "positions" | "funds") {
  const token = requireBrokerSession(request);
  if (token instanceof Response) return token;

  const url = new URL(`https://broker.internal/${resource}`);
  if (resource === "positions") {
    const segment = new URL(request.url).searchParams.get("segment");
    if (segment !== null) {
      if (segment !== "CASH" && segment !== "FNO") {
        return Response.json(
          { error: "The positions segment must be CASH or FNO, or omitted for all segments." },
          { status: 400, headers: sessionResponseHeaders },
        );
      }
      url.searchParams.set("segment", segment);
    }
  }

  try {
    const data = await brokerJson(url, token, resource, AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]));
    const schema = resource === "holdings" ? holdingsResponseSchema : resource === "positions" ? positionsResponseSchema : fundsResponseSchema;
    const result = schema.safeParse(data);
    if (!result.success) {
      console.error(`Kite returned an unsuccessful or invalid ${resource} response.`);
      return Response.json(
        { error: `Kite returned an unsuccessful or invalid ${resource} response. Please try again.` },
        { status: 502, headers: sessionResponseHeaders },
      );
    }
    return Response.json(result.data, { headers: sessionResponseHeaders });
  } catch (error) {
    return brokerErrorResponse(error, `Unable to fetch Kite ${resource}. Please try again.`);
  }
}
