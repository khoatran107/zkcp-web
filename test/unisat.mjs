// Claim và refund với extension UniSat THẬT (ví tạm, mnemonic ngẫu nhiên).
//   node test/unisat.mjs <thư mục extension UniSat đã giải nén>
// App chạy ở chế độ testnet4; các request tới blockstream.info được chuyển về node regtest để không cần coin testnet4.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bech32 } from "@scure/base";
import { Transaction } from "@scure/btc-signer";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { chromium } from "playwright-core";
import { fromHex, toHex } from "../src/core/bytes.js";
import { chain } from "../src/core/chain.js";
import { encrypt, hashFile, hashKey, keygen } from "../src/core/cipher.js";
import { makeLock, makeOffer } from "../src/core/deal.js";
import { Bitmap, toPbm } from "../src/core/image.js";

const ext = resolve(process.argv[2]), RUN = Number(process.env.RUN ?? 0), NAME = `zkcp-regtest-unisat-${RUN}`, PORT = 5180 + RUN, URL_ = `http://127.0.0.1:${PORT}`;
const root = new URL("..", import.meta.url).pathname, cache = join(homedir(), ".cache/ms-playwright");
const executablePath = readdirSync(cache).filter((x) => /^chromium-\d+$/.test(x))
  .flatMap((x) => ["chrome-linux64", "chrome-linux"].map((d) => join(cache, x, d, "chrome"))).find(existsSync);
