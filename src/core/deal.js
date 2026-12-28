// The two files the seller and the buyer send each other, and the checks made when receiving them.
//   offer.json (seller -> buyer): d, h, c, price, claim public key, safety margin.   lock.json (buyer -> seller): refund key and deadline.
import { sha256 } from "@noble/hashes/sha2.js";
import { fromHex, toHex } from "./bytes.js";
import { parseCiphertext } from "./cipher.js";
import { DUST, checkPubkey, htlc, network } from "./htlc.js";
import { PBM_BYTES } from "./image.js";

const MIN_PRICE = 1000;

export function checkPrice(sat) {
  if (!Number.isSafeInteger(sat) || sat < MIN_PRICE || sat > 100_000_000) throw new Error(`Giá phải từ ${MIN_PRICE} sat đến 1 BTC`);
  return sat;
}

/** Safety margin: the seller no longer claims when the refund deadline is this many blocks away or less. The seller chooses it when creating the offer. */
const MAX_MARGIN = 144;                         // upper bound, so an offer cannot force the buyer to lock money for too long
export function checkMargin(blocks) {
  if (!Number.isSafeInteger(blocks) || blocks < 1 || blocks > MAX_MARGIN) throw new Error(`Khoảng an toàn phải từ 1 đến ${MAX_MARGIN} block`);
  return blocks;
}
/** Offers created before this field existed use the network's default. */
export const marginOf = (offer) => offer.claimMargin ?? network(offer.network).claimMargin;

export function makeOffer({ net, d, h, c, claimPubkey, priceSat, pi, claimMargin = network(net).claimMargin }) {
  return { type: "zkcp-offer", version: 1, network: net, d: toHex(d), h: toHex(h), c: toHex(c), claimPubkey,
    priceSat: checkPrice(priceSat), piSha256: toHex(sha256(pi)), claimMargin: checkMargin(claimMargin) };
}

export function readOffer(text) {
  const o = JSON.parse(text);
  if (o?.type !== "zkcp-offer" || o.version !== 1) throw new Error("Đây không phải file offer.json");
  network(o.network); fromHex(o.d, 32); fromHex(o.h, 32); fromHex(o.piSha256, 32);
  checkPubkey(o.claimPubkey); checkPrice(o.priceSat);
  if (o.claimMargin !== undefined) checkMargin(o.claimMargin);
  if (parseCiphertext(fromHex(o.c)).nBytes !== PBM_BYTES) throw new Error("c không có kích thước của ảnh 88x88");
  return Object.fromEntries(["type", "version", "network", "d", "h", "c", "claimPubkey", "priceSat", "piSha256", ...(o.claimMargin === undefined ? [] : ["claimMargin"])]
    .map((x) => [x, typeof o[x] === "string" && x !== "network" && x !== "type" ? o[x].toLowerCase() : o[x]]));
}

export const termsOf = (offer, lock) => ({ network: offer.network, h: offer.h, claimPubkey: offer.claimPubkey,
  refundPubkey: lock.refundPubkey, refundHeight: lock.refundHeight });

export function makeLock(offer, refundPubkey, refundHeight) {
  const lock = { type: "zkcp-lock", version: 1, network: offer.network, h: offer.h, refundPubkey, refundHeight };
  return { ...lock, address: htlc(termsOf(offer, lock)).address };
}

/** The seller rebuilds the address from their own offer and does not trust the address written in the file. */
export function readLock(text, offers) {
  const l = JSON.parse(text);
  if (l?.type !== "zkcp-lock" || l.version !== 1) throw new Error("Đây không phải file lock.json");
  const offer = offers.find((o) => o.h === l.h);
  if (!offer) throw new Error("Không có lần bán nào trên máy này khớp với h trong lock.json");
  if (offer.network !== l.network) throw new Error("lock.json dùng mạng khác với offer");
  if (htlc(termsOf(offer, l)).address !== l.address) throw new Error("Địa chỉ HTLC không khớp với điều kiện đã thỏa thuận");
  return { offer, lock: { type: l.type, version: 1, network: l.network, h: l.h, refundPubkey: l.refundPubkey,
    refundHeight: l.refundHeight, address: l.address } };
}

/** Reasons why the seller should NOT claim yet (claiming makes k public). Empty array = allowed. */
export function claimProblems(offer, lock, state) {
  const funding = state.fundings.find((f) => !f.spend);
  if (!state.fundings.length) return ["Chưa thấy ai nạp đủ tiền vào HTLC"];
  if (!funding) return ["HTLC này đã bị tiêu rồi"];
  const problems = [];
  if (funding.utxo.value < Math.max(offer.priceSat, DUST)) problems.push("Số tiền ít hơn giá bán");
  if (funding.confirmations < 1) problems.push("Giao dịch nạp tiền chưa được xác nhận");
  if (state.tip + marginOf(offer) >= lock.refundHeight)
    problems.push("Quá gần hạn refund: người mua có thể vừa lấy lại tiền vừa biết k");
  return problems;
}
