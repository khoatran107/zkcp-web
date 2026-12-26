// Ví của người dùng. Testnet4: UniSat. Regtest: ví giả lập có cùng các hàm, để cả hai mạng đi qua cùng một đường code.
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { fromHex, toHex } from "./core/bytes.js";
import { chain } from "./core/chain.js";
import { signPsbt } from "./core/devwallet.js";
import { checkPubkey } from "./core/htlc.js";

const CHAIN = "BITCOIN_TESTNET4";

async function unisat() {
  for (let i = 0; !window.unisat && i < 10; i++) await new Promise((r) => setTimeout(r, 100));   // extension nạp hơi trễ
  const u = window.unisat;
  if (!u) throw new Error("Không thấy UniSat. Hãy cài extension UniSat rồi tải lại trang.");
  await u.requestAccounts();
  if ((await u.getChain()).enum !== CHAIN) await u.switchChain(CHAIN);
  if ((await u.getChain()).enum !== CHAIN) throw new Error("Hãy chuyển UniSat sang Bitcoin Testnet4");
  const [address] = await u.getAccounts(), pubkey = (await u.getPublicKey()).toLowerCase();
  checkPubkey(pubkey);
  /** Người dùng có thể đổi tài khoản hoặc mạng trong UniSat sau khi kết nối. */
  async function same(expected) {
    if ((await u.getChain()).enum !== CHAIN) throw new Error("UniSat đang ở mạng khác, hãy chuyển về Testnet4");
    if ((await u.getPublicKey()).toLowerCase() !== expected)
      throw new Error("UniSat đang mở tài khoản khác với tài khoản đã dùng cho HTLC này. Hãy đổi lại đúng tài khoản.");
  }
  return {
    name: "UniSat", address, pubkey,
    async sign(psbt, publicKey) {
      await same(publicKey);
      return u.signPsbt(psbt, { autoFinalized: false, toSignInputs: [{ index: 0, publicKey }] });
    },
    /** Không đọc được số dư thì trả về undefined, để ví tự báo khi trả tiền. */
    async balance() { try { return (await u.getBalance()).total; } catch { return undefined; } },
    async pay(to, sat, feeRate) { await same(pubkey); return u.sendBitcoin(to, sat, { feeRate }); },
  };
}

async function devWallet(role) {
  const slot = `zkcp.devwallet.${role}`, net = chain("regtest");
  let saved = JSON.parse(localStorage.getItem(slot));
  if (!saved) {
    saved = { priv: toHex(secp256k1.utils.randomSecretKey()), address: await net.newAddress() };
    localStorage.setItem(slot, JSON.stringify(saved));
  }
  const pubkey = toHex(secp256k1.getPublicKey(fromHex(saved.priv), true));
  return {
    name: "Ví giả lập", address: saved.address, pubkey,
    async sign(psbt, publicKey) {
      if (publicKey !== pubkey) throw new Error("Ví giả lập này không giữ khóa của HTLC");
      return signPsbt(psbt, saved.priv);
    },
    pay: (to, sat) => net.pay(to, sat),
  };
}

export const connect = (net, role) => (net === "regtest" ? devWallet(role) : unisat());
