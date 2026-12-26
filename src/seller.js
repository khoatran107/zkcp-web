import { fromHex, toHex } from "./core/bytes.js";
import { chain } from "./core/chain.js";
import { encrypt, hashFile, hashKey, keygen } from "./core/cipher.js";
import { checkPrice, claimProblems, makeOffer, readLock, termsOf } from "./core/deal.js";
import { finishSpend, planSpend } from "./core/htlc.js";
import { fromPbm, toPbm } from "./core/image.js";
import { Paint } from "./paint.js";
import { $, action, download, downloadJson, formatJsonText, pickedFile, pickedText, prover, review, sats, setExplorer, short, showJson, status, store, walletBar } from "./ui.js";
import { dealIdOf, fetchLocks, linkOf, newToken, removeDeal, uploadDeal } from "./transfer.js";

const wallet = walletBar("seller"), sales = store("zkcp.sales");
const paint = new Paint();

// ---------- Mã hóa và chứng minh ----------
let latest = null;                                     // pi (36 MB) quá lớn cho localStorage nên chỉ giữ trong trang
action("prove", "prove-status", async () => {
  const priceSat = checkPrice(Number($("price").value)), net = wallet.network, w = await wallet.get();
  const m = toPbm(paint.bitmap), k = keygen(), d = hashFile(m), h = hashKey(k), c = encrypt(k, m);
  const started = performance.now();
  $("progress").value = 0;
  const pi = await prover("prove", [m, k, d, h, c], (x) => {
    $("progress").value = x; status("prove-status", `Đang tạo pi: ${Math.round(100 * x)}%`);
  });
  const offer = makeOffer({ net, d, h, c, claimPubkey: w.pubkey, priceSat, pi });
  sales.put({ offer, k: toHex(k), m: toHex(m) });      // lưu k trước khi đưa offer cho ai
  latest = { offer, pi };
  $("link-box").hidden = true;
  $("d-value").value = offer.d;
  $("outputs").hidden = false;
  status("prove-status", `Xong sau ${((performance.now() - started) / 1000).toFixed(1)} giây. Hãy tạo link, hoặc tải cả hai file, rồi gửi cho người mua.`, "good");
});
action("save-offer", "prove-status", () => downloadJson("offer.json", latest.offer));
action("save-pi", "prove-status", () => download("pi.bin", latest.pi));
action("show-offer-json", "prove-status", () => showJson("offer.json", latest.offer));
action("save-image", "prove-status", () => download("image.pbm", toPbm(paint.bitmap)));
$("image-file").addEventListener("change", async () => {
  try {
    paint.setBitmap(fromPbm(await pickedFile("image-file", "ảnh PBM")));
    status("prove-status", "", "");
  } catch (e) { status("prove-status", e?.message ?? String(e), "bad"); }
});

// ---------- Chia sẻ qua kho tạm ----------
const saleOf = (h) => sales.all().find((s) => s.offer.h === h);
function showShared(h) {                               // token = lần bán này đang (hoặc từng) nằm trên server
  $("shared").replaceChildren(new Option("Chọn lần bán…", ""), ...sales.all().filter((s) => s.token).map((s) =>
    new Option(`${sats(s.offer.priceSat)}, h ${short(s.offer.h)}`, s.offer.h)));
  $("shared").value = h;
  $("unshare").hidden = !h;
  $("claim").hidden = true;
  status("shared-status", "");
}
action("share", "prove-status", async () => {
  const { offer, pi } = latest, token = saleOf(offer.h).token ?? newToken();
  sales.put({ ...saleOf(offer.h), token });            // lưu token trước, để thử lại được nếu mất mạng giữa chừng
  await uploadDeal(offer, pi, token, (x) => { $("progress").value = x; status("prove-status", `Đang tải pi lên: ${Math.round(100 * x)}%`); });
  $("share-link").value = linkOf(dealIdOf(offer));
  $("link-box").hidden = false;
  $("lock-file").value = ""; $("lock-json-preview").textContent = "";
  showShared(offer.h);
  status("prove-status", "Đã tải lên. Hãy gửi link cho người mua.", "good");
  await poll();
});
$("shared").addEventListener("change", () => {
  $("lock-file").value = ""; $("lock-json-preview").textContent = "";
  showShared($("shared").value);
  poll();
});
action("unshare", "shared-status", async () => {
  const h = $("shared").value, { offer, token } = saleOf(h);
  if (!confirm("Xóa offer, pi và các lock khỏi server? Người mua sẽ không mở được link nữa.")) return;
  await pullLocks(h).catch(() => {});                  // giữ lại lock vừa tới, vì claim cần nó
  await removeDeal(dealIdOf(offer), token).catch((e) => { if (e.status !== 404) throw e; });
  $("link-box").hidden = true;
  status("shared-status", "Đã xóa khỏi server. Các lock đã nhận vẫn được giữ trên máy này.", "good");
});
/** Lấy lock từ server rồi lưu lại: claim không được phụ thuộc vào việc server còn sống. */
async function pullLocks(h) {
  const { offer, token } = saleOf(h), locks = [];
  for (const x of await fetchLocks(dealIdOf(offer), token)) {
    try { locks.push(readLock(JSON.stringify(x), [offer]).lock); } catch {}   // server gửi lock sai thì bỏ qua
  }
  const sale = saleOf(h), known = sale.locks ?? [], fresh = locks.filter((l) => !known.some((x) => x.address === l.address));
  if (fresh.length) sales.put({ ...sale, locks: [...known, ...fresh] });
  return fresh.length;
}
async function poll() {
  const h = $("shared").value;
  if (!h) return;
  let gone = null;
  try { await pullLocks(h); } catch (e) { gone = e; }
  if ($("shared").value !== h) return;
  const n = saleOf(h).locks?.length ?? 0;
  if (n) status("shared-status", `Đã nhận ${n} lock. Bấm Kiểm tra HTLC để xem tiền đã vào chưa.`, "good");
  else status("shared-status", gone ? gone.message : "Đang chờ người mua gửi lock...", gone ? "warn" : "");
}
setInterval(poll, 10_000);
showShared("");

