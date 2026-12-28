// Mọi câu tiếng Việt mà người dùng có thể thấy đều phải có bản tiếng Anh và tiếng Trung.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { MESSAGES } from "../src/messages.js";

const root = new URL("..", import.meta.url), read = (path) => readFileSync(new URL(path, root), "utf8"), VI = /[À-ÖØ-öø-ỹ]/;
const list = (dir, end) => readdirSync(new URL(dir, root)).filter((x) => x.endsWith(end)).map((x) => dir + x);

const HOLE = /\$\{((?:[^{}]|\{[^{}]*\})*)\}/g;
const TOKEN = /\/\/[^\n]*|\/\*[^]*?\*\/|"(?:[^"\\\n]|\\.)*"|(\bt)?`((?:\$\{(?:[^{}]|\{[^{}]*\})*\}|[^`\\]|\\.)*)`/g;
/** Các câu trong mã JS: mọi t`...`, và mọi chuỗi có dấu tiếng Việt (trừ chú thích và console). */
function inCode(code) {
  const found = [];
  for (const [token, tagged, body] of code.replace(/console\.log\(.*\)/g, "").matchAll(TOKEN)) {
    if (token[0] === "/") continue;
    if (token[0] === '"') { if (VI.test(token)) found.push(JSON.parse(token)); continue; }
    let i = 0;
    const key = body.replace(HOLE, () => `{${i++}}`).replaceAll("\\n", "\n");
    if (tagged || VI.test(key)) found.push(key);
    for (const [, inside] of body.matchAll(HOLE)) found.push(...inCode(inside));
  }
  return found;
}
const inPage = (html) => [...html.matchAll(/>([^<]+)<|(?:title|aria-label|placeholder)="([^"]*)"/g)].map((x) => (x[1] ?? x[2]).trim());

const code = [...list("src/", ".js"), ...list("src/core/", ".js"), "storage.mjs", "server.mjs"].filter((x) => !/messages|i18n/.test(x)).flatMap((x) => inCode(read(x)));
const pages = list("public/", ".html").flatMap((x) => inPage(read(x)));
const used = new Set([...code, "Ngôn ngữ", ...pages.filter((x) => VI.test(x) || Object.hasOwn(MESSAGES, x))]);

test("không thiếu và không thừa câu nào trong bảng dịch", () => {
  assert.ok(used.size > 150, `chỉ tìm thấy ${used.size} câu`);
  assert.deepEqual([...used].filter((x) => !Object.hasOwn(MESSAGES, x)), [], "chưa dịch");
  assert.deepEqual(Object.keys(MESSAGES).filter((x) => !used.has(x)), [], "không còn dùng");
});

test("bản dịch đủ hai thứ tiếng, đúng số chỗ điền, không sót tiếng Việt", () => {
  const holes = (x) => (x.match(/\{\d\}/g) ?? []).sort().join();
  for (const [key, list] of Object.entries(MESSAGES)) {
    assert.equal(list.length, 2, key);
    for (const text of list) { assert.ok(text && !VI.test(text), key); assert.equal(holes(text), holes(key), key); }
  }
});
