// A real Bitcoin Core node (regtest) in a temporary Docker container, answering the app like Testnet4's Esplora API.
// The app still runs on testnet4: scripts and signatures are identical across networks, and only the address prefix differs (tb1 / bcrt1), so it is converted here.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { bech32 } from "@scure/base";

const run = promisify(execFile), IMAGE = "bitcoin/bitcoin:29.0", LIFETIME = "1800";   // seconds: if a test is interrupted, the container still stops by itself
const sat = (btc) => Math.round(btc * 1e8);
const convert = (from, to) => (address) => (address?.startsWith(`${from}1q`) ? bech32.encode(to, bech32.decode(address).words) : address);
const toNode = convert("tb", "bcrt"), toApp = convert("bcrt", "tb");

export async function bitcoinCore() {
  const name = `zkcp-test-${randomBytes(4).toString("hex")}`, password = randomBytes(16).toString("hex");
  const stop = () => run("docker", ["rm", "-f", "-v", name]).catch(() => {});
  try {
    await run("docker", ["run", "-d", "--rm", "--name", name, "-p", "127.0.0.1::18443", "--tmpfs", "/data", "--entrypoint", "timeout", IMAGE, LIFETIME,
      "bitcoind", "-regtest", "-datadir=/data", "-fallbackfee=0.00001", "-listen=0", "-dnsseed=0", "-rpcbind=0.0.0.0", "-rpcallowip=0.0.0.0/0",
      "-rpcuser=zkcp", `-rpcpassword=${password}`], { timeout: 300_000 });      // the first run also has to download the image
  } catch (e) { throw new Error(`This test needs Docker running, to start Bitcoin Core: ${e.stderr || e.message}`); }

  let url;
  async function rpc(method, ...params) {
    const res = await fetch(url, { method: "POST", headers: { Authorization: "Basic " + Buffer.from(`zkcp:${password}`).toString("base64") },
      body: JSON.stringify({ id: 1, method, params }), signal: AbortSignal.timeout(30_000) });
    const { result, error } = await res.json();
    if (error) throw new Error(error.message);
    return result;
  }
  try {
    url = `http://${(await run("docker", ["port", name, "18443"])).stdout.split("\n")[0]}/`;
    for (let i = 0; ; i++) {
      try { await rpc("getblockcount"); break; }
      catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 200)); }
    }
    await rpc("createwallet", "test");
    await rpc("generatetoaddress", 101, await rpc("getnewaddress"));     // mined coins can only be spent after 100 blocks
  } catch (e) { await stop(); throw e; }

  // ---------- Looking up transactions by address, which Bitcoin Core does not offer ----------
  const known = new Map(), start = await rpc("getblockcount");           // txid -> transaction, in Esplora format
  let scanned = start;
  const add = (tx, status) => known.set(tx.txid, { txid: tx.txid, status,
    vin: tx.vin.filter((i) => i.txid).map((i) => ({ txid: i.txid, vout: i.vout, witness: i.txinwitness ?? [] })),
    vout: tx.vout.map((o) => ({ value: sat(o.value), scriptpubkey_address: toApp(o.scriptPubKey.address) })) });
  async function sync() {
    for (const tip = await rpc("getblockcount"); scanned < tip; scanned++)
      for (const tx of (await rpc("getblock", await rpc("getblockhash", scanned + 1), 2)).tx) add(tx, { confirmed: true, block_height: scanned + 1 });
    for (const txid of await rpc("getrawmempool")) if (!known.has(txid)) add(await rpc("getrawtransaction", txid, 1), { confirmed: false });
  }
  async function addressTxs(address) {
    await sync();
    const pays = (o) => o?.scriptpubkey_address === address;
    return [...known.values()].filter((tx) => tx.vout.some(pays) || tx.vin.some((i) => pays(known.get(i.txid)?.vout[i.vout])));
  }

  /** Answers one Esplora request: { status, body }. */
  async function answer(target, method = "GET", body = "") {
    const path = new URL(target).pathname.replace("/testnet4/api", ""), address = /^\/address\/(\w+)\/txs$/.exec(path)?.[1];
    try {
      if (path === "/blocks/tip/height") return { status: 200, body: String(await rpc("getblockcount")) };
      if (path === "/tx" && method === "POST") return { status: 200, body: await rpc("sendrawtransaction", body) };
      if (address) return { status: 200, body: JSON.stringify(await addressTxs(address)) };
      return { status: 404, body: "no such API" };
    } catch (e) { return { status: 400, body: e.message }; }
  }

  return {
    stop,
    tip: () => rpc("getblockcount"),
    /** Pays to an address, like a wallet sending money. */
    pay: (address, value) => rpc("sendtoaddress", toNode(address), (value / 1e8).toFixed(8)),
    mine: async (blocks = 1) => rpc("generatetoaddress", blocks, await rpc("getnewaddress")),
    /** Sends every fetch to the testnet4 API to this node instead. */
    install() {
      const real = globalThis.fetch;
      globalThis.fetch = async (target, options = {}) => {
        if (!/\/testnet4\/api\//.test(String(target))) return real(target, options);
        const { status, body } = await answer(target, options.method, options.body);
        return new Response(body, { status });
      };
    },
  };
}
