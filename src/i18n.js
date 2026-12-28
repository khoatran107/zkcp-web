// Ba ngôn ngữ. Câu tiếng Việt viết thẳng trong mã, và cũng là khóa để tra bảng dịch (messages.js).
//   t`Nhận ${x}`  dịch ngay một câu của giao diện
//   tr(text)      dịch một câu đã dựng sẵn: lỗi, tiến độ, và những thứ do src/core hay server viết ra
import { MESSAGES } from "./messages.js";

const SLOT = "zkcp.lang", LANGS = [["vi", "Tiếng Việt", "VI", "vi-VN"], ["en", "English", "EN", "en-US"], ["zh", "简体中文", "中", "zh-CN"]];
let lang = "vi";
const locale = () => LANGS.find(([id]) => id === lang)[3];
const lookup = (key) => MESSAGES[key]?.[lang === "en" ? 0 : 1] ?? key, fill = (text, args) => text.replace(/\{(\d)\}/g, (_, i) => args[i]);

export function t(strings, ...args) {
  const key = strings.reduce((all, s, i) => `${all}{${i - 1}}${s}`);
  return fill(lang === "vi" ? key : lookup(key), args);
}

let patterns = null;                                   // những câu có {0}, dưới dạng biểu thức chính quy
export function tr(text) {
  if (lang === "vi" || typeof text !== "string") return text;
  if (Object.hasOwn(MESSAGES, text)) return lookup(text);
  patterns ??= Object.keys(MESSAGES).filter((key) => key.includes("{0}"))
    .map((key) => [key, new RegExp(`^${key.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\d\}/g, "([^]+)")}$`)]);
  for (const [key, pattern] of patterns) {
    const args = pattern.exec(text)?.slice(1);
    if (args) return fill(lookup(key), args.map((x) => x.split("; ").map(tr).join("; ")));   // phần điền vào cũng có thể là câu cần dịch
  }
  return text;
}

export const number = (n) => n.toLocaleString(locale());
export const clock = (at) => new Date(at).toLocaleTimeString(locale());
export const dateTime = (at) => new Date(at).toLocaleString(locale(), { day: "2-digit", month: lang === "en" ? "short" : "2-digit", hour: "2-digit", minute: "2-digit" });

/** Đã chọn thì theo lựa chọn đó. Chưa thì theo trình duyệt: có tiếng Việt trong danh sách là dùng tiếng Việt. */
function preferred() {
  const saved = localStorage.getItem(SLOT), wanted = navigator.languages.map((x) => x.slice(0, 2).toLowerCase());
  const known = (id) => LANGS.some(([x]) => x === id);
  return known(saved) ? saved : wanted.includes("vi") ? "vi" : wanted.find(known) ?? "en";
}

/** Dịch chữ có sẵn trong HTML và gắn nút đổi ngôn ngữ. Không tải lại trang, vì pi (36 MB) chỉ nằm trong bộ nhớ. */
export function startLanguages() {
  const spots = [], walk = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode, text = node.data, key = text.trim();
    if (Object.hasOwn(MESSAGES, key)) spots.push(() => { node.data = text.replace(key, () => tr(key)); });
  }
  for (const name of ["title", "aria-label"]) for (const el of document.querySelectorAll(`[${name}]`)) {
    const key = el.getAttribute(name);
    spots.push(() => el.setAttribute(name, tr(key)));
  }
  const box = document.createElement("label"), now = document.createElement("span"), select = document.createElement("select");
  box.className = "lang"; select.id = "lang";
  select.append(...LANGS.map(([id, name]) => new Option(name, id)));
  box.append(now, select);
  document.querySelector(".wallet").insertBefore(box, document.getElementById("connect"));
  const use = (id) => {
    lang = select.value = id;
    now.textContent = LANGS.find(([x]) => x === id)[2];
    document.documentElement.lang = locale();
    select.setAttribute("aria-label", t`Ngôn ngữ`);
    for (const apply of spots) apply();
  };
  use(preferred());
  select.addEventListener("change", () => { localStorage.setItem(SLOT, select.value); use(select.value); window.dispatchEvent(new Event("lang")); });
  document.documentElement.dataset.ready = "";
}
