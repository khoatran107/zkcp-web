// The app throws errors in Vietnamese and translates them when they are shown. The tests read them in English, through the app's own translation.
import assert from "node:assert/strict";
import { setLanguage, tr } from "../src/i18n.js";

setLanguage("en");
export const english = tr;
/** For assert.throws and assert.rejects: checks the English error message. */
export const says = (pattern) => (error) => { assert.match(tr(error.message), pattern); return true; };
