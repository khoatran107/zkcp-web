import { fromHex, toHex } from "./core/bytes.js";
import { chain } from "./core/chain.js";
import { encrypt, hashFile, hashKey, keygen } from "./core/cipher.js";
import { checkMargin, checkPrice, claimProblems, makeOffer, marginOf, readLock, termsOf } from "./core/deal.js";
import { NETWORKS, finishSpend, planSpend } from "./core/htlc.js";
import { fromPbm, toPbm } from "./core/image.js";
import { sellerProgress, waitText } from "./core/progress.js";
import { dateTime, t, tr } from "./i18n.js";
import { Paint } from "./paint.js";
import { bitmapToPng, fileToBitmap } from "./picture.js";
import { $, ImageViewer, action, autoRefresh, busy, download, downloadJson, explorerUrl, failed, forgetTurn, pickedText, prover, revealProgress, review, sats, say, showPicker, showProgress, status, store, walletBar } from "./ui.js";
import { dealIdOf, fetchLocks, linkOf, newToken, removeDeal, uploadDeal } from "./transfer.js";

const wallet = walletBar(), sales = store("zkcp.sales"), paint = new Paint(), picture = new ImageViewer("sold-image");
const NETWORK = "testnet4";
let current = null;                                    // h of the open sale, null = creating a new sale
let found = null;                                      // [{ lock, state }] read from the blockchain for the open sale
let latest = null;                                     // pi (36 MB) is too big for localStorage, so it only lives in the page

// ---------- Creating a sale ----------
async function create() {
  if (!paint.bitmap.bits.some((b) => b)) throw new Error("Bảng vẽ đang trống. Hãy vẽ hoặc mở một ảnh trước.");
  const priceSat = checkPrice(Number($("price").value)), claimMargin = checkMargin(Number($("claim-margin").value));
  status("prove-status", () => t`Đang kết nối ví...`);
  const w = await wallet.get(), m = toPbm(paint.bitmap), k = keygen(), d = hashFile(m), h = hashKey(k), c = encrypt(k, m);
  try {
    const pi = await prover("prove", [m, k, d, h, c], (x) => {
      $("progress").hidden = false; $("progress").value = x; status("prove-status", () => t`Đang mã hóa và tạo bằng chứng: ${Math.round(100 * x)}%`);
    });
    const offer = makeOffer({ net: NETWORK, d, h, c, claimPubkey: w.pubkey, priceSat, pi, claimMargin });
    sales.put({ offer, k: toHex(k), m: toHex(m), at: Date.now(), address: w.address });   // save k before giving the offer to anyone
    latest = { h: offer.h, pi };
    status("prove-status", "");
    return offer.h;
  } finally { $("progress").hidden = true; }
}
action("prove", "prove-status", async () => { show(await create()); revealProgress(); $("share").click(); });
action("prove-files", "prove-status", async () => { const h = await create(); sales.patch(h, { manual: true }); show(h); revealProgress(); });
action("save-image", "image-status", async () => download(t`anh.png`, await bitmapToPng(paint.bitmap), "image/png"));
$("image-file").addEventListener("change", async () => {
  const file = $("image-file").files[0];
  if (!file) return;
  try { paint.setBitmap(await fileToBitmap(file)); status("image-status", ""); }
  catch (e) { failed("image-status", e); }
  finally { $("image-file").value = ""; }              // so the same file can be chosen again
});

const CLAIM_VSIZE = 139;                               // size of the claim transaction, to show in advance how much the seller will receive
function priceNote() {
  const price = Number($("price").value), fee = CLAIM_VSIZE * Number($("fee-rate").value);
  try { checkPrice(price); say("price-note", () => t`Sau phí mạng, bạn nhận khoảng ${sats(price - fee)}.`); }
  catch (e) { say("price-note", () => tr(e.message)); }
}
$("price").addEventListener("input", priceNote);
priceNote();

