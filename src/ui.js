// Phần dùng chung của hai trang.

import { NETWORKS } from "./core/htlc.js";
import { STEPS } from "./core/progress.js";
import { clock, dateTime, number, startLanguages, t, tr } from "./i18n.js";
import { connect } from "./wallet.js";

startLanguages();

export const $ = (id) => document.getElementById(id);
export const short = (s) => (s.length > 24 ? `${s.slice(0, 12)}…${s.slice(-8)}` : s);
export const sats = (n) => `${number(n)} sat`;

/** Ghi chữ vào phần tử. `text` là hàm thì được gọi lại khi đổi ngôn ngữ, để câu đang hiện cũng đổi theo. */
const written = new Map();
export function say(id, text) { written.set(id, text); $(id).textContent = typeof text === "function" ? text() : text; }
window.addEventListener("lang", () => { for (const [id, text] of written) say(id, text); });
export function status(id, text, kind = "") { say(id, text); $(id).className = `status ${kind}`; }
export const failed = (id, e) => status(id, () => explain(e), "bad");

export async function copyText(value) {
  if (!value) throw new Error("Không có dữ liệu để sao chép");
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
    await navigator.clipboard.writeText(value);
  } catch {
    const input = document.createElement("textarea");
    input.value = value; input.style.position = "fixed"; input.style.left = "-9999px"; input.style.top = "0"; input.style.opacity = "0";
    document.body.append(input); input.select();
    if (!document.execCommand("copy")) throw new Error("Không thể sao chép vào clipboard");
    input.remove();
  }
}

// Bấm vào phần tử có data-copy="id" (nút, hoặc chính ô đó) thì chép nội dung của phần tử id, và báo kết quả trên nút
document.addEventListener("mousedown", (event) => { if (event.target.matches("input[data-copy]")) event.preventDefault(); });   // không bôi đen ô
document.addEventListener("click", async (event) => {
  const clicked = event.target.closest("[data-copy]");
  if (!clicked) return;
  if (clicked.matches("input")) clicked.blur();        // bấm vào nhãn của ô cũng làm ô được chọn
  const button = document.querySelector(`button[data-copy="${clicked.dataset.copy}"]`);
  const from = $(button.dataset.copy);
  button.label ??= [...button.childNodes];
  try { await copyText(from.dataset.value ?? from.value ?? from.textContent); button.textContent = t`Đã chép`; }
  catch { button.textContent = t`Không chép được`; }
  setTimeout(() => button.replaceChildren(...button.label), 1500);
});

// Nút chọn file tự làm (nút của trình duyệt hiện chữ theo ngôn ngữ máy): ghi tên file đã chọn ra bên cạnh
document.addEventListener("change", ({ target }) => {
  const name = target.type === "file" && document.querySelector(`.file-name[data-for="${target.id}"]`);
  if (name && target.files[0]) name.textContent = target.files[0].name;
});

let working = 0;
export const busy = () => working > 0;
function setBusy(change) {                             // không cho đổi giao dịch khi một việc đang chạy dở
  working += change;
  if ($("deals")) $("deals").disabled = busy();
  window.onbeforeunload = busy() ? (e) => e.preventDefault() : null;
}
// UniSat trả mã 4001 khi người dùng bấm Hủy hoặc đóng cửa sổ ký
const explain = (e) => (e?.code === 4001 ? t`Bạn đã hủy trong ví, chưa có gì thay đổi. Bấm lại khi sẵn sàng.` : tr(e?.message ?? String(e)));

/** Gắn việc cho nút: khóa nút khi đang chạy, hiện lỗi vào ô trạng thái. */
export function action(button, statusId, work) {
  $(button).addEventListener("click", async () => {
    $(button).disabled = true; setBusy(1);
    try { await work(); }
    catch (e) { failed(statusId, e); }
    finally { $(button).disabled = false; setBusy(-1); if (!busy()) window.dispatchEvent(new Event("idle")); }
  });
}

