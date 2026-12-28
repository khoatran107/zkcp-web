# ZKCP web: mua bán ảnh bằng Bitcoin mà không cần tin nhau

Người bán và người mua trao đổi một ảnh trắng đen 88×88 lấy bitcoin, không cần bên trung gian giữ tiền:

- Người bán chỉ nhận được tiền khi công khai khóa `k` mở ảnh (Bitcoin HTLC).
- Trước khi trả tiền, người mua kiểm tra một bằng chứng không tiết lộ thông tin (ZKBoo) rằng `k` thật sự mở ra đúng ảnh họ muốn.
- Người bán không nhận tiền thì người mua lấy lại được tiền sau thời hạn.

Đây là bản demo để học (*zero-knowledge contingent payment*), chỉ chạy trên **Bitcoin Testnet4** với ví **UniSat**. Phần mật mã tự viết và chưa được kiểm định, không dùng cho tiền thật.

## Chạy trên máy

Cần Node.js 24 trở lên, và Chrome có extension UniSat đã chuyển sang Testnet4.

    npm ci
    npm start          # http://127.0.0.1:5173

Để thử một mình: mở trang bán và trang mua ở hai profile Chrome khác nhau, mỗi profile một ví UniSat. Ví bên mua cần một ít coin Testnet4 lấy từ faucet.

## Quy trình

| Bước | Ai | Việc | Ký bằng |
|---|---|---|---|
| 1 | Bán | Vẽ hoặc mở ảnh, đặt giá, bấm "Tạo link bán" (tạo k, c, h, d, pi rồi tải lên). Gửi link, và công bố mã ảnh (d) ở kênh khác | |
| 2 | Mua | Mở link, nhập mã ảnh, kiểm tra pi, bấm "Khóa tiền" (tạo HTLC, gửi lock cho người bán, rồi trả tiền) | UniSat `sendBitcoin` |
| 3 | Bán | Trang tự báo khi tiền đã vào HTLC và đủ điều kiện. Bấm "Nhận tiền" (claim bằng k) | UniSat `signPsbt` |
| 4 | Mua | Trang tự đọc k trên blockchain rồi mở ảnh. Nếu quá hạn thì hiện nút "Lấy lại tiền" (refund) | UniSat `signPsbt` |

Trang tự cập nhật từ blockchain và luôn ghi rõ đến lượt ai. Đóng trang rồi mở lại thì làm tiếp từ chỗ cũ. Giao diện có tiếng Việt, Anh và Trung.

Không dùng server cũng được: người bán chọn "Chỉ tạo file" và gửi `offer.json`, `pi.bin`; người mua gửi lại `lock.json`.

## Giao thức

| Ký hiệu | Là gì | Ai biết |
|---|---|---|
| `m` | Ảnh, file PBM (P4) 977 byte | Người bán; người mua sau khi mua |
| `k` | Khóa ngẫu nhiên 32 byte, mới cho mỗi lần bán | Người bán; công khai sau khi claim |
| `d` | `Poseidon(m)`, "mã ảnh" | Công khai |
| `h` | `SHA256(k)` | Công khai |
| `c` | `m + keystream(k) mod P`, keystream là Poseidon chạy với bộ đếm | Ai có link |
| `pi` | Bằng chứng: biết `m`, `k` sao cho `SHA256(k) = h`, `Poseidon(m) = d`, `c = Enc_k(m)` | Ai có link |

`pi` dùng ZKBoo với Fiat-Shamir, 137 vòng (xác suất gian lận khoảng 2⁻⁸⁰), nặng khoảng 36 MB, không cần trusted setup.

HTLC là một địa chỉ P2WSH của script (`src/core/htlc.js`):

    OP_IF
        OP_SHA256 <h> OP_EQUALVERIFY <khóa người bán> OP_CHECKSIG             claim
    OP_ELSE
        <hạn hoàn tiền> OP_CLTV OP_DROP <khóa người mua> OP_CHECKSIG         refund
    OP_ENDIF

- **Khoảng an toàn** (`claimMargin`, 1 đến 144 block, mặc định 6, người bán chọn khi tạo offer): gần hạn hoàn tiền hơn mức đó thì trang không cho claim, vì k có thể lộ ra mà giao dịch chưa kịp được xác nhận. Hạn hoàn tiền phải dài hơn nó ít nhất 4 block.
- PSBT gửi cho UniSat không chứa k. App nhận chữ ký về, tự kiểm tra, rồi mới ghép k.
- Blockchain đọc và ghi qua blockstream.info, dự phòng là mempool.space (`NETWORKS` trong `htlc.js`).