// ---------- Claim ----------
let current = null;
/** Từ file, hoặc từ server. Ai có link cũng gửi được lock, nên ưu tiên lock claim được, rồi tới lock đang có tiền. */
async function findLock() {
  const h = $("shared").value;
  if (!h) {
    const { offer, lock } = readLock(await pickedText("lock-file", "lock.json"), sales.all().map((s) => s.offer));
    return { offer, lock, state: await chain(offer.network).htlcState(lock.address, offer.priceSat) };
  }
  await poll();
  const { offer, locks = [] } = saleOf(h), found = [];
  if (!locks.length) throw new Error("Chưa nhận được lock nào từ người mua");
  for (const lock of locks) found.push({ offer, lock, state: await chain(offer.network).htlcState(lock.address, offer.priceSat) });
  const best = found.find((x) => !claimProblems(offer, x.lock, x.state).length) ?? found.find((x) => x.state.fundings.some((f) => !f.spend))
    ?? found.find((x) => x.state.fundings.length) ?? found[0];
  $("lock-json-preview").textContent = JSON.stringify(best.lock, null, 2);
  return best;
}
async function check() {
  $("claim").hidden = true;
  const { offer, lock, state } = await findLock(), w = await wallet.get(offer.network), net = chain(offer.network);
  const problems = claimProblems(offer, lock, state), funding = state.fundings.find((f) => !f.spend) ?? state.fundings[0];
  if (!$("destination").value) $("destination").value = w.address;
  current = { offer, lock, net, w, plan: null };
  $("claim").hidden = true;
  const rows = [["Địa chỉ HTLC", lock.address], ["Giá bán", sats(offer.priceSat)], ["Người mua refund được từ block", `${lock.refundHeight} (hiện tại ${state.tip})`]];
  if (funding) rows.push(["Đã nạp", `${sats(funding.utxo.value)}, ${funding.confirmations} xác nhận`]);
  if (!problems.length) {
    const plan = planSpend({ kind: "claim", terms: termsOf(offer, lock), utxo: funding.utxo,
      destination: $("destination").value, feeRate: Number($("fee-rate").value) });
    current.plan = plan;
    rows.push(["Gửi về", $("destination").value.trim()], ["Phí", `${sats(plan.fee)} (${plan.vsize} vB)`], ["Bạn nhận", sats(plan.received)]);
    $("claim").hidden = false;
    status("claim-status", `Mọi điều kiện đều đạt. Bấm nút claim để ký bằng ${w.name}. Gửi claim đồng nghĩa với công khai k.`, "good");
  } else status("claim-status", problems.join(". ") + ".", funding?.spend ? "" : "warn");
  review("claim-review", rows);
  setExplorer("seller-htlc-link", offer.network, "address", lock.address);
}
action("check-lock", "claim-status", check);
$("lock-file").addEventListener("change", async () => {
  if ($("lock-file").files[0]) showShared("");
  if ($("lock-file").files[0]) $("lock-json-preview").textContent = formatJsonText(await $("lock-file").files[0].text());
});
for (const id of ["destination", "fee-rate", "lock-file"]) $(id).addEventListener("input", () => { $("claim").hidden = true; });

action("claim", "claim-status", async () => {
  const { offer, lock, net, w, plan } = current;
  status("claim-status", `Đang chờ bạn duyệt trong ${w.name}...`);
  const signed = await w.sign(plan.psbt, plan.pubkey);
  // Người dùng có thể để cửa sổ ký mở rất lâu: kiểm tra lại ngay trước khi để lộ k
  const problems = claimProblems(offer, lock, await net.htlcState(lock.address, offer.priceSat));
  if (problems.length) throw new Error(`Không gửi claim: ${problems.join(". ")}`);
  const k = fromHex(sales.all().find((s) => s.offer.h === offer.h).k, 32);
  const txid = await net.broadcast(finishSpend(plan, signed, k));
  $("claim").hidden = true;
  setExplorer("seller-redeem-link", offer.network, "tx", txid);
  status("claim-status", `Đã gửi claim: ${txid}`, "good");
});

action("mine", "claim-status", async () => { await chain("regtest").mine(1); status("claim-status", "Đã đào 1 block. Hãy kiểm tra lại."); });
