import { sha256 } from "@noble/hashes/sha2.js";
import { equal, fromHex, toHex } from "./core/bytes.js";
import { chain } from "./core/chain.js";
import { decrypt, hashFile } from "./core/cipher.js";
import { makeLock, readOffer, termsOf } from "./core/deal.js";
import { NETWORKS, extractKey, finishSpend, planSpend } from "./core/htlc.js";
import { fromPbm } from "./core/image.js";
import { $, ImageViewer, action, download, downloadJson, pickedFile, pickedText, prover, review, sats, setExplorer, showJson, showJsonText, short, status, store, walletBar } from "./ui.js";

const wallet = walletBar("buyer"), deals = store("zkcp.deals"), viewer = new ImageViewer("viewer");
let deal = null;                                       // { offer, lock?, payTxid?, k? }, chỉ có sau khi pi đã được kiểm tra

function show(next) {
  deal = next;
  const list = $("deals");
  list.replaceChildren(new Option("Chọn giao dịch đã lưu…", ""), ...deals.all().map((x) =>
    new Option(`${NETWORKS[x.offer.network].label}, ${sats(x.offer.priceSat)}, h ${short(x.offer.h)}`, x.offer.h)));
  list.value = deal?.offer.h ?? "";
  $("lock-section").disabled = !deal;
  $("result-section").disabled = !deal?.lock;
  $("pay").hidden = !deal?.lock || !!deal.payTxid;
  $("make-lock").hidden = !!deal?.lock;
  $("save-lock").hidden = !deal?.lock;
  $("key-box").hidden = true;
  $("viewer").hidden = true;
  $("save-image").hidden = true;
  setExplorer("buyer-redeem-link", deal?.offer?.network, "tx", null);
  $("lock-json-preview").textContent = deal?.lock ? JSON.stringify(deal.lock, null, 2) : "";
  if (!deal) return;
  $("refund-blocks").value = NETWORKS[deal.offer.network].refundBlocks;
  const rows = [["Mạng", NETWORKS[deal.offer.network].label], ["Giá", sats(deal.offer.priceSat)]];
  if (deal.lock) rows.push(["Địa chỉ HTLC", deal.lock.address], ["Bạn refund được từ block", String(deal.lock.refundHeight)]);
  if (deal.payTxid) rows.push(["Giao dịch nạp", deal.payTxid]);
  review("lock-review", rows);
}
$("deals").addEventListener("change", () => show(deals.all().find((x) => x.offer.h === $("deals").value) ?? null));

// ---------- 1. Kiểm tra pi ----------
action("verify", "verify-status", async () => {
  const offer = readOffer(await pickedText("offer-file", "offer.json"));
  const wanted = $("trusted-d").value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(wanted)) throw new Error("Hãy nhập d cần đối chiếu");
  if (wanted !== offer.d) throw new Error("d không trùng với offer.json");
  const pi = await pickedFile("pi-file", "pi.bin");
  if (toHex(sha256(pi)) !== offer.piSha256) throw new Error("pi.bin không phải file đi kèm offer.json này");
  $("progress").value = 0;
  const ok = await prover("verify", [fromHex(offer.d), fromHex(offer.h), fromHex(offer.c), pi], (x) => {
    $("progress").value = x; status("verify-status", `Đang kiểm tra: ${Math.round(100 * x)}%`);
  });
  if (!ok) { show(null); throw new Error("pi SAI. Đừng trả tiền cho offer này."); }
  show(deals.all().find((x) => x.offer.h === offer.h) ?? deals.put({ offer }));
  status("verify-status", "pi ĐÚNG: k mở được c, và nội dung là ảnh có đúng d này.", "good");
});
action("show-offer-json", "verify-status", async () => {
  if (!$("offer-file").files[0]) throw new Error("Chưa chọn offer.json");
  showJsonText("offer.json", await $("offer-file").files[0].text());
});
$("offer-file").addEventListener("change", async () => {
  try {
    const offer = readOffer(await $("offer-file").files[0].text());
    $("offer-d").value = offer.d;
    $("trusted-d").value = offer.d;
  } catch { $("offer-d").value = ""; $("trusted-d").value = ""; }
});

