// 88x88 black-and-white drawing board. Saves itself to localStorage after every stroke (968 bytes, about 1.3 KB as base64).
import { Bitmap, SIZE } from "./core/image.js";
import { $ } from "./ui.js";

const SLOT = "zkcp.paint", SCALE = 6;

export class Paint {
  constructor(onChange = () => {}) {
    this.onChange = onChange; this.undo = [];
    this.canvas = $("paint"); this.canvas.width = this.canvas.height = SIZE * SCALE;
    this.bitmap = this.load() ?? new Bitmap();
    let last = null;
    const at = (e) => {
      const r = this.canvas.getBoundingClientRect();
      return [Math.floor((e.clientX - r.left) / r.width * SIZE), Math.floor((e.clientY - r.top) / r.height * SIZE)];
    };
    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      this.canvas.setPointerCapture(e.pointerId);
      this.remember();
      const p = at(e);
      if ($("tool").value === "fill") { this.fill(...p); this.save(); }
      else { last = p; this.line(p, p); }
      this.draw();
    });
    this.canvas.addEventListener("pointermove", (e) => { if (last) { const p = at(e); this.line(last, p); last = p; this.draw(); } });
    const stop = () => { if (last) { last = null; this.save(); } };
    this.canvas.addEventListener("pointerup", stop);
    this.canvas.addEventListener("pointercancel", stop);
    const edit = (id, change) => $(id).addEventListener("click", () => { this.remember(); change(); this.draw(); this.save(); });
    edit("clear", () => this.bitmap.bits.fill(0));
    edit("invert", () => this.bitmap.bits.forEach((b, i, all) => { all[i] = ~b; }));
    $("undo").addEventListener("click", () => { const bits = this.undo.pop(); if (bits) { this.bitmap.bits.set(bits); this.draw(); this.save(); } });
    document.addEventListener("keydown", (e) => {       // Ctrl+Z, except while typing in an input field
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !e.target.closest("input, textarea") && this.canvas.offsetParent) { e.preventDefault(); $("undo").click(); }
    });
    this.draw();
    onChange(this.bitmap);
  }
  remember() { this.undo.push(this.bitmap.bits.slice()); if (this.undo.length > 50) this.undo.shift(); }
  setBitmap(bitmap) {
    if (bitmap.width !== SIZE || bitmap.height !== SIZE) throw new Error("Ảnh phải có kích thước 88×88");
    this.remember(); this.bitmap = new Bitmap(SIZE, SIZE, bitmap.bits.slice()); this.draw(); this.save();
  }
  line([x0, y0], [x1, y1]) {
    const size = Number($("size").value), on = $("tool").value === "pen", steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(x0 + (x1 - x0) * i / steps) - (size >> 1), y = Math.round(y0 + (y1 - y0) * i / steps) - (size >> 1);
      for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) this.bitmap.set(x + dx, y + dy, on);
    }
  }
  fill(x, y) {
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
    const from = this.bitmap.get(x, y), todo = [[x, y]];
    while (todo.length) {
      const [a, b] = todo.pop();
      if (a < 0 || b < 0 || a >= SIZE || b >= SIZE || this.bitmap.get(a, b) !== from) continue;
      this.bitmap.set(a, b, !from);
      todo.push([a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]);
    }
  }
  draw() {
    const ctx = this.canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.fillStyle = "#000";
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (this.bitmap.get(x, y)) ctx.fillRect(x * SCALE, y * SCALE, SCALE, SCALE);
  }
  save() { localStorage.setItem(SLOT, btoa(String.fromCharCode(...this.bitmap.bits))); this.onChange(this.bitmap); }
  load() {
    try { return new Bitmap(SIZE, SIZE, Uint8Array.from(atob(localStorage.getItem(SLOT)), (c) => c.charCodeAt(0))); }
    catch { return null; }                             // missing or corrupted: start with a blank image
  }
}
