// Phần ký của ví giả lập, chỉ dùng trên regtest (UniSat không có mạng này).
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { SigHash, Transaction } from "@scure/btc-signer";
import { concat, fromHex, toHex } from "./bytes.js";

export function signPsbt(psbtHex, priv) {
  const tx = Transaction.fromPSBT(fromHex(psbtHex), { allowUnknownInputs: true }), key = fromHex(priv, 32);
  const { witnessScript, witnessUtxo } = tx.getInput(0);
  const der = secp256k1.sign(tx.preimageWitnessV0(0, witnessScript, SigHash.ALL, witnessUtxo.amount), key, { prehash: false, format: "der" });
  tx.updateInput(0, { partialSig: [[secp256k1.getPublicKey(key, true), concat(der, [SigHash.ALL])]] }, true);
  return toHex(tx.toPSBT());
}
