// The ZKBoo proof system with Fiat-Shamir.
// Alice proves that c = Enc_k(m), SHA256(k) = h and Poseidon(m) = d without revealing m or k.
// For learning only, not for production use.
import { sha256 } from "@noble/hashes/sha2.js";
import { shake256 } from "@noble/hashes/sha3.js";
import { concat, equal, randomBytes, utf8 } from "./bytes.js";
import { nChunks, parseCiphertext, toChunks } from "./cipher.js";
import { Field, MULS_PER_PERM, P, keystream, pack, poseidonHash, randomField, readInt, writeInt } from "./field.js";

export const ROUNDS = 137;                             // (2/3)^137 ~ 2^-80
const ALL = (1n << BigInt(ROUNDS)) - 1n;               // each wire holds ROUNDS bits: all rounds run in parallel
const KEY_BITS = 256;
const MAGIC = utf8("ZKCPPI01");

// ---------- SHA256 circuit: only XOR and AND ----------
function root(n, e) {
  let lo = 0n, hi = 1n << BigInt(Math.floor(n.toString(2).length / e) + 1);
  while (lo < hi) { const mid = (lo + hi + 1n) / 2n; if (mid ** BigInt(e) <= n) lo = mid; else hi = mid - 1n; }
  return lo;
}
const PRIMES = [];
for (let n = 2; PRIMES.length < 64; n++) if (PRIMES.every((p) => n % p)) PRIMES.push(n);
const K = PRIMES.map((n) => Number(root(BigInt(n) << 96n, 3) & 0xffffffffn));
const IV = PRIMES.slice(0, 8).map((n) => Number(root(BigInt(n) << 64n, 2) & 0xffffffffn));

function sha256Circuit(G, bits) {
  const word = (n) => Array.from({ length: 32 }, (_, i) => ((n >>> (31 - i)) & 1 ? G.one : G.zero));
  const xor = (...ws) => ws.reduce((x, y) => x.map((a, i) => G.xor(a, y[i])));
  const land = (x, y) => x.map((a, i) => G.land(a, y[i]));
  const rotr = (w, n) => [...w.slice(-n), ...w.slice(0, -n)];
  const shr = (w, n) => [...Array(n).fill(G.zero), ...w.slice(0, -n)];
  const add = (...ws) => ws.reduce((x, y) => {
    const out = new Array(32);
    let carry = G.zero;
    for (let i = 31; i >= 0; i--) {
      const ac = G.xor(x[i], carry), bc = G.xor(y[i], carry);
      out[i] = G.xor(ac, y[i]);
      if (i) carry = G.xor(G.land(ac, bc), carry);
    }
    return out;
  });
  const n = bits.length;
  const pad = "1" + "0".repeat((((447 - n) % 512) + 512) % 512) + n.toString(2).padStart(64, "0");
  bits = [...bits, ...[...pad].map((b) => (b === "1" ? G.one : G.zero))];
  let H = IV.map(word);
  for (let start = 0; start < bits.length; start += 512) {
    const w = Array.from({ length: 16 }, (_, i) => bits.slice(start + 32 * i, start + 32 * i + 32));
    for (let i = 16; i < 64; i++) {
      const s0 = xor(rotr(w[i - 15], 7), rotr(w[i - 15], 18), shr(w[i - 15], 3));
      const s1 = xor(rotr(w[i - 2], 17), rotr(w[i - 2], 19), shr(w[i - 2], 10));
      w.push(add(w[i - 16], s0, w[i - 7], s1));
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = xor(rotr(e, 6), rotr(e, 11), rotr(e, 25));
      const ch = xor(g, land(e, xor(f, g)));
      const t1 = add(h, S1, ch, word(K[i]), w[i]);
      const S0 = xor(rotr(a, 2), rotr(a, 13), rotr(a, 22));
      const maj = xor(a, land(xor(a, b), xor(a, c)));
      [a, b, c, d, e, f, g, h] = [add(t1, S0, maj), a, b, c, add(d, t1), e, f, g];
    }
    H = [a, b, c, d, e, f, g, h].map((x, i) => add(H[i], x));
  }
  return H.flat();
}

class CountGates {
  zero = 0; one = 0; ands = 0;
  xor() { return 0; }
  land() { this.ands++; return 0; }
}
const counter = new CountGates();
sha256Circuit(counter, Array(KEY_BITS).fill(0));
export const N_AND = counter.ands;
const BIT_BYTES = Math.ceil(N_AND / 8), BIT_PAD = 8 * BIT_BYTES - N_AND;

