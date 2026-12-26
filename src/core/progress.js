// Giao dịch đang ở bước nào, và đến lượt ai. Hàm thuần: nhận dữ liệu đã lưu + tình trạng blockchain, trả về điều cần nói với người dùng.
import { claimProblems } from "./deal.js";
import { extractKey, network } from "./htlc.js";

export const STEPS = ["Người bán gửi link", "Người mua kiểm tra và khóa tiền", "Người bán nhận tiền", "Người mua nhận ảnh"];
const SETTLE = 120_000;                                // giao dịch vừa gửi có thể chưa hiện ngay trên máy chủ đọc blockchain

export function waitText(net, blocks) {
  if (net === "regtest") return `${blocks} block`;
  const hours = Math.round(blocks / 6);
  return hours < 1 ? "chưa tới 1 giờ" : hours < 48 ? `khoảng ${hours} giờ` : `khoảng ${Math.round(hours / 24)} ngày`;
}
const confirmText = (net) => (net === "regtest" ? "Trên regtest, hãy bấm Đào block ở cuối trang." : "Thường mất khoảng 10 phút.");

/** turn: "me" | "seller" | "buyer" | "chain" | "done" | "stopped". step: 1-4, hoặc 5 khi đã xong cả bốn bước. */
const at = (code, step, turn, label, text, more) => ({ code, step, turn, label, text, ...more });

/** found = [{ lock, state }], hoặc null khi chưa đọc được blockchain. */
export function sellerProgress(sale, found, now = Date.now()) {
  const { offer } = sale, net = offer.network;
  if (!sale.locks?.length) {
    if (sale.manual) return at("send-files", 2, "buyer", "chờ người mua", "Hãy gửi hai file và mã ảnh cho người mua. Khi họ gửi lại lock.json, chọn file đó ở bên dưới.");
    if (sale.removed) return at("removed", 1, "stopped", "đã ngừng bán", "Lần bán này không còn trên server, nên link cũ không dùng được nữa.");
    if (!sale.sharedAt) return at("no-link", 1, "me", "chưa có link", "Lần bán này chưa có link. Hãy tải lên để lấy link gửi cho người mua.");
    if (sale.expiresAt <= now) return at("expired", 1, "me", "link hết hạn", "Link đã hết hạn mà chưa có ai mua. Hãy tạo link mới nếu bạn vẫn muốn bán.");
    return at("send-link", 2, "buyer", "chờ người mua", "Hãy gửi link và mã ảnh cho người mua. Khi họ khóa tiền, trang này tự báo cho bạn.");
  }
  if (!found) return at("loading", 2, "chain", "đang kiểm tra", "Đang xem tình trạng trên blockchain...");
  const kindOf = ({ lock, state }) => {
    const funding = state.fundings[0], sent = sale.claims?.[lock.address];
    if (!funding) return "empty";
    if (funding.spend) return !extractKey(funding.spend.witness, offer.h) ? "refunded" : funding.spend.confirmations ? "claimed" : "claiming";
    if (sent && now - sent.at < SETTLE) return "claiming";
    if (!claimProblems(offer, lock, state).length) return "ready";
    return state.tip + network(net).claimMargin >= lock.refundHeight ? "late" : "confirming";
  };
  // Ai có link cũng gửi được lock, nên chọn cái đáng quan tâm nhất chứ không phải cái đầu tiên
  const order = ["ready", "confirming", "claiming", "claimed", "late", "empty", "refunded"];
  const best = found.map((x) => ({ ...x, kind: kindOf(x) })).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0], more = { best };
  switch (best.kind) {
    case "ready": return at("ready", 3, "me", "nhận tiền", "Người mua đã khóa tiền. Bấm nút bên dưới để nhận; chìa khóa mở ảnh sẽ tự động đến tay họ.", more);
    case "confirming": return at("confirming", 2, "chain", "chờ xác nhận", `Người mua đã gửi tiền, đang chờ 1 xác nhận. ${confirmText(net)}`, more);
    case "claiming": return at("claiming", 4, "chain", "đang nhận tiền", `Đã gửi giao dịch nhận tiền, đang chờ xác nhận. ${confirmText(net)}`, more);
    case "claimed": return at("claimed", 5, "done", "đã bán", "Bạn đã nhận tiền, và người mua đã mở được ảnh.", more);
    case "late": return at("late", 3, "stopped", "quá hạn", "Đã quá sát hạn hoàn tiền nên nhận lúc này không an toàn. Người mua sẽ lấy lại tiền, còn ảnh của bạn vẫn được giữ kín.", more);
    case "empty": return at("paying", 2, "buyer", "người mua đang trả tiền", "Người mua đã chuẩn bị xong và đang trả tiền.", more);
    default: return at("refunded", 3, "stopped", "đã hoàn tiền", "Người mua đã lấy lại tiền. Ảnh của bạn vẫn được giữ kín.", more);
  }
}

export function buyerProgress(deal, state, now = Date.now()) {
  const { offer, lock } = deal, net = offer.network;
  if (deal.image) return at("received", 5, "done", "đã nhận ảnh", "Bạn đã nhận được ảnh.");
  const pay = at("pay", 2, "me", "chưa trả tiền", "Ảnh đúng là ảnh bạn muốn. Bây giờ bạn có thể khóa tiền để mua.");
  if (!lock) return pay;
  if (!state) return at("loading", 2, "chain", "đang kiểm tra", "Đang xem tình trạng trên blockchain...");
  const claimed = state.fundings.find((f) => f.spend && extractKey(f.spend.witness, offer.h)), funding = state.fundings[0];
  if (claimed) return at("claimed", 4, "me", "nhận ảnh", "Người bán đã nhận tiền, đang mở ảnh...", { claimed });
  if (!funding) return deal.payTxid ? at("sent", 2, "chain", "đã gửi tiền", "Đã gửi tiền, đang chờ mạng Bitcoin ghi nhận.") : pay;
  if (funding.spend) return at("refunded", 3, "stopped", "đã hoàn tiền", "Bạn đã lấy lại tiền. Giao dịch này kết thúc.", { funding });
  if (deal.refund && now - deal.refund.at < SETTLE) return at("refunding", 3, "chain", "đang hoàn tiền", "Đã gửi giao dịch lấy lại tiền.", { funding });
  if (state.tip >= lock.refundHeight) return at("refundable", 3, "me", "lấy lại tiền", "Người bán đã không nhận tiền đúng hạn. Bạn có thể lấy lại tiền ngay bây giờ.", { funding });
  const left = waitText(net, lock.refundHeight - state.tip);
  if (!funding.confirmations) return at("confirming", 2, "chain", "chờ xác nhận", `Đã khóa tiền, đang chờ 1 xác nhận. ${confirmText(net)}`, { funding });
  return at("waiting", 3, "seller", "chờ người bán", `Tiền đã khóa xong. Khi người bán nhận tiền, ảnh sẽ tự hiện ở đây. Nếu họ không nhận, bạn lấy lại được tiền sau ${left}.`, { funding });
}
