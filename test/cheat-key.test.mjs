import assert from "node:assert/strict";
import test from "node:test";
import { encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { Bitmap, toPbm } from "../src/core/image.js";
import { prove, verify } from "../src/core/zkboo.js";

const m = toPbm(new Bitmap()), d = hashFile(m), k = keygen();

test("Alice gian lận: h của một khóa khác", async () => {
  const k2 = keygen(), c = encrypt(k, m), h = hashKey(k2);
  assert.equal(await verify(d, h, c, await prove(m, k2, d, h, c)), false);
});
