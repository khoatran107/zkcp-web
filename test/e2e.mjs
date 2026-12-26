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
  env: { ...process.env, PORT, REGTEST_NAME: NAME, REGTEST_RPC_PORT: "18598", REGTEST_SECRET: ".regtest-test-e2e.json", DATA_DIR: join(dir, "data") } });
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
    await p.waitForFunction(() => document.getElementById("wallet-address").value, null, { timeout: 40_000 });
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
  const share = async () => {
    await seller.click("#share"); await says(seller, "prove-status", /Đã tải lên/, 30_000);
    const link = await seller.inputValue("#share-link");
    assert.match(link, /\/buyer\.html#[0-9a-f]{64}$/);
    await buyer.goto(link); await says(buyer, "link-status", /Đã nhận offer/);
    await buyer.fill("#trusted-d", await seller.inputValue("#d-value"));
    return link.split("#")[1];
  };

  // Vẽ
  const box = await seller.locator("#paint").boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  for (const [a, b] of [[[.2, .2], [.8, .8]], [[.8, .2], [.2, .8]]]) {
    await seller.mouse.move(...at(...a)); await seller.mouse.down(); await seller.mouse.move(...at(...b), { steps: 8 }); await seller.mouse.up();
  }
  const before = await ink(seller, "paint");
  assert.ok(before > 150, `ảnh có ${before} điểm đen`);
  await seller.click("#invert"); assert.notEqual(await ink(seller, "paint"), before);
  await seller.click("#undo"); assert.equal(await ink(seller, "paint"), before);
  await seller.reload(); await seller.locator("#paint").waitFor();
  await seller.waitForFunction((n) => { const c = document.getElementById("paint"); return c.getContext("2d").getImageData(0, 0, c.width, c.height).data.filter((v, i) => i % 4 === 0 && v === 0).length === n; }, before);
  step("vẽ, đảo màu, hoàn tác, và ảnh còn nguyên sau khi tải lại trang");

  // Bán
  await seller.click("#prove");
  await says(seller, "prove-status", /Xong sau/, 60_000);
  const offer = await save(seller, () => seller.click("#save-offer"), "offer.json"), pi = await save(seller, () => seller.click("#save-pi"), "pi.bin");
  const k = await seller.evaluate(() => JSON.parse(localStorage.getItem("zkcp.sales"))[0].k);
  assert.ok(!readFileSync(offer, "utf8").includes(k) && !readFileSync(pi).includes(Buffer.from(k, "hex")), "không được lộ k");
  if (shots) await seller.screenshot({ path: join(shots, "seller.png"), fullPage: true });
  step(`${await seller.textContent("#prove-status")}`);

  // Mua: pi giả phải bị chặn
  await buyer.setInputFiles("#offer-file", offer);
  await buyer.waitForFunction(() => document.getElementById("offer-d").value);
  assert.equal(await buyer.inputValue("#trusted-d"), "", "d tin cậy không được tự điền từ offer");
  await buyer.fill("#trusted-d", JSON.parse(readFileSync(offer, "utf8")).d);
  await buyer.setInputFiles("#pi-file", pi);
  const forged = readFileSync(pi); forged[forged.length >> 1] ^= 1; writeFileSync(join(dir, "forged.bin"), forged);
  await buyer.setInputFiles("#pi-file", join(dir, "forged.bin")); await buyer.click("#verify");
  await says(buyer, "verify-status", /không phải file đi kèm/);
  assert.equal(await buyer.isDisabled("#make-lock"), true);
  await buyer.setInputFiles("#pi-file", pi); await buyer.click("#verify");
  await says(buyer, "verify-status", /pi ĐÚNG/, 40_000);
  step("người mua chặn pi bị sửa và chấp nhận pi đúng");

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
  await buyer.click("#check"); await buyer.locator("#viewer").waitFor({ timeout: 15_000 });
  assert.ok(await ink(buyer, "viewer") > 150);
  const image = await save(buyer, () => buyer.click("#save-image"), "anh.pbm");
  assert.equal(readFileSync(image).length, 977);
  if (shots) await buyer.screenshot({ path: join(shots, "buyer.png"), fullPage: true });
  step("khóa tiền, claim, người mua đọc k và nhận đúng ảnh");

  // Refund: lần bán thứ hai đi qua link, người bán không claim
  await seller.click("#prove"); await says(seller, "prove-status", /Đang tạo pi/); await says(seller, "prove-status", /Xong sau/, 60_000);
  await share();
  await buyer.click("#verify"); await says(buyer, "verify-status", /Đang kiểm tra/); await says(buyer, "verify-status", /pi ĐÚNG/, 40_000);
  await buyer.fill("#refund-blocks", "6");
  await save(buyer, () => buyer.click("#make-lock"), "lock2.json"); await says(buyer, "lock-status", /gửi lock cho người bán/);
  await buyer.click("#pay"); await says(buyer, "lock-status", /Đã gửi tiền/);
  await buyer.fill("#mine-count", "6"); await buyer.click("#mine"); await says(buyer, "result-status", /Đã đào/);
  await seller.click("#check-lock");
  await says(seller, "claim-status", /Quá gần hạn refund/);
  await buyer.reload(); await buyer.selectOption("#deals", { index: 1 });     // mở lại từ dữ liệu đã lưu
  await buyer.click("#check"); await says(buyer, "result-status", /Đã đến hạn/);
  await buyer.click("#refund"); await says(buyer, "result-status", /Đã gửi refund/);
  step("người bán không claim: người mua mở lại trang và lấy lại tiền sau hạn");

  // Lần bán thứ ba đi trọn bằng link, có lock rác chen vào, và người bán tải lại trang trước khi claim
  await seller.click("#prove"); await says(seller, "prove-status", /Đang tạo pi/); await says(seller, "prove-status", /Xong sau/, 60_000);
  const id = await share();
  await buyer.fill("#trusted-d", "0".repeat(64)); await buyer.click("#verify"); await says(buyer, "verify-status", /d không trùng/);
  await buyer.fill("#trusted-d", await seller.inputValue("#d-value"));
  await buyer.click("#verify"); await says(buyer, "verify-status", /pi ĐÚNG/, 40_000);
  const lock3 = JSON.parse(readFileSync(await save(buyer, () => buyer.click("#make-lock"), "lock3.json"), "utf8"));
  await says(buyer, "lock-status", /gửi lock cho người bán/);
  const { makeLock } = await import("../src/core/deal.js"), sale = await seller.evaluate(() => JSON.parse(localStorage.getItem("zkcp.sales"))[0]);
  const junk = await fetch(`${URL_}/api/deals/${id}/locks`, { method: "POST", body: JSON.stringify(makeLock(sale.offer, lock3.refundPubkey, 9999)) });
  assert.equal(junk.status, 201);
  await buyer.click("#pay"); await says(buyer, "lock-status", /Đã gửi tiền/);
  await seller.reload(); await seller.click("#connect");
  await seller.selectOption("#shared", sale.offer.h); await says(seller, "shared-status", /Đã nhận 2 lock/);
  await seller.click("#mine"); await says(seller, "claim-status", /Đã đào/);
  await seller.click("#check-lock"); await says(seller, "claim-status", /điều kiện đều đạt/);
  if (shots) await seller.screenshot({ path: join(shots, "seller-link.png"), fullPage: true });
  seller.once("dialog", (d) => d.accept());
  await seller.click("#unshare"); await says(seller, "shared-status", /Đã xóa/);     // claim không cần server còn giữ file
  await seller.click("#claim"); await says(seller, "claim-status", /Đã gửi claim/);
  await buyer.click("#check"); await buyer.locator("#viewer").waitFor({ timeout: 15_000 });
  assert.ok(await ink(buyer, "viewer") > 150);
  await buyer.reload(); await says(buyer, "link-status", /hết hạn/);
  step("mua bán trọn vẹn bằng link, bỏ qua lock rác, claim được cả khi đã xóa file trên server");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.kill();
  execFileSync("docker", ["rm", "-f", "-v", NAME], { stdio: "ignore" });
  rmSync(join(root, ".regtest-test-e2e.json"), { force: true });
  rmSync(dir, { recursive: true });
}
