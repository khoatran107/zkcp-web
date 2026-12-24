// Phục vụ giao diện, và làm cầu nối tới một node Bitcoin Core regtest riêng trong Docker.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const HERE = fileURLToPath(new URL(".", import.meta.url)), PUBLIC = join(HERE, "public");
const HOST = process.env.HOST ?? "127.0.0.1", PORT = Number(process.env.PORT ?? 5173);
const CONTAINER = process.env.REGTEST_NAME ?? "zkcp-regtest", RPC_PORT = Number(process.env.REGTEST_RPC_PORT ?? 18543);
const SECRET = join(HERE, process.env.REGTEST_SECRET ?? ".regtest.json");

// ---------- Node regtest ----------
let password, ready;
const rpc = (method, ...params) => rpcWithin(60_000, method, ...params);
async function rpcWithin(ms, method, ...params) {
  const res = await fetch(`http://127.0.0.1:${RPC_PORT}/`, {
    method: "POST", headers: { Authorization: "Basic " + Buffer.from(`zkcp:${password}`).toString("base64") },
    body: JSON.stringify({ jsonrpc: "1.0", id: 1, method, params }), signal: AbortSignal.timeout(ms),
  });
  if (res.status === 401) throw new Error("Sai mật khẩu RPC của node regtest");
  const { result, error } = await res.json();
  if (error) throw Object.assign(new Error(error.message), { rpc: true });
  return result;
}

async function startRegtest() {
  if (!existsSync(SECRET)) writeFileSync(SECRET, JSON.stringify({ password: randomBytes(24).toString("hex") }), { mode: 0o600 });
  password = JSON.parse(readFileSync(SECRET, "utf8")).password;
  const { stdout } = await run("docker", ["ps", "-a", "--filter", `name=^/${CONTAINER}$`, "--format", "{{.State}}"]);
  if (!stdout.trim()) {
    await run("docker", ["run", "-d", "--name", CONTAINER, "-p", `127.0.0.1:${RPC_PORT}:18443`, "bitcoin/bitcoin:29.0", "bitcoind",
      "-regtest", "-txindex=1", "-fallbackfee=0.00001", "-listen=0", "-dnsseed=0", "-rpcbind=0.0.0.0", "-rpcallowip=0.0.0.0/0",
      "-rpcuser=zkcp", `-rpcpassword=${password}`], { timeout: 240_000 });
  } else if (stdout.trim() !== "running") await run("docker", ["start", CONTAINER]);
  for (let i = 0; ; i++) {
    // Lúc container vừa bật, Docker nhận kết nối trước khi bitcoind sẵn sàng nên request có thể treo
    try { await rpcWithin(1000, "getblockcount"); break; }
    catch (e) { if (i > 40) throw e; await new Promise((r) => setTimeout(r, 500)); }
  }
  if (!(await rpc("listwallets")).includes("demo")) {
    if ((await rpc("listwalletdir")).wallets.some((w) => w.name === "demo")) await rpc("loadwallet", "demo");
    else await rpc("createwallet", "demo");
  }
  if ((await rpc("getblockcount")) < 101) await rpc("generatetoaddress", 101, await rpc("getnewaddress"));
}
const regtest = () => (ready ??= startRegtest().catch((e) => { ready = undefined; throw e; }));