const SAFE_MARGIN = NETWORKS[NETWORK].claimMargin;
function marginNote() {
  const n = Number($("claim-margin").value);
  try { checkMargin(n); } catch (e) { return failed("margin-note", e); }
  if (n < SAFE_MARGIN) status("margin-note", () => t`Rủi ro: ${n} block có thể không đủ để giao dịch nhận tiền được xác nhận. Khi đó người mua có thể vừa có ảnh vừa lấy lại tiền.`, "warn");
  else status("margin-note", () => t`Khi còn ${n} block trở xuống (${tr(waitText(n))}) là tới hạn hoàn tiền, trang sẽ không cho nhận tiền nữa, vì giao dịch có thể không kịp được xác nhận.`, "note");
}
$("claim-margin").addEventListener("input", marginNote);
$("claim-margin").value = SAFE_MARGIN;
marginNote();

// ---------- Sending to the buyer ----------
action("share", "share-status", async () => {
  const h = current, { offer, token = newToken() } = sales.get(h);
  sales.patch(h, { token });                           // save the token first, so a network failure midway can be retried
  $("share-progress").hidden = false;
  render();
  try {
    const { expiresAt } = await uploadDeal(offer, latest.pi, token, (x) => {
      $("share-progress").value = x; status("share-status", () => t`Đang tải lên: ${Math.round(100 * x)}%. Đừng đóng trang.`);
    });
    sales.patch(h, { sharedAt: Date.now(), expiresAt, removed: false });
    status("share-status", "");
  } finally { $("share-progress").hidden = true; render(); }
});
/** Sells the same image again, with a new key and a new link. */
function sellAgain() {
  const { m, offer } = sales.get(current);
  paint.setBitmap(fromPbm(fromHex(m)));
  $("price").value = offer.priceSat; priceNote();
  $("claim-margin").value = marginOf(offer); marginNote();
  show(null);
  $("prove").scrollIntoView({ block: "center" });
}
action("resell", "share-status", sellAgain);
action("another", "remove-status", sellAgain);
action("save-offer", "share-status", () => downloadJson("offer.json", sales.get(current).offer));
action("save-pi", "share-status", () => download("pi.bin", latest.pi));
action("unshare", "remove-status", async () => {
  const h = current, { offer, token } = sales.get(h);
  await pullLocks(h).catch(() => {});                  // keep any lock that just arrived, because claiming needs it
  await removeDeal(dealIdOf(offer), token).catch((e) => { if (e.status !== 404) throw e; });
  sales.patch(h, { removed: true });
  $("remove-box").open = false;
  status("remove-status", () => t`Đã xóa khỏi server.`, "good");
  render();
});

// ---------- Receiving locks ----------
function addLocks(h, locks) {
  const known = sales.get(h).locks ?? [], fresh = locks.filter((l) => !known.some((x) => x.address === l.address));
  if (fresh.length) sales.patch(h, { locks: [...known, ...fresh] });
}
/** Fetches locks from the server and saves them: claiming must not depend on the server staying up. */
async function pullLocks(h) {
  const { offer, token } = sales.get(h), locks = [];
  for (const x of await fetchLocks(dealIdOf(offer), token)) {
    try { locks.push(readLock(JSON.stringify(x), [offer]).lock); } catch { /* ignore invalid locks from the server */ }
  }
  addLocks(h, locks);
}
$("lock-file").addEventListener("change", async () => {
  if (!$("lock-file").files[0]) return;
  try {
    const { offer, lock } = readLock(await pickedText("lock-file", "lock.json"), sales.all().map((s) => s.offer));
    addLocks(offer.h, [lock]);
    show(offer.h);
    status("lock-status", () => t`Đã nhận lock.json.`, "good");
    refresh();
  } catch (e) { failed("lock-status", e); }
  finally { $("lock-file").value = ""; }
});

