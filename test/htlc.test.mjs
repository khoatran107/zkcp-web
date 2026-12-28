// The HTLC on a real Bitcoin Core node (see bitcoin-core.mjs). Needs Docker.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fromHex, toHex } from "../src/core/bytes.js";
import { chain } from "../src/core/chain.js";
import { encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { claimProblems, makeLock, makeOffer, marginOf, readLock, readOffer, termsOf } from "../src/core/deal.js";
import { extractKey, finishSpend, planSpend } from "../src/core/htlc.js";
import { Bitmap, toPbm } from "../src/core/image.js";
import { bitcoinCore } from "./bitcoin-core.mjs";
import { english, says } from "./english.mjs";
import { addressOf, newKey, signAnyway, signAsUnisat } from "./signers.mjs";

const node = await bitcoinCore(), net = chain("testnet4"), PRICE = 100_000, destination = addressOf(newKey());
after(node.stop);
node.install();
async function deal() {
  const m = toPbm(new Bitmap()), k = keygen(), claim = newKey(), refund = newKey();
  const offer = readOffer(JSON.stringify(makeOffer({ net: "testnet4", d: hashFile(m), h: hashKey(k), c: encrypt(k, m),
    claimPubkey: claim.pub, priceSat: PRICE, pi: new Uint8Array(1) })));
  const lock = makeLock(offer, refund.pub, (await net.tip()) + 12);
  return { k, claim, refund, offer, lock, terms: termsOf(offer, lock) };
}
const state = (x) => net.htlcState(x.lock.address, PRICE);

test("claim: the node rejects a wrong secret or a wrong key, accepts the right ones, and the buyer can read k", async () => {
  const x = await deal();
  assert.match(english(claimProblems(x.offer, x.lock, await state(x))[0]), /Nobody has put enough money/);
  await node.pay(x.lock.address, PRICE - 1);            // an underpayment does not count
  assert.equal((await state(x)).fundings.length, 0);
  await node.pay(x.lock.address, PRICE);
  assert.match(english(claimProblems(x.offer, x.lock, await state(x))[0]), /isn't confirmed yet/);
  await node.mine(1);
  let s = await state(x);
  assert.deepEqual(claimProblems(x.offer, x.lock, s), []);
  const plan = planSpend({ kind: "claim", terms: x.terms, utxo: s.fundings[0].utxo, destination, feeRate: 2 });
  assert.ok(!plan.psbt.includes(toHex(x.k)), "the PSBT sent to the wallet must not contain k");

  // Signed with the same library UniSat uses (bitcoinjs-lib)
  const signed = signAsUnisat(plan.psbt, x.claim), good = finishSpend(plan, signed, x.k);

  assert.throws(() => finishSpend(plan, signed, keygen()), says(/SHA256\(k\) differs from h/));
  assert.throws(() => finishSpend(plan, plan.psbt, x.k), says(/didn't return a signature/));
  const other = planSpend({ kind: "claim", terms: x.terms, utxo: s.fundings[0].utxo, destination, feeRate: 3 });
  assert.throws(() => finishSpend(plan, signAsUnisat(other.psbt, x.claim), x.k), says(/doesn't match this transaction/));
  assert.throws(() => planSpend({ kind: "claim", terms: x.terms, utxo: s.fundings[0].utxo, feeRate: 2,
    destination: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" }), says(/Invalid receiving address/));
  const wrongK = x.k.slice(); wrongK[0] ^= 1;
  await assert.rejects(net.broadcast(good.replace(toHex(x.k), toHex(wrongK))), /OP_EQUALVERIFY/);

  // Someone else who sees k still cannot take the money or change where it goes. k is right, so the script runs to the final CHECKSIG, which returns false
  const badSignature = /false\/empty top stack element/;
  const thief = newKey(), stolen = finishSpend({ ...plan, pubkey: thief.pub }, signAnyway(plan.psbt, thief), x.k);
  await assert.rejects(net.broadcast(stolen), badSignature);
  const output = toHex(plan.tx.getOutput(0).script), moved = good.replace(output, output.slice(0, -2) + (output.endsWith("00") ? "01" : "00"));
  assert.notEqual(moved, good);
  await assert.rejects(net.broadcast(moved), badSignature);

  assert.equal(await net.broadcast(good), plan.txid);
  s = await state(x);                                  // k can be read straight from the mempool
  assert.deepEqual(extractKey(s.fundings[0].spend.witness, x.offer.h), x.k);
  await node.mine(1);
  s = await state(x);
  assert.equal(s.fundings[0].spend.confirmations, 1);
  assert.deepEqual(extractKey(s.fundings[0].spend.witness, x.offer.h), x.k);
  assert.match(english(claimProblems(x.offer, x.lock, s)[0]), /already been spent/);
});

test("refund: rejected before the deadline, accepted after it; the seller is warned when the deadline is near", async () => {
  const x = await deal();
  await node.pay(x.lock.address, PRICE);
  await node.mine(1);
  const { utxo } = (await state(x)).fundings[0];
  const plan = planSpend({ kind: "refund", terms: x.terms, utxo, destination, feeRate: 1 });
  const refund = finishSpend(plan, signAsUnisat(plan.psbt, x.refund));
  await assert.rejects(net.broadcast(refund), /non-final/);
  await node.mine(x.lock.refundHeight - (await node.tip()));
  assert.match(english(claimProblems(x.offer, x.lock, await state(x))[0]), /Too close to the refund deadline/);
  assert.equal(await net.broadcast(refund), plan.txid);
  await node.mine(1);
  const { spend } = (await state(x)).fundings[0];
  assert.equal(spend.txid, plan.txid);
  assert.equal(extractKey(spend.witness, x.offer.h), null);
});

test("the seller chooses the safety margin; an old offer without this field still works", async () => {
  const { offer } = await deal(), { claimMargin, ...old } = offer, pub = newKey().pub;
  assert.equal(claimMargin, 6);
  assert.equal(JSON.stringify(readOffer(JSON.stringify(old))), JSON.stringify(old), "an old offer must stay the same byte for byte, because id is its hash");
  assert.equal(marginOf(old), 6);
  for (const [margin, x] of [[1, { ...offer, claimMargin: 1 }], [6, old], [30, { ...offer, claimMargin: 30 }]]) {
    const lock = makeLock(readOffer(JSON.stringify(x)), pub, 500), paid = (tip) => ({ tip, fundings: [{ utxo: { value: PRICE }, confirmations: 1, spend: null }] });
    assert.deepEqual(claimProblems(x, lock, paid(500 - margin - 1)), []);
    assert.match(english(claimProblems(x, lock, paid(500 - margin))[0]), /Too close to the refund deadline/);
  }
  for (const bad of [0, -1, 1.5, 145, "6", null]) assert.throws(() => readOffer(JSON.stringify({ ...offer, claimMargin: bad })), says(/safety margin must be between 1 and 144 blocks/));
});

test("the seller detects a modified lock.json", async () => {
  const x = await deal(), read = (l) => readLock(JSON.stringify(l), [x.offer]);
  assert.equal(read(x.lock).lock.address, x.lock.address);
  assert.throws(() => read({ ...x.lock, refundHeight: x.lock.refundHeight - 5 }), says(/HTLC address doesn't match/));
  assert.throws(() => read({ ...x.lock, refundPubkey: newKey().pub }), says(/HTLC address doesn't match/));
  assert.throws(() => read({ ...x.lock, h: "00".repeat(32) }), says(/No sale on this device matches/));
  assert.throws(() => readOffer(JSON.stringify({ ...x.offer, claimPubkey: "02" + "ff".repeat(32) })));
  assert.equal(fromHex(x.offer.c).length, 4 + 32 * 32);
});