class ProverGates {
  zero = [0n, 0n, 0n]; one = [ALL, 0n, 0n]; at = 0; views = [[], [], []];
  constructor(tapes) { this.tapes = tapes; }
  xor(x, y) { return [x[0] ^ y[0], x[1] ^ y[1], x[2] ^ y[2]]; }
  land(x, y) {
    const g = this.at++, z = [0n, 0n, 0n];
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      z[i] = (x[i] & y[i]) ^ (x[j] & y[i]) ^ (x[i] & y[j]) ^ this.tapes[i][g] ^ this.tapes[j][g];
      this.views[i].push(z[i]);
    }
    return z;
  }
}

class VerifierGates {
  zero = [0n, 0n]; at = 0; viewA = [];
  constructor(tapeA, tapeB, viewB, one) { Object.assign(this, { tapeA, tapeB, viewB, one }); }
  xor(x, y) { return [x[0] ^ y[0], x[1] ^ y[1]]; }
  land(x, y) {
    const g = this.at++;
    const za = (x[0] & y[0]) ^ (x[1] & y[0]) ^ (x[0] & y[1]) ^ this.tapeA[g] ^ this.tapeB[g];
    this.viewA.push(za);
    return [za, this.viewB[g]];
  }
}

// rows[j] is the bit string of round j. Returns each column as a ROUNDS-bit number (round 0 in the highest bit).
function columns(rows, nBits, pad = 0) {
  const out = new Array(nBits), limbs = new Uint32Array(Math.ceil(ROUNDS / 32));
  for (let b = 0; b < nBits; b++) {
    limbs.fill(0);
    const byte = (b + pad) >> 3, shift = 7 - ((b + pad) & 7);
    for (let j = 0; j < ROUNDS; j++) if ((rows[j][byte] >> shift) & 1) { const s = ROUNDS - 1 - j; limbs[s >> 5] |= 1 << (s & 31); }
    let x = 0n;
    for (let i = limbs.length - 1; i >= 0; i--) x = (x << 32n) | BigInt(limbs[i]);
    out[b] = x;
  }
  return out;
}

function rows(cols, pad = 0) {                         // the inverse of columns()
  const out = Array.from({ length: ROUNDS }, () => new Uint8Array(Math.ceil((cols.length + pad) / 8)));
  cols.forEach((x, b) => {
    const byte = (b + pad) >> 3, bit = 0x80 >> ((b + pad) & 7);
    for (let s = 0; s < ROUNDS; s += 32) {
      const limb = Number((x >> BigInt(s)) & 0xffffffffn);
      for (let t = 0; t < 32 && s + t < ROUNDS; t++) if ((limb >>> t) & 1) out[ROUNDS - 1 - s - t][byte] |= bit;
    }
  });
  return out;
}

// ---------- Poseidon part: additive shares mod P ----------
class ProverField extends Field {
  parties = [0, 1, 2]; at = 0;
  constructor(tapes, views) { super(); this.tapes = tapes; this.views = views; }
  mul([x0, x1, x2], [y0, y1, y2]) {
    const [t0, t1, t2] = this.tapes, i = this.at++;
    const r0 = t0(i), r1 = t1(i), r2 = t2(i);
    const z = [(x0 * y0 + x1 * y0 + x0 * y1 + r0 - r1 + P) % P,
               (x1 * y1 + x2 * y1 + x1 * y2 + r1 - r2 + P) % P,
               (x2 * y2 + x0 * y2 + x2 * y0 + r2 - r0 + P) % P];
    for (let p = 0; p < 3; p++) writeInt(this.views[p], 32 * i, z[p]);
    return z;
  }
}

class VerifierField extends Field {
  at = 0;
  constructor(e, tapeA, tapeB, viewB, nMul) {
    super();
    Object.assign(this, { parties: [e, (e + 1) % 3], tapeA, tapeB, viewB, viewA: new Uint8Array(32 * nMul) });
  }
  mul([xa, xb], [ya, yb]) {
    const i = this.at++;
    const za = (xa * ya + xb * ya + xa * yb + this.tapeA(i) - this.tapeB(i) + P) % P;
    writeInt(this.viewA, 32 * i, za);
    return [za, readInt(this.viewB, 32 * i)];
  }
}

