// Kho tạm: phân quyền, chống sửa file, giới hạn, hạn dùng, và API qua HTTP thật.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test, { after } from "node:test";
import { encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { makeLock, makeOffer } from "../src/core/deal.js";
import { Bitmap, toPbm } from "../src/core/image.js";
import { rateLimit, storage } from "../storage.mjs";
import { newKey } from "./signers.mjs";

const tmp = mkdtempSync(join(tmpdir(), "zkcp-storage-")), HOUR = 3_600_000, DAY = 24 * HOUR;
let server;
after(() => { server?.kill(); rmSync(tmp, { recursive: true, force: true }); });

const token = () => randomBytes(32).toString("hex"), m = toPbm(new Bitmap()), d = hashFile(m);
function sale(pi = randomBytes(200_000)) {
  const k = keygen(), offer = makeOffer({ net: "testnet4", d, h: hashKey(k), c: encrypt(k, m), claimPubkey: newKey().pub, priceSat: 5000, pi });
  return { offer, text: JSON.stringify(offer), pi, token: token() };
}
const lockFor = (offer, height = 500) => JSON.stringify(makeLock(offer, newKey().pub, height));
const status = (n) => (e) => { assert.equal(e.status, n, e.stack); return true; };
let count = 0;
const fresh = (options) => { const dir = join(tmp, `s${count++}`); return { dir, s: storage(dir, options) }; };
const put = (s, id, x, pi = x.pi) => s.putPi(id, x.token, pi.length, Readable.from([pi.subarray(0, 1000), pi.subarray(1000)]));
async function readPi(s, id) { const { stream } = await s.openPi(id), parts = []; for await (const x of stream()) parts.push(x); return Buffer.concat(parts); }

test("tạo, tải lên, tải về; thử lại được, và id là SHA256 của offer", async () => {
  const { s, dir } = fresh(), x = sale(), id = s.create(x.text, x.token);
  assert.equal(id, createHash("sha256").update(x.text).digest("hex"));
  assert.equal(s.create(x.text, x.token), id);
  assert.throws(() => s.create(x.text, token()), status(403));
  await assert.rejects(s.openPi(id), status(404));
  await put(s, id, x);
  assert.deepEqual(await readPi(s, id), x.pi);
  assert.equal(s.offer(id), x.text);
  assert.ok(!readdirSync(join(dir, id)).some((f) => f.endsWith(".tmp")));
  s.remove(id, x.token);
  assert.equal(existsSync(join(dir, id)), false);
});

test("offer tạo từ bản cũ, chưa có claimMargin, vẫn được nhận", () => {
  const { s } = fresh(), x = sale(), { claimMargin, ...old } = x.offer, text = JSON.stringify(old);
  assert.equal(s.offer(s.create(text, x.token)), text);
  assert.throws(() => s.create(JSON.stringify({ ...x.offer, claimMargin: 9999 }), x.token), status(400));
});

test("từ chối token sai, pi sai, pi thiếu, offer hỏng, id lạ", async () => {
  const { s, dir } = fresh(), x = sale(), id = s.create(x.text, x.token), bad = Buffer.from(x.pi); bad[5] ^= 1;
  await assert.rejects(put(s, id, { ...x, token: token() }), status(403));
  await assert.rejects(put(s, id, x, bad), status(400));
  await assert.rejects(s.putPi(id, x.token, x.pi.length + 1, Readable.from([x.pi])), status(400));
  await assert.rejects(s.openPi(id), status(404));
  assert.deepEqual(readdirSync(join(dir, id)).sort(), ["offer.json", "token"]);
  await put(s, id, x);                                 // lần hỏng không được giữ chỗ mãi
  assert.throws(() => s.locks(id, token()), status(403));
  assert.throws(() => s.locks(id), status(403));
  assert.throws(() => s.remove(id, undefined), status(403));
  assert.throws(() => s.create("{}", token()), status(400));
  assert.throws(() => s.create(x.text + " ", token()), status(400));
  assert.throws(() => s.create(sale().text, "ngắn"), status(401));
  for (const y of ["../../etc", "0".repeat(64), ""]) assert.throws(() => s.offer(y), status(404));
});

test("lock: chỉ nhận lock đúng với offer, không ghi đè, có giới hạn", () => {
  const { s } = fresh({ limits: { locks: 3 } }), x = sale(), id = s.create(x.text, x.token), first = lockFor(x.offer);
  s.addLock(id, first); s.addLock(id, first);
  assert.equal(s.locks(id, x.token).length, 1);
  assert.throws(() => s.addLock(id, lockFor(sale().offer)), status(400));
  assert.throws(() => s.addLock(id, JSON.stringify({ ...JSON.parse(first), refundHeight: 501 })), status(400));
  assert.throws(() => s.addLock(id, "x".repeat(3000)), status(413));
  s.addLock(id, lockFor(x.offer)); s.addLock(id, lockFor(x.offer));
  assert.throws(() => s.addLock(id, lockFor(x.offer)), status(409));
  assert.ok(s.locks(id, x.token).some((l) => JSON.stringify(l) === first));
});

test("giới hạn dung lượng, kể cả khi nhiều pi tải lên cùng lúc", async () => {
  const { s } = fresh({ limits: { piBytes: 250_000, totalBytes: 300_000 } }), a = sale(), b = sale(), big = sale(randomBytes(250_001));
  const [ia, ib, ic] = [a, b, big].map((x) => s.create(x.text, x.token));
  await assert.rejects(put(s, ic, big), status(413));
  const first = put(s, ia, a);
  await assert.rejects(put(s, ib, b), status(507));
  await assert.rejects(put(s, ia, a), status(409));
  await first;
  await assert.rejects(put(s, ib, b), status(507));
  s.remove(ia, a.token);
  await put(s, ib, b);
});

test("pi hết hạn sau 1 ngày, offer và lock sau 35 ngày tính từ lock mới nhất", async () => {
  let shift = 0;
  const { s, dir } = fresh({ now: () => Date.now() + shift }), x = sale(), id = s.create(x.text, x.token);
  await put(s, id, x); s.addLock(id, lockFor(x.offer));
  shift = DAY - HOUR; s.sweep(); await readPi(s, id);
  shift = DAY + HOUR;
  await assert.rejects(s.openPi(id), status(404));     // hết hạn ngay cả khi chưa dọn
  s.sweep();
  assert.equal(existsSync(join(dir, id, "pi.bin")), false);
  assert.equal(s.locks(id, x.token).length, 1);
  shift = 34 * DAY; s.sweep(); s.offer(id);
  shift = 36 * DAY; assert.throws(() => s.offer(id), status(404));
  s.sweep(); assert.deepEqual(readdirSync(dir), []);
  const hit = rateLimit(2, () => Date.now() + shift);
  hit("a"); hit("a"); hit("b"); assert.throws(() => hit("a"), status(429));
  shift += 2 * HOUR; hit("a");
});

test("API qua HTTP: tải 36 MB nguyên vẹn, chặn khác nguồn, giới hạn số lần", async () => {
  const PORT = 5196, base = `http://127.0.0.1:${PORT}/api/deals`;
  server = spawn("node", ["server.mjs"], { cwd: new URL("..", import.meta.url).pathname, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, PORT, DATA_DIR: join(tmp, "http"), TRUST_PROXY: "1" } });
  await new Promise((r) => server.stdout.once("data", r));
  const x = sale(randomBytes(36 * 2 ** 20)), auth = { Authorization: `Bearer ${x.token}` };
  const res = await fetch(base, { method: "POST", headers: auth, body: x.text }), { id } = await res.json();
  assert.equal(res.status, 201);
  assert.equal((await fetch(`${base}/${id}/pi`, { method: "PUT", body: x.pi })).status, 403);
  assert.equal((await fetch(`${base}/${id}/pi`, { method: "PUT", headers: auth, body: x.pi })).status, 201);
  const back = Buffer.from(await (await fetch(`${base}/${id}/pi`)).arrayBuffer());
  assert.ok(back.equals(x.pi));
  assert.equal(await (await fetch(`${base}/${id}/offer`)).text(), x.text);
  assert.equal((await fetch(`${base}/${id}/locks`, { method: "POST", body: lockFor(x.offer) })).status, 201);
  assert.equal((await fetch(`${base}/${id}/locks`)).status, 403);
  assert.equal((await (await fetch(`${base}/${id}/locks`, { headers: auth })).json()).length, 1);
  assert.equal((await fetch(`${base}/${id}/locks`, { method: "POST", headers: { Origin: "http://evil.example" }, body: "{}" })).status, 403);
  for (const p of ["/../../server.mjs", "/%2e%2e/x", `/${id}/token`, `/${id}/pi.bin`]) assert.equal((await fetch(base + p)).status, 404);
  const from = (ip) => fetch(`${base}/${id}/locks`, { method: "POST", headers: { "X-Forwarded-For": `1.1.1.1, ${ip}` }, body: "{}" }).then((r) => r.status);
  for (let i = 0; i < 60; i++) assert.equal(await from("9.9.9.9"), 400);
  assert.equal(await from("9.9.9.9"), 429);
  assert.equal(await from("8.8.8.8"), 400);
  assert.equal((await fetch(`${base}/${id}`, { method: "DELETE", headers: auth })).status, 200);
  assert.equal((await fetch(`${base}/${id}/offer`)).status, 404);
});
