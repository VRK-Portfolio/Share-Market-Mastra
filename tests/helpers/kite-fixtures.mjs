import { MongoClient, Collection, MongoServerError } from "mongodb";

export const kiteCsv = [
  "instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange",
  "256265,1001,RELIANCE,Reliance,0,,0,0.05,1,EQ,NSE,NSE",
  "260105,1002,NIFTY 50,NIFTY 50,0,,0,0,1,EQ,INDICES,NSE",
  "10002,1003,NIFTY99NOVFUT,NIFTY,0,2099-11-23,0,0.1,65,FUT,NFO-FUT,NFO",
  "10258,1004,NIFTY99NOV25000CE,NIFTY,0,2099-11-23,25000,0.05,65,CE,NFO-OPT,NFO",
  "10514,1005,NIFTY00NOVFUT,NIFTY,0,2000-11-23,0,0.1,65,FUT,NFO-FUT,NFO",
  "10770,1006,SENSEX99NOVFUT,SENSEX,0,2099-11-23,0,0.05,20,FUT,BFO-FUT,BFO",
].join("\n");
export const kiteQuote = (now, changes = {}) => ({
  last_price: 100, last_trade_time: new Date(now).toISOString(), volume: 1000, oi: 650,
  ohlc: { open: 100, high: 110, low: 90, close: 95 },
  depth: { buy: [{ price: 99.95, quantity: 100 }], sell: [{ price: 100.05, quantity: 200 }] }, ...changes,
});
export function mockOrderDatabase(t) {
  const records = new Map();
  t.mock.method(MongoClient.prototype, "connect", async function () { return this; });
  t.mock.method(Collection.prototype, "insertOne", async function (record) {
    const key = `${this.collectionName}:${record._id}`;
    if (records.has(key)) throw new MongoServerError({ code: 11000, message: "Duplicate" });
    records.set(key, structuredClone(record));
    return { acknowledged: true };
  });
  const match = (row, filter) => row && Object.entries(filter).every(([key, value]) => row[key] === value);
  t.mock.method(Collection.prototype, "findOne", async function (filter) {
    const row = records.get(`${this.collectionName}:${filter._id}`);
    return match(row, filter) ? structuredClone(row) : null;
  });
  t.mock.method(Collection.prototype, "updateOne", async function (filter, update) {
    const row = records.get(`${this.collectionName}:${filter._id}`);
    if (!match(row, filter)) return { acknowledged: true, matchedCount: 0 };
    Object.assign(row, structuredClone(update.$set));
    return { acknowledged: true, matchedCount: 1 };
  });
  return records;
}
