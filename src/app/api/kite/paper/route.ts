import { brokerErrorResponse, brokerJson, BrokerHttpError, requireBrokerSession } from "../../../../lib/broker/client.ts";
import { getFnoInstruments, getOrderInstrument } from "../../../../lib/broker/instruments.ts";
import { brokerFnoQuoteSchema, brokerQuoteSchema } from "../../../../lib/broker/market-schemas.ts";
import { isSameOrigin, sessionResponseHeaders } from "../../../../lib/broker/session.ts";
import { fillPaperOrder, newPaperAccount, paperCommandSchema, paperQuoteError, PaperTradingError, positionKey } from "../../../../lib/market/paper-trading.ts";
import { cancelPaperOrder, paperOrderPriceReady, paperSquareOffDue, placePaperOrder, processPaperOrders } from "../../../../lib/market/paper-orders.ts";
import { activePaperOrder } from "../../../../lib/market/paper-order-schemas.ts";
import { paperAccountIdentity } from "../../../../lib/paper/identity.ts";
import { commandAlreadyApplied, PaperConflictError, paperSnapshot, paperStore } from "../../../../lib/paper/store.ts";
import { paperPriceKey, paperSegment } from "../../../../lib/market/paper-instruments.ts";
import { KiteError } from "../../../../lib/kite/http.ts";

async function paperInstrument(symbol: string, exchange: "NSE" | "BSE", segment: "CASH" | "FNO", signal: AbortSignal, token: string) {
  const instrument = await getOrderInstrument(symbol, exchange, segment, signal, token);
  if (!instrument || segment === "CASH" && instrument.instrumentType !== "EQ") {
    throw new PaperTradingError("Select a verified CASH equity or unexpired F&O contract.");
  }
  const contract = segment === "FNO" ? (await getFnoInstruments(signal, token))
    .find(item => item.tradingSymbol === symbol && item.exchange === exchange) : undefined;
  if (segment === "FNO" && !contract) throw new PaperTradingError("The exact F&O contract could not be verified.");
  return { ...instrument, contract };
}

export const maxDuration = 60;
const reply = (body: object, status = 200) => Response.json(body, { status, headers: sessionResponseHeaders });
function failure(error: unknown, mutation: boolean) {
  if (error instanceof PaperTradingError) return reply({ error: error.message }, 400);
  if (error instanceof PaperConflictError) return reply({ error: error.message }, 409);
  if (error instanceof BrokerHttpError || error instanceof KiteError) return brokerErrorResponse(error, "Unable to verify the paper account or execution quote.");
  console.error(mutation ? "MongoDB paper mutation failed; the outcome must be refreshed before another submission." : "MongoDB paper account could not be loaded.");
  return reply({ error: mutation
    ? "Paper update could not be confirmed. Refresh the account and check its trade history before another submission; do not blindly repeat the trade."
    : "Unable to load the MongoDB paper account. Check server MongoDB configuration, network access and Kite user verification." }, 503);
}
export async function GET(request: Request) {
  const token = requireBrokerSession(request);
  if (token instanceof Response) return token;
  try {
    const owner = await paperAccountIdentity(token, AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]));
    return reply(paperSnapshot(await paperStore.load(owner)));
  } catch (error) { return failure(error, false); }
}
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return reply({ error: "Cross-origin paper trading is not allowed." }, 403);
  const token = requireBrokerSession(request);
  if (token instanceof Response) return token;
  let body: unknown;
  try { body = await request.json(); } catch { return reply({ error: "Send valid JSON paper instructions." }, 400); }
  const parsed = paperCommandSchema.safeParse(body);
  if (!parsed.success) return reply({ error: "Send valid paper instructions, quantity, account revision and operation ID. Only a valid clicked quote is accepted for manual paper pricing; account balances cannot be supplied." }, 400);
  const command = parsed.data;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]);
  try {
    const owner = await paperAccountIdentity(token, signal);
    if (command.accountId !== owner) return reply({ error: "Your Kite account changed. Reload the paper account before trading." }, 409);
    const current = await paperStore.load(owner);
    if (commandAlreadyApplied(current, command)) return reply(paperSnapshot(current));
    if (current.revision !== command.expectedRevision) throw new PaperConflictError("The paper account changed. Refresh and review the current account before trading.");
    let account = current.account;
    const now = Date.now();
    if (command.type === "RESET") {
      account = newPaperAccount();
    }
    else if (command.type === "CANCEL") account = cancelPaperOrder(account, command.orderId);
    else if (command.type === "PLACE") {
      const instrument = await paperInstrument(command.order.symbol, command.order.exchange, paperSegment(command.order), signal, token);
      account = placePaperOrder(account, command.order, now, command.operationId, { costAware: true, instrument: instrument.contract });
    } else if (command.type === "PROCESS" && !command.quoteProof) {
      account = processPaperOrders(account, null);
    } else {
      const segment = paperSegment(command);
      const instrument = await paperInstrument(command.symbol, command.exchange, segment, signal, token);
      const url = new URL("https://broker.internal/quotes");
      url.search = new URLSearchParams({ trading_symbol: command.symbol, exchange: command.exchange, segment }).toString();
      const quote = (segment === "FNO" ? brokerFnoQuoteSchema : brokerQuoteSchema).parse(await brokerJson(url, token, "paper execution quote", signal));
      const execution = { price: quote.price, tradeTime: quote.lastTradeTime };
      const observedAt = Date.now();
      if (command.type === "PROCESS") {
        const dueExit = account.positions.some(position => paperPriceKey(position) === paperPriceKey(command) &&
          paperSquareOffDue(position, observedAt)) || account.orders.some(order => activePaperOrder(order) && order.intent === "CLOSE" &&
            paperPriceKey(order) === paperPriceKey(command) && paperOrderPriceReady(order, execution.price));
        account = processPaperOrders(account, {
          symbol: command.symbol, exchange: command.exchange, segment, instrument: instrument.contract, product: "MIS", ...execution,
        }, Date.now(), {
          costAware: true, tickSize: instrument.tickSize, deferEntries: dueExit,
        });
      } else {
        const verifiedQuote = {
          symbol: command.symbol, exchange: command.exchange, product: command.product, segment, instrument: instrument.contract,
          ...execution,
        };
        const quoteError = paperQuoteError(verifiedQuote, Date.now());
        if (quoteError) throw new PaperTradingError(quoteError);
        const existing = account.positions.find((item) => positionKey(item) === positionKey(command));
        if (command.protection && existing && Math.sign(existing.quantity) !== (command.side === "BUY" ? 1 : -1)) {
          throw new PaperTradingError("Attach target/stop protection to an entry, not a closing trade.");
        }
        account = fillPaperOrder(current.account, {
          ...verifiedQuote, ...(command.clickedQuote ?? {}),
        }, command.side, command.quantity, Date.now(), command.operationId, "MARKET", {
          costAware: true, slippage: !command.clickedQuote, tickSize: instrument.tickSize, protection: command.protection,
        });
      }
    }
    return reply(paperSnapshot(await paperStore.save(current, command, account)));
  } catch (error) { return failure(error, true); }
}
