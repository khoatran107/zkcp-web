// Arithmetic mod P (BN254) and Poseidon.
import { randomBytes } from "./bytes.js";

export const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const mod = (x) => { const r = x % P; return r < 0n ? r + P : r; };

export function readInt(bytes, at = 0, length = 32) {
  let x = 0n, i = at;
  const end = at + length;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (; i + 8 <= end; i += 8) x = (x << 64n) | view.getBigUint64(i);
  for (; i < end; i++) x = (x << 8n) | BigInt(bytes[i]);
  return x;
}

export function writeInt(bytes, at, x) {               // 32 bytes, big-endian
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 24; i >= 0; i -= 8) { view.setBigUint64(at + i, BigInt.asUintN(64, x)); x >>= 64n; }
}

export function pack(numbers) {
  const out = new Uint8Array(32 * numbers.length);
  numbers.forEach((x, i) => writeInt(out, 32 * i, x));
  return out;
}

export function randomField() {
  for (;;) {
    const b = randomBytes(32);
    b[0] &= 0x3f;                                      // 254 bits, rejected if >= P to keep the distribution uniform
    const x = readInt(b);
    if (x < P) return x;
  }
}

function inverse(a) {
  let result = 1n, e = P - 2n;
  for (a = mod(a); e; e >>= 1n) { if (e & 1n) result = (result * a) % P; a = (a * a) % P; }
  return result;
}

export const T = 3, FULL = 8, PARTIAL = 57;
export const MULS_PER_PERM = 3 * (T * FULL + PARTIAL);

function poseidonConstants() {
  const bin = (n, w) => n.toString(2).padStart(w, "0");
  const state = [..."010000" + bin(254, 12) + bin(T, 12) + bin(FULL, 10) + bin(PARTIAL, 10) + "1".repeat(30)].map(Number);
  const step = () => {
    const bit = state[62] ^ state[51] ^ state[38] ^ state[23] ^ state[13] ^ state[0];
    state.push(bit); state.shift();
    return bit;
  };
  const number = () => {
    let n = 0n;
    for (let count = 0; count < 254;) {
      const keep = step(), bit = step();
      if (keep) { n = (n << 1n) | BigInt(bit); count++; }
    }
    return n;
  };
  for (let i = 0; i < 160; i++) step();
  const rc = [];
  while (rc.length < T * (FULL + PARTIAL)) { const n = number(); if (n < P) rc.push(n); }
  const xs = [0, 0, 0].map(() => number() % P), ys = [0, 0, 0].map(() => number() % P);
  return [rc, xs.map((x) => ys.map((y) => inverse(x + y)))];
}
export const [RC, MDS] = poseidonConstants();

// F is "how to compute": Field computes in the clear; ProverField and VerifierField compute on shares.
// Each value is an array, and each element is one party's share.
export function permute(F, state) {
  const zero = F.parties.indexOf(0), n = F.parties.length;
  const pow5 = (x) => { const x2 = F.mul(x, x); return F.mul(F.mul(x2, x2), x); };
  for (let r = 0; r < FULL + PARTIAL; r++) {
    const full = r < FULL / 2 || r >= FULL / 2 + PARTIAL;
    const s = state.map((x, i) => {
      if (zero >= 0) { x = x.slice(); x[zero] = (x[zero] + RC[r * T + i]) % P; }
      return full || i === 0 ? pow5(x) : x;
    });
    state = MDS.map((row) => {
      const out = new Array(n);
      for (let p = 0; p < n; p++) out[p] = (s[0][p] * row[0] + s[1][p] * row[1] + s[2][p] * row[2]) % P;
      return out;
    });
  }
  return state;
}

export class Field {
  parties = [0];
  add(x, y) { return x.map((a, i) => (a + y[i]) % P); }
  const(n) { return this.parties.map((p) => (p === 0 ? n : 0n)); }
  mul(x, y) { return [(x[0] * y[0]) % P]; }
}

const HASH_TAG = 1n << 64n, ENC_TAG = 2n << 64n;

export function poseidonHash(F, chunks, nBytes) {
  let state = [F.const(HASH_TAG + BigInt(nBytes)), F.const(0n), F.const(0n)];
  for (let i = 0; i < Math.max(chunks.length, 1); i += 2) {
    chunks.slice(i, i + 2).forEach((chunk, j) => { state[1 + j] = F.add(state[1 + j], chunk); });
    state = permute(F, state);
  }
  return state[1];
}

export function keystream(F, key, count) {
  const out = [];
  for (let i = 0; i < count; i += 2) out.push(...permute(F, [F.const(ENC_TAG), key, F.const(BigInt(i / 2))]).slice(1));
  return out.slice(0, count);
}
