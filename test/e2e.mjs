// Đi hết quy trình trên trình duyệt thật (Chromium của Playwright) và node regtest riêng.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const NAME = "zkcp-regtest-e2e", PORT = 5198, URL_ = `http://127.0.0.1:${PORT}`, root = new URL("..", import.meta.url).pathname;
const cache = join(homedir(), ".cache/ms-playwright");
const executablePath = process.env.CHROMIUM ?? readdirSync(cache).filter((x) => /^chromium-\d+$/.test(x))
  .flatMap((x) => ["chrome-linux64", "chrome-linux"].map((d) => join(cache, x, d, "chrome"))).find(existsSync);
const shots = process.env.SHOTS, dir = mkdtempSync(join(tmpdir(), "zkcp-e2e-"));
if (shots) mkdirSync(shots, { recursive: true });

const server = spawn("node", ["server.mjs"], { cwd: root, stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, PORT, REGTEST_NAME: NAME, REGTEST_RPC_PORT: "18598", REGTEST_SECRET: ".regtest-test-e2e.json" } });
let browser;
const step = (s) => console.log("✓", s);
try {
  await new Promise((r) => server.stdout.once("data", r));
  browser = await chromium.launch({ executablePath });
  const errors = [];
  async function open(page) {                          // mỗi vai một trình duyệt riêng, không chung localStorage
    const p = await (await browser.newContext({ acceptDownloads: true, viewport: { width: 1000, height: 900 } })).newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (/Content Security Policy/.test(m.text())) errors.push(m.text()); });
    await p.goto(`${URL_}/${page}.html`);
    await p.selectOption("#network", "regtest");
    await p.click("#connect");
    await p.locator("#wallet-status.good").waitFor({ timeout: 40_000 });
    return p;
  }
  const save = async (p, click, name) => {
    const [d] = await Promise.all([p.waitForEvent("download"), click()]);
    await d.saveAs(join(dir, name));
    return join(dir, name);
  };
  const says = async (p, id, re, timeout = 15_000) => {
    try { await p.waitForFunction(([i, r]) => new RegExp(r).test(document.getElementById(i).textContent), [id, re.source], { timeout }); }
    catch { assert.match(await p.textContent(`#${id}`), re); }
  };
  const ink = (p, id) => p.$eval(`#${id}`, (c) => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.filter((v, i) => i % 4 === 0 && v === 0).length);

  const seller = await open("seller"), buyer = await open("buyer");

  // Vẽ
  const box = await seller.locator("#paint").boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  for (const [a, b] of [[[.2, .2], [.8, .8]], [[.8, .2], [.2, .8]]]) {
    await seller.mouse.move(...at(...a)); await seller.mouse.down(); await seller.mouse.move(...at(...b), { steps: 8 }); await seller.mouse.up();
  }
  const before = await ink(seller, "viewer");
  assert.ok(before > 150, `ảnh có ${before} điểm đen`);
  await seller.click("#invert"); assert.notEqual(await ink(seller, "viewer"), before);
  await seller.click("#undo"); assert.equal(await ink(seller, "viewer"), before);
  await seller.reload(); await seller.locator("#paint").waitFor();
  await seller.waitForFunction((n) => { const c = document.getElementById("viewer"); return c.width === 90 && c.getContext("2d").getImageData(0, 0, 90, 90).data.filter((v, i) => i % 4 === 0 && v === 0).length === n; }, before);
  step("vẽ, đảo màu, hoàn tác, và ảnh còn nguyên sau khi tải lại trang");

  // Bán
  await seller.click("#prove");
  await says(seller, "prove-status", /Xong sau/, 60_000);
  const offer = await save(seller, () => seller.click("#save-offer"), "offer.json"), pi = await save(seller, () => seller.click("#save-pi"), "pi.bin");
  const d = await seller.inputValue("#d");
  const k = await seller.evaluate(() => JSON.parse(localStorage.getItem("zkcp.sales"))[0].k);
  assert.ok(!readFileSync(offer, "utf8").includes(k) && !readFileSync(pi).includes(Buffer.from(k, "hex")), "không được lộ k");
  if (shots) await seller.screenshot({ path: join(shots, "seller.png"), fullPage: true });
  step(`${await seller.textContent("#prove-status")}`);

  // Mua: pi giả và d sai phải bị chặn
  await buyer.setInputFiles("#offer-file", offer);
  await buyer.setInputFiles("#pi-file", pi);
  await buyer.fill("#d", "00".repeat(32)); await buyer.click("#verify");
  await says(buyer, "verify-status", /ảnh khác/);
  const forged = readFileSync(pi); forged[forged.length >> 1] ^= 1; writeFileSync(join(dir, "forged.bin"), forged);
  await buyer.fill("#d", d); await buyer.setInputFiles("#pi-file", join(dir, "forged.bin")); await buyer.click("#verify");
  await says(buyer, "verify-status", /không phải file đi kèm/);
  assert.equal(await buyer.isDisabled("#make-lock"), true);
  await buyer.setInputFiles("#pi-file", pi); await buyer.click("#verify");
  await says(buyer, "verify-status", /pi ĐÚNG/, 40_000);
  step("người mua chặn d sai và pi bị sửa, chấp nhận pi đúng");

  const lock = await save(buyer, () => buyer.click("#make-lock"), "lock.json");
  await seller.setInputFiles("#lock-file", lock); await seller.click("#check-lock");
  await says(seller, "claim-status", /Chưa thấy ai nạp/);
  await buyer.click("#pay"); await says(buyer, "lock-status", /Đã gửi tiền/);
  await seller.click("#check-lock"); await says(seller, "claim-status", /chưa được xác nhận/);
  assert.equal(await seller.isVisible("#claim"), false);
  await seller.click("#mine"); await says(seller, "claim-status", /Đã đào/);
  await buyer.click("#check"); await says(buyer, "result-status", /chưa claim/);
  await seller.click("#check-lock"); await says(seller, "claim-status", /điều kiện đều đạt/);
  if (shots) await seller.locator("section").last().screenshot({ path: join(shots, "claim.png") });
  await seller.click("#claim"); await says(seller, "claim-status", /Đã gửi claim/);
  await buyer.click("#check"); await says(buyer, "result-status", /ảnh đúng/);
  assert.equal(await ink(buyer, "viewer"), before);
  const image = await save(buyer, () => buyer.click("#save-image"), "anh.pbm");
  assert.equal(readFileSync(image).length, 977);
  if (shots) await buyer.screenshot({ path: join(shots, "buyer.png"), fullPage: true });
  step("khóa tiền, claim, người mua đọc k và nhận đúng ảnh");

  // Refund: lần bán thứ hai, người bán không claim. Dùng lại pi đã kiểm tra bằng cách tạo bản ghi mới từ một offer khác
  await seller.click("#prove"); await says(seller, "prove-status", /Đang tạo pi/); await says(seller, "prove-status", /Xong sau/, 60_000);
  await buyer.setInputFiles("#offer-file", await save(seller, () => seller.click("#save-offer"), "offer2.json"));
  await buyer.setInputFiles("#pi-file", await save(seller, () => seller.click("#save-pi"), "pi2.bin"));
  await buyer.click("#verify"); await says(buyer, "verify-status", /Đang kiểm tra/); await says(buyer, "verify-status", /pi ĐÚNG/, 40_000);
  await buyer.fill("#refund-blocks", "6");
  const lock2 = await save(buyer, () => buyer.click("#make-lock"), "lock2.json");
  await buyer.click("#pay"); await says(buyer, "lock-status", /Đã gửi tiền/);
  await buyer.fill("#mine-count", "6"); await buyer.click("#mine"); await says(buyer, "result-status", /Đã đào/);
  await seller.setInputFiles("#lock-file", lock2); await seller.click("#check-lock");
  await says(seller, "claim-status", /Quá gần hạn refund/);
  await buyer.reload(); await buyer.selectOption("#deals", { index: 1 });     // mở lại từ dữ liệu đã lưu
  await buyer.click("#check"); await says(buyer, "result-status", /Đã đến hạn/);
  await buyer.click("#refund"); await says(buyer, "result-status", /Đã gửi refund/);
  step("người bán không claim: người mua mở lại trang và lấy lại tiền sau hạn");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.kill();
  execFileSync("docker", ["rm", "-f", "-v", NAME], { stdio: "ignore" });
  rmSync(join(root, ".regtest-test-e2e.json"), { force: true });
  rmSync(dir, { recursive: true });
}
