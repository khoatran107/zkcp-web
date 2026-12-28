import { sha256 } from "@noble/hashes/sha2.js";
import { equal, fromHex, toHex } from "./core/bytes.js";
import { chain } from "./core/chain.js";
import { decrypt, hashFile } from "./core/cipher.js";
import { makeLock, marginOf, readOffer, termsOf } from "./core/deal.js";
import { NETWORKS, extractKey, finishSpend, planSpend } from "./core/htlc.js";
import { fromPbm } from "./core/image.js";
import { buyerProgress, waitText } from "./core/progress.js";
import { t, tr } from "./i18n.js";
import { bitmapToPng } from "./picture.js";
import { $, ImageViewer, action, autoRefresh, busy, download, downloadJson, explorerUrl, failed, forgetTurn, pickedFile, pickedText, prover, revealProgress, review, sats, showPicker, showProgress, status, store, walletBar } from "./ui.js";
import { fetchOffer, fetchPi, idFromHash, idFromLink, sendLock } from "./transfer.js";

const wallet = walletBar(), deals = store("zkcp.deals"), viewer = new ImageViewer("viewer");
let current = null;                                    // h of the open deal; only set after pi has been verified
let chainState = null;                                 // HTLC state of the open deal
let incoming = null;                                   // unverified offer: { offer, id?, pi? }, without id if it came from a file

// ---------- Receiving the offer ----------
async function openLink() {
  const id = idFromHash();
  if (!id) return;
  const saved = deals.all().find((x) => x.dealId === id);
  if (saved) { show(saved.offer.h); return refresh(); }   // already verified: continue instead of starting over
  show(null);
  $("link").value = location.href;
  status("link-status", () => t`Đang mở link...`);
  try {
    const offer = await fetchOffer(id);
    if (idFromHash() !== id || current) return;
    status("link-status", "");
    receive({ id, offer });
  } catch (e) { if (idFromHash() === id && !current) failed("link-status", e); }
}
function receive(next) {
  incoming = next;
  checkCode();
  render();
}
window.addEventListener("hashchange", openLink);
action("open-link", "link-status", () => {
  const id = idFromLink($("link").value);
  if (idFromHash() === id) return openLink();
  location.hash = id;                                  // hashchange will call openLink
});
action("other-link", "verify-status", () => { clearHash(); $("link").value = ""; status("verify-status", ""); receive(null); $("link").focus(); });
$("link").addEventListener("keydown", (e) => { if (e.key === "Enter") $("open-link").click(); });
$("offer-file").addEventListener("change", async () => {
  clearHash();
  try {
    if (!$("offer-file").files[0]) return receive(null);
    receive({ offer: readOffer(await pickedText("offer-file", "offer.json")) });
    status("link-status", "");
  } catch (e) { receive(null); failed("link-status", e); }
});
const clearHash = () => { if (location.hash) history.replaceState(null, "", location.pathname); };

