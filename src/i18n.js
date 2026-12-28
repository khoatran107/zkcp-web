// Three languages. Vietnamese strings are written directly in the code, and are also the keys of the translation table (messages.js).
//   t`Nhận ${x}`  translates an interface string right away
//   tr(text)      translates a finished string: errors, progress, and anything written by src/core or the server
import { MESSAGES } from "./messages.js";

const SLOT = "zkcp.lang", LANGS = [["vi", "Tiếng Việt", "VI", "vi-VN"], ["en", "English", "EN", "en-US"], ["zh", "简体中文", "中", "zh-CN"]];
let lang = "vi";
export const setLanguage = (id) => { lang = id; };
const locale = () => LANGS.find(([id]) => id === lang)[3];
const lookup = (key) => MESSAGES[key]?.[lang === "en" ? 0 : 1] ?? key, fill = (text, args) => text.replace(/\{(\d)\}/g, (_, i) => args[i]);

export function t(strings, ...args) {
  const key = strings.reduce((all, s, i) => `${all}{${i - 1}}${s}`);
  return fill(lang === "vi" ? key : lookup(key), args);
}

let patterns = null;                                   // strings containing {0}, as regular expressions
export function tr(text) {
  if (lang === "vi" || typeof text !== "string") return text;
  if (Object.hasOwn(MESSAGES, text)) return lookup(text);
  patterns ??= Object.keys(MESSAGES).filter((key) => key.includes("{0}"))
    .map((key) => [key, new RegExp(`^${key.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\d\}/g, "([^]+)")}$`)]);
  for (const [key, pattern] of patterns) {
    const args = pattern.exec(text)?.slice(1);
    if (args) return fill(lookup(key), args.map((x) => x.split("; ").map(tr).join("; ")));   // the filled-in parts may need translating too
  }
  return text;
}

export const number = (n) => n.toLocaleString(locale());
export const clock = (at) => new Date(at).toLocaleTimeString(locale());
export const dateTime = (at) => new Date(at).toLocaleString(locale(), { day: "2-digit", month: lang === "en" ? "short" : "2-digit", hour: "2-digit", minute: "2-digit" });

/** Uses the user's choice if there is one. Otherwise follows the browser: Vietnamese if it is anywhere in the browser's language list. */
function preferred() {
  const saved = localStorage.getItem(SLOT), wanted = navigator.languages.map((x) => x.slice(0, 2).toLowerCase());
  const known = (id) => LANGS.some(([x]) => x === id);
  return known(saved) ? saved : wanted.includes("vi") ? "vi" : wanted.find(known) ?? "en";
}

/** Translates the text already in the HTML and wires up the language switch. Does not reload the page, because pi (36 MB) only lives in memory. */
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
    setLanguage(id);
    select.value = id;
    now.textContent = LANGS.find(([x]) => x === id)[2];
    document.documentElement.lang = locale();
    select.setAttribute("aria-label", t`Ngôn ngữ`);
    for (const apply of spots) apply();
  };
  use(preferred());
  select.addEventListener("change", () => { localStorage.setItem(SLOT, select.value); use(select.value); window.dispatchEvent(new Event("lang")); });
  document.documentElement.dataset.ready = "";
}
