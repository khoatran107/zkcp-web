import { secp256k1 } from "@noble/curves/secp256k1.js";
import * as bitcoin from "bitcoinjs-lib";
import { toHex } from "../src/core/bytes.js";
import { signPsbt } from "../src/core/devwallet.js";

export function newKey() {
  const priv = secp256k1.utils.randomSecretKey();
  return { priv: toHex(priv), pub: toHex(secp256k1.getPublicKey(priv, true)) };
}
export const signAsDevWallet = (psbt, key) => signPsbt(psbt, key.priv);

/** Ký đúng cách UniSat làm với input không phải Taproot: Psbt.fromHex -> signInput -> toHex. */
export function signAsUnisat(psbtHex, key) {
  const psbt = bitcoin.Psbt.fromHex(psbtHex, { network: bitcoin.networks.testnet });
  psbt.signInput(0, { publicKey: Buffer.from(key.pub, "hex"),
    sign: (hash) => Buffer.from(secp256k1.sign(hash, Buffer.from(key.priv, "hex"), { prehash: false })) });
  return psbt.toHex();
}