// ---------- Verifying ----------
/** Returns why the image hash cannot be used yet, or null if it matches. */
function codeProblem() {
  const wanted = $("trusted-d").value.trim().toLowerCase();
  if (!wanted) return t`Hãy nhập mã ảnh bạn muốn mua`;
  if (/buyer\.html|^https?:/.test(wanted)) return t`Đây là link, không phải mã ảnh. Mã ảnh chỉ gồm 64 ký tự.`;
  if (!/^[0-9a-f]{64}$/.test(wanted)) return t`Mã ảnh phải gồm đúng 64 ký tự 0-9 và a-f (hiện có ${wanted.length}). Hãy chép lại cả mã.`;
  return wanted === incoming?.offer.d ? null : t`Mã ảnh không khớp: người bán đang bán một ảnh khác với ảnh bạn muốn.`;
}
/** Reports right after pasting, instead of after a 36 MB download. */
function checkCode() {
  const problem = codeProblem(), empty = !$("trusted-d").value.trim();
  status("d-check", empty ? "" : () => codeProblem() ?? t`Mã khớp. Bấm Kiểm tra ảnh để chắc chắn bản mã hóa chứa đúng ảnh này.`, problem ? "bad" : "good");
  if (!busy()) status("verify-status", "");
}
$("trusted-d").addEventListener("input", checkCode);
action("verify", "verify-status", async () => {
  const from = incoming, { offer, id } = from, problem = codeProblem();
  if (problem) { status("d-check", codeProblem, "bad"); $("trusted-d").focus(); return; }
  const progress = (text) => (x) => { $("progress").hidden = false; $("progress").value = x; status("verify-status", () => `${tr(text)}: ${Math.round(100 * x)}%`); };
  try {
    const pi = from.pi ??= id ? await fetchPi(id, progress("Đang tải bằng chứng")) : await pickedFile("pi-file", "pi.bin");
    if (toHex(sha256(pi)) !== offer.piSha256) { from.pi = null; throw new Error("Bằng chứng (pi) không phải của lần bán này. Hãy nhờ người bán gửi lại."); }
    const ok = await prover("verify", [fromHex(offer.d), fromHex(offer.h), fromHex(offer.c), pi], progress("Đang kiểm tra ảnh"));
    if (!ok) throw new Error("Bằng chứng SAI. Đừng trả tiền cho người bán này.");
  } finally { $("progress").hidden = true; }
  // Compare the whole offer, not just h: someone could change the price or the claim key while pi stays valid
  const saved = deals.get(offer.h), same = saved && JSON.stringify(saved.offer) === JSON.stringify(offer);
  if (saved?.lock && !same) throw new Error("Bạn đã khóa tiền cho một lần bán khác dùng cùng chìa khóa. Hãy mở lại giao dịch đó ở đầu trang.");
  deals.put({ ...(same ? saved : { offer, at: Date.now() }), ...(id && { dealId: id }) });
  status("verify-status", "");
  $("trusted-d").value = "";
  show(offer.h);
  revealProgress();
});
$("pi-file").addEventListener("change", () => { if (incoming) incoming.pi = null; });

// ---------- Locking the payment ----------
/** Sends the lock to the seller through the server. Returns false if the buyer has to send the file themselves. */
async function deliverLock(h) {
  const { dealId, lock, lockSent } = deals.get(h);
  if (lockSent) return true;
  if (!dealId) return false;
  try { await sendLock(dealId, lock); deals.patch(h, { lockSent: true }); return true; } catch { return false; }
}
const MAX_REFUND = 4320, minRefund = (offer) => marginOf(offer) + 4;   // blocks; with less, the seller has no time to claim
/** If the seller chose a longer safety margin, the default deadline grows with it, so they still have the same time to claim. */
function defaultRefund(offer) { const { refundBlocks, claimMargin } = NETWORKS[offer.network]; return Math.max(refundBlocks, refundBlocks - claimMargin + marginOf(offer)); }
/** Returns why the refund deadline cannot be used, or null. */
function refundProblem(offer) {
  const blocks = Number($("refund-blocks").value), min = minRefund(offer);
  return Number.isInteger(blocks) && blocks >= min && blocks <= MAX_REFUND ? null : `Hạn hoàn tiền phải từ ${min} đến ${MAX_REFUND} block`;
}
action("pay", "pay-status", async () => {
  const h = current, { offer } = deals.get(h), net = chain(offer.network), feeRate = Number($("fee-rate").value);
  if (!(feeRate >= 1 && feeRate <= 500)) throw new Error("Mức phí phải từ 1 đến 500 sat/vB");
  status("pay-status", () => t`Đang kết nối ví...`);
  const w = await wallet.get();
  let { lock } = deals.get(h);
  if (lock) {                                          // prepared last time, but not paid yet
    const state = await net.htlcState(lock.address, offer.priceSat);
    if (state.fundings.length) { deals.patch(h, { payTxid: state.fundings[0].utxo.txid }); chainState = state; status("pay-status", ""); return render(); }
    if (state.tip + marginOf(offer) >= lock.refundHeight) lock = null;   // left too long, the seller would not have time to claim: make a new lock
  }
  if (!lock) {
    const problem = refundProblem(offer);
    if (problem) throw new Error(problem);
    lock = makeLock(offer, w.pubkey, (await net.tip()) + Number($("refund-blocks").value));
    deals.patch(h, { lock, lockSent: false });         // save before paying: without the lock there is no way to get a refund
  }
  await deliverLock(h);                                // if this fails the buyer can still pay; the page then asks them to send the file
  const balance = await w.balance?.();
  if (balance < offer.priceSat) throw new Error(`Ví chỉ có ${sats(balance)}, chưa đủ ${sats(offer.priceSat)} và phí mạng. Hãy nạp thêm rồi bấm lại.`);
  status("pay-status", () => t`Đang chờ bạn duyệt trong ${w.name}...`);
  const payTxid = await w.pay(lock.address, offer.priceSat, feeRate);
  deals.patch(h, { payTxid });
  status("pay-status", "");
  if (!deals.get(h).lockSent) downloadJson("lock.json", lock);
  chainState = { tip: 0, fundings: [] };
  render();
  revealProgress();
});
action("save-lock", "result-status", () => downloadJson("lock.json", deals.get(current).lock));
for (const id of ["refund-blocks", "fee-rate"]) $(id).addEventListener("input", render);

