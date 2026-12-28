// A whole trade from start to finish, without a browser: real pi, real server, real Bitcoin Core (needs Docker).
// Each side only knows what it received: the buyer uses none of the seller's variables, except the image hash d and the link, which are handed over directly.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { sha256 } from "@noble/hashes/sha2.js";
import { fromHex, toHex } from "../src/core/bytes.js";
import { chain } from "../src/core/chain.js";
import { decrypt, encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { claimProblems, makeLock, makeOffer, readLock, termsOf } from "../src/core/deal.js";
import { extractKey, finishSpend, planSpend } from "../src/core/htlc.js";
import { Bitmap, fromPbm, toPbm } from "../src/core/image.js";
import { buyerProgress, sellerProgress } from "../src/core/progress.js";
import { prove, verify } from "../src/core/zkboo.js";
import { dealIdOf, fetchLocks, fetchOffer, fetchPi, newToken, sendLock } from "../src/transfer.js";
import { bitcoinCore } from "./bitcoin-core.mjs";
import { addressOf, newKey, signAsUnisat } from "./signers.mjs";

const PRICE = 100_000, dir = mkdtempSync(join(tmpdir(), "zkcp-trade-"));
const port = await new Promise((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
const server = spawn("node", ["server.mjs"], { cwd: new URL("..", import.meta.url).pathname, stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, HOST: "127.0.0.1", PORT: port, DATA_DIR: dir } });
let node;
after(async () => { server.kill(); await node?.stop(); rmSync(dir, { recursive: true, force: true }); });
await new Promise((done, fail) => { server.stdout.once("data", done); server.once("exit", () => fail(new Error("server.mjs failed to start"))); });
node = await bitcoinCore();

// The web page calls the server with relative paths; Node needs the full address
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => realFetch(String(url).startsWith("/") ? `http://127.0.0.1:${port}${url}` : url, options);
node.install();
const net = chain("testnet4");

test("whole trade: create pi, share the link, verify, lock the payment, claim it, unlock the image", async () => {
  // 1. Seller: encrypt the image, create pi, upload the offer and pi to the server
  const image = new Bitmap();
  for (let i = 0; i < 88; i++) { image.set(i, i, 1); image.set(87 - i, i, 1); }
  const sellerKey = newKey(), m = toPbm(image), k = keygen(), d = hashFile(m), h = hashKey(k), c = encrypt(k, m);
  const pi = await prove(m, k, d, h, c), token = newToken();
  const sale = { offer: makeOffer({ net: "testnet4", d, h, c, claimPubkey: sellerKey.pub, priceSat: PRICE, pi }), sharedAt: Date.now(), expiresAt: Date.now() + 86_400_000 };
  const put = async (path, method, body) => assert.equal((await fetch(`/api/deals${path}`, { method, headers: { Authorization: `Bearer ${token}` }, body })).status, 201);
  const link = dealIdOf(sale.offer), trustedD = toHex(d);
  await put("", "POST", JSON.stringify(sale.offer));
  await put(`/${link}/pi`, "PUT", pi);
  assert.equal(sellerProgress(sale, []).code, "send-link");

  // 2. Buyer: open the link, compare the image hash, verify pi, and only then lock the payment
  const buyerKey = newKey(), offer = await fetchOffer(link), got = await fetchPi(link, () => {});
  assert.equal(offer.d, trustedD);
  assert.equal(toHex(sha256(got)), offer.piSha256);
  assert.equal(await verify(fromHex(offer.d), fromHex(offer.h), fromHex(offer.c), got), true);
  assert.ok(!JSON.stringify(offer).includes(toHex(k)) && !Buffer.from(got).includes(Buffer.from(k)), "k must stay secret before the claim");
  const deal = { offer, lock: makeLock(offer, buyerKey.pub, (await net.tip()) + 144) };
  const buyerSees = async () => buyerProgress(deal, await net.htlcState(deal.lock.address, offer.priceSat));
  assert.equal((await buyerSees()).code, "pay");
  await sendLock(link, deal.lock);
  deal.payTxid = await node.pay(deal.lock.address, offer.priceSat);
  assert.equal((await buyerSees()).code, "confirming");

  // 3. Seller: get the lock from the server, rebuild the address, wait for 1 confirmation, then claim
  const [{ lock }] = (await fetchLocks(link, token)).map((x) => readLock(JSON.stringify(x), [sale.offer]));
  sale.locks = [lock];
  const htlcState = () => net.htlcState(lock.address, PRICE);
  const sellerSees = async () => sellerProgress(sale, [{ lock, state: await htlcState() }]);
  assert.equal((await sellerSees()).code, "confirming");
  await node.mine();
  assert.equal((await sellerSees()).code, "ready");
  assert.equal((await buyerSees()).code, "waiting");
  const state = await htlcState(), destination = addressOf(sellerKey);
  assert.deepEqual(claimProblems(sale.offer, lock, state), []);
  const plan = planSpend({ kind: "claim", terms: termsOf(sale.offer, lock), utxo: state.fundings[0].utxo, destination, feeRate: 2 });
  const txid = await net.broadcast(finishSpend(plan, signAsUnisat(plan.psbt, sellerKey), k));

  // 4. Buyer: read k from the claim transaction on the blockchain, unlock the image
  const { code, claimed } = await buyerSees();
  assert.equal(code, "claimed");
  assert.equal(claimed.spend.txid, txid);
  const opened = decrypt(extractKey(claimed.spend.witness, offer.h), fromHex(offer.c));
  assert.equal(toHex(hashFile(opened)), trustedD);
  assert.deepEqual(fromPbm(opened).bits, image.bits);

  // The money really reached the seller's address, minus only the fee
  await node.mine();
  assert.equal((await sellerSees()).code, "claimed");
  const [{ utxo, confirmations }] = (await net.htlcState(destination, 1)).fundings;
  assert.deepEqual([utxo.txid, confirmations], [txid, 1]);
  assert.ok(utxo.value < PRICE && utxo.value > PRICE - 1000, `the seller received ${utxo.value} sat`);
});
