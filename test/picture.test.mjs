import assert from "node:assert/strict";
import test from "node:test";
import { SIZE } from "../src/core/image.js";
import { dither } from "../src/picture.js";

const fill = (f) => { const d = new Uint8ClampedArray(4 * SIZE * SIZE); for (let i = 0; i < SIZE * SIZE; i++) d.set([f(i), f(i), f(i), 255], 4 * i); return d; };
const count = (b) => { let n = 0; for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) n += !!b.get(x, y); return n; };

test("đổi ảnh: trắng đen giữ nguyên từng điểm, xám thành mật độ chấm tương ứng", () => {
  const b = dither(fill((i) => (i % 3 ? 255 : 0)));
  for (let i = 0; i < SIZE * SIZE; i++) assert.equal(!!b.get(i % SIZE, Math.floor(i / SIZE)), i % 3 === 0);
  const share = count(dither(fill(() => 191))) / SIZE ** 2;
  assert.ok(share > 0.2 && share < 0.3, String(share));
});
