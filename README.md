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
| 1 | Bán | Vẽ ảnh, tạo k, c, h, d, pi. Gửi `offer.json` và `pi.bin`. Công bố d | |
| 2 | Mua | Nhập d, kiểm tra pi, tạo HTLC, gửi `lock.json`, trả tiền | UniSat `sendBitcoin` |
| 3 | Bán | Nhập `lock.json`, app kiểm tra HTLC, claim bằng k | UniSat `signPsbt` |
| 4 | Mua | Đọc k trên blockchain, giải mã, xem ảnh. Nếu quá hạn thì refund | UniSat `signPsbt` |

- `m` là file PBM (P4) 977 byte. `d = Poseidon(m)`, `h = SHA256(k)`, `c = m + keystream(k)`, giống `zkcp_poseidon_demo.py`.
- PSBT gửi cho UniSat không chứa k. App nhận chữ ký về, tự kiểm tra, rồi mới ghép k.
- Dữ liệu (k, ảnh, lock) nằm trong localStorage. Xóa dữ liệu trình duyệt trước khi claim là mất k.
- Testnet4 đọc và gửi giao dịch qua blockstream.info, dự phòng là mempool.space (sửa ở `NETWORKS` trong `htlc.js`).
- Regtest dùng ví giả lập vì UniSat không có mạng này.

## Mã nguồn

- `src/core/`: `field` (Poseidon), `cipher`, `zkboo` (prove/verify), `htlc` (script, PSBT), `deal` (offer/lock), `chain` (đọc blockchain)
- `src/`: `paint`, `seller`, `buyer`, `wallet` (UniSat), `ui` (khung xem 90x90), `worker`

## Test

    npm test              # lõi mật mã, gian lận, HTLC trên node regtest thật
    npm run test:python   # Python kiểm tra pi của JS và ngược lại
    npm run test:e2e      # cả quy trình trên Chromium
    node test/unisat.mjs <thư mục extension UniSat đã giải nén>

Test UniSat dùng extension thật để ký, nhưng tự trả lời thay API của server UniSat vì server chặn trình duyệt tự động.
