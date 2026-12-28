// Exchanges files through the server's temporary storage. The server is not trusted: id is the SHA256 of the offer, and pi is compared with piSha256 during verification.
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes, toHex, utf8 } from "./core/bytes.js";
import { readOffer } from "./core/deal.js";

export const newToken = () => toHex(randomBytes(32));
export const dealIdOf = (offer) => toHex(sha256(utf8(JSON.stringify(offer))));
export const linkOf = (id) => `${location.origin}/buyer.html#${id}`;
export const idFromHash = () => /^#([0-9a-f]{64})$/.exec(location.hash)?.[1] ?? null;

const auth = (token) => ({ Authorization: `Bearer ${token}` });
async function call(path, options) {
  let res;
  try { res = await fetch(`/api/deals${path}`, options); } catch { throw new Error("Không kết nối được tới server"); }
  if (!res.ok) throw Object.assign(new Error(await res.text() || `Server báo lỗi ${res.status}`), { status: res.status });
  return res;
}

export async function uploadDeal(offer, pi, token, onProgress) {
  const id = dealIdOf(offer);
  await call("", { method: "POST", headers: auth(token), body: JSON.stringify(offer) });
  const { expiresAt } = await new Promise((resolve, reject) => {             // fetch cannot report upload progress
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/deals/${id}/pi`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status < 300 ? resolve(JSON.parse(xhr.responseText)) : reject(new Error(xhr.responseText || `Server báo lỗi ${xhr.status}`)));
    xhr.onerror = xhr.onabort = () => reject(new Error("Mất kết nối khi đang tải pi lên. Hãy thử lại."));
    xhr.send(new Blob([pi]));
  });
  return { id, expiresAt };
}

/** The buyer pastes a link: returns the id, or says clearly why the link cannot be used. */
export function idFromLink(text) {
  const link = text.trim();
  if (!link) throw new Error("Hãy dán link người bán gửi cho bạn");
  if (/^[0-9a-f]{64}$/i.test(link)) throw new Error("Đây là mã ảnh, không phải link. Link có dạng .../buyer.html#...");
  const id = /\/buyer\.html#([0-9a-f]{64})$/.exec(link)?.[1];
  if (!id) throw new Error("Link chưa đúng hoặc bị cắt mất một phần. Hãy chép lại cả link.");
  if (/^https?:/.test(link) && new URL(link).origin !== location.origin) throw new Error("Link này thuộc một trang web khác. Hãy mở thẳng link trong trình duyệt.");
  return id;
}

export async function fetchOffer(id) {
  const offer = readOffer(await (await call(`/${id}/offer`)).text());
  if (dealIdOf(offer) !== id) throw new Error("Offer trên server không khớp với link. Đừng tiếp tục giao dịch này.");
  return offer;
}

export async function fetchPi(id, onProgress) {
  const res = await call(`/${id}/pi`), total = Number(res.headers.get("Content-Length")), out = new Uint8Array(total), reader = res.body.getReader();
  let at = 0;
  for (;;) {
    let part;
    try { part = await reader.read(); } catch { throw new Error("Mất kết nối khi đang tải pi. Hãy thử lại."); }
    if (part.done) break;
    if (at + part.value.length > total) throw new Error("pi dài hơn server đã báo");
    out.set(part.value, at); at += part.value.length;
    onProgress(at / total);
  }
  if (at !== total) throw new Error("pi chưa tải về đủ. Hãy thử lại.");
  return out;
}

export const sendLock = (id, lock) => call(`/${id}/locks`, { method: "POST", body: JSON.stringify(lock) });
export const fetchLocks = async (id, token) => (await call(`/${id}/locks`, { headers: auth(token) })).json();
export const removeDeal = (id, token) => call(`/${id}`, { method: "DELETE", headers: auth(token) });
