import { fromHex, toHex } from "./core/bytes.js";
import { chain } from "./core/chain.js";
import { encrypt, hashFile, hashKey, keygen } from "./core/cipher.js";
import { checkPrice, claimProblems, makeOffer, readLock, termsOf } from "./core/deal.js";
import { finishSpend, planSpend } from "./core/htlc.js";
import { fromPbm, toPbm } from "./core/image.js";
import { Paint } from "./paint.js";
import { $, action, download, downloadJson, formatJsonText, pickedFile, pickedText, prover, review, sats, setExplorer, showJson, status, store, walletBar } from "./ui.js";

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
  $("d-value").value = offer.d;
  $("outputs").hidden = false;
  status("prove-status", `Xong sau ${((performance.now() - started) / 1000).toFixed(1)} giây. Hãy tải cả hai file rồi gửi cho người mua.`, "good");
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

// ---------- Claim ----------
let current = null;
async function check() {
  const lockText = await pickedText("lock-file", "lock.json"), { offer, lock } = readLock(lockText, sales.all().map((s) => s.offer));
  const w = await wallet.get(offer.network), net = chain(offer.network), state = await net.htlcState(lock.address, offer.priceSat);
  const problems = claimProblems(offer, lock, state), funding = state.fundings[0];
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