export function download(name, data, type = "application/octet-stream") {
  const a = document.createElement("a"), url = URL.createObjectURL(new Blob([data], { type }));
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export const downloadJson = (name, x) => download(name, JSON.stringify(x, null, 2), "application/json");

export function explorerUrl(net, kind, value) {
  return net === "testnet4" && value ? `https://mempool.space/testnet4/${kind}/${encodeURIComponent(value)}` : null;
}

export async function pickedFile(id, label) {
  const file = $(id).files[0];
  if (!file) throw new Error(`Chưa chọn ${label}`);
  return new Uint8Array(await file.arrayBuffer());
}
export const pickedText = async (id, label) => new TextDecoder().decode(await pickedFile(id, label));

/** Danh sách lưu trong localStorage, tra theo h. */
export function store(slot) {
  const raw = () => JSON.parse(localStorage.getItem(slot)) ?? [], save = (list) => localStorage.setItem(slot, JSON.stringify(list));
  const all = () => raw().filter((x) => Object.hasOwn(NETWORKS, x.offer.network));   // giao dịch của mạng khác: không hiện, nhưng cũng không xóa
  return {
    all,
    get: (h) => all().find((x) => x.offer.h === h) ?? null,
    put(item) { save([item, ...raw().filter((x) => x.offer.h !== item.offer.h)]); return item; },
    /** Chỉ sửa vài trường của bản mới nhất, để việc chạy nền không ghi đè lên thứ vừa lưu. */
    patch(h, changes) { save(raw().map((x) => (x.offer.h === h ? { ...x, ...changes } : x))); },
  };
}

/** Bảng tên - giá trị. Mỗi dòng là [tên, giá trị, link?]. */
export function review(id, rows) {
  $(id).replaceChildren(...rows.flatMap(([name, value, href]) => {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = name;
    if (href) { const a = document.createElement("a"); a.href = href; a.target = "_blank"; a.rel = "noopener"; a.textContent = value; dd.append(a); }
    else dd.textContent = value;
    return [dt, dd];
  }));
}

// Chờ xác nhận hay chờ người kia có thể mất hàng giờ: cho phép báo khi người dùng đang ở tab khác
const canNotify = () => "Notification" in window && window.isSecureContext;
$("notify")?.addEventListener("click", async () => { await Notification.requestPermission(); $("notify").hidden = true; });
let lastTurn = null;
function notify(p) {
  const waiting = !["me", "done", "stopped"].includes(p.turn), news = lastTurn !== null && lastTurn !== p.turn && !waiting;
  lastTurn = p.turn;
  $("notify").hidden = !(waiting && canNotify() && Notification.permission === "default");
  if (!news || !document.hidden || !canNotify() || Notification.permission !== "granted") return;
  try { const n = new Notification("ZKCP", { body: tr(p.text) }); n.onclick = () => { window.focus(); n.close(); }; } catch { /* trình duyệt trên Android không cho tạo kiểu này */ }
}
/** Gọi khi đổi sang giao dịch khác, để lần hiển thị đầu tiên không bị coi là tin mới. */
export const forgetTurn = () => { lastTurn = null; };
/** Sau khi một bước hoàn tất, màn hình đổi hẳn: đưa thanh tiến độ vào tầm mắt nếu nó đang khuất. */
export const revealProgress = () => $("progress-box").scrollIntoView({ block: "nearest" });

/** Thanh bốn bước và câu "đến lượt ai" ở đầu trang. */
export function showProgress(p) {
  const badge = tr({ me: "Đến lượt bạn", seller: "Đang chờ người bán", buyer: "Đang chờ người mua", chain: "Đang chờ mạng Bitcoin", done: "Đã xong", stopped: "Đã dừng" }[p.turn]), text = tr(p.text);
  const key = JSON.stringify([p.step, p.turn, badge, text]);
  if ($("now").dataset.key === key) return;            // không vẽ lại khi không đổi, để trình đọc màn hình khỏi đọc lặp
  $("now").dataset.key = key;
  notify(p);
  $("steps").replaceChildren(...STEPS.map((name, i) => {
    const li = document.createElement("li");
    li.textContent = tr(name);
    li.className = i + 1 < p.step ? "past" : i + 1 > p.step ? "" : p.turn === "stopped" ? "halted" : "current";
    if (i + 1 === p.step) li.setAttribute("aria-current", "step");
    return li;
  }));
  const b = document.createElement("strong");
  b.textContent = badge; b.className = `badge ${p.turn}`;
  $("now").replaceChildren(b, ` ${text}`);
  document.title = `${p.turn === "me" ? "● " : ""}${badge} · ZKCP`;
}

/** Danh sách giao dịch đã lưu trên máy này. */
export function showPicker(items, selected, fresh) {
  $("picker").hidden = !items.length;
  $("deals").replaceChildren(new Option(fresh, ""), ...items.map((x) => new Option([sats(x.offer.priceSat),
    x.at && dateTime(x.at), tr(x.label) ?? `h ${short(x.offer.h)}`]
    .filter(Boolean).join(" · "), x.offer.h)));
  $("deals").value = selected ?? "";
}

/** Chạy `work` đều đặn (thưa hơn khi ở tab khác), và ngay khi một việc vừa xong. work trả về false nếu không có gì để cập nhật. */
export function autoRefresh(work) {
  let running = false, last = 0;
  async function run() {
    if (running || busy()) return;
    running = true;
    try {
      const more = await work(), at = Date.now();
      say("updated", more === false ? "" : () => t`Tự cập nhật. Lần cuối: ${clock(at)}`);
    } catch (e) { say("updated", () => t`Chưa cập nhật được, sẽ tự thử lại (${tr(e?.message ?? String(e))})`); }
    finally { running = false; last = Date.now(); }
  }
  const every = () => (document.hidden ? 60_000 : 20_000);
  setInterval(() => { if (Date.now() - last > every()) run(); }, 500);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) run(); });
  window.addEventListener("idle", run);
  return run;
}