/** The buyer may lock the payment for a sale other than the open one: tell the seller so they don't miss it. */
let checkedOthers = 0;
async function watchOthers() {
  if (Date.now() - checkedOthers < 30_000) return;
  checkedOthers = Date.now();
  for (const { offer: { h }, locks = [], sharedAt, removed, finished } of sales.all()) {
    if (h === current || !sharedAt || removed || finished) continue;
    try { await pullLocks(h); } catch { continue; }
    if ((sales.get(h).locks?.length ?? 0) === locks.length) continue;
    sales.patch(h, { label: "có người mua!", closed: false });
    $("other").hidden = false; $("other").dataset.h = h;
    showPicker(sales.all(), current, t`+ Bán ảnh mới`);
  }
}
$("open-other").addEventListener("click", () => { if (busy()) return; show($("other").dataset.h); refresh(); });

const refresh = autoRefresh(async () => {
  await watchOthers();
  const h = current, before = h && sales.get(h);
  if (!before || (before.finished && found)) return false;
  if (before.sharedAt && !before.removed) {
    await pullLocks(h).catch((e) => { if (e.status === 404) sales.patch(h, { removed: true }); else if (!sales.get(h).locks) throw e; });
  }
  const { offer, locks } = sales.get(h), next = [];
  for (const lock of locks ?? []) next.push({ lock, state: await chain(offer.network).htlcState(lock.address, offer.priceSat) });
  if (current !== h || busy()) return;                 // the user moved on to something else while we waited
  found = next;
  render();
  return !!(locks?.length || before.sharedAt) && !sales.get(h).finished;
});
action("check", "claim-status", () => { found = null; });   // the "idle" event that follows calls refresh

// ---------- Claiming the payment ----------
function plan(best, destination) {
  const { offer } = sales.get(current);
  return planSpend({ kind: "claim", terms: termsOf(offer, best.lock), utxo: best.state.fundings[0].utxo, destination, feeRate: Number($("fee-rate").value) });
}
function renderClaim(sale, best) {
  const destination = sale.address, rows = [];
  $("claim").textContent = t`Nhận tiền`;
  if (destination) {
    try {
      const { received, fee } = plan(best, destination);
      rows.push([t`Bạn nhận`, t`${sats(received)} (đã trừ phí mạng ${sats(fee)})`], [t`Về ví`, destination]);
      $("claim").textContent = t`Nhận ${sats(received)}`;
      if ($("claim-status").dataset.from === "plan") status("claim-status", "");
    } catch (e) { failed("claim-status", e); $("claim-status").dataset.from = "plan"; }
  }
  rows.push([t`Hạn nhận`, t`Trong ${tr(waitText(best.lock.refundHeight - marginOf(sale.offer) - best.state.tip))} nữa. Quá hạn thì người mua lấy lại được tiền.`]);
  review("claim-review", rows);
}
action("claim", "claim-status", async () => {
  const h = current, { offer, k, address } = sales.get(h), { best } = sellerProgress(sales.get(h), found), net = chain(offer.network);
  delete $("claim-status").dataset.from;
  const w = await wallet.get(), spend = plan(best, address ?? w.address);   // exactly the address shown to the seller
  status("claim-status", () => t`Đang chờ bạn duyệt trong ${w.name}...`);
  const signed = await w.sign(spend.psbt, spend.pubkey);
  // The user may leave the signing window open for a long time: check again right before revealing k
  const problems = claimProblems(offer, best.lock, await net.htlcState(best.lock.address, offer.priceSat));
  if (problems.length) throw new Error(`Chưa nhận tiền, vì: ${problems.join("; ")}.`);
  const txid = await net.broadcast(finishSpend(spend, signed, fromHex(k, 32)));
  sales.patch(h, { claims: { ...sales.get(h).claims, [best.lock.address]: { txid, at: Date.now() } } });
  status("claim-status", "");
  render();
});
$("fee-rate").addEventListener("input", render);

