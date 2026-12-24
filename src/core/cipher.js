// Mã hóa, giải mã và hash file. Bản JS của phần 3 trong zkcp_poseidon_demo.py.
import { sha256 } from "@noble/hashes/sha2.js";
import { concat, randomBytes } from "./bytes.js";
import { Field, P, keystream, pack, poseidonHash, readInt } from "./field.js";

const PLAIN = new Field();
export const CHUNK = 31;
export const nChunks = (nBytes) => Math.ceil(nBytes / CHUNK);
export const keygen = () => randomBytes(32);           // khóa mới cho mỗi lần bán
export const hashKey = (k) => sha256(k);               // h = SHA256(k), khớp với OP_SHA256

export function toChunks(data) {
  const out = [];
  for (let i = 0; i < data.length; i += CHUNK) out.push(readInt(data, i, Math.min(CHUNK, data.length - i)));
  return out;
}

export const hashFile = (data) => pack(poseidonHash(PLAIN, toChunks(data).map((x) => [x]), data.length));

const stream = (k, count) => keystream(PLAIN, [readInt(k) % P], count).map(([x]) => x);

export function encrypt(k, data) {
  const chunks = toChunks(data), s = stream(k, chunks.length), head = new Uint8Array(4);
  new DataView(head.buffer).setUint32(0, data.length);
  return concat(head, pack(chunks.map((m, i) => (m + s[i]) % P)));
}

export function parseCiphertext(c) {
  if (c.length < 4) throw new Error("c quá ngắn");
  const nBytes = new DataView(c.buffer, c.byteOffset).getUint32(0), n = nChunks(nBytes);
  if (c.length !== 4 + 32 * n) throw new Error("Độ dài của c không khớp");
  const numbers = Array.from({ length: n }, (_, i) => readInt(c, 4 + 32 * i));
  if (numbers.some((x) => x >= P)) throw new Error("c chứa số không thuộc trường P");
  return { nBytes, numbers };
}

export function decrypt(k, c) {
  const { nBytes, numbers } = parseCiphertext(c), s = stream(k, numbers.length);
  return concat(...numbers.map((x, i) => pack([(x - s[i] + P) % P]).slice(-Math.min(CHUNK, nBytes - CHUNK * i))));
}
