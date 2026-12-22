/**
 * App language: Indonesian or English, chosen in "Koneksi dan stream" (or on
 * the connect screen) and kept on this phone.
 *
 * In a component: `const t = useT()`, so it re-renders when the language
 * changes. `tr` is for code outside components (alerts, notes); its result
 * must not be stored. Forgetting the hook is a lint error (no global `t`).
 */
import { useCallback, useSyncExternalStore } from "react";
import * as SecureStore from "expo-secure-store";
import { cleanLang, translate } from "./i18nmath";

const STORE = "pcremote.lang";

function readStored() {
  try {
    // Synchronous on purpose: the first frame is already in the right language.
    return cleanLang(SecureStore.getItem(STORE));
  } catch {
    return "id";
  }
}

let lang = readStored();
const listeners = new Set();

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getLang() {
  return lang;
}

export function setLang(next) {
  const v = cleanLang(next);
  if (v === lang) return;
  lang = v;
  SecureStore.setItemAsync(STORE, v).catch(() => {});
  for (const fn of [...listeners]) fn();
}

export function useLang() {
  return useSyncExternalStore(subscribe, getLang);
}

export function tr(text, vars) {
  return translate(lang, text, vars);
}

export function useT() {
  const l = useLang();
  return useCallback((text, vars) => translate(l, text, vars), [l]);
}
