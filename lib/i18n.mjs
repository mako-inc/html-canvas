import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// The viewer and the CLI share one string table: web/i18n.js.
const sandbox = {};
runInNewContext(readFileSync(new URL('../web/i18n.js', import.meta.url), 'utf8'), sandbox);
const i18n = sandbox.__CANVAS_I18N__;

export const languages = [...i18n.languages];
export const normalize = tag => i18n.normalize(tag);
export const t = (lang, key, params) => i18n.t(lang, key, params);

// Read --lang. Unlike browser detection, an explicit choice must be supported.
export function parseLang(value) {
  const lang = languages.find(code => code.toLowerCase() === String(value || '').toLowerCase()) ||
    (normalize(value) && /^(ko|en|zh)([-_][a-z]+)?$/i.test(value) ? normalize(value) : null);
  if (!lang) throw new Error('Expected --lang ' + languages.join('|') + '.');
  return lang;
}

// A language for terminal output when --lang is missing.
export function envLang(env = process.env) {
  const tags = [env.LC_ALL, env.LC_MESSAGES, env.LANG].filter(Boolean);
  return i18n.pick(tags.filter(tag => !/^(C|POSIX)(\.|$)/i.test(tag)));
}

// Library callers keep the original Chinese messages unless the CLI chooses.
let messageLang = 'zh-CN';
export const messageLanguage = () => messageLang;
export function setMessageLanguage(lang) { messageLang = normalize(lang) || messageLang; }