// ---------- Rendering ----------
function render() {
  const sale = current && sales.get(current);
  $("new-sale").hidden = !!sale; $("tracking").hidden = !sale; $("check").hidden = true;
  if (!sale) {
    showProgress({ step: 1, turn: "me", text: "Chọn ảnh, đặt giá, rồi bấm Tạo link bán." });
    return showPicker(sales.all(), null, t`+ Bán ảnh mới`);
  }
  const { offer } = sale, p = sellerProgress(sale, found), havePi = latest?.h === offer.h, live = !!sale.sharedAt && !sale.removed && sale.expiresAt > Date.now();
  const lock = p.best?.lock ?? sale.locks?.[0], waiting = !sale.locks?.length;
  if (p.code !== "loading") {
    const finished = ["claimed", "refunded", "expired", "removed"].includes(p.code);
    if (p.label !== sale.label || finished !== !!sale.closed) sales.patch(current, { label: p.label, closed: finished, finished: p.code === "claimed" });
  }
  const uploading = !$("share-progress").hidden;
  showProgress(uploading ? { step: 1, turn: "me", text: "Đang tải lên để lấy link, chờ một chút..." } : p);
  showPicker(sales.all(), current, t`+ Bán ảnh mới`);
  $("check").hidden = !sale.locks?.length || p.code === "claimed";

  $("claim-box").hidden = p.code !== "ready";
  if (p.code === "ready") renderClaim(sale, p.best);
  $("send-box").hidden = !waiting || !(live || sale.manual);
  $("link-box").hidden = !live; $("file-box").hidden = live || !sale.manual;
  $("share-link").value = linkOf(dealIdOf(offer));
  $("link-expiry").textContent = live ? t`Link dùng được đến ${dateTime(sale.expiresAt)}.` : "";
  $("save-pi").disabled = !havePi;
  $("file-note").textContent = havePi ? t`Hãy tải pi.bin ngay, vì file này mất khi bạn đóng trang.` : t`pi.bin chỉ có ngay sau khi tạo. Nếu chưa kịp lưu, hãy tạo lần bán mới.`;
  $("d-value").value = offer.d;
  $("retry-box").hidden = !["no-link", "expired", "removed"].includes(p.code);
  $("retry-title").textContent = { expired: t`Link đã hết hạn`, removed: t`Bán lại ảnh này` }[p.code] ?? t`Tải lên server`;
  $("share").hidden = !havePi || uploading; $("resell").hidden = havePi;
  $("lock-box").hidden = !(waiting && !live);
  $("remove-box").hidden = !live;
  $("sold-note").textContent = p.code === "claimed" ? t`Ảnh bạn đã bán.`
    : t`Ảnh của lần bán này. Ảnh và chìa khóa mở ảnh chỉ được lưu trong trình duyệt này, nên đừng xóa dữ liệu trình duyệt trước khi nhận tiền.`;

  const claim = p.best?.state.fundings[0]?.spend?.txid ?? sale.claims?.[lock?.address]?.txid, funding = p.best?.state.fundings[0]?.utxo.txid, url = (kind, x) => explorerUrl(offer.network, kind, x);
  review("tech", [["d", offer.d], ["h", offer.h], ...(lock ? [[t`Địa chỉ HTLC`, lock.address, url("address", lock.address)], [t`Hạn refund`, `block ${lock.refundHeight}`]] : []),
    ...(funding ? [[t`Giao dịch nạp tiền`, funding, url("tx", funding)]] : []), ...(claim ? [[t`Giao dịch tiêu HTLC`, claim, url("tx", claim)]] : [])]);
  $("offer-json").textContent = JSON.stringify(offer, null, 2);
  $("lock-json").hidden = !lock; $("lock-json").textContent = lock ? JSON.stringify(lock, null, 2) : "";
}
function show(h) {
  const sale = h && sales.get(h);
  if (h !== current) for (const id of ["share-status", "claim-status", "lock-status", "remove-status"]) status(id, "");
  current = sale ? h : null; found = null;
  if ($("other").dataset.h === current) $("other").hidden = true;
  forgetTurn();
  if (sale) picture.show(fromPbm(fromHex(sale.m)));
  render();
}
$("deals").addEventListener("change", () => { show($("deals").value || null); refresh(); });

window.addEventListener("lang", render);

show(sales.all().find((s) => !s.closed)?.offer.h ?? null);
refresh();