function fieldStatement(F, chunks, keyShares, nBytes) {
  // Combines the bits of k (b = b0 ^ b1 ^ b2) into one number mod P. For a share the verifier does not know, keyShares[q] is all zeros and is never used.
  const sums = F.parties.map(() => 0n);
  for (let b = 0; b < KEY_BITS; b++) {
    const wire = (q) => F.parties.map((p) => (p === q ? BigInt((keyShares[q][b >> 3] >> (7 - (b & 7))) & 1) : 0n));
    let x = wire(0);
    for (const q of [1, 2]) {                          // a xor b = a + b - 2ab
      const y = wire(q), xy = F.mul(x, y);
      x = x.map((a, i) => (a + y[i] + (P - 2n) * xy[i]) % P);
    }
    x.forEach((a, i) => { sums[i] += a << BigInt(KEY_BITS - 1 - b); });
  }
  const key = sums.map((a) => a % P);
  const d = poseidonHash(F, chunks, nBytes), s = keystream(F, key, chunks.length);
  return [d, ...chunks.map((m, i) => F.add(m, s[i]))];
}

function countMuls(nBytes) {
  const half = Math.ceil(nChunks(nBytes) / 2);
  return 2 * KEY_BITS + MULS_PER_PERM * (Math.max(half, 1) + half);
}

const bitTape = (seed) => shake256(concat(utf8("bit"), seed), { dkLen: BIT_BYTES });
function fieldTape(seed, n) {
  const data = shake256(concat(utf8("field"), seed), { dkLen: 48 * n });
  return (i) => readInt(data, 48 * i, 48) % P;
}
const commit = (...parts) => parts.reduce((h, p) => h.update(p), sha256.create()).digest();

function challenges(d, h, c, publicParts) {            // Fiat-Shamir
  const x = shake256.create({ dkLen: ROUNDS * 4 }).update(utf8("zkcp-poseidon")).update(d).update(h).update(c);
  for (const part of publicParts) x.update(part);
  return Array.from(x.digest()).filter((b) => b < 252).slice(0, ROUNDS).map((b) => b % 3);
}

// ---------- pi as a binary file ----------
// MAGIC || for each round: [3 commitments | 3 shares of h | 3 shares of (d, c)] [2 seeds | 2 shares of k | 2 shares of m | bit view | mod P view]
function layout(nBytes) {
  const n = nChunks(nBytes), nMul = countMuls(nBytes);
  const open = 192 + 96 * (n + 1), size = open + 32 + 64 + 64 * n + BIT_BYTES + 32 * nMul;
  return { n, nMul, open, size };
}
export const proofSize = (nBytes) => MAGIC.length + ROUNDS * layout(nBytes).size;

const tick = () => new Promise((r) => setTimeout(r));

export async function prove(m, k, d, h, c, onProgress = () => {}) {
  const chunks = toChunks(m), { n, nMul, size } = layout(m.length);
  const seeds = [], kShares = [], mShares = [];
  for (let j = 0; j < ROUNDS; j++) {
    seeds.push([0, 1, 2].map(() => randomBytes(16)));
    const a = randomBytes(32), b = randomBytes(32);
    kShares.push([a, b, k.map((x, i) => x ^ a[i] ^ b[i])]);
    const s0 = chunks.map(randomField), s1 = chunks.map(randomField);
    mShares.push([s0, s1, chunks.map((x, i) => (x - s0[i] - s1[i] + 2n * P) % P)]);
  }

  // Part 1: SHA256(k), all rounds in parallel
  const G = new ProverGates([0, 1, 2].map((p) => columns(seeds.map((s) => bitTape(s[p])), N_AND)));
  const kCols = [0, 1, 2].map((p) => columns(kShares.map((s) => s[p]), KEY_BITS));
  const out = sha256Circuit(G, kCols[0].map((x, b) => [x, kCols[1][b], kCols[2][b]]));
  const hRows = [0, 1, 2].map((p) => rows(out.map((w) => w[p])));
  const bitViews = G.views.map((v) => rows(v, BIT_PAD));

  // Part 2: Poseidon, one round at a time
  const publicParts = [], fieldViews = [];
  for (let j = 0; j < ROUNDS; j++) {
    const views = [0, 1, 2].map(() => new Uint8Array(32 * nMul));
    const F = new ProverField(seeds[j].map((s) => fieldTape(s, nMul)), views);
    const f = fieldStatement(F, chunks.map((_, i) => mShares[j].map((s) => s[i])), kShares[j], m.length);
    const commits = [0, 1, 2].map((p) => commit(seeds[j][p], kShares[j][p], pack(mShares[j][p]), bitViews[p][j], views[p]));
    publicParts.push(concat(...commits, ...hRows.map((r) => r[j]), ...[0, 1, 2].map((p) => pack(f.map((w) => w[p])))));
    fieldViews.push(views);
    onProgress((j + 1) / ROUNDS);
    await tick();
  }

  const pi = new Uint8Array(MAGIC.length + ROUNDS * size);
  pi.set(MAGIC);
  challenges(d, h, c, publicParts).forEach((e, j) => {
    const f = (e + 1) % 3;
    pi.set(concat(publicParts[j], seeds[j][e], seeds[j][f], kShares[j][e], kShares[j][f],
      pack(mShares[j][e]), pack(mShares[j][f]), bitViews[f][j], fieldViews[j][f]), MAGIC.length + j * size);
  });
  return pi;
}

