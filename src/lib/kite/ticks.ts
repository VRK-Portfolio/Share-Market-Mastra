export function decodeKiteTicks(frame: ArrayBuffer) {
  const bytes = new DataView(frame);
  if (bytes.byteLength <= 1) return [];
  if (bytes.byteLength < 4) throw new Error("Truncated Kite frame.");
  const ticks: { instrumentToken: number; price: number; tradeTime: number }[] = [];
  const count = bytes.getUint16(0);
  let offset = 2;
  for (let i = 0; i < count; i++) {
    if (offset + 2 > bytes.byteLength) throw new Error("Truncated Kite packet header.");
    const length = bytes.getUint16(offset);
    offset += 2;
    if (![8, 28, 32, 44, 184].includes(length) || offset + length > bytes.byteLength) throw new Error("Invalid Kite packet length.");
    const instrumentToken = bytes.getUint32(offset);
    if (length === 184 || length === 32) {
      const segment = instrumentToken & 0xff;
      const divisor = segment === 3 ? 10_000_000 : segment === 6 ? 10_000 : 100;
      const price = bytes.getUint32(offset + 4) / divisor;
      const tradeTime = bytes.getUint32(offset + (length === 184 ? 44 : 28)) * 1000;
      if (price > 0 && tradeTime > 0) ticks.push({ instrumentToken, price, tradeTime });
    }
    offset += length;
  }
  if (offset !== bytes.byteLength) throw new Error("Unexpected trailing Kite data.");
  return ticks;
}
