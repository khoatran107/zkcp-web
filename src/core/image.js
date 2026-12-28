// An 88x88 black-and-white image, 1 bit per pixel. m is a complete PBM (P4) file: 9 header bytes + 968 image bytes = 977 bytes.
import { concat, utf8 } from "./bytes.js";

export const SIZE = 88;


export class Bitmap {
  constructor(width = SIZE, height = SIZE, bits) {
    this.width = width; this.height = height; this.row = Math.ceil(width / 8);
    this.bits = bits ?? new Uint8Array(this.row * height);
    if (this.bits.length !== this.row * height) throw new Error("Kích thước ảnh không khớp dữ liệu");
  }
  get(x, y) { return (this.bits[y * this.row + (x >> 3)] >> (7 - (x & 7))) & 1; }
  set(x, y, on) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = y * this.row + (x >> 3), bit = 0x80 >> (x & 7);
    if (on) this.bits[i] |= bit; else this.bits[i] &= ~bit;
  }
}

export const toPbm = (bitmap) => concat(utf8(`P4\n${bitmap.width} ${bitmap.height}\n`), bitmap.bits);

export function fromPbm(data) {
  const head = /^P4\s(\d{1,4})\s(\d{1,4})\s/.exec(String.fromCharCode(...data.slice(0, 16)));
  if (!head) throw new Error("Không phải ảnh PBM (P4)");
  return new Bitmap(+head[1], +head[2], data.slice(head[0].length));
}
export const PBM_BYTES = toPbm(new Bitmap()).length;

