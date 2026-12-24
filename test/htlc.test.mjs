// Chạy HTLC trên một node regtest thật, riêng cho test (tự xóa sau khi xong).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import test, { after, before } from "node:test";
import { fromHex, toHex } from "../src/core/bytes.js";
import { chain } from "../src/core/chain.js";
import { encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { claimProblems, makeLock, makeOffer, readLock, readOffer, termsOf } from "../src/core/deal.js";
import { extractKey, finishSpend, planSpend } from "../src/core/htlc.js";
import { Bitmap, toPbm } from "../src/core/image.js";
import { newKey, signAsUnisat, signAsDevWallet } from "./signers.mjs";

const NAME = "zkcp-regtest-test", PORT = 5199, root = new URL("..", import.meta.url).pathname;
let server;
before(async () => {
  server = spawn("node", ["server.mjs"], { cwd: root, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, PORT, REGTEST_NAME: NAME, REGTEST_RPC_PORT: "18599", REGTEST_SECRET: ".regtest-test.json" } });
  await new Promise((r) => server.stdout.once("data", r));
});
after(() => {
  server.kill();
  execFileSync("docker", ["rm", "-f", "-v", NAME], { stdio: "ignore" });
  rmSync(root + ".regtest-test.json", { force: true });
});

const net = chain("regtest", `http://127.0.0.1:${PORT}`), PRICE = 100_000;
async function deal() {
  const m = toPbm(new Bitmap()), k = keygen(), claim = newKey(), refund = newKey();
  const offer = readOffer(JSON.stringify(makeOffer({ net: "regtest", d: hashFile(m), h: hashKey(k), c: encrypt(k, m),
    claimPubkey: claim.pub, priceSat: PRICE, pi: new Uint8Array(1) })));
  const lock = makeLock(offer, refund.pub, (await net.tip()) + 8);
  return { k, claim, refund, offer, lock, terms: termsOf(offer, lock) };
}
const state = (x) => net.htlcState(x.lock.address, PRICE);

test("claim: node từ chối khi sai bí mật hoặc sai khóa, chấp nhận khi đúng, người mua đọc được k", async () => {
  const x = await deal(), destination = await net.newAddress();
  assert.match(claimProblems(x.offer, x.lock, await state(x))[0], /Chưa thấy/);
  await net.pay(x.lock.address, PRICE - 1);            // nạp thiếu thì không tính
  assert.equal((await state(x)).fundings.length, 0);
  await net.pay(x.lock.address, PRICE);
  assert.match(claimProblems(x.offer, x.lock, await state(x))[0], /chưa được xác nhận/);
  await net.mine(1);
  let s = await state(x);
  assert.deepEqual(claimProblems(x.offer, x.lock, s), []);
  const plan = planSpend({ kind: "claim", terms: x.terms, utxo: s.fundings[0].utxo, destination, feeRate: 2 });
  assert.ok(!plan.psbt.includes(toHex(x.k)), "PSBT gửi cho ví không được chứa k");

  // Cùng một PSBT, ký bằng thư viện UniSat dùng (bitcoinjs-lib) và bằng ví giả lập
  const signed = signAsUnisat(plan.psbt, x.claim), good = finishSpend(plan, signed, x.k);
  const { allowed } = await net.testAccept(finishSpend(plan, signAsDevWallet(plan.psbt, x.claim), x.k));
  assert.equal(allowed, true);

  assert.throws(() => finishSpend(plan, signed, keygen()), /SHA256/);
  assert.throws(() => finishSpend(plan, plan.psbt, x.k), /không trả về chữ ký/);
  const other = planSpend({ kind: "claim", terms: x.terms, utxo: s.fundings[0].utxo, destination, feeRate: 3 });
  assert.throws(() => finishSpend(plan, signAsUnisat(other.psbt, x.claim), x.k), /không khớp/);
  assert.throws(() => planSpend({ kind: "claim", terms: x.terms, utxo: s.fundings[0].utxo, feeRate: 2,
    destination: "tb1qynatuh0cvprwnc3uzscm0rwzytx4e6rygdu2fa" }), /không hợp lệ/);
  const wrongK = x.k.slice(); wrongK[0] ^= 1;
  await assert.rejects(net.broadcast(good.replace(toHex(x.k), toHex(wrongK))), /OP_EQUALVERIFY/);

  assert.equal(await net.broadcast(good), plan.txid);
  s = await state(x);                                  // k đọc được ngay từ mempool
  assert.deepEqual(extractKey(s.fundings[0].spend.witness, x.offer.h), x.k);
  await net.mine(1);
  s = await state(x);
  assert.equal(s.fundings[0].spend.confirmations, 1);
  assert.deepEqual(extractKey(s.fundings[0].spend.witness, x.offer.h), x.k);
  assert.match(claimProblems(x.offer, x.lock, s)[0], /đã bị tiêu/);
});

test("refund: bị từ chối trước hạn, được nhận sau hạn; người bán được cảnh báo khi gần hạn", async () => {
  const x = await deal(), destination = await net.newAddress();
  await net.pay(x.lock.address, PRICE);
  await net.mine(1);
  const { utxo } = (await state(x)).fundings[0];
  const plan = planSpend({ kind: "refund", terms: x.terms, utxo, destination, feeRate: 1 });
  const refund = finishSpend(plan, signAsUnisat(plan.psbt, x.refund));
  await assert.rejects(net.broadcast(refund), /non-final/);
  await net.mine(x.lock.refundHeight - (await net.tip()));
  assert.match(claimProblems(x.offer, x.lock, await state(x))[0], /hạn refund/);
  assert.equal(await net.broadcast(refund), plan.txid);
  await net.mine(1);
  const { spend } = (await state(x)).fundings[0];
  assert.equal(spend.txid, plan.txid);
  assert.equal(extractKey(spend.witness, x.offer.h), null);
});

test("file lock.json bị sửa thì người bán phát hiện", async () => {
  const x = await deal(), read = (l) => readLock(JSON.stringify(l), [x.offer]);
  assert.equal(read(x.lock).lock.address, x.lock.address);
  assert.throws(() => read({ ...x.lock, refundHeight: x.lock.refundHeight - 5 }), /không khớp/);
  assert.throws(() => read({ ...x.lock, refundPubkey: newKey().pub }), /không khớp/);
  assert.throws(() => read({ ...x.lock, h: "00".repeat(32) }), /Không có lần bán/);
  assert.throws(() => readOffer(JSON.stringify({ ...x.offer, claimPubkey: "02" + "ff".repeat(32) })));
  assert.equal(fromHex(x.offer.c).length, 4 + 32 * 32);
});
