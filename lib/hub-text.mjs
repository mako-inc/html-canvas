import { normalize, t } from './i18n.mjs';

const keys = ['title', 'empty', 'name', 'updated', 'frames', 'decisions', 'notes',
  'missing', 'missingHint', 'unread', 'error', 'readError', 'notFound', 'back',
  'settings', 'webhook', 'webhookSet', 'webhookUnset', 'save', 'clear', 'saved', 'cleared', 'saveFailed'];

// The hub page strings come from the shared table in web/i18n.js.
export function hubText(lang) {
  const code = normalize(lang) || 'en';
  return Object.fromEntries([['lang', code], ...keys.map(key => [key, t(code, 'hub.' + key)])]);
}

// Same rule as the viewer: the first supported language, Korean for ko,
// Chinese for zh and English otherwise. Quality values are ignored.
export function acceptLang(header = '') {
  for (const part of String(header).split(',')) {
    const code = normalize(part.split(';')[0]);
    if (code) return code;
  }
  return 'en';
}

// ?lang= wins, then the hub's --lang, then the browser.
export function pickText({ query, lang, acceptLanguage } = {}) {
  return hubText(normalize(query) || normalize(lang) || acceptLang(acceptLanguage));
}
