import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { decrypt, encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { Field, permute } from "../src/core/field.js";
import { Bitmap, fromPbm, toPbm } from "../src/core/image.js";
import { proofSize, prove, verify } from "../src/core/zkboo.js";

const image = new Bitmap();
for (let i = 0; i < 88; i++) { image.set(i, i, 1); image.set(87 - i, i, 1); }
const m = toPbm(image);

test("Poseidon matches the circomlib test vector: Poseidon(1, 2)", () => {
  assert.equal(permute(new Field(), [[0n], [1n], [2n]])[0][0],
    7853200120776062878684798364095072458815029376092732009249414926327459813530n);
});

test("PBM and encryption round-trip to the original data", () => {
  assert.equal(m.length, 977);
  assert.deepEqual(fromPbm(m).bits, image.bits);
  for (const n of [1, 30, 31, 32, 62, 977]) {
    const data = m.slice(0, n), k = keygen();
    assert.deepEqual(decrypt(k, encrypt(k, data)), data);
  }
});

test("prove/verify: accepts an honest proof, rejects tampered ones", async () => {
  const k = keygen(), d = hashFile(m), h = hashKey(k), c = encrypt(k, m);
  assert.deepEqual(Buffer.from(h), createHash("sha256").update(k).digest());
  let t = Date.now();
  const pi = await prove(m, k, d, h, c);
  console.log(`prove ${Date.now() - t} ms, pi ${(pi.length / 2 ** 20).toFixed(1)} MB`);
  assert.equal(pi.length, proofSize(m.length));
  t = Date.now();
  assert.equal(await verify(d, h, c, pi), true);
  console.log(`verify ${Date.now() - t} ms`);

  const flip = (b, i) => { const x = b.slice(); x[i] ^= 1; return x; };
  assert.equal(await verify(flip(d, 31), h, c, pi), false, "changed d");
  assert.equal(await verify(d, flip(h, 0), c, pi), false, "changed h");
  assert.equal(await verify(d, h, flip(c, 100), pi), false, "changed c");
  assert.equal(await verify(d, h, c, pi.slice(0, -1)), false, "pi cut short");
  for (const at of [20, 8 + 192, 8 + 192 + 96 * 33 + 5, 8 + 192 + 96 * 33 + 32 + 3, pi.length - 1, pi.length >> 1])
    assert.equal(await verify(d, h, c, flip(pi, at)), false, `pi changed at byte ${at}`);
});
