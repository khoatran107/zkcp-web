// Đi hết quy trình trên trình duyệt thật (Chromium), với blockchain Testnet4 giả và ví UniSat giả ký bằng cùng thư viện.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { makeLock } from "../src/core/deal.js";
import { fakeChain } from "./fake-chain.mjs";
import { addressOf, newKey, signAsUnisat } from "./signers.mjs";

const PORT = 5198, URL_ = `http://127.0.0.1:${PORT}`, root = new URL("..", import.meta.url).pathname;
const cache = join(homedir(), ".cache/ms-playwright");
const executablePath = process.env.CHROMIUM ?? readdirSync(cache).filter((x) => /^chromium-\d+$/.test(x))
  .flatMap((x) => ["chrome-linux64", "chrome-linux"].map((d) => join(cache, x, d, "chrome"))).find(existsSync);
const shots = process.env.SHOTS, dir = mkdtempSync(join(tmpdir(), "zkcp-e2e-"));
if (shots) mkdirSync(shots, { recursive: true });

const server = spawn("node", ["server.mjs"], { cwd: root, stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, PORT, DATA_DIR: join(dir, "data") } });
const node = fakeChain();
let browser;
const step = (s) => console.log("✓", s);
try {
  await new Promise((r) => server.stdout.once("data", r));
  browser = await chromium.launch({ executablePath });
  const errors = [];
  async function open(page) {                          // mỗi vai một trình duyệt riêng, không chung localStorage
    const context = await browser.newContext({ acceptDownloads: true, locale: "vi-VN", permissions: ["clipboard-read", "clipboard-write"], viewport: { width: 1000, height: 900 } }), key = newKey(), p = await context.newPage();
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
  /** Đổi sang tiếng Anh, tiếng Trung ngay tại màn hình này: mọi chữ đang hiện (kể cả trong mục gập) phải đổi theo. */
  const otherLanguages = async (p) => {
    const closed = await p.evaluate(() => [...document.querySelectorAll("details:not([open])")].map((x) => { x.open = true; return x.dataset.was = "closed"; }).length);
    const seen = [];
    for (const lang of ["en", "zh", "vi"]) {
      await p.selectOption("#lang", lang);
      const text = (await p.innerText("body")).replaceAll("Tiếng Việt", "") + await p.title();
      seen.push(text);
      if (lang !== "vi") assert.deepEqual(text.split("\n").filter((x) => /[À-ÖØ-öø-ỹ]/.test(x)), [], `còn tiếng Việt trong bản ${lang}`);
      assert.equal(/[\u4e00-\u9fff]/.test(text.replaceAll("简体中文", "").replace(/^中$/m, "")), lang === "zh", lang);
    }
    assert.equal(new Set(seen).size, 3);
    if (closed) await p.evaluate(() => { for (const x of document.querySelectorAll("[data-was]")) { x.open = false; delete x.dataset.was; } });
  };
  const snap = async (p, name) => { await otherLanguages(p); if (shots) await p.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };
  const pickNew = (p) => p.selectOption("#deals", "");
  const sale = () => seller.evaluate(() => JSON.parse(localStorage.getItem("zkcp.sales"))[0]);
  const sell = async () => {                           // bấm một nút, nhận link
    await seller.click("#prove"); await now(seller, /Đang tải lên|Hãy gửi link/, 60_000); await now(seller, /Hãy gửi link/, 30_000);
    const link = await seller.inputValue("#share-link");
    assert.match(link, /\/buyer\.html#[0-9a-f]{64}$/);
    for (const id of ["share-link", "d-value"]) {      // bấm vào ô là chép, và không bôi đen được
      await seller.click(`#${id}`, { clickCount: 3 });
      await seller.waitForFunction((x) => document.querySelector(`button[data-copy="${x}"]`).textContent === "Đã chép", id);
      assert.equal(await seller.evaluate(() => navigator.clipboard.readText()), await seller.inputValue(`#${id}`));
      assert.equal(await seller.evaluate(() => getSelection().toString()), "");
      assert.notEqual(await seller.evaluate(() => document.activeElement.id), id);
    }
    await seller.waitForFunction(() => ![...document.querySelectorAll("button")].some((x) => x.textContent === "Đã chép"));
    return link;
  };
  const check = async () => { await buyer.fill("#trusted-d", (await sale()).offer.d); await buyer.click("#verify"); };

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

  // Lần 1: gửi file bằng tay, không qua server
  await seller.click("summary:text('Không muốn tải lên')");
  await seller.click("#prove-files"); await now(seller, /Hãy gửi hai file/, 60_000);
  assert.equal(await seller.isVisible("#share-link"), false);
  const offer = await save(seller, () => seller.click("#save-offer"), "offer.json"), pi = await save(seller, () => seller.click("#save-pi"), "pi.bin");
  const { k } = await sale();
  await otherLanguages(seller); assert.equal(await seller.isEnabled("#save-pi"), true, "đổi ngôn ngữ không được làm mất pi");
  assert.ok(!readFileSync(offer, "utf8").includes(k) && !readFileSync(pi).includes(Buffer.from(k, "hex")), "không được lộ k");
  await now(buyer, /Mở link người bán/); assert.equal(await buyer.isVisible("#verify"), false);
  await buyer.setInputFiles("#offer-file", offer); await buyer.locator("#verify").waitFor();
  assert.equal(await buyer.inputValue("#trusted-d"), "", "mã ảnh không được tự điền từ offer");
  assert.ok(!(await buyer.innerText("main")).includes((await sale()).offer.d), "không được mời người mua chép mã ảnh từ offer");
  const forged = readFileSync(pi); forged[forged.length >> 1] ^= 1; writeFileSync(join(dir, "forged.bin"), forged);
  await buyer.setInputFiles("#pi-file", join(dir, "forged.bin")); await check(); await says(buyer, "verify-status", /không phải của lần bán này/); await otherLanguages(buyer);
  assert.equal(await buyer.isVisible("#pay"), false);
  await buyer.setInputFiles("#pi-file", pi); await check(); await now(buyer, /khóa tiền để mua/, 40_000);
  const lock = await save(buyer, () => buyer.click("#pay"), "lock.json"); await now(buyer, /chờ 1 xác nhận/);
  assert.equal(await buyer.isVisible("#save-lock"), true);
  await seller.setInputFiles("#lock-file", lock); await now(seller, /chờ 1 xác nhận/);
  assert.equal(await seller.isVisible("#claim"), false);
  node.mine(); await now(seller, /Đến lượt bạn/); await now(buyer, /Đang chờ người bán/);
  await seller.click("#claim"); await now(buyer, /đã nhận được ảnh/i);
  assert.ok(await ink(buyer, "viewer") > 150);
  const png = await save(buyer, () => buyer.click("#save-image"), "anh.png");
  assert.equal(readFileSync(png).subarray(1, 4).toString(), "PNG");
  await buyer.click("summary:text('Chi tiết kỹ thuật')");
  const pbm = readFileSync(await save(buyer, () => buyer.click("#save-pbm"), "anh.pbm"));
  assert.equal(pbm.toString("hex"), (await sale()).m);
  node.mine(); await now(seller, /Đã xong/);
  step("gửi file bằng tay: chặn pi bị sửa, khóa tiền, nhận tiền, nhận ảnh");

  // Lần 2: đi trọn bằng link, có lock rác chen vào, hai bên đều tải lại trang giữa chừng
  await pickNew(seller);
  const drawn = await seller.evaluate(() => localStorage.getItem("zkcp.paint"));
  await seller.click("#invert"); await seller.keyboard.press("Control+z"); assert.equal(await seller.evaluate(() => localStorage.getItem("zkcp.paint")), drawn);
  await seller.click("#clear"); await seller.setInputFiles("#image-file", png);   // PNG đã tải về, mở lại phải ra đúng ảnh cũ
  await seller.waitForFunction((x) => localStorage.getItem("zkcp.paint") === x, drawn);
  await seller.setInputFiles("#image-file", { name: "x.png", mimeType: "image/png", buffer: Buffer.from("hỏng") }); await says(seller, "image-status", /Không đọc được/); await otherLanguages(seller);
  await snap(seller, "1-ban-tao");
  const link = await sell(), id = link.split("#")[1];
  await snap(seller, "2-ban-gui-link");
  await pickNew(buyer); await snap(buyer, "3-mua-mo-link");
  await buyer.fill("#link", id); await buyer.click("#open-link"); await says(buyer, "link-status", /Đây là mã ảnh/); await otherLanguages(buyer);
  await buyer.fill("#link", link); await buyer.click("#open-link"); await buyer.locator("#verify").waitFor();
  await buyer.fill("#trusted-d", link); await says(buyer, "d-check", /Đây là link/);
  await buyer.fill("#trusted-d", "0".repeat(64)); await says(buyer, "d-check", /không khớp/);
  await buyer.click("#verify"); assert.equal(await buyer.isVisible("#pay"), false);
  await snap(buyer, "4-mua-kiem-tra");
  await check(); await now(buyer, /khóa tiền để mua/, 40_000);
  await snap(buyer, "5-mua-khoa-tien");
  const junk = await fetch(`${URL_}/api/deals/${id}/locks`, { method: "POST", body: JSON.stringify(makeLock((await sale()).offer, newKey().pub, 9999)) });
  assert.equal(junk.status, 201);
  await now(seller, /đang trả tiền/);
  await buyer.evaluate(() => { window.balance = 500; }); await buyer.click("#pay"); await says(buyer, "pay-status", /Ví chỉ có 500 sat/); await otherLanguages(buyer);
  await buyer.evaluate(() => { window.balance = 1e6; window.refuse = true; }); await buyer.click("#pay"); await says(buyer, "pay-status", /đã hủy trong ví/); await otherLanguages(buyer);
  await buyer.evaluate(() => { window.refuse = false; });
  node.mine(200); await buyer.click("#pay");           // hủy rồi để quá hạn: phải tự làm khoản khóa mới
  await now(buyer, /chờ 1 xác nhận/); await now(seller, /chờ 1 xác nhận/);
  assert.equal(await buyer.isVisible("#save-lock"), false, "lock đã tự gửi thì không bắt người mua gửi file");
  await buyer.reload(); await now(buyer, /chờ 1 xác nhận/);
  node.mine(); await now(buyer, /Đang chờ người bán/); await snap(buyer, "6-mua-cho");
  await seller.reload(); await now(seller, /Đến lượt bạn/); await says(seller, "claim", /Nhận 9\.\d+ sat/); await snap(seller, "7-ban-nhan-tien");
  await seller.click("#claim"); await now(seller, /Đã gửi giao dịch nhận tiền/);
  await now(buyer, /đã nhận được ảnh/i); await snap(buyer, "8-mua-nhan-anh"); assert.equal(await buyer.isVisible("#check"), false);
  node.mine(); await now(seller, /Đã xong/); await snap(seller, "9-ban-xong");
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
  await otherLanguages(buyer); await buyer.fill("#refund-blocks", "10"); await says(buyer, "pay-review", /tiền sau khoảng 2 giờ/);
  await buyer.fill("#fee-rate", "-1"); await buyer.click("#pay"); await says(buyer, "pay-status", /Mức phí phải từ 1/); await buyer.fill("#fee-rate", "2");
  assert.ok(await buyer.evaluate(() => JSON.parse(localStorage.getItem("zkcp.deals"))[0].lock === undefined), "số sai thì chưa được tạo khoản khóa");
  await buyer.click("#pay"); await now(buyer, /chờ 1 xác nhận/);
  node.mine(5); await now(buyer, /Đang chờ người bán/);
  await seller.locator("#open-other").waitFor({ timeout: 40_000 }); await seller.click("#open-other"); await now(seller, /quá sát hạn/); await otherLanguages(seller);
  assert.equal(await seller.isVisible("#claim"), false);
  node.mine(5); await now(buyer, /lấy lại tiền ngay/); await snap(buyer, "10-mua-hoan-tien");
  await buyer.click("#refund"); await now(buyer, /đã lấy lại tiền/i); await now(seller, /đã lấy lại tiền/);
  step("người bán không nhận tiền: người mua được mời lấy lại tiền đúng lúc");

  // Ngừng bán, và server hỏng khi đang gửi lock
  await pickNew(seller); await seller.click("summary:text('Đổi khoảng an toàn')");
  assert.equal(await seller.inputValue("#claim-margin"), "6");
  await seller.fill("#claim-margin", "-3"); await says(seller, "margin-note", /phải từ 1 đến 144 block/); await seller.click("#prove"); await says(seller, "prove-status", /phải từ 1 đến 144 block/);
  await seller.fill("#claim-margin", "2"); await says(seller, "margin-note", /Rủi ro: 2 block/); await otherLanguages(seller);
  await seller.fill("#claim-margin", "20"); await says(seller, "margin-note", /còn 20 block trở xuống \(khoảng 3 giờ\)/); await otherLanguages(seller);
  const link4 = await sell(), { offer: offer4, m: image4 } = await sale(); assert.equal(offer4.claimMargin, 20);
  await seller.click("#another"); await now(seller, /Chọn ảnh/);   // link cho người mua khác: điền sẵn đúng ảnh, giá, khoảng an toàn cũ
  assert.deepEqual([await seller.inputValue("#price"), await seller.inputValue("#claim-margin")], [String(offer4.priceSat), "20"]);
  assert.ok(image4.endsWith(Buffer.from(await seller.evaluate(() => localStorage.getItem("zkcp.paint")), "base64").toString("hex")));
  await seller.selectOption("#deals", offer4.h); await now(seller, /Hãy gửi link/);
  await buyer.goto(link4); await buyer.reload(); await check(); await now(buyer, /khóa tiền để mua/, 40_000);
  assert.equal(await buyer.inputValue("#refund-blocks"), "158");   // 138 block để nhận tiền như mặc định, cộng khoảng an toàn
  await buyer.click("summary:text('Đổi hạn hoàn tiền')"); await buyer.fill("#refund-blocks", "23"); await says(buyer, "pay-review", /phải từ 24 đến/); await buyer.fill("#refund-blocks", "24");
  await seller.click("summary:text('Ngừng bán')"); await seller.click("#unshare"); await now(seller, /không còn trên server/); await otherLanguages(seller);
  const byHand = await save(buyer, () => buyer.click("#pay"), "lock4.json");
  await buyer.locator("#save-lock").waitFor();
  node.mine(); await seller.setInputFiles("#lock-file", byHand); await now(seller, /Đến lượt bạn/);
  await seller.click("#claim"); await now(buyer, /đã nhận được ảnh/i);
  step("server không còn giữ lần bán: người mua được nhắc gửi lock.json và vẫn xong giao dịch");

  // Giao dịch của mạng đã bỏ (từ bản cũ) không được làm hỏng trang, và không bị xóa
  await seller.evaluate(() => { const all = JSON.parse(localStorage.getItem("zkcp.sales")); all.unshift({ ...all[0], offer: { ...all[0].offer, network: "mạng-cũ", h: "00".repeat(32) } }); localStorage.setItem("zkcp.sales", JSON.stringify(all)); });
  await seller.reload(); await now(seller, /./);
  assert.equal(await seller.locator("#deals option").count(), 1 + 4);
  await pickNew(seller); await sell();
  assert.ok((await seller.evaluate(() => localStorage.getItem("zkcp.sales"))).includes("mạng-cũ"));
  step("dữ liệu của mạng khác được bỏ qua nhưng vẫn giữ nguyên");

  // Lần đầu vào thì theo ngôn ngữ của trình duyệt, sau đó nhớ lựa chọn trên mọi trang
  for (const [locale, title] of [["vi-VN", /không cần tin nhau/], ["zh-CN", /无需互相信任/], ["en-GB", /without trusting/], ["fr-FR", /without trusting/]]) {
    const p = await (await browser.newContext({ locale })).newPage();
    await p.goto(URL_); assert.match(await p.textContent("h1"), title);
    await otherLanguages(p); await p.selectOption("#lang", "zh"); await p.goto(`${URL_}/buyer.html`); assert.equal(await p.textContent("h1"), "买图片");
    await p.close();
  }
  step("ba ngôn ngữ: theo trình duyệt, nhớ lựa chọn, và đổi được ở mọi màn hình");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.kill();
  rmSync(dir, { recursive: true });
}