// ---------- Receiving the image, or getting a refund ----------
const refresh = autoRefresh(async () => {
  const h = current, deal = h && deals.get(h);
  if (!deal?.lock || deal.image || deal.closed && chainState) return false;
  if (deal.payTxid) await deliverLock(h);
  const state = await chain(deal.offer.network).htlcState(deal.lock.address, deal.offer.priceSat);
  if (current !== h || busy()) return;
  chainState = state;
  if (state.fundings.length && !deal.payTxid) deals.patch(h, { payTxid: state.fundings[0].utxo.txid });
  const { claimed } = buyerProgress(deals.get(h), state);
  if (claimed) {
    const { offer } = deal, k = extractKey(claimed.spend.witness, offer.h), m = decrypt(k, fromHex(offer.c));
    if (!equal(hashFile(m), fromHex(offer.d))) throw new Error("Giải mã được nhưng Poseidon(m) khác d");
    deals.patch(h, { k: toHex(k), image: toHex(m), claimTxid: claimed.spend.txid });
  }
  render();
  return !!deals.get(h).payTxid && !deals.get(h).closed;
});
action("check", "result-status", () => { chainState = null; });   // the "idle" event that follows calls refresh
action("refund", "result-status", async () => {
  const h = current, { offer, lock } = deals.get(h), { funding } = buyerProgress(deals.get(h), chainState), net = chain(offer.network), w = await wallet.get();
  const plan = planSpend({ kind: "refund", terms: termsOf(offer, lock), utxo: funding.utxo, destination: w.address, feeRate: Number($("refund-fee").value) });
  status("result-status", () => t`Đang chờ bạn duyệt trong ${w.name}...`);
  const txid = await net.broadcast(finishSpend(plan, await w.sign(plan.psbt, plan.pubkey)));
  deals.patch(h, { refund: { txid, at: Date.now() } });
  status("result-status", () => t`Đang chuyển ${sats(plan.received)} về ví của bạn.`, "good");
  render();
});
action("save-image", "result-status", async () => download(t`anh.png`, await bitmapToPng(fromPbm(fromHex(deals.get(current).image))), "image/png"));
action("save-pbm", "result-status", () => download(t`anh.pbm`, fromHex(deals.get(current).image)));