const sat = (btc) => Math.round(btc * 1e8);
const blocks = new Map();                              // block không đổi nên giữ lại, khỏi đọc nhiều lần
async function addressTxs(address) {
  const convert = (tx, status, prevouts) => ({
    txid: tx.txid, status,
    vin: tx.vin.filter((i) => i.txid).map((i) => ({ txid: i.txid, vout: i.vout, witness: i.txinwitness ?? [],
      address: i.prevout?.scriptPubKey.address ?? prevouts?.get(`${i.txid}:${i.vout}`) })),
    vout: tx.vout.map((o) => ({ value: sat(o.value), scriptpubkey_address: o.scriptPubKey.address })),
  });
  const found = [], tip = await rpc("getblockcount");
  for (const txid of await rpc("getrawmempool")) {
    const tx = await rpc("getrawtransaction", txid, 1), prevouts = new Map();
    for (const i of tx.vin) prevouts.set(`${i.txid}:${i.vout}`, (await rpc("getrawtransaction", i.txid, 1)).vout[i.vout].scriptPubKey.address);
    found.push(convert(tx, { confirmed: false }, prevouts));
  }
  for (let height = tip; height > 0; height--) {
    const hash = await rpc("getblockhash", height);
    if (!blocks.has(hash)) blocks.set(hash, (await rpc("getblock", hash, 3)).tx.map((tx) => convert(tx, { confirmed: true, block_height: height })));
    found.push(...blocks.get(hash));
  }
  return found.filter((tx) => tx.vin.some((i) => i.address === address) || tx.vout.some((o) => o.scriptpubkey_address === address));
}

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
async function api(method, path, body) {
  await regtest();
  let match;
  if (method === "GET" && path === "/blocks/tip/height") return String(await rpc("getblockcount"));
  if (method === "GET" && (match = /^\/address\/(bcrt1[a-z0-9]{8,87})\/txs$/.exec(path))) return addressTxs(match[1]);
  if (method === "POST" && (path === "/tx" || path === "/test-accept")) {
    if (body.length > 100_000 || body.length % 2 || !/^[0-9a-f]{120,}$/i.test(body)) throw fail("Giao dịch không phải hex hợp lệ");
    return path === "/tx" ? rpc("sendrawtransaction", body) : (await rpc("testmempoolaccept", [body]))[0];
  }
  if (method === "POST" && path === "/new-address") return rpc("getnewaddress");
  if (method === "POST" && path === "/pay") {
    const { address, sat: amount } = JSON.parse(body);
    if (typeof address !== "string" || !Number.isSafeInteger(amount) || amount < 546 || amount > 1e8) throw fail("Địa chỉ hoặc số tiền không hợp lệ");
    return rpc("sendtoaddress", address, (amount / 1e8).toFixed(8));
  }
  if (method === "POST" && path === "/mine") {
    const n = JSON.parse(body).blocks;
    if (!Number.isInteger(n) || n < 1 || n > 200) throw fail("Số block phải từ 1 đến 200");
    return (await rpc("generatetoaddress", n, await rpc("getnewaddress"))).at(-1);
  }
  throw fail("Không có API này", 404);
}

// ---------- HTTP ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
async function readBody(req) {
  let text = "";
  for await (const chunk of req) if ((text += chunk).length > 200_000) throw fail("Dữ liệu quá lớn", 413);
  return text;
}

createServer(async (req, res) => {
  const send = (status, type, data) => res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; connect-src 'self' https://blockstream.info https://mempool.space; style-src 'self'; frame-ancestors 'none'" }).end(data);
  try {
    const { pathname } = new URL(req.url, "http://x");
    if (pathname.startsWith("/api/regtest/")) {
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw fail("Khác nguồn", 403);
      const out = await api(req.method, pathname.slice("/api/regtest".length), req.method === "POST" ? await readBody(req) : "");
      return typeof out === "string" ? send(200, "text/plain; charset=utf-8", out) : send(200, "application/json", JSON.stringify(out));
    }
    const file = normalize(join(PUBLIC, pathname === "/" ? "index.html" : decodeURIComponent(pathname)));
    if (!file.startsWith(PUBLIC + sep) || !TYPES[extname(file)]) throw fail("Không tìm thấy", 404);
    send(200, TYPES[extname(file)], await readFile(file).catch(() => { throw fail("Không tìm thấy", 404); }));
  } catch (e) {
    if (!e.status && !e.rpc) console.error(e);
    send(e.status ?? (e.rpc ? 400 : 500), "text/plain; charset=utf-8", e.message);
  }
}).listen(PORT, HOST, () => console.log(`Mở http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`));
