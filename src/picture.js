// Đổi qua lại giữa ảnh thường (PNG, JPG...) và ảnh trắng đen 88x88 của giao thức.
import { Bitmap, SIZE, fromPbm } from "./core/image.js";

/** PBM thì đọc nguyên vẹn. Ảnh khác thì thu vừa khung trên nền trắng rồi rải chấm (Floyd-Steinberg) cho giống ảnh xám. */
export async function fileToBitmap(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x34) return fromPbm(bytes);      // "P4"
  let source;
  try { source = await createImageBitmap(file); } catch { throw new Error("Không đọc được file này. Hãy chọn ảnh PNG, JPG hoặc PBM."); }
  const canvas = new OffscreenCanvas(SIZE, SIZE), ctx = canvas.getContext("2d"), scale = Math.min(SIZE / source.width, SIZE / source.height);
  const w = Math.max(1, Math.round(source.width * scale)), h = Math.max(1, Math.round(source.height * scale));
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingEnabled = source.width !== w || source.height !== h; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, (SIZE - w) >> 1, (SIZE - h) >> 1, w, h);
  return dither(ctx.getImageData(0, 0, SIZE, SIZE).data);
}

export function dither(rgba) {
  const gray = Float32Array.from({ length: SIZE * SIZE }, (_, i) => 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]), out = new Bitmap();
  const spread = (x, y, e) => { if (x >= 0 && x < SIZE && y < SIZE) gray[y * SIZE + x] += e; };
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const v = gray[y * SIZE + x], black = v < 128, e = v - (black ? 0 : 255);
    out.set(x, y, black);
    spread(x + 1, y, e * 7 / 16); spread(x - 1, y + 1, e * 3 / 16); spread(x, y + 1, e * 5 / 16); spread(x + 1, y + 1, e / 16);
  }
  return out;
}

/** PNG phóng to 8 lần, mỗi điểm vẫn sắc nét, để mở được trên mọi máy. */
export async function bitmapToPng(bitmap, scale = 8) {
  const canvas = new OffscreenCanvas(bitmap.width * scale, bitmap.height * scale), ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.fillStyle = "#000";
  for (let y = 0; y < bitmap.height; y++) for (let x = 0; x < bitmap.width; x++) if (bitmap.get(x, y)) ctx.fillRect(x * scale, y * scale, scale, scale);
  return canvas.convertToBlob({ type: "image/png" });
}