// ---------- 2. Khóa tiền ----------
action("make-lock", "lock-status", async () => {
  const { network } = deal.offer, w = await wallet.get(network), blocks = Number($("refund-blocks").value);
  const min = NETWORKS[network].claimMargin + 4;
  if (!Number.isInteger(blocks) || blocks < min || blocks > 4320) throw new Error(`Hạn refund phải từ ${min} đến 4320 block`);
  const lock = makeLock(deal.offer, w.pubkey, (await chain(network).tip()) + blocks);
  show(deals.put({ ...deal, lock }));                  // lưu trước khi trả tiền: mất lock là mất đường refund
  downloadJson("lock.json", lock);
  $("lock-json-preview").textContent = JSON.stringify(lock, null, 2);
  setExplorer("buyer-htlc-link", deal.offer.network, "address", lock.address);
  status("lock-status", "Đã tạo HTLC và tải lock.json. Hãy giữ file này, gửi một bản cho người bán, rồi trả tiền.", "good");
});
action("save-lock", "lock-status", () => downloadJson("lock.json", deal.lock));

action("pay", "lock-status", async () => {
  const { offer, lock } = deal, net = chain(offer.network), w = await wallet.get(offer.network);
  const state = await net.htlcState(lock.address, offer.priceSat);
  if (state.fundings.length) { show(deals.put({ ...deal, payTxid: state.fundings[0].utxo.txid })); throw new Error("HTLC này đã được nạp tiền rồi"); }
  if (state.tip + NETWORKS[offer.network].claimMargin >= lock.refundHeight) throw new Error("Hạn refund quá gần, người bán sẽ không claim");
  status("lock-status", `Đang chờ bạn duyệt trong ${w.name}...`);
  const payTxid = await w.pay(lock.address, offer.priceSat, Number($("fee-rate").value));
  show(deals.put({ ...deal, payTxid }));
  status("lock-status", `Đã gửi tiền vào HTLC: ${payTxid}`, "good");
});

// ---------- 3. Đọc k và giải mã, hoặc refund ----------
let refund = null;
action("check", "result-status", async () => {
  const { offer, lock } = deal, net = chain(offer.network);
  $("refund").hidden = true;
  const state = await net.htlcState(lock.address, offer.priceSat), claimed = state.fundings.find((f) => f.spend && extractKey(f.spend.witness, offer.h));
  if (claimed) {
    const k = extractKey(claimed.spend.witness, offer.h), m = decrypt(k, fromHex(offer.c));
    if (!equal(hashFile(m), fromHex(offer.d))) throw new Error("Giải mã được nhưng Poseidon(m) khác d");
    deal.m = m;
    viewer.show(fromPbm(m));
    $("viewer").hidden = false;
    $("key-value").value = toHex(k);
    $("key-box").hidden = false;
    $("save-image").hidden = false;
    setExplorer("buyer-redeem-link", offer.network, "tx", claimed.spend.txid);
    return status("result-status", "");
  }
  const funding = state.fundings[0];
  if (!funding) return status("result-status", "Chưa thấy tiền trong HTLC.");
  if (funding.spend) return status("result-status", `Bạn đã refund: ${funding.spend.txid}`);
  if (state.tip < lock.refundHeight)
    return status("result-status", `Người bán chưa claim. Bạn refund được sau ${lock.refundHeight - state.tip} block nữa.`);
  const w = await wallet.get(offer.network);
  refund = { w, net, plan: planSpend({ kind: "refund", terms: termsOf(offer, lock), utxo: funding.utxo, destination: w.address, feeRate: Number($("fee-rate").value) }) };
  $("refund").hidden = false;
  status("result-status", `Đã đến hạn. Refund ${sats(refund.plan.received)} về ${w.address} (phí ${sats(refund.plan.fee)}).`, "warn");
});
action("refund", "result-status", async () => {
  const { w, net, plan } = refund;
  status("result-status", `Đang chờ bạn duyệt trong ${w.name}...`);
  const txid = await net.broadcast(finishSpend(plan, await w.sign(plan.psbt, plan.pubkey)));
  $("refund").hidden = true;
  status("result-status", `Đã gửi refund: ${txid}`, "good");
});
action("save-image", "result-status", () => download("anh.pbm", deal.m));
action("mine", "result-status", async () => { await chain("regtest").mine(Number($("mine-count").value)); status("result-status", "Đã đào block. Hãy kiểm tra lại."); });

show(null);
