// Phần dùng chung của hai trang.

import { NETWORKS } from "./core/htlc.js";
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

function enableReadonlyCopy() {
  document.querySelectorAll("input[readonly], textarea[readonly]").forEach((element) => {
    element.title = "Bấm để sao chép";
    element.style.cursor = "copy";
    element.addEventListener("click", async (event) => {
      event.preventDefault();
      element.focus();
      try {
        await copyText(element.value);
        element.classList.remove("copied");
        void element.offsetWidth;
        element.classList.add("copied");
        setTimeout(() => element.classList.remove("copied"), 500);
      } catch {}
    });
  });
}
enableReadonlyCopy();

/** Gắn việc cho nút: khóa nút khi đang chạy, hiện lỗi vào ô trạng thái. */
export function action(button, statusId, work) {
  $(button).addEventListener("click", async () => {
    $(button).disabled = true;
    try { await work(); }
    catch (e) { status(statusId, e?.message ?? String(e), "bad"); }
    finally { $(button).disabled = false; }
  });
}

export function download(name, data, type = "application/octet-stream") {
  const a = document.createElement("a"), url = URL.createObjectURL(new Blob([data], { type }));
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export const downloadJson = (name, x) => download(name, JSON.stringify(x, null, 2), "application/json");

export function showJson(title, value) {
  const dialog = $("json-dialog"), heading = $("json-title"), body = $("json-body");
  if (!dialog || !heading || !body) return;
  heading.textContent = title;
  body.value = JSON.stringify(value, null, 2);
  dialog.showModal();
}

export function showJsonText(title, text) {
  let value;
  try { value = JSON.parse(text); } catch { value = text; }
  showJson(title, value);
}

export function formatJsonText(text) {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

export function explorerUrl(net, kind, value) {
  if (net !== "testnet4" || !value) return null;
  const path = kind === "address" ? "address" : "tx";
  return `https://mempool.space/testnet4/${path}/${encodeURIComponent(value)}`;
}

export function setExplorer(id, net, kind, value) {
  const link = $(id), url = explorerUrl(net, kind, value);
  if (!link) return;
  if (url) { link.href = url; link.hidden = false; }
  else { link.removeAttribute("href"); link.hidden = true; }
}

export async function pickedFile(id, label) {
  const file = $(id).files[0];
  if (!file) throw new Error(`Chưa chọn ${label}`);
  return new Uint8Array(await file.arrayBuffer());
}
export const pickedText = async (id, label) => new TextDecoder().decode(await pickedFile(id, label));

/** Danh sách lưu trong localStorage, tra theo h. */
export function store(slot) {
  const all = () => JSON.parse(localStorage.getItem(slot)) ?? [];
  return {
    all,
    put(item) {
      localStorage.setItem(slot, JSON.stringify([item, ...all().filter((x) => x.offer.h !== item.offer.h)]));
      return item;
    },
  };
}

export function review(id, rows) {
  $(id).replaceChildren(...rows.flatMap(([name, value]) => {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = name; dd.textContent = value;
    return [dt, dd];
  }));
}

/** Khung xem ảnh 90x90 điểm: ảnh 88x88 nằm giữa, chừa viền 1 điểm mỗi bên. */
export class ImageViewer {
  static SIZE = 90;
  constructor(id) { this.canvas = $(id); this.canvas.width = this.canvas.height = ImageViewer.SIZE; this.show(null); }
  show(bitmap) {
    const S = ImageViewer.SIZE, ctx = this.canvas.getContext("2d"), pixels = ctx.createImageData(S, S);
    if (bitmap && (bitmap.width > S || bitmap.height > S)) throw new Error("Ảnh lớn hơn khung 90x90");
    const left = bitmap ? (S - bitmap.width) >> 1 : 0, top = bitmap ? (S - bitmap.height) >> 1 : 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const bx = x - left, by = y - top, inside = bitmap && bx >= 0 && by >= 0 && bx < bitmap.width && by < bitmap.height;
      const v = inside ? (bitmap.get(bx, by) ? 0 : 255) : 200;
      pixels.data.set([v, v, v, 255], 4 * (y * S + x));
    }
    ctx.putImageData(pixels, 0, 0);
  }
}


/** Chọn mạng + kết nối ví. */
export function walletBar(role) {
  const select = $("network");
  for (const [value, n] of Object.entries(NETWORKS)) select.add(new Option(n.label, value));
  select.value = localStorage.getItem("zkcp.network") in NETWORKS ? localStorage.getItem("zkcp.network") : "testnet4";
  let wallet = null;
  const reset = () => {
    wallet = null;
    $("wallet-address").value = "";
    localStorage.setItem("zkcp.network", select.value);
    document.body.dataset.network = select.value;
    status("wallet-status", "");
  };
  select.addEventListener("change", reset);
  reset();
  const get = async (net = select.value) => {
    if (net !== select.value) { select.value = net; reset(); }
    wallet ??= await connect(net, role);
    $("wallet-address").value = wallet.address;
    return wallet;
  };
  action("connect", "wallet-status", async () => { wallet = null; await get(); });
  window.unisat?.on?.("accountsChanged", () => { if (select.value !== "regtest") reset(); });
  return { get, get network() { return select.value; } };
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
