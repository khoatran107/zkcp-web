// Trang phải nói đúng đang ở bước nào và đến lượt ai, trong mọi tình huống trên blockchain.
import assert from "node:assert/strict";
import test from "node:test";
import { toHex } from "../src/core/bytes.js";
import { encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { makeLock, makeOffer } from "../src/core/deal.js";
import { Bitmap, toPbm } from "../src/core/image.js";
import { buyerProgress, sellerProgress, waitText } from "../src/core/progress.js";
import { newKey } from "./signers.mjs";

const m = toPbm(new Bitmap()), k = keygen(), PRICE = 5000, NOW = 1_000_000_000;
const offer = makeOffer({ net: "testnet4", d: hashFile(m), h: hashKey(k), c: encrypt(k, m), claimPubkey: newKey().pub, priceSat: PRICE, pi: new Uint8Array(1) });
const lock = makeLock(offer, newKey().pub, 200), other = makeLock(offer, newKey().pub, 200);
const paid = (confirmations, spend = null) => ({ utxo: { txid: "aa", vout: 0, value: PRICE }, confirmations, spend });
const byKey = (confirmations) => ({ txid: "bb", witness: ["00", toHex(k), "01"], confirmations }), byRefund = { txid: "cc", witness: ["00", ""], confirmations: 1 };
const state = (tip, ...fundings) => ({ tip, fundings });
const is = (p, code, step, turn) => assert.deepEqual([p.code, p.step, p.turn], [code, step, turn], p.text);

test("người bán: từ lúc chưa có link tới lúc nhận tiền", () => {
  const sale = { offer, sharedAt: 1, expiresAt: NOW + 1 }, bought = { ...sale, locks: [lock] }, on = (s, x = bought) => sellerProgress(x, [{ lock, state: s }], NOW);
  is(sellerProgress({ offer }, null, NOW), "no-link", 1, "me");
  is(sellerProgress({ offer, manual: true }, null, NOW), "send-files", 2, "buyer");
  is(sellerProgress(sale, null, NOW), "send-link", 2, "buyer");
  is(sellerProgress({ ...sale, expiresAt: NOW }, null, NOW), "expired", 1, "me");
  is(sellerProgress({ ...sale, removed: true }, null, NOW), "removed", 1, "stopped");
  is(sellerProgress(bought, null, NOW), "loading", 2, "chain");
  is(sellerProgress({ ...bought, removed: true }, [{ lock, state: state(100, paid(1)) }], NOW), "ready", 3, "me");
  is(on(state(100)), "paying", 2, "buyer");
  is(on(state(100, paid(0))), "confirming", 2, "chain");
  is(on(state(193, paid(1))), "ready", 3, "me");
  is(on(state(194, paid(1))), "late", 3, "stopped");
  const careful = { ...bought, offer: { ...offer, claimMargin: 30 } };
  is(on(state(169, paid(1)), careful), "ready", 3, "me");
  is(on(state(170, paid(1)), careful), "late", 3, "stopped");
  is(on(state(100, paid(3, byKey(0)))), "claiming", 4, "chain");
  is(on(state(100, paid(3, byKey(1)))), "claimed", 5, "done");
  is(on(state(300, paid(3, byRefund))), "refunded", 3, "stopped");
});

test("người bán: vừa gửi claim thì không mời bấm lại ngay, nhưng claim bị rơi thì cho nhận lại", () => {
  const sale = { offer, locks: [lock], claims: { [lock.address]: { txid: "bb", at: NOW } } }, found = [{ lock, state: state(100, paid(1)) }];
  is(sellerProgress(sale, found, NOW + 1000), "claiming", 4, "chain");
  is(sellerProgress(sale, found, NOW + 600_000), "ready", 3, "me");
});

test("người bán: lock rác không che lock có tiền, và người mua thứ hai vẫn được thấy", () => {
  const sale = { offer, locks: [other, lock] };
  const p = sellerProgress(sale, [{ lock: other, state: state(100) }, { lock, state: state(100, paid(1)) }], NOW);
  is(p, "ready", 3, "me"); assert.equal(p.best.lock, lock);
  const q = sellerProgress(sale, [{ lock: other, state: state(100, paid(5, byKey(4))) }, { lock, state: state(100, paid(1)) }], NOW);
  is(q, "ready", 3, "me"); assert.equal(q.best.lock, lock);
  is(sellerProgress(sale, [{ lock: other, state: state(100) }, { lock, state: state(100, paid(5, byKey(4))) }], NOW), "claimed", 5, "done");
});

test("người mua: từ lúc kiểm tra xong tới lúc nhận ảnh hoặc lấy lại tiền", () => {
  const deal = { offer, lock, payTxid: "aa" }, on = (s, x = deal) => buyerProgress(x, s, NOW);
  is(on(null, { offer }), "pay", 2, "me");
  is(on(null), "loading", 2, "chain");
  is(on(state(100), { offer, lock }), "pay", 2, "me");
  is(on(state(100)), "sent", 2, "chain");
  is(on(state(100, paid(0))), "confirming", 2, "chain");
  is(on(state(199, paid(1))), "waiting", 3, "seller");
  is(on(state(200, paid(1))), "refundable", 3, "me");
  is(on(state(200, paid(1)), { ...deal, refund: { txid: "cc", at: NOW } }), "refunding", 3, "chain");
  is(on(state(201, paid(9, byRefund))), "refunded", 3, "stopped");
  is(on(state(201, paid(9, byKey(0)))), "claimed", 4, "me");
  is(on(null, { ...deal, image: "00" }), "received", 5, "done");
  assert.match(on(state(100, paid(1))).text, /khoảng 17 giờ/);
  assert.equal(waitText(2), "chưa tới 1 giờ");
  assert.equal(waitText(4320), "khoảng 30 ngày");
});
