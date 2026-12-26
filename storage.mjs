// Kho tạm trên đĩa để người bán và người mua gửi file cho nhau. Mỗi lần bán là một thư mục <id>/:
//   offer.json, token (SHA256 của token người bán), pi.bin, lock-<sha256>.json
// id = SHA256(offer.json) nên server không thể sửa offer mà người mua không biết. k và ảnh gốc không bao giờ lên đây.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { readLock, readOffer } from "./src/core/deal.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const LIMITS = { piBytes: 48 * 2 ** 20, offerBytes: 16_384, lockBytes: 2048, locks: 10, totalBytes: 5 * 2 ** 30,
  piTtl: DAY, dealTtl: 35 * DAY };                     // hạn refund dài nhất khoảng 30 ngày nên offer và lock giữ 35 ngày

const sha256 = (x) => createHash("sha256").update(x).digest("hex");
const fail = (message, status) => Object.assign(new Error(message), { status });
const valid = (read) => { try { return read(); } catch (e) { throw fail(e.message, 400); } };

export function storage(root, options = {}) {
  const max = { ...LIMITS, ...options.limits }, now = options.now ?? Date.now;
  const uploading = new Map();                         // id -> số byte đã giữ chỗ
  const file = (id, name) => join(root, id, name);
  const ids = () => (existsSync(root) ? readdirSync(root).filter((x) => /^[0-9a-f]{64}$/.test(x)) : []);
  const lockNames = (id) => readdirSync(join(root, id)).filter((x) => /^lock-[0-9a-f]{64}\.json$/.test(x));
  const age = (path) => now() - statSync(path).mtimeMs;

  /** Tính từ lock mới nhất, để người bán còn kịp lấy lock được gửi muộn. */
  const dealExpired = (id) => Math.min(...["offer.json", ...lockNames(id)].map((x) => age(file(id, x)))) > max.dealTtl;
  const hasPi = (id) => existsSync(file(id, "pi.bin")) && age(file(id, "pi.bin")) <= max.piTtl;

  function write(path, data) {                         // ghi file tạm rồi đổi tên, không bao giờ để lộ file dở dang
    const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, path);
  }
  function find(id) {
    if (!/^[0-9a-f]{64}$/.test(id) || !existsSync(file(id, "offer.json")) || dealExpired(id)) throw fail("Không tìm thấy lần bán này, có thể đã hết hạn", 404);
    return id;
  }
  function owned(id, token) {
    find(id);
    if (!timingSafeEqual(Buffer.from(sha256(token ?? ""), "hex"), Buffer.from(readFileSync(file(id, "token"), "utf8"), "hex"))) throw fail("Sai token người bán", 403);
    return id;
  }
  function needSpace(bytes) {
    let used = bytes;
    for (const reserved of uploading.values()) used += reserved;
    for (const id of ids()) for (const x of readdirSync(join(root, id))) if (!x.endsWith(".tmp")) used += statSync(file(id, x)).size;
    if (used > max.totalBytes) throw fail("Kho tạm đã đầy, hãy gửi file trực tiếp", 507);
  }
  const offerOf = (id) => readOffer(readFileSync(file(id, "offer.json"), "utf8"));

  return {
    /** Gọi lại với cùng offer và token thì trả về cùng id, để người bán thử lại được khi mất mạng. */
    create(text, token) {
      if (!/^[0-9a-f]{64}$/.test(token ?? "")) throw fail("Thiếu token người bán", 401);
      if (Buffer.byteLength(text) > max.offerBytes) throw fail("offer.json quá lớn", 413);
      const offer = valid(() => readOffer(text));
      if (JSON.stringify(offer) !== text) throw fail("offer.json không ở dạng chuẩn", 400);
      const id = sha256(text);
      if (existsSync(join(root, id))) {
        if (!existsSync(file(id, "offer.json")) || dealExpired(id)) rmSync(join(root, id), { recursive: true });
        else return owned(id, token);
      }
      needSpace(Buffer.byteLength(text));
      mkdirSync(join(root, id), { recursive: true, mode: 0o700 });
      write(file(id, "token"), sha256(token));
      write(file(id, "offer.json"), text);             // ghi sau cùng: có offer.json tức là đã tạo xong
      return id;
    },
    offer: (id) => readFileSync(file(find(id), "offer.json"), "utf8"),

    async putPi(id, token, size, stream) {
      owned(id, token);
      if (!Number.isSafeInteger(size) || size <= 0) throw fail("Thiếu Content-Length", 411);
      if (size > max.piBytes) throw fail("pi quá lớn", 413);
      if (uploading.has(id)) throw fail("Đang có một lần tải lên khác cho lần bán này", 409);
      needSpace(size);
      uploading.set(id, size);
      const tmp = file(id, `pi.bin.${randomBytes(6).toString("hex")}.tmp`), hash = createHash("sha256"), { piSha256 } = offerOf(id);
      try {
        const out = await open(tmp, "wx", 0o600);
        let got = 0;
        try {
          for await (const chunk of stream) {
            if ((got += chunk.length) > size) throw fail("pi dài hơn Content-Length", 400);
            hash.update(chunk);
            await out.writeFile(chunk);                // ghi tiếp từ vị trí hiện tại, và chờ đĩa
          }
        } finally { await out.close(); }
        if (got !== size) throw fail("pi chưa tải lên đủ", 400);
        if (hash.digest("hex") !== piSha256) throw fail("pi không khớp với piSha256 trong offer.json", 400);
        find(id);                                      // có thể đã bị xóa trong lúc tải lên
        renameSync(tmp, file(id, "pi.bin"));
      } finally { uploading.delete(id); rmSync(tmp, { force: true }); }
    },
    async openPi(id) {
      if (!hasPi(find(id))) throw fail("pi chưa được tải lên hoặc đã hết hạn. Hãy nhờ người bán gửi lại.", 404);
      const handle = await open(file(id, "pi.bin"));
      return { size: (await handle.stat()).size, stream: () => handle.createReadStream(), close: () => handle.close() };
    },

    addLock(id, text) {
      find(id);
      if (Buffer.byteLength(text) > max.lockBytes) throw fail("lock.json quá lớn", 413);
      const data = JSON.stringify(valid(() => readLock(text, [offerOf(id)])).lock), name = `lock-${sha256(data)}.json`, names = lockNames(id);
      if (names.includes(name)) return;
      if (names.length >= max.locks) throw fail("Lần bán này đã nhận quá nhiều lock. Hãy gửi lock.json trực tiếp cho người bán.", 409);
      needSpace(Buffer.byteLength(data));
      write(file(id, name), data);
    },
    locks: (id, token) => lockNames(owned(id, token)).map((x) => JSON.parse(readFileSync(file(id, x), "utf8"))),
    remove(id, token) { rmSync(join(root, owned(id, token)), { recursive: true }); },

    /** Xóa những gì đã hết hạn. Chỉ đụng tới thư mục do kho này tạo. */
    sweep() {
      for (const id of ids()) {
        if (uploading.has(id)) continue;
        if (!existsSync(file(id, "offer.json")) ? age(join(root, id)) > HOUR : dealExpired(id)) { rmSync(join(root, id), { recursive: true }); continue; }
        for (const x of readdirSync(join(root, id))) if (x.endsWith(".tmp") && age(file(id, x)) > HOUR) rmSync(file(id, x));
        if (existsSync(file(id, "pi.bin")) && !hasPi(id)) rmSync(file(id, "pi.bin"));
      }
    },
  };
}

/** Giới hạn số lần gọi mỗi giờ theo khóa (IP). */
export function rateLimit(perHour, now = Date.now) {
  let hits = new Map(), started = now();
  return (key) => {
    if (now() - started > HOUR) { hits = new Map(); started = now(); }
    const n = (hits.get(key) ?? 0) + 1;
    hits.set(key, n);
    if (n > perHour) throw fail("Bạn thao tác quá nhiều, hãy thử lại sau", 429);
  };
}