## Kho tạm trên server

Server giữ file trong `data/deals/` (đổi bằng `DATA_DIR`) để hai bên không cần online cùng lúc.

- pi được giữ 1 ngày; offer và lock 35 ngày, vì hạn hoàn tiền có thể tới khoảng 30 ngày. Tối đa 5 GB, 48 MB mỗi pi, 10 lock mỗi lần bán (`LIMITS` trong `storage.mjs`).
- Link là `buyer.html#<id>` với `id = SHA256(offer.json)`, nên kho tạm không thể sửa giá hay khóa nhận tiền mà không bị phát hiện.
- k, ảnh gốc và khóa ví không bao giờ được tải lên. Người bán đọc lock và xóa lần bán bằng một token ngẫu nhiên, server chỉ giữ SHA256 của token.

## Giới hạn đã biết

- Sau khi người bán claim, k là công khai: ai có link (tức là có c) đều mở được ảnh. Vì vậy mỗi người mua nên có một link riêng.
- `pi` chỉ chứng minh ảnh khớp với d ghi trong offer. Người mua phải lấy d từ nguồn tin được, khác với chỗ gửi link.
- Server cũng phục vụ mã của trang, nên người dùng phải tin người chạy nó, hoặc tự chạy bản của mình.
- k, ảnh và lock chỉ nằm trong localStorage, chưa có chức năng sao lưu. Người bán xóa dữ liệu trình duyệt trước khi claim là mất k; người mua mất lock thì trang không giúp lấy lại tiền được.
- Chưa có nút tăng phí khi giao dịch bị kẹt.

## Đưa lên server

Cần Docker, một tên miền trỏ về IP của server, và cổng 80, 443 đang trống và mở ra ngoài.

    cp .env.example .env            # sửa DOMAIN thành tên miền của bạn
    docker compose up -d --build    # chạy lại lệnh này sau mỗi lần git pull
    docker compose logs -f          # xem log

- `app` chạy `server.mjs`, không mở cổng ra ngoài. `caddy` nhận 80/443, tự xin và gia hạn chứng chỉ HTTPS.
- File của kho tạm nằm trong volume `deals`, còn nguyên khi khởi động lại hay build lại. `docker compose down -v` sẽ xóa cả volume này.
- Dùng reverse proxy khác thay cho Caddy: phải có HTTPS, giữ nguyên header `Host`, ghi IP thật vào cuối `X-Forwarded-For`, cho phép body 48 MB, và app chạy với `TRUST_PROXY=1`.

## Mã nguồn

    server.mjs            phục vụ trang và API của kho tạm
    storage.mjs           lưu file, phân quyền, hạn dùng, giới hạn
    public/               ba trang HTML và CSS
    src/core/             giao thức, không đụng tới giao diện
      field, cipher         Poseidon, mã hóa, băm ảnh
      zkboo                 tạo và kiểm tra pi
      htlc, deal            script, PSBT, offer.json, lock.json
      chain, progress       đọc blockchain; đang ở bước nào, đến lượt ai
    src/                  giao diện
      seller, buyer, home   ba trang
      ui, paint, picture    phần dùng chung, bảng vẽ, đổi PNG/JPG sang 88×88
      wallet, transfer      UniSat, gửi file qua kho tạm
      i18n, messages        đổi ngôn ngữ, bảng dịch
    test/                 test; reference/ là bản Python gốc của phần mật mã

Câu chữ viết bằng tiếng Việt ngay trong mã, bản dịch nằm ở `src/messages.js`. `test/i18n.test.mjs` báo câu thiếu và câu thừa.

## Test

    npm test              # mật mã, gian lận, kho tạm, HTLC, tiến độ, bản dịch
    npm run test:python   # Python kiểm tra pi của JS và ngược lại
    npm run test:e2e      # cả quy trình trên Chromium, với ví UniSat giả
    node test/unisat.mjs <thư mục extension UniSat đã giải nén>

- `test:e2e` cần Chromium của Playwright, hoặc đặt `CHROMIUM=/usr/bin/google-chrome`. Mất khoảng 2 phút.
- Các test dùng một blockchain Testnet4 giả (`test/fake-chain.mjs`): có thông dịch script và kiểm tra chữ ký, nhưng không phải Bitcoin Core. Nhánh `regtest` chạy cùng HTLC trên node Bitcoin Core thật.
- `unisat.mjs` dùng extension thật để ký, nhưng tự trả lời thay API của server UniSat vì server chặn trình duyệt tự động.
