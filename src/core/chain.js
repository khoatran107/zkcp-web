// Reads the blockchain and broadcasts transactions through public Esplora-style APIs.
import { NETWORKS } from "./htlc.js";

export function chain(name) {
  const roots = NETWORKS[name].apis;
  async function call(path, body) {
    let res;
    for (const root of roots) {                        // if one server is unreachable, try the next
      try {
        res = await fetch(root + path, { signal: AbortSignal.timeout(15_000),
          ...(body === undefined ? {} : { method: "POST", body, headers: { "Content-Type": "text/plain" } }) });
        break;
      } catch { /* try the next one */ }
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
    /** State of the HTLC: the UTXOs that fund it, and the transaction that spent each one (if any). */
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
      // Unspent fundings first, then the ones with the most confirmations
      fundings.sort((a, b) => !!a.spend - !!b.spend || b.confirmations - a.confirmations);
      return { tip, fundings };
    },
  };
}
