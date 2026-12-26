// Phần dùng chung của hai trang.

import { NETWORKS } from "./core/htlc.js";
import { STEPS } from "./core/progress.js";
import { connect } from "./wallet.js";

export const $ = (id) => document.getElementById(id);
export const short = (s) => (s.length > 24 ? `${s.slice(0, 12)}…${s.slice(-8)}` : s);
export const sats = (n) => `${n.toLocaleString("vi-VN")} sat`;

export function status(id, text, kind = "") { const el = $(id); el.textContent = text; el.className = `status ${kind}`; }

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

// Nút <button data-copy="id"> chép nội dung của phần tử id
document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-copy]");
  if (!button) return;
  const from = $(button.dataset.copy), label = (button.dataset.label ??= button.textContent);
  try { await copyText(from.dataset.value ?? from.value ?? from.textContent); button.textContent = "Đã chép"; }
  catch { button.textContent = "Không chép được"; }
  setTimeout(() => { button.textContent = label; }, 1500);
});

// Nút chọn file tự làm (nút của trình duyệt hiện chữ theo ngôn ngữ máy): ghi tên file đã chọn ra bên cạnh
document.addEventListener("change", ({ target }) => {
  const name = target.type === "file" && document.querySelector(`.file-name[data-for="${target.id}"]`);
  if (name && target.files[0]) name.textContent = target.files[0].name;
});

let working = 0;
export const busy = () => working > 0;
function setBusy(change) {                             // không cho đổi giao dịch hay mạng khi một việc đang chạy dở
  working += change;
  if ($("deals")) $("deals").disabled = busy();
  if ($("network")) $("network").disabled = busy() || $("network").dataset.fixed === "yes";
  window.onbeforeunload = busy() ? (e) => e.preventDefault() : null;
}
// UniSat trả mã 4001 khi người dùng bấm Hủy hoặc đóng cửa sổ ký
const explain = (e) => (e?.code === 4001 ? "Bạn đã hủy trong ví, chưa có gì thay đổi. Bấm lại khi sẵn sàng." : e?.message ?? String(e));

/** Gắn việc cho nút: khóa nút khi đang chạy, hiện lỗi vào ô trạng thái. */
export function action(button, statusId, work) {
  $(button).addEventListener("click", async () => {
    $(button).disabled = true; setBusy(1);
    try { await work(); }
    catch (e) { status(statusId, explain(e), "bad"); }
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
  const all = () => JSON.parse(localStorage.getItem(slot)) ?? [], save = (list) => localStorage.setItem(slot, JSON.stringify(list));
  return {
    all,
    get: (h) => all().find((x) => x.offer.h === h) ?? null,
    put(item) { save([item, ...all().filter((x) => x.offer.h !== item.offer.h)]); return item; },
    /** Chỉ sửa vài trường của bản mới nhất, để việc chạy nền không ghi đè lên thứ vừa lưu. */
    patch(h, changes) { save(all().map((x) => (x.offer.h === h ? { ...x, ...changes } : x))); },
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
  try { const n = new Notification("ZKCP", { body: p.text }); n.onclick = () => { window.focus(); n.close(); }; } catch { /* trình duyệt trên Android không cho tạo kiểu này */ }
}
/** Gọi khi đổi sang giao dịch khác, để lần hiển thị đầu tiên không bị coi là tin mới. */
export const forgetTurn = () => { lastTurn = null; };
/** Sau khi một bước hoàn tất, màn hình đổi hẳn: đưa thanh tiến độ vào tầm mắt nếu nó đang khuất. */
export const revealProgress = () => $("progress-box").scrollIntoView({ block: "nearest" });

/** Thanh bốn bước và câu "đến lượt ai" ở đầu trang. */
export function showProgress(p) {
  const badge = { me: "Đến lượt bạn", seller: "Đang chờ người bán", buyer: "Đang chờ người mua", chain: "Đang chờ mạng Bitcoin", done: "Đã xong", stopped: "Đã dừng" }[p.turn];
  const key = JSON.stringify([p.step, p.turn, p.text]);
  if ($("now").dataset.key === key) return;            // không vẽ lại khi không đổi, để trình đọc màn hình khỏi đọc lặp
  $("now").dataset.key = key;
  notify(p);
  $("steps").replaceChildren(...STEPS.map((text, i) => {
    const li = document.createElement("li");
    li.textContent = text;
    li.className = i + 1 < p.step ? "past" : i + 1 > p.step ? "" : p.turn === "stopped" ? "halted" : "current";
    if (i + 1 === p.step) li.setAttribute("aria-current", "step");
    return li;
  }));
  const b = document.createElement("strong");
  b.textContent = badge; b.className = `badge ${p.turn}`;
  $("now").replaceChildren(b, ` ${p.text}`);
  document.title = `${p.turn === "me" ? "● " : ""}${badge} · ZKCP`;
}

/** Danh sách giao dịch đã lưu trên máy này. */
export function showPicker(items, selected, fresh) {
  $("picker").hidden = !items.length;
  $("deals").replaceChildren(new Option(fresh, ""), ...items.map((x) => new Option([sats(x.offer.priceSat),
    x.at && new Date(x.at).toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }), x.label ?? `h ${short(x.offer.h)}`]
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
      if (await work() === false) $("updated").textContent = "";
      else $("updated").textContent = `Tự cập nhật. Lần cuối: ${new Date().toLocaleTimeString("vi-VN")}`;
    } catch (e) { $("updated").textContent = `Chưa cập nhật được, sẽ tự thử lại (${e?.message ?? e})`; }
    finally { running = false; last = Date.now(); }
  }
  const every = () => (document.body.dataset.network === "regtest" ? 2500 : document.hidden ? 60_000 : 20_000);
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


/** Chọn mạng + kết nối ví. Không cần kết nối trước: việc nào cần ví sẽ tự kết nối. */
export function walletBar(role) {
  const select = $("network");
  for (const [value, n] of Object.entries(NETWORKS)) select.add(new Option(n.label, value));
  select.value = localStorage.getItem("zkcp.network") in NETWORKS ? localStorage.getItem("zkcp.network") : "testnet4";
  let wallet = null;
  const reset = () => {
    wallet = null;
    localStorage.setItem("zkcp.network", select.value);
    document.body.dataset.network = select.value;
    $("copy-address").hidden = true; $("connect").hidden = false;
    status("wallet-status", "");
  };
  select.addEventListener("change", reset);
  reset();
  /** Mạng do giao dịch quyết định thì người dùng không cần (và không được) chọn nữa. */
  const use = (net) => {
    select.dataset.fixed = net ? "yes" : "no";
    select.disabled = !!net || busy();
    if (net && net !== select.value) { select.value = net; reset(); }
  };
  const get = async (net = select.value) => {
    if (net !== select.value) { select.value = net; reset(); }
    wallet ??= await connect(net, role);
    status("wallet-status", `${wallet.name}: ${wallet.address}`, "good");
    $("wallet-status").dataset.value = wallet.address;
    $("copy-address").hidden = false; $("connect").hidden = true;
    return wallet;
  };
  action("connect", "wallet-status", async () => { wallet = null; await get(); });
  window.unisat?.on?.("accountsChanged", () => { if (select.value !== "regtest") reset(); });
  return { get, use, get network() { return select.value; } };
}

/** Công cụ chỉ có trên regtest: không ai đào block ở đó nên phải tự bấm. */
export function mineTool(chain) {
  action("mine", "mine-status", async () => {
    const n = Number($("mine-count").value);
    await chain("regtest").mine(n);
    status("mine-status", `Đã đào ${n} block.`, "good");
  });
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
