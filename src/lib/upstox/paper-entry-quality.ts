import { loadCandles } from "./api.ts";
import { getFeedInstrument } from "./instruments.ts";
import { upstoxClosedCandleHistorySchema } from "./market-schemas.ts";
import { assessPaperEntry } from "../market/paper-entry-quality.ts";
import { paperSegment } from "../market/paper-instruments.ts";
import type { PaperAccount } from "../market/paper-trading.ts";

export async function loadPaperEntryQuality(token: string, entry: PaperAccount["fills"][number], signal: AbortSignal) {
  const segment = paperSegment(entry);
  const instrument = await getFeedInstrument(entry.symbol, entry.exchange, segment, signal);
  if (!instrument) throw new Error("This historical paper instrument is not available on Upstox Standard. Expired-contract history requires Plus.");
  if (segment === "FNO" && entry.instrument?.instrumentKey !== instrument.instrumentKey) {
    throw new Error("The saved paper contract does not match the current Upstox instrument key.");
  }
  const load = async (interval: "15minute" | "1day", days: number) => {
    const end = entry.at;
    const raw = await loadCandles(token, instrument.instrumentKey, interval, end - days * 86_400_000, end, signal);
    return upstoxClosedCandleHistorySchema(segment === "FNO", interval, entry.at).parse(raw);
  };
  const [intraday, daily] = await Promise.all([load("15minute", 14), load("1day", 90)]);
  return assessPaperEntry(entry, { intraday, daily });
}