const dir = mkdtempSync(join(tmpdir(), "zkcp-unisat-")), shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const server = spawn("node", ["server.mjs"], { cwd: root, stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, PORT, REGTEST_NAME: NAME, REGTEST_RPC_PORT: String(18580 + RUN), REGTEST_SECRET: `.regtest-test-unisat-${RUN}.json` } });
const recode = (text, from, to) => text.replace(new RegExp(`\\b${from}1[a-z0-9]{8,87}\\b`, "g"), (a) => {
  try { return bech32.encode(to, bech32.decode(a).words); } catch { return a; }     // bỏ qua chuỗi không phải bech32
});
const step = (s) => console.log("✓", s);
let ctx, last;
try {
  await new Promise((r) => server.stdout.once("data", r));
  const net = chain("regtest", URL_), booted = net.tip();
  ctx = await chromium.launchPersistentContext(join(dir, "profile"), { executablePath, headless: true, viewport: { width: 900, height: 900 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  ctx.setDefaultTimeout(12_000);
  const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker"), id = new URL(worker.url()).host;

  // Tạo ví tạm trong UniSat
  const u = last = await ctx.newPage();
  await u.goto(`chrome-extension://${id}/index.html`);
  await u.getByText("I already have a wallet").click();
  for (const i of [0, 1]) await u.locator("input[type=password]").nth(i).fill("Zkcp-test-9041!x");
  await u.getByText("Continue", { exact: true }).click();
  await u.getByText("UniSat Wallet").click();
  await u.locator("textarea").first().fill(generateMnemonic(wordlist));
  await u.getByText("Continue", { exact: true }).click();
  await u.getByText(/^bc1q/).first().waitFor();
  for (let i = 0; !/#\/main/.test(u.url()) && i < 10; i++) {   // nút chưa có tác dụng khi UniSat còn đang tra số dư
    await u.bringToFront();                            // extension tự mở tab khác; tab nền thì không bấm được
    await u.getByText("Continue", { exact: true }).click({ timeout: 1000 }).catch(() => {});
    await u.waitForTimeout(1000);
  }
  assert.match(u.url(), /#\/main/);
  step("đã tạo ví tạm trong UniSat");
  await booted;

  await ctx.route("https://blockstream.info/testnet4/api/**", async (route) => {
    const req = route.request(), path = req.url().split("/testnet4/api")[1];
    const res = await fetch(`${URL_}/api/regtest${recode(path, "tb", "bcrt")}`, req.method() === "POST" ? { method: "POST", body: req.postData() } : {});
    await route.fulfill({ status: res.status, headers: { "access-control-allow-origin": "*" }, body: recode(await res.text(), "bcrt", "tb") });
  });
  // Server UniSat từ chối trình duyệt tự động (403), nên ở đây ta tự trả lời thay hai API mà màn hình ký cần.
  // Nghĩa là test này kiểm chứng phần KÝ của extension, KHÔNG kiểm chứng phần phân tích rủi ro của server UniSat.
  await ctx.route(/^https:\/\/wallet-api-testnet4\.unisat\.(io|space)\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data = {};
    if (path.endsWith("/check-website")) data = { isScammer: false, warning: "", allowQuickMultiSign: false };
    if (path.endsWith("/tx/decode2")) {
      const tx = Transaction.fromPSBT(fromHex(JSON.parse(route.request().postData()).psbtHex), { allowUnknownInputs: true });
      const i = tx.getInput(0), o = tx.getOutput(0), empty = { inscriptions: [], runes: [], alkanes: [] };
      const p2wsh = bech32.encode("tb", [0, ...bech32.toWords(i.witnessUtxo.script.slice(2))]);
      const fee = Number(i.witnessUtxo.amount - o.amount);
      data = { ...empty, inscriptions: {}, inputInfos: [{ txid: toHex(i.txid), vout: i.index, address: p2wsh, value: Number(i.witnessUtxo.amount), sighashType: 1, ...empty }],
        outputInfos: [{ address: "tb1-output", value: Number(o.amount), ...empty }], fee, feeRate: 2, features: { rbf: false }, risks: [],
        isScammer: false, recommendedFeeRate: 2, shouldWarnFeeRate: false, isCompleted: true };
    }
    await route.fulfill({ json: { code: 0, msg: "ok", data } });
  });
  /**
   * Bấm nút trên app rồi duyệt mọi cửa sổ UniSat bật lên, tới khi ô trạng thái khớp `done`.
   * Cửa sổ UniSat đôi khi trắng hoặc tự đóng khi chạy tự động. Khi đó app phải báo lỗi và cho bấm lại.
   */
  let retries = 0;
  async function approve(p, button, statusId, done) {
    const status = () => p.evaluate((id) => { const el = document.getElementById(id); return [el.textContent, el.className]; }, statusId);
    for (let attempt = 1; attempt <= 4; attempt++) {
      const popups = [], onPage = (x) => { if (x.url().includes("notification.html")) popups.push(x); };
      ctx.on("page", onPage);
      try {
        await p.evaluate((id) => { document.getElementById(id).textContent = ""; }, statusId);
        await p.click(button);
        for (const end = Date.now() + 15_000; Date.now() < end; await p.waitForTimeout(150)) {
          const [text, kind] = await status();
          if (done.test(text)) return;
          if (/bad/.test(kind) && text) { console.log(`  (app báo: "${text}", bấm lại)`); break; }
          const w = popups.shift();
          if (!w) continue;
          last = w;
          const target = w.getByText(/^(Connect|Switch Chain|Sign)$/).last();
          try {
            await target.waitFor({ timeout: 6000 });
            await w.waitForTimeout(800);
            const name = (await target.innerText()).toLowerCase().replace(" ", "-");
            if (shots) await w.screenshot({ path: join(shots, `unisat-${name}.png`) });
            await target.click({ timeout: 3000 });
          } catch { await w.close().catch(() => {}); }   // người dùng cũng sẽ đóng cửa sổ trắng rồi thử lại
        }
        retries++;
      } finally { ctx.off("page", onPage); }
    }
    assert.fail(`Không hoàn tất ${button}: ${await status()}`);
  }
  const errors = [];
  const app = async (page) => {
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(`${URL_}/${page}.html`);
    await p.selectOption("#network", "testnet4");
    return p;
  };
  const says = async (p, id, re) => {
    last = p;
    try { await p.waitForFunction(([i, r]) => new RegExp(r).test(document.getElementById(i).textContent), [id, re.source], { timeout: 12_000 }); }
    catch { assert.match(await p.textContent(`#${id}`), re); }
  };

  const seller = await app("seller");
  await approve(seller, "#connect", "wallet-status", /UniSat: tb1/);
  const pubkey = await seller.evaluate(() => window.unisat.getPublicKey());
  step(`UniSat đã kết nối, testnet4, public key ${pubkey.slice(0, 12)}…`);

  // Một lần bán đã có sẵn (phần pi được kiểm tra trong e2e.mjs), HTLC dùng public key của UniSat
  const PRICE = 20_000;
  async function deal(blocks) {
    const m = toPbm(new Bitmap()), k = keygen();
    const offer = makeOffer({ net: "testnet4", d: hashFile(m), h: hashKey(k), c: encrypt(k, m), claimPubkey: pubkey, priceSat: PRICE, pi: new Uint8Array(1) });
    const lock = makeLock(offer, pubkey, (await net.tip()) + blocks);
    await net.pay(recode(lock.address, "tb", "bcrt"), PRICE);
    await net.mine(1);
    return { offer, lock, k: toHex(k), m: toHex(m) };
  }

  const sale = await deal(50), file = join(dir, "lock.json");
  writeFileSync(file, JSON.stringify(sale.lock));
  await seller.evaluate((s) => localStorage.setItem("zkcp.sales", JSON.stringify([s])), sale);
  await seller.setInputFiles("#lock-file", file);
  await seller.click("#check-lock");
  await says(seller, "claim-status", /điều kiện đều đạt/);
  await approve(seller, "#claim", "claim-status", /Đã gửi claim/);
  await net.mine(1);
  step("UniSat ký claim, node chấp nhận và đưa vào block");

  const lost = await deal(6);
  await net.mine(5);
  const buyer = await app("buyer");
  await buyer.evaluate((x) => localStorage.setItem("zkcp.deals", JSON.stringify([x])), { offer: lost.offer, lock: lost.lock });
  await buyer.reload();
  await buyer.selectOption("#deals", { index: 1 });
  await buyer.click("#check");
  await says(buyer, "result-status", /Đã đến hạn/);
  await approve(buyer, "#refund", "result-status", /Đã gửi refund/);
  step("UniSat ký refund, node chấp nhận");
  console.log(`Số lần phải bấm lại: ${retries}`);
  assert.deepEqual(errors, []);
} catch (e) {
  if (last && !last.isClosed()) {
    console.log("Dừng ở:", last.url(), "|", (await last.innerText("body")).replace(/\s+/g, " ").slice(0, 600));
    if (shots) await last.screenshot({ path: join(shots, "unisat-stop.png") });
  }
  throw e;
} finally {
  await ctx?.close();
  server.kill();
  execFileSync("docker", ["rm", "-f", "-v", NAME], { stdio: "ignore" });
  rmSync(join(root, `.regtest-test-unisat-${RUN}.json`), { force: true });
  rmSync(dir, { recursive: true, force: true });
}
