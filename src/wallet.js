// The user's wallet: the UniSat extension on Testnet4.
import { checkPubkey } from "./core/htlc.js";

const CHAIN = "BITCOIN_TESTNET4";

export async function connect() {
  for (let i = 0; !window.unisat && i < 10; i++) await new Promise((r) => setTimeout(r, 100));   // the extension loads a little late
  const u = window.unisat;
  if (!u) throw new Error("Không thấy UniSat. Hãy cài extension UniSat rồi tải lại trang.");
  await u.requestAccounts();
  if ((await u.getChain()).enum !== CHAIN) await u.switchChain(CHAIN);
  if ((await u.getChain()).enum !== CHAIN) throw new Error("Hãy chuyển UniSat sang Bitcoin Testnet4");
  const [address] = await u.getAccounts(), pubkey = (await u.getPublicKey()).toLowerCase();
  checkPubkey(pubkey);
  /** The user can switch accounts or networks in UniSat after connecting. */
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
    /** Returns undefined if the balance cannot be read, so the wallet itself reports it when paying. */
    async balance() { try { return (await u.getBalance()).total; } catch { return undefined; } },
    async pay(to, sat, feeRate) { await same(pubkey); return u.sendBitcoin(to, sat, { feeRate }); },
  };
}