export async function verify(d, h, c, pi, onProgress = () => {}) {
  let nBytes, numbers;
  try { ({ nBytes, numbers } = parseCiphertext(c)); } catch { return false; }
  if (d.length !== 32 || h.length !== 32 || readInt(d) >= P) return false;
  const { n, nMul, open, size } = layout(nBytes);
  if (pi.length !== MAGIC.length + ROUNDS * size || !equal(pi.subarray(0, MAGIC.length), MAGIC)) return false;
  const expected = [readInt(d), ...numbers];
  const ints = (b) => Array.from({ length: b.length / 32 }, (_, i) => readInt(b, 32 * i));
  const inField = (xs) => xs.every((x) => x < P);

  const proof = [];
  for (let j = 0; j < ROUNDS; j++) {
    const bytes = pi.subarray(MAGIC.length + j * size, MAGIC.length + (j + 1) * size);
    let at = 0;
    const take = (len) => bytes.subarray(at, at += len);
    const r = { commits: [take(32), take(32), take(32)], hs: [take(32), take(32), take(32)] };
    r.fs = [0, 1, 2].map(() => ints(take(32 * (n + 1))));
    r.public = bytes.subarray(0, open);
    [r.sa, r.sb, r.ka, r.kb] = [take(16), take(16), take(32), take(32)];
    r.mBytes = [take(32 * n), take(32 * n)];
    [r.ma, r.mb] = r.mBytes.map(ints);
    r.bitView = take(BIT_BYTES);
    r.fieldView = take(32 * nMul);
    if (BIT_PAD && r.bitView[0] >> (8 - BIT_PAD)) return false;
    if (![...r.fs, r.ma, r.mb, ints(r.fieldView)].every(inField)) return false;
    // The 3 output shares must combine to exactly h, d and c
    if (h.some((x, i) => x !== (r.hs[0][i] ^ r.hs[1][i] ^ r.hs[2][i]))) return false;
    if (expected.some((x, i) => x !== (r.fs[0][i] + r.fs[1][i] + r.fs[2][i]) % P)) return false;
    proof.push(r);
  }
  const es = challenges(d, h, c, proof.map((r) => r.public));

  // Part 1: recompute SHA256(k)
  const one = [0, 2].map((x) => es.reduce((acc, e) => (acc << 1n) | (e === x ? 1n : 0n), 0n));
  const G = new VerifierGates(columns(proof.map((r) => bitTape(r.sa)), N_AND), columns(proof.map((r) => bitTape(r.sb)), N_AND),
    columns(proof.map((r) => r.bitView), N_AND, BIT_PAD), one);
  const ka = columns(proof.map((r) => r.ka), KEY_BITS), kb = columns(proof.map((r) => r.kb), KEY_BITS);
  const out = sha256Circuit(G, ka.map((x, i) => [x, kb[i]]));
  const [hA, hB] = [0, 1].map((p) => rows(out.map((w) => w[p])));
  const bitViewA = rows(G.viewA, BIT_PAD);

  // Part 2: recompute Poseidon, then check the commitments
  for (let j = 0; j < ROUNDS; j++) {
    const r = proof[j], e = es[j], f = (e + 1) % 3;
    if (!equal(hA[j], r.hs[e]) || !equal(hB[j], r.hs[f])) return false;
    const F = new VerifierField(e, fieldTape(r.sa, nMul), fieldTape(r.sb, nMul), r.fieldView, nMul);
    const shares = [new Uint8Array(32), new Uint8Array(32), new Uint8Array(32)];
    shares[e] = r.ka; shares[f] = r.kb;                // Bob does not know the third share
    const f2 = fieldStatement(F, r.ma.map((x, i) => [x, r.mb[i]]), shares, nBytes);
    if (f2.some(([a, b], i) => a !== r.fs[e][i] || b !== r.fs[f][i])) return false;
    if (!equal(commit(r.sa, r.ka, r.mBytes[0], bitViewA[j], F.viewA), r.commits[e])) return false;
    if (!equal(commit(r.sb, r.kb, r.mBytes[1], r.bitView, r.fieldView), r.commits[f])) return false;
    onProgress((j + 1) / ROUNDS);
    await tick();
  }
  return true;
}