// ---------- Rendering ----------
function render() {
  const deal = current && deals.get(current);
  $("check-box").hidden = !!deal; $("deal-box").hidden = !deal; $("check").hidden = true;
  if (!deal) {
    showProgress(incoming ? { step: 2, turn: "me", text: "Nhập mã ảnh bạn muốn mua, rồi bấm Kiểm tra ảnh. Bước này chưa tốn tiền." }
      : { step: 1, turn: "me", text: "Mở link người bán gửi cho bạn." });
    $("verify-box").hidden = !incoming; $("open-box").hidden = !!incoming?.id;   // when it came from a file, pi.bin still has to be chosen
    if (incoming) review("offer-review", [[t`Giá`, sats(incoming.offer.priceSat)]]);
    return showPicker(deals.all(), null, t`+ Mua ảnh khác`);
  }
  const { offer, lock } = deal, p = buyerProgress(deal, chainState), net = offer.network;
  if (p.code !== "loading") {
    const closed = ["received", "refunded"].includes(p.code);
    if (p.label !== deal.label || closed !== !!deal.closed) deals.patch(current, { label: p.label, closed });
  }
  showProgress(p);
  showPicker(deals.all(), current, t`+ Mua ảnh khác`);
  $("check").hidden = !deal.payTxid || ["received", "refunded"].includes(p.code);

  $("image-box").hidden = $("save-pbm").hidden = !deal.image;
  $("keep-note").hidden = ["received", "refunded"].includes(p.code);
  if (deal.image) viewer.show(fromPbm(fromHex(deal.image)));
  $("pay-box").hidden = p.code !== "pay";
  $("pay").textContent = t`Khóa ${sats(offer.priceSat)}`;
  $("refund-blocks").disabled = !!lock;
  review("pay-review", [[t`Bạn khóa`, t`${sats(offer.priceSat)}, cộng phí mạng`],
    [t`Nếu người bán không giao`, tr(refundProblem(offer)) ?? t`Lấy lại được tiền sau ${tr(waitText(Number($("refund-blocks").value)))}`]]);
  $("lock-box").hidden = !deal.payTxid || !!deal.lockSent || !["sent", "confirming", "waiting"].includes(p.code);
  $("lock-note").textContent = deal.dealId ? t`Chưa gửi được qua server, trang đang tự thử lại. Nếu vẫn thấy mục này, hãy tự gửi file cho người bán: họ cần nó để nhận tiền.`
    : t`Người bán cần file này để nhận tiền và giao chìa khóa mở ảnh. Hãy gửi file lock.json vừa tải xuống cho họ.`;
  $("refund-box").hidden = p.code !== "refundable";

  const url = (kind, x) => explorerUrl(net, kind, x), spend = deal.claimTxid ?? deal.refund?.txid;
  review("tech", [["d", offer.d], ["h", offer.h], ...(deal.k ? [["k", deal.k]] : []),
    ...(lock ? [[t`Địa chỉ HTLC`, lock.address, url("address", lock.address)], [t`Hạn refund`, `block ${lock.refundHeight}`]] : []),
    ...(deal.payTxid ? [[t`Giao dịch nạp tiền`, deal.payTxid, url("tx", deal.payTxid)]] : []), ...(spend ? [[t`Giao dịch tiêu HTLC`, spend, url("tx", spend)]] : [])]);
  $("offer-json").textContent = JSON.stringify(offer, null, 2);
  $("lock-json").hidden = !lock; $("lock-json").textContent = lock ? JSON.stringify(lock, null, 2) : "";
}
function show(h) {
  const deal = h && deals.get(h);
  if (h !== current) for (const id of ["pay-status", "result-status", "verify-status", "link-status"]) status(id, "");
  current = deal ? h : null; chainState = null; incoming = null;
  forgetTurn();
  if (deal) { const box = $("refund-blocks"); box.min = minRefund(deal.offer); box.max = MAX_REFUND; box.value = defaultRefund(deal.offer); }
  render();
}
$("deals").addEventListener("change", () => {
  const deal = deals.get($("deals").value);
  $("link").value = $("offer-file").value = $("pi-file").value = "";
  if (deal?.dealId) history.replaceState(null, "", `#${deal.dealId}`); else clearHash();
  show(deal?.offer.h ?? null);
  refresh();
});

window.addEventListener("lang", render);

if (idFromHash()) openLink();
else { show(deals.all().find((x) => x.lock && !x.closed)?.offer.h ?? null); refresh(); }
