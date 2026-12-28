# ZKCP web: mua bán ảnh 88x88 bằng Bitcoin HTLC, ký bằng UniSat

Bản demo để học, chỉ chạy trên Bitcoin Testnet4 với ví UniSat. Bản chạy trên regtest (node riêng, không cần ví hay coin) nằm ở nhánh `regtest`.

## Chạy

    npm install
    npm start          # http://127.0.0.1:5173

Mở từ máy khác: `ssh -L 5173:127.0.0.1:5173 vm`, rồi vào http://127.0.0.1:5173 trên trình duyệt có UniSat.

## Quy trình

| Bước | Ai | Việc | Ký bằng |
|---|---|---|---|
| 1 | Bán | Vẽ ảnh, đặt giá, bấm "Tạo link bán" (tạo k, c, h, d, pi rồi tải lên). Gửi link, và công bố mã ảnh (d) ở kênh khác | |
| 2 | Mua | Mở link, nhập mã ảnh, kiểm tra pi, bấm "Khóa tiền" (tạo HTLC, gửi lock cho người bán, rồi trả tiền) | UniSat `sendBitcoin` |
| 3 | Bán | Trang tự báo khi tiền đã vào HTLC và đủ điều kiện. Bấm "Nhận tiền" (claim bằng k) | UniSat `signPsbt` |
| 4 | Mua | Trang tự đọc k trên blockchain rồi mở ảnh. Nếu quá hạn thì hiện nút "Lấy lại tiền" (refund) | UniSat `signPsbt` |

- `m` là file PBM (P4) 977 byte. `d = Poseidon(m)`, `h = SHA256(k)`, `c = m + keystream(k)`, giống `zkcp_poseidon_demo.py`.
- Hai trang dùng chung một thanh bốn bước, luôn ghi rõ đến lượt ai, và tự cập nhật từ blockchain (`src/core/progress.js`). Đóng trang rồi mở lại thì làm tiếp từ chỗ cũ.
- Không dùng server cũng được: người bán chọn "Chỉ tạo file" và gửi `offer.json`, `pi.bin`; người mua gửi lại `lock.json`.
- Giao diện có tiếng Việt, Anh, Trung (nút ở góc phải thanh trên cùng). Lần đầu thì theo ngôn ngữ của trình duyệt, sau đó nhớ lựa chọn.
- Người bán chọn khoảng an toàn khi tạo offer (`claimMargin`, 1 đến 144 block, mặc định 6): gần hạn refund hơn mức đó thì trang không cho claim. Hạn refund của người mua phải dài hơn nó ít nhất 4 block.
- PSBT gửi cho UniSat không chứa k. App nhận chữ ký về, tự kiểm tra, rồi mới ghép k.
- Dữ liệu (k, ảnh, lock) nằm trong localStorage. Xóa dữ liệu trình duyệt trước khi claim là mất k.
- Testnet4 đọc và gửi giao dịch qua blockstream.info, dự phòng là mempool.space (sửa ở `NETWORKS` trong `htlc.js`).

## Kho tạm

Server giữ file trong `data/deals/` (đổi bằng `DATA_DIR`) để hai bên không cần online cùng lúc.

- pi được giữ 1 ngày; offer và lock 35 ngày, vì hạn refund có thể tới khoảng 30 ngày. Tối đa 5 GB, 48 MB mỗi pi, 10 lock mỗi lần bán (sửa ở `LIMITS` trong `storage.mjs`).
- Link là `buyer.html#<id>` với `id = SHA256(offer.json)`, nên server không thể sửa giá hay khóa nhận tiền. Ai có link đều tải được offer và pi.
- k, ảnh gốc và khóa ví không bao giờ được tải lên. Kho tạm hỏng hoặc sửa file thì chỉ làm chậm giao dịch; lock được lưu cả ở máy hai bên. Nhưng server này cũng phục vụ mã của trang, nên vẫn phải tin người chạy nó (hoặc tự chạy bản của mình).
- d phải lấy từ nguồn khác với link: offer chỉ chứng minh ảnh khớp với d ghi trong chính nó.

## Đưa lên server

Cần Docker, một tên miền trỏ về IP của server, và cổng 80, 443 đang trống và mở ra ngoài.

    cp .env.example .env            # sửa DOMAIN thành tên miền của bạn
    docker compose up -d --build    # chạy lại lệnh này sau mỗi lần git pull
    docker compose logs -f          # xem log

- `app` chạy `server.mjs`, không mở cổng ra ngoài. `caddy` nhận 80/443, tự xin và gia hạn chứng chỉ HTTPS.
- File của kho tạm nằm trong volume `deals`, còn nguyên khi khởi động lại hay build lại. `docker compose down -v` sẽ xóa cả volume này.
- Dùng reverse proxy khác thay cho Caddy: phải có HTTPS, giữ nguyên header `Host`, ghi IP thật vào cuối `X-Forwarded-For`, cho phép body 48 MB, và app chạy với `TRUST_PROXY=1`.

## Mã nguồn

- `server.mjs`: phục vụ trang, API kho tạm. `storage.mjs`: lưu file, hạn dùng, giới hạn
- `src/core/`: `field` (Poseidon), `cipher`, `zkboo` (prove/verify), `htlc` (script, PSBT), `deal` (offer/lock), `chain` (đọc blockchain), `progress` (đang ở bước nào, đến lượt ai)
- `src/`: `paint`, `seller`, `buyer`, `wallet` (UniSat), `ui` (khung xem 88x88), `transfer` (gửi file qua kho tạm), `picture` (đổi PNG, JPG sang 88x88 và ngược lại), `i18n` và `messages` (đổi ngôn ngữ, bảng dịch), `home` (trang chủ), `worker`

Câu chữ viết bằng tiếng Việt ngay trong mã, bản dịch Anh và Trung nằm ở `src/messages.js`. Sửa hay thêm câu nào thì sửa cả ở đó; `test/i18n.test.mjs` báo câu thiếu và câu thừa.

## Test

    npm test              # lõi mật mã, gian lận, kho tạm, HTLC
    npm run test:python   # Python kiểm tra pi của JS và ngược lại
    npm run test:e2e      # cả quy trình trên Chromium, với ví UniSat giả
    node test/unisat.mjs <thư mục extension UniSat đã giải nén>

Các test này dùng một blockchain Testnet4 giả (`test/fake-chain.mjs`): có thông dịch script và kiểm tra chữ ký, nhưng không phải Bitcoin Core.
Sửa `htlc.js` hoặc `deal.js` thì nên chạy thêm test ở nhánh `regtest`: ở đó HTLC chạy trên node thật.

Test UniSat dùng extension thật để ký, nhưng tự trả lời thay API của server UniSat vì server chặn trình duyệt tự động.
