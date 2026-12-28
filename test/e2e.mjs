// Đi hết quy trình trên trình duyệt thật (Chromium), với Bitcoin Core thật (cần Docker) và ví UniSat giả ký bằng cùng thư viện.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { makeLock } from "../src/core/deal.js";
import { bitcoinCore } from "./bitcoin-core.mjs";
import { addressOf, newKey, signAsUnisat } from "./signers.mjs";

const PORT = 5198, URL_ = `http://127.0.0.1:${PORT}`, root = new URL("..", import.meta.url).pathname;
const cache = join(homedir(), ".cache/ms-playwright");
const executablePath = process.env.CHROMIUM ?? readdirSync(cache).filter((x) => /^chromium-\d+$/.test(x))
  .flatMap((x) => ["chrome-linux64", "chrome-linux"].map((d) => join(cache, x, d, "chrome"))).find(existsSync);
const dir = mkdtempSync(join(tmpdir(), "zkcp-e2e-"));

const server = spawn("node", ["server.mjs"], { cwd: root, stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, PORT, DATA_DIR: join(dir, "data") } });
let browser, node;
const step = (s) => console.log("✓", s);
try {
  [node] = await Promise.all([bitcoinCore(), new Promise((r) => server.stdout.once("data", r))]);
  browser = await chromium.launch({ executablePath });
  const errors = [];
  async function open(page) {                          // mỗi vai một trình duyệt riêng, không chung localStorage
    const context = await browser.newContext({ acceptDownloads: true, locale: "vi-VN", viewport: { width: 1000, height: 900 } }), key = newKey(), p = await context.newPage();
    await node.route(context);
    await p.exposeFunction("walletSign", (psbt) => signAsUnisat(psbt, key));
    await p.exposeFunction("walletPay", (to, sat) => node.pay(to, sat));
    await p.addInitScript(({ address, pub }) => {
      window.balance = 1_000_000;
      window.unisat = { requestAccounts: async () => [address], getAccounts: async () => [address], getPublicKey: async () => pub, on() {},
        getChain: async () => ({ enum: "BITCOIN_TESTNET4" }), getBalance: async () => ({ total: window.balance }), signPsbt: (psbt) => window.walletSign(psbt),
        sendBitcoin: async (to, sat) => { if (window.refuse) throw { code: 4001, message: "User rejected the request." }; return window.walletPay(to, sat); } };
      setInterval(() => window.dispatchEvent(new Event("idle")), 1000);          // khỏi đợi 20 giây giữa hai lần tự cập nhật
    }, { address: addressOf(key), pub: key.pub });
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (/Content Security Policy/.test(m.text())) errors.push(m.text()); });
    await p.goto(`${URL_}/${page}.html`);
    await p.click("#connect");
    await p.locator("#copy-address").waitFor({ timeout: 40_000 });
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
  const now = (p, re, timeout) => says(p, "now", re, timeout);
  const pickNew = (p) => p.selectOption("#deals", "");
  const sale = () => seller.evaluate(() => JSON.parse(localStorage.getItem("zkcp.sales"))[0]);
  const sell = async () => {                           // bấm một nút, nhận link
    await seller.click("#prove"); await now(seller, /Đang tải lên|Hãy gửi link/, 60_000); await now(seller, /Hãy gửi link/, 30_000);
    const link = await seller.inputValue("#share-link");
    assert.match(link, /\/buyer\.html#[0-9a-f]{64}$/);
    return link;
  };
  const check = async () => { await buyer.fill("#trusted-d", (await sale()).offer.d); await buyer.click("#verify"); };

  // Vẽ ảnh để bán
  const box = await seller.locator("#paint").boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  for (const [a, b] of [[[.2, .2], [.8, .8]], [[.8, .2], [.2, .8]]]) {
    await seller.mouse.move(...at(...a)); await seller.mouse.down(); await seller.mouse.move(...at(...b), { steps: 8 }); await seller.mouse.up();
  }
  assert.ok(await ink(seller, "paint") > 150);

  // Lần 1: gửi file bằng tay, không qua server
  await seller.click("summary:text('Không muốn tải lên')");
  await seller.click("#prove-files"); await now(seller, /Hãy gửi hai file/, 60_000);
  assert.equal(await seller.isVisible("#share-link"), false);
  const offer = await save(seller, () => seller.click("#save-offer"), "offer.json"), pi = await save(seller, () => seller.click("#save-pi"), "pi.bin");
  const { k } = await sale();
  assert.ok(!readFileSync(offer, "utf8").includes(k) && !readFileSync(pi).includes(Buffer.from(k, "hex")), "không được lộ k");
  await now(buyer, /Mở link người bán/); assert.equal(await buyer.isVisible("#verify"), false);
  await buyer.setInputFiles("#offer-file", offer); await buyer.locator("#verify").waitFor();
  assert.equal(await buyer.inputValue("#trusted-d"), "", "mã ảnh không được tự điền từ offer");
  assert.ok(!(await buyer.innerText("main")).includes((await sale()).offer.d), "không được mời người mua chép mã ảnh từ offer");
  const forged = readFileSync(pi); forged[forged.length >> 1] ^= 1; writeFileSync(join(dir, "forged.bin"), forged);
  await buyer.setInputFiles("#pi-file", join(dir, "forged.bin")); await check(); await says(buyer, "verify-status", /không phải của lần bán này/);
  assert.equal(await buyer.isVisible("#pay"), false);
  await buyer.setInputFiles("#pi-file", pi); await check(); await now(buyer, /khóa tiền để mua/, 40_000);
  const lock = await save(buyer, () => buyer.click("#pay"), "lock.json"); await now(buyer, /chờ 1 xác nhận/);
  assert.equal(await buyer.isVisible("#save-lock"), true);
  await seller.setInputFiles("#lock-file", lock); await now(seller, /chờ 1 xác nhận/);
  assert.equal(await seller.isVisible("#claim"), false);
  await node.mine(); await now(seller, /Đến lượt bạn/); await now(buyer, /Đang chờ người bán/);
  await seller.click("#claim"); await now(buyer, /đã nhận được ảnh/i);
  assert.ok(await ink(buyer, "viewer") > 150);
  await buyer.click("summary:text('Chi tiết kỹ thuật')");
  const pbm = readFileSync(await save(buyer, () => buyer.click("#save-pbm"), "anh.pbm"));
  assert.equal(pbm.toString("hex"), (await sale()).m);
  await node.mine(); await now(seller, /Đã xong/);
  step("gửi file bằng tay: chặn pi bị sửa, khóa tiền, nhận tiền, nhận ảnh");

  // Lần 2: đi trọn bằng link, có lock rác chen vào, hai bên đều tải lại trang giữa chừng
  await pickNew(seller);
  const link = await sell(), id = link.split("#")[1];
  await pickNew(buyer);
  await buyer.fill("#link", link); await buyer.click("#open-link"); await buyer.locator("#verify").waitFor();
  await buyer.fill("#trusted-d", "0".repeat(64)); await says(buyer, "d-check", /không khớp/);
  await buyer.click("#verify"); assert.equal(await buyer.isVisible("#pay"), false);
  await check(); await now(buyer, /khóa tiền để mua/, 40_000);
  const junk = await fetch(`${URL_}/api/deals/${id}/locks`, { method: "POST", body: JSON.stringify(makeLock((await sale()).offer, newKey().pub, 9999)) });
  assert.equal(junk.status, 201);
  await now(seller, /đang trả tiền/);
  await buyer.evaluate(() => { window.balance = 500; }); await buyer.click("#pay"); await says(buyer, "pay-status", /Ví chỉ có 500 sat/);
  await buyer.evaluate(() => { window.balance = 1e6; window.refuse = true; }); await buyer.click("#pay"); await says(buyer, "pay-status", /đã hủy trong ví/);
  await buyer.evaluate(() => { window.refuse = false; });
  await node.mine(200); await buyer.click("#pay");           // hủy rồi để quá hạn: phải tự làm khoản khóa mới
  await now(buyer, /chờ 1 xác nhận/); await now(seller, /chờ 1 xác nhận/);
  assert.equal(await buyer.isVisible("#save-lock"), false, "lock đã tự gửi thì không bắt người mua gửi file");
  await buyer.reload(); await now(buyer, /chờ 1 xác nhận/);
  await node.mine(); await now(buyer, /Đang chờ người bán/);
  await seller.reload(); await now(seller, /Đến lượt bạn/); await says(seller, "claim", /Nhận 9\.\d+ sat/);
  await seller.click("#claim"); await now(seller, /Đã gửi giao dịch nhận tiền/);
  await now(buyer, /đã nhận được ảnh/i); assert.equal(await buyer.isVisible("#check"), false);
  await node.mine(); await now(seller, /Đã xong/);
  await buyer.reload(); await now(buyer, /đã nhận được ảnh/i); assert.ok(await ink(buyer, "viewer") > 150);
  step("mua bán bằng link: trang tự báo đến lượt ai, bỏ qua lock rác, tải lại trang vẫn làm tiếp được");

  // Lần 3: người bán không nhận tiền. Người bán đang xem lần bán khác thì vẫn được báo có người mua
  await seller.reload(); await now(seller, /Chọn ảnh/);
  await buyer.goto((await sell()));
  await buyer.reload(); await check(); await now(buyer, /khóa tiền để mua/, 40_000);
  await pickNew(seller);
  await buyer.click("summary:text('Đổi hạn hoàn tiền')");
  for (const bad of ["-5", "", "9", "12.5", "4321"]) {  // báo ngay khi gõ, và bấm khóa tiền cũng không qua
    await buyer.fill("#refund-blocks", bad); await says(buyer, "pay-review", /phải từ 10 đến 4320 block/);
    await buyer.click("#pay"); await says(buyer, "pay-status", /phải từ 10 đến 4320 block/);
  }
  await buyer.fill("#refund-blocks", "10"); await says(buyer, "pay-review", /tiền sau khoảng 2 giờ/);
  await buyer.fill("#fee-rate", "-1"); await buyer.click("#pay"); await says(buyer, "pay-status", /Mức phí phải từ 1/); await buyer.fill("#fee-rate", "2");
  assert.ok(await buyer.evaluate(() => JSON.parse(localStorage.getItem("zkcp.deals"))[0].lock === undefined), "số sai thì chưa được tạo khoản khóa");
  await buyer.click("#pay"); await now(buyer, /chờ 1 xác nhận/);
  await node.mine(5); await now(buyer, /Đang chờ người bán/);
  await seller.locator("#open-other").waitFor({ timeout: 40_000 }); await seller.click("#open-other"); await now(seller, /quá sát hạn/);
  assert.equal(await seller.isVisible("#claim"), false);
  await node.mine(5); await now(buyer, /lấy lại tiền ngay/);
  await buyer.click("#refund"); await now(buyer, /đã lấy lại tiền/i); await now(seller, /đã lấy lại tiền/);
  step("người bán không nhận tiền: người mua được mời lấy lại tiền đúng lúc");

  // Lần 4: ngừng bán, và server hỏng khi đang gửi lock
  await pickNew(seller); await seller.click("summary:text('Đổi khoảng an toàn')");
  assert.equal(await seller.inputValue("#claim-margin"), "6");
  await seller.fill("#claim-margin", "20");
  const link4 = await sell(); assert.equal((await sale()).offer.claimMargin, 20);
  await buyer.goto(link4); await buyer.reload(); await check(); await now(buyer, /khóa tiền để mua/, 40_000);
  assert.equal(await buyer.inputValue("#refund-blocks"), "158");   // 138 block để nhận tiền như mặc định, cộng khoảng an toàn
  await buyer.click("summary:text('Đổi hạn hoàn tiền')"); await buyer.fill("#refund-blocks", "23"); await says(buyer, "pay-review", /phải từ 24 đến/); await buyer.fill("#refund-blocks", "24");
  await seller.click("summary:text('Ngừng bán')"); await seller.click("#unshare"); await now(seller, /không còn trên server/);
  const byHand = await save(buyer, () => buyer.click("#pay"), "lock4.json");
  await buyer.locator("#save-lock").waitFor();
  await node.mine(); await seller.setInputFiles("#lock-file", byHand); await now(seller, /Đến lượt bạn/);
  await seller.click("#claim"); await now(buyer, /đã nhận được ảnh/i);
  step("server không còn giữ lần bán: người mua được nhắc gửi lock.json và vẫn xong giao dịch");

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await node?.stop();
  server.kill();
  rmSync(dir, { recursive: true });
}
