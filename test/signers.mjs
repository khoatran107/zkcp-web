import { secp256k1 } from "@noble/curves/secp256k1.js";
import * as bitcoin from "bitcoinjs-lib";
import { SigHash, Transaction } from "@scure/btc-signer";
import { concat, fromHex, toHex } from "../src/core/bytes.js";

export function newKey() {
  const priv = secp256k1.utils.randomSecretKey();
  return { priv: toHex(priv), pub: toHex(secp256k1.getPublicKey(priv, true)) };
}
export const addressOf = (key) => bitcoin.payments.p2wpkh({ pubkey: Buffer.from(key.pub, "hex"), network: bitcoin.networks.testnet }).address;

/** Signs whether or not the key belongs to the script, to try fraudulent transactions. */
export function signAnyway(psbtHex, key) {
  const tx = Transaction.fromPSBT(fromHex(psbtHex), { allowUnknownInputs: true }), { witnessScript, witnessUtxo } = tx.getInput(0);
  const der = secp256k1.sign(tx.preimageWitnessV0(0, witnessScript, SigHash.ALL, witnessUtxo.amount), fromHex(key.priv), { prehash: false, format: "der" });
  tx.updateInput(0, { partialSig: [[fromHex(key.pub), concat(der, [SigHash.ALL])]] }, true);
  return toHex(tx.toPSBT());
}

/** Signs the way UniSat does for non-Taproot inputs: Psbt.fromHex -> signInput -> toHex. */
export function signAsUnisat(psbtHex, key) {
  const psbt = bitcoin.Psbt.fromHex(psbtHex, { network: bitcoin.networks.testnet });
  psbt.signInput(0, { publicKey: Buffer.from(key.pub, "hex"),
    sign: (hash) => Buffer.from(secp256k1.sign(hash, Buffer.from(key.priv, "hex"), { prehash: false })) });
  return psbt.toHex();
}
