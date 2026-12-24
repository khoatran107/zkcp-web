// JS tạo pi -> Python verify, và Python tạo pi -> JS verify, cùng dữ liệu.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { Bitmap, toPbm } from "../src/core/image.js";
import { prove, verify } from "../src/core/zkboo.js";

const run = promisify(execFile), dir = mkdtempSync(join(tmpdir(), "zkcp-"));
try {
  const image = new Bitmap(88, 88, crypto.getRandomValues(new Uint8Array(968)));
  const m = toPbm(image), k = keygen(), d = hashFile(m), h = hashKey(k), c = encrypt(k, m);
  const pi = await prove(m, k, d, h, c);
  for (const [name, data] of Object.entries({ m, k, d, h, c, pi })) writeFileSync(join(dir, name), data);
  const py = (mode) => run("python3", [new URL("cross_python.py", import.meta.url).pathname, mode, dir]);
  const [a, b] = await Promise.all([py("verify"), py("prove")]);
  console.log("pi của JS, Python kiểm tra:", a.stdout.trim());
  assert.equal(await verify(d, h, c, new Uint8Array(readFileSync(join(dir, "pi_py")))), true);
  console.log("pi của Python, JS kiểm tra:", b.stdout.trim());
} finally { rmSync(dir, { recursive: true }); }
