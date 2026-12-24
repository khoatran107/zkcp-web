// Đọc blockchain và gửi giao dịch. Server regtest của ta trả lời theo cùng kiểu API Esplora.
import { NETWORKS } from "./htlc.js";

export function chain(name, base = "") {
  const roots = NETWORKS[name].apis.map((x) => (x.startsWith("/") ? base + x : x));
  async function call(path, body) {
    let res;
    for (const root of roots) {                        // không kết nối được thì thử máy chủ kế tiếp
      try {
        res = await fetch(root + path, { signal: AbortSignal.timeout(name === "regtest" ? 300_000 : 15_000),
          ...(body === undefined ? {} : { method: "POST", body, headers: { "Content-Type": "text/plain" } }) });
        break;
      } catch { /* thử tiếp */ }
    }
    if (!res) throw new Error(`Không kết nối được tới ${name}`);
    const text = await res.text();
    if (!res.ok) throw new Error(`${name}: ${text.slice(0, 300) || res.status}`);
    return text;
  }
  const json = async (path) => JSON.parse(await call(path));
  return {
    tip: async () => Number(await call("/blocks/tip/height")),
    broadcast: (hex) => call("/tx", hex),
    pay: (address, sat) => call("/pay", JSON.stringify({ address, sat })),   // chỉ có trên regtest
    mine: (blocks) => call("/mine", JSON.stringify({ blocks })),             // chỉ có trên regtest
    newAddress: () => call("/new-address", ""),                              // chỉ có trên regtest
    testAccept: async (hex) => JSON.parse(await call("/test-accept", hex)),  // chỉ có trên regtest
    /** Tình trạng của HTLC: UTXO nạp vào, và giao dịch đã tiêu nó (nếu có). */
    async htlcState(address, minSat) {
      const [txs, tip] = await Promise.all([json(`/address/${address}/txs`), this.tip()]);
      const conf = (tx) => (tx.status.confirmed ? tip - tx.status.block_height + 1 : 0);
      const fundings = [];
      for (const tx of txs) tx.vout.forEach((o, vout) => {
        if (o.scriptpubkey_address !== address || o.value < minSat) return;
        const spender = txs.find((t) => t.vin.some((i) => i.txid === tx.txid && i.vout === vout));
        const input = spender?.vin.find((i) => i.txid === tx.txid && i.vout === vout);
        fundings.push({ utxo: { txid: tx.txid, vout, value: o.value }, confirmations: conf(tx),
          spend: spender ? { txid: spender.txid, witness: input.witness ?? [], confirmations: conf(spender) } : null });
      });
      // Ưu tiên khoản chưa bị tiêu, rồi khoản có nhiều xác nhận nhất
      fundings.sort((a, b) => !!a.spend - !!b.spend || b.confirmations - a.confirmations);
      return { tip, fundings };
    },
  };
}