/** Khung xem ảnh 88x88 điểm, vừa khít ảnh. */
export class ImageViewer {
  static SIZE = 88;
  constructor(id) { this.canvas = $(id); this.canvas.width = this.canvas.height = ImageViewer.SIZE; this.show(null); }
  show(bitmap) {
    const S = ImageViewer.SIZE, ctx = this.canvas.getContext("2d"), pixels = ctx.createImageData(S, S);
    if (bitmap && (bitmap.width > S || bitmap.height > S)) throw new Error("Ảnh lớn hơn khung 88x88");
    const left = bitmap ? (S - bitmap.width) >> 1 : 0, top = bitmap ? (S - bitmap.height) >> 1 : 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const bx = x - left, by = y - top, inside = bitmap && bx >= 0 && by >= 0 && bx < bitmap.width && by < bitmap.height;
      const v = inside ? (bitmap.get(bx, by) ? 0 : 255) : 200;
      pixels.data.set([v, v, v, 255], 4 * (y * S + x));
    }
    ctx.putImageData(pixels, 0, 0);
  }
}


/** Kết nối ví. Không cần kết nối trước: việc nào cần ví sẽ tự kết nối. */
export function walletBar() {
  let wallet = null;
  const hint = () => { if (wallet) $("copy-address").title = t`${wallet.name}: ${wallet.address}\nBấm để chép địa chỉ`; };
  window.addEventListener("lang", hint);
  const reset = () => {
    wallet = null;
    $("copy-address").hidden = true; $("connect").hidden = false;
    status("wallet-status", "");
  };
  reset();
  const get = async () => {
    wallet ??= await connect();
    const { address } = wallet, button = $("copy-address");
    status("wallet-status", "");
    if (button.dataset.value !== address) { button.dataset.value = address; button.textContent = `${address.slice(0, 6)}…${address.slice(-4)}`; button.label = [...button.childNodes]; }
    hint();
    button.hidden = false; $("connect").hidden = true;
    return wallet;
  };
  action("connect", "wallet-status", async () => { wallet = null; await get(); });
  window.unisat?.on?.("accountsChanged", reset);
  return { get };
}

/** Chạy prove/verify trong Web Worker để trang không bị đứng. */
export function prover(op, args, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/dist/worker.js", { type: "module" });
    const end = (fn, x) => { worker.terminate(); fn(x); };
    worker.onmessage = ({ data }) => {
      if ("progress" in data) onProgress(data.progress);
      else if ("error" in data) end(reject, new Error(data.error));
      else end(resolve, data.result);
    };
    worker.onerror = (e) => end(reject, new Error(e.message || "Worker lỗi"));
    worker.postMessage({ op, args });
  });
}
