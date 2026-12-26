// Blockchain Testnet4 giả trong bộ nhớ, trả lời giống API Esplora. Có thông dịch script và kiểm tra chữ ký, nên giao dịch sai bị từ chối.
// Đây KHÔNG phải luật đồng thuận đầy đủ của Bitcoin: nhánh `regtest` mới chạy cùng HTLC trên Bitcoin Core thật.
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";
import { Transaction } from "@scure/btc-signer";
import { randomBytes } from "node:crypto";
import { equal, fromHex, toHex } from "../src/core/bytes.js";

const reject = (reason) => { throw new Error(reason); };
const truthy = (x) => x.some((b, i) => b !== 0 && !(i === x.length - 1 && b === 0x80));
const number = (x) => x.reduce((n, b, i) => n + b * 256 ** i, 0);      // chỉ cần số dương

/** Chạy script với các lệnh HTLC dùng tới. Lệnh lạ thì từ chối. */
export function runScript(script, stack, tx) {
  const branches = [], pop = () => stack.pop() ?? reject("stack rỗng");
  for (let i = 0; i < script.length;) {
    const op = script[i++], active = branches.every(Boolean);
    if (op >= 1 && op <= 75) { const data = script.slice(i, i + op); i += op; if (active) stack.push(data); continue; }
    if (op === 0x63) { branches.push(active ? truthy(pop()) : false); continue; }
    if (op === 0x67) { branches.push(!branches.pop()); continue; }
    if (op === 0x68) { branches.pop(); continue; }
    if (!active) continue;
    if (op === 0x75) pop();
    else if (op === 0xa8) stack.push(sha256(pop()));
    else if (op === 0x88) { if (!equal(pop(), pop())) reject("Script failed an OP_EQUALVERIFY operation"); }
    else if (op === 0xb1) {
      if (tx.sequence === 0xffffffff || tx.lockTime < number(stack.at(-1) ?? reject("stack rỗng"))) reject("Locktime requirement not satisfied");
    } else if (op === 0xac) {
      const pub = pop(), sig = pop();
      let ok = false;
      if (sig.length) try { ok = secp256k1.verify(sig.slice(0, -1), tx.sighash(sig.at(-1)), pub, { prehash: false, format: "der" }); } catch { /* sai định dạng */ }
      if (sig.length && !ok) reject("Signature must be zero for failed CHECK(MULTI)SIG operation");
      stack.push(Uint8Array.of(...(ok ? [1] : [])));
    } else reject(`Lệnh 0x${op.toString(16)} không được hỗ trợ`);
  }
  if (stack.length !== 1 || !truthy(stack[0])) reject("Script evaluated without error but finished with a false/empty top stack element");
}

export function fakeChain(height = 1000) {
  const txs = [];                                      // { txid, height | null, vin, vout }
  const chain = {
    get tip() { return height; },
    /** Trả tiền vào địa chỉ, như khi ví gửi tiền. */
    pay(address, value) {
      const txid = randomBytes(32).toString("hex");
      txs.push({ txid, height: null, vin: [], vout: [{ scriptpubkey_address: address, value }] });
      return txid;
    },
    mine(blocks = 1) { for (const tx of txs) tx.height ??= height + 1; height += blocks; },
    broadcast(hex) {
      const tx = Transaction.fromRaw(fromHex(hex), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true }), input = tx.getInput(0), id = toHex(input.txid);
      if (tx.inputsLength !== 1) reject("chỉ hỗ trợ một input");
      const coin = txs.find((t) => t.txid === id)?.vout[input.index] ?? reject("bad-txns-inputs-missingorspent");
      if (txs.some((t) => t.vin.some((x) => x.txid === id && x.vout === input.index))) reject("txn-mempool-conflict");
      if (tx.lockTime > height && input.sequence !== 0xffffffff) reject("non-final");
      const stack = [...input.finalScriptWitness], script = stack.pop(), { words } = bech32.decode(coin.scriptpubkey_address);
      if (!equal(sha256(script), bech32.fromWords(words.slice(1)))) reject("Witness program hash mismatch");
      const out = Array.from({ length: tx.outputsLength }, (_, i) => Number(tx.getOutput(i).amount));
      if (out.reduce((a, b) => a + b, 0) >= coin.value) reject("min relay fee not met");
      // Địa chỉ nhận không được dùng tới trong test nên không cần đổi ngược từ script
      const witness = input.finalScriptWitness.map(toHex);
      runScript(script, stack, { lockTime: tx.lockTime, sequence: input.sequence, sighash: (type) => tx.preimageWitnessV0(0, script, type, BigInt(coin.value)) });
      txs.push({ txid: tx.id, height: null, vin: [{ txid: id, vout: input.index, witness }], vout: out.map((value) => ({ value })) });
      return tx.id;
    },
    /** Trả lời một request Esplora: { status, body }. */
    answer(url, method = "GET", body = "") {
      const path = new URL(url).pathname.replace("/testnet4/api", ""), address = /^\/address\/(\w+)\/txs$/.exec(path)?.[1];
      try {
        if (path === "/blocks/tip/height") return { status: 200, body: String(height) };
        if (path === "/tx" && method === "POST") return { status: 200, body: chain.broadcast(body) };
        if (!address) return { status: 404, body: "không có API này" };
        const pays = (t) => t.vout.some((o) => o.scriptpubkey_address === address);
        const found = txs.filter((t) => pays(t) || t.vin.some((i) => pays({ vout: [txs.find((x) => x.txid === i.txid).vout[i.vout]] })));
        return { status: 200, body: JSON.stringify(found.map((t) => ({ txid: t.txid, vin: t.vin, vout: t.vout,
          status: t.height === null ? { confirmed: false } : { confirmed: true, block_height: t.height } }))) };
      } catch (e) { return { status: 400, body: e.message }; }
    },
    /** Dùng trong Node: mọi fetch tới API testnet4 đi vào blockchain giả. */
    install() {
      const real = globalThis.fetch;
      globalThis.fetch = async (url, options = {}) => {
        if (!/\/testnet4\/api\//.test(String(url))) return real(url, options);
        const { status, body } = chain.answer(url, options.method, options.body);
        return new Response(body, { status });
      };
    },
    /** Dùng trong Playwright. */
    route: (context) => context.route(/\/testnet4\/api\//, (route) => {
      const { status, body } = chain.answer(route.request().url(), route.request().method(), route.request().postData() ?? "");
      return route.fulfill({ status, body, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    }),
  };
  return chain;
}
