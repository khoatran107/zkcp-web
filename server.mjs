// Serves the interface, and the temporary storage the two sides use to exchange files. The browser reads the blockchain itself through public APIs.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { LIMITS, rateLimit, storage } from "./storage.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url)), PUBLIC = join(HERE, "public");
const HOST = process.env.HOST ?? "127.0.0.1", PORT = Number(process.env.PORT ?? 5173);

// ---------- Temporary storage ----------
const deals = storage(resolve(process.env.DATA_DIR ?? join(HERE, "data"), "deals"));
const sweep = () => { try { deals.sweep(); } catch (e) { console.error(e); } };
sweep(); setInterval(sweep, 10 * 60_000).unref();
const writes = rateLimit(60), downloads = rateLimit(60);
/** Behind a reverse proxy every connection comes from the proxy: set TRUST_PROXY=1 to use the real IP, which the proxy appends to the header. */
const ipOf = (req) => (process.env.TRUST_PROXY === "1" && req.headers["x-forwarded-for"]?.split(",").at(-1).trim()) || req.socket.remoteAddress;

async function dealsApi(req, res, path, send) {
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1], [, id, part] = /^(?:\/([0-9a-f]{64})(?:\/(offer|pi|locks))?)?$/.exec(path) ?? [];
  const json = (status, x) => send(status, "application/json", JSON.stringify(x)), route = `${req.method} ${part ?? (id ? "deal" : path === "" ? "new" : "")}`;
  if (route === "GET offer") return send(200, "application/json", deals.offer(id));
  if (route === "GET locks") return json(200, deals.locks(id, token));
  if (route === "GET pi") {
    downloads(ipOf(req));
    const pi = await deals.openPi(id);
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": pi.size, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    return pipeline(pi.stream(), res).catch(() => {}); // the buyer closed the page midway
  }
  if (route === "DELETE deal") { deals.remove(id, token); return json(200, {}); }
  if (!["POST new", "PUT pi", "POST locks"].includes(route)) throw fail("Không có API này", 404);
  writes(ipOf(req));
  if (route === "POST new") return json(201, { id: deals.create(await readBody(req, LIMITS.offerBytes), token) });
  if (route === "PUT pi") {
    await deals.putPi(id, token, Number(req.headers["content-length"]), req);
    return json(201, { expiresAt: Date.now() + LIMITS.piTtl });
  }
  deals.addLock(id, await readBody(req, LIMITS.lockBytes));
  return json(201, {});
}

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// ---------- HTTP ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
async function readBody(req, max) {
  let text = "";
  for await (const chunk of req) if ((text += chunk).length > max) throw fail("Dữ liệu quá lớn", 413);
  return text;
}

const server = createServer(async (req, res) => {
  const send = (status, type, data) => res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; connect-src 'self' https://blockstream.info https://mempool.space; style-src 'self'; frame-ancestors 'none'" }).end(data);
  try {
    const { pathname } = new URL(req.url, "http://x");
    if (pathname.startsWith("/api/") && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw fail("Khác nguồn", 403);
    if (/^\/api\/deals(\/|$)/.test(pathname)) return await dealsApi(req, res, pathname.slice("/api/deals".length), send);
    const file = normalize(join(PUBLIC, pathname === "/" ? "index.html" : decodeURIComponent(pathname)));
    if (!file.startsWith(PUBLIC + sep) || !TYPES[extname(file)]) throw fail("Không tìm thấy", 404);
    send(200, TYPES[extname(file)], await readFile(file).catch(() => { throw fail("Không tìm thấy", 404); }));
  } catch (e) {
    if (!e.status) console.error(e);
    if (res.headersSent) return res.destroy();
    send(e.status ?? 500, "text/plain; charset=utf-8", e.message);
  }
});
server.requestTimeout = 30 * 60_000;                   // slow networks need more than the default 5 minutes to upload pi
server.listen(PORT, HOST, () => console.log(`Open http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`));
