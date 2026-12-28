// Bitcoin HTLC (P2WSH):
//   IF    SHA256(k) = h  and the seller's signature         (claim)
//   ELSE  refundHeight reached and the buyer's signature    (refund)
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";
import { Address, OutScript, SigHash, Transaction } from "@scure/btc-signer";
import { concat, equal, fromHex, toHex } from "./bytes.js";

// Mainnet is left out on purpose: this is a demo. refundBlocks and claimMargin are only defaults, counted in blocks.
export const NETWORKS = {
  testnet4: { label: "Testnet4", bech32: "tb", refundBlocks: 144, claimMargin: 6,
    apis: ["https://blockstream.info/testnet4/api", "https://mempool.space/testnet4/api"] },
};
for (const n of Object.values(NETWORKS)) Object.assign(n, { pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef });
export const DUST = 546;

export function network(name) {
  if (!Object.hasOwn(NETWORKS, name)) throw new Error("Mạng không được hỗ trợ");
  return NETWORKS[name];
}

export function checkPubkey(hex) {
  const pub = fromHex(hex, 33);
  secp256k1.Point.fromBytes(pub);                      // throws if the point is not on the curve
  return pub;
}

function pushNumber(n) {                               // positive script integer, in its shortest form
  if (!Number.isSafeInteger(n) || n < 17 || n >= 500_000_000) throw new Error("Chiều cao block không hợp lệ");
  const bytes = [];
  for (; n; n = Math.floor(n / 256)) bytes.push(n % 256);
  if (bytes.at(-1) & 0x80) bytes.push(0);
  return Uint8Array.of(bytes.length, ...bytes);
}

/** terms = { network, h, claimPubkey, refundPubkey, refundHeight } (keys and h in hex) */
export function htlc(terms) {
  const OP = { IF: 0x63, ELSE: 0x67, ENDIF: 0x68, DROP: 0x75, EQUALVERIFY: 0x88, SHA256: 0xa8, CHECKSIG: 0xac, CLTV: 0xb1 };
  const script = concat(
    [OP.IF, OP.SHA256, 32], fromHex(terms.h, 32), [OP.EQUALVERIFY, 33], checkPubkey(terms.claimPubkey), [OP.CHECKSIG],
    [OP.ELSE], pushNumber(terms.refundHeight), [OP.CLTV, OP.DROP, 33], checkPubkey(terms.refundPubkey), [OP.CHECKSIG, OP.ENDIF]);
  const program = sha256(script);
  return {
    script,
    scriptPubKey: concat([0x00, 0x20], program),
    address: bech32.encode(network(terms.network).bech32, [0, ...bech32.toWords(program)]),
  };
}

function checkAddress(address, net) {
  try { return OutScript.encode(Address(network(net)).decode(address.trim())); }
  catch { throw new Error(`Địa chỉ nhận không hợp lệ trên ${net}`); }
}

// ---------- Spending the HTLC: the app builds the PSBT, the wallet (UniSat) signs, the app assembles scriptWitness ----------
/** plan = { kind: "claim" | "refund", terms, utxo, destination, feeRate } */
export function planSpend(plan) {
  const { kind, terms, utxo, destination, feeRate } = plan;
  if (kind !== "claim" && kind !== "refund") throw new Error("Loại giao dịch không hợp lệ");
  if (!(feeRate >= 1 && feeRate <= 500)) throw new Error("Mức phí phải từ 1 đến 500 sat/vB");
  const { script, scriptPubKey } = htlc(terms), amount = BigInt(utxo.value), output = checkAddress(destination, terms.network);
  const claim = kind === "claim";
  const build = (fee) => {
    const tx = new Transaction({ version: 2, lockTime: claim ? 0 : terms.refundHeight });
    tx.addInput({ txid: utxo.txid, index: utxo.vout, sequence: claim ? 0xffffffff : 0xfffffffe,
      witnessUtxo: { script: scriptPubKey, amount }, witnessScript: script });
    tx.addOutput({ script: output, amount: amount - fee });
    return tx;
  };
  const sample = build(0n);                            // the longest signature is 72 bytes, used to compute the fee
  sample.updateInput(0, { finalScriptWitness: witness(kind, new Uint8Array(72), new Uint8Array(32), script) }, true);
  const vsize = sample.vsize, fee = Math.ceil(vsize * feeRate);
  if (utxo.value - fee < DUST) throw new Error("Số tiền trong HTLC quá nhỏ so với phí");
  const tx = build(BigInt(fee));
  return { kind, tx, script, amount, vsize, fee, received: utxo.value - fee, txid: tx.id,
    pubkey: claim ? terms.claimPubkey : terms.refundPubkey, h: terms.h, psbt: toHex(tx.toPSBT()) };
}

const witness = (kind, sig, k, script) => (kind === "claim" ? [sig, k, Uint8Array.of(1), script] : [sig, new Uint8Array(), script]);

/** Takes the signature from the PSBT the wallet returned, checks it against the app's OWN transaction, and only then adds k. */
export function finishSpend(plan, signedPsbt, k) {
  const pub = fromHex(plan.pubkey, 33);
  const signed = Transaction.fromPSBT(fromHex(signedPsbt.trim()), { allowUnknownInputs: true });
  const sig = signed.getInput(0).partialSig?.find(([key]) => equal(key, pub))?.[1];
  if (!sig) throw new Error("Ví không trả về chữ ký của public key trong HTLC");
  const sighash = plan.tx.preimageWitnessV0(0, plan.script, SigHash.ALL, plan.amount);
  let ok = false;
  try { ok = sig.at(-1) === SigHash.ALL && secp256k1.verify(sig.slice(0, -1), sighash, pub, { prehash: false, format: "der" }); } catch { /* malformed */ }
  if (!ok) throw new Error("Chữ ký của ví không khớp với giao dịch này");
  if (plan.kind === "claim" && !equal(sha256(k), fromHex(plan.h, 32))) throw new Error("SHA256(k) khác h");
  const tx = plan.tx.clone();
  tx.updateInput(0, { finalScriptWitness: witness(plan.kind, sig, k, plan.script) }, true);
  return toHex(tx.extract());
}

/** Finds k in the witness of the transaction that spent the HTLC. Returns null if it was a refund. */
export function extractKey(witness, h) {
  for (const item of witness) if (item.length === 64 && toHex(sha256(fromHex(item))) === h) return fromHex(item);
  return null;
}
