import assert from "node:assert/strict";
import test from "node:test";
import { encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { Bitmap, toPbm } from "../src/core/image.js";
import { prove, verify } from "../src/core/zkboo.js";

const m = toPbm(new Bitmap()), d = hashFile(m), k = keygen();

test("Alice cheats: a new pi made from a junk file", async () => {
  const junk = m.map(() => 120), c = encrypt(k, junk), h = hashKey(k);
  assert.equal(await verify(d, h, c, await prove(junk, k, d, h, c)), false);
});
