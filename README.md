# ZKCP web: mua bán ảnh 88x88 bằng Bitcoin HTLC, ký bằng UniSat

Bản demo để học, chỉ chạy trên testnet4 và regtest.

## Chạy

    npm install
    npm start          # http://127.0.0.1:5173

Mở từ máy khác: `ssh -L 5173:127.0.0.1:5173 vm`, rồi vào http://127.0.0.1:5173 trên trình duyệt có UniSat.
Regtest cần Docker; lần gọi đầu tiên tự tạo container `zkcp-regtest` (xóa: `docker rm -f -v zkcp-regtest`).

## Quy trình

| Bước | Ai | Việc | Ký bằng |
|---|---|---|---|
| 1 | Bán | Vẽ ảnh, tạo k, c, h, d, pi. Tải lên và gửi link (hoặc gửi `offer.json` và `pi.bin`). Công bố d qua kênh khác | |
| 2 | Mua | Mở link, nhập d, kiểm tra pi, tạo HTLC (lock tự gửi qua server), trả tiền | UniSat `sendBitcoin` |
| 3 | Bán | Chọn lần bán đã chia sẻ (hoặc nhập `lock.json`), app kiểm tra HTLC, claim bằng k | UniSat `signPsbt` |
| 4 | Mua | Đọc k trên blockchain, giải mã, xem ảnh. Nếu quá hạn thì refund | UniSat `signPsbt` |

- `m` là file PBM (P4) 977 byte. `d = Poseidon(m)`, `h = SHA256(k)`, `c = m + keystream(k)`, giống `zkcp_poseidon_demo.py`.
- PSBT gửi cho UniSat không chứa k. App nhận chữ ký về, tự kiểm tra, rồi mới ghép k.
- Dữ liệu (k, ảnh, lock) nằm trong localStorage. Xóa dữ liệu trình duyệt trước khi claim là mất k.
- Testnet4 đọc và gửi giao dịch qua blockstream.info, dự phòng là mempool.space (sửa ở `NETWORKS` trong `htlc.js`).
- Regtest dùng ví giả lập vì UniSat không có mạng này.

## Kho tạm

Server giữ file trong `data/deals/` (đổi bằng `DATA_DIR`) để hai bên không cần online cùng lúc.

- pi được giữ 1 ngày; offer và lock 35 ngày, vì hạn refund có thể tới khoảng 30 ngày. Tối đa 5 GB, 48 MB mỗi pi, 10 lock mỗi lần bán (sửa ở `LIMITS` trong `storage.mjs`).
- Link là `buyer.html#<id>` với `id = SHA256(offer.json)`, nên server không thể sửa giá hay khóa nhận tiền. Ai có link đều tải được offer và pi.
- k, ảnh gốc và khóa ví không bao giờ được tải lên. Kho tạm hỏng hoặc sửa file thì chỉ làm chậm giao dịch; lock được lưu cả ở máy hai bên. Nhưng server này cũng phục vụ mã của trang, nên vẫn phải tin người chạy nó (hoặc tự chạy bản của mình).
- d phải lấy từ nguồn khác với link: offer chỉ chứng minh ảnh khớp với d ghi trong chính nó.

Khi đưa lên mạng công khai: đặt sau reverse proxy có HTTPS (giữ nguyên header `Host`, cho phép body 48 MB), chạy với `REGTEST=0 TRUST_PROXY=1`.

## Mã nguồn

- `server.mjs`: phục vụ trang, API kho tạm, cầu nối regtest. `storage.mjs`: lưu file, hạn dùng, giới hạn
- `src/core/`: `field` (Poseidon), `cipher`, `zkboo` (prove/verify), `htlc` (script, PSBT), `deal` (offer/lock), `chain` (đọc blockchain)
- `src/`: `paint`, `seller`, `buyer`, `wallet` (UniSat), `ui` (khung xem 88x88), `transfer` (gửi file qua kho tạm), `worker`

## Test

    npm test              # lõi mật mã, gian lận, kho tạm, HTLC trên node regtest thật
    npm run test:python   # Python kiểm tra pi của JS và ngược lại
    npm run test:e2e      # cả quy trình trên Chromium
    node test/unisat.mjs <thư mục extension UniSat đã giải nén>

Test UniSat dùng extension thật để ký, nhưng tự trả lời thay API của server UniSat vì server chặn trình duyệt tự động.
