export const utf8 = (s) => new TextEncoder().encode(s);
export const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function fromHex(s, length) {
  if (typeof s !== "string" || !/^([0-9a-f]{2})*$/i.test(s)) throw new Error("Chuỗi hex không hợp lệ");
  if (length !== undefined && s.length !== 2 * length) throw new Error(`Cần đúng ${length} byte hex`);
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
}

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export function randomBytes(n) {
  const out = new Uint8Array(n);                       // getRandomValues is limited to 65536 bytes per call
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, i + 65536));
  return out;
}
