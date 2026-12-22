/** Translation core (pure, tested in i18n.test.js). The Indonesian sentence is
 * the key, so a missing translation still reads as a real sentence. */
import { EN } from "./strings.en.js";

export const LANGS = ["id", "en"];
export const LANG_NAMES = { id: "Indonesia", en: "English" };

export function cleanLang(v) {
  return LANGS.includes(v) ? v : "id";
}

/** Fill {name} placeholders; an unknown name stays visible. */
export function fill(text, vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (all, k) => (vars[k] === undefined || vars[k] === null ? all : String(vars[k])));
}

export function translate(lang, text, vars) {
  const s = String(text ?? "");
  if (lang !== "en") return fill(s, vars);
  if (EN[s] !== undefined) return fill(EN[s], vars);
  // Reasons from the PC can end in a technical detail: "ffmpeg berhenti: ...".
  const cut = s.search(/: | \(/);
  const head = cut > 0 ? EN[s.slice(0, cut)] : undefined;
  return head === undefined ? fill(s, vars) : head + s.slice(cut);
}
