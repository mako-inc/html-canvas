import { messageLanguage, t } from './i18n.mjs';

// A code from web/i18n.js lets each viewer show the error in its own language.
export function problem(status, message, params) {
  if (!/^error\./.test(message)) return Object.assign(new Error(message), { status });
  return Object.assign(new Error(t(messageLanguage(), message, params)), { status, code: message, params });
}
const record = obj => !!obj && typeof obj === 'object' && !Array.isArray(obj);
const fail = message => { throw problem(400, message); };
const fraction = n => Number.isFinite(n) && n >= 0 && n <= 1;
const position = n => Number.isFinite(n) && Math.abs(n) <= 1e7;

function validateNotes(notes) {
  if (!Array.isArray(notes) || notes.length > 100) fail('error.notesLimit');
  const ids = new Set();
  return notes.map(note => {
    if (!record(note) || typeof note.id !== 'string' || !note.id || note.id.length > 128 ||
        ids.has(note.id) || !fraction(note.x) || !fraction(note.y) ||
        typeof note.text !== 'string' || !note.text.trim() || note.text.length > 2000) {
      fail('error.noteInvalid');
    }
    const { id, x, y, text } = note;
    ids.add(id);
    return { id, x, y, text };
  });
}

// Whitelist review fields so a patch can never replace a frame's source or identity.
function metadata(value) {
  if (!record(value) || Object.keys(value).some(k => !['status', 'x', 'y', 'notes'].includes(k))) {
    fail('error.reviewInvalid');
  }
  const result = {};
  if ('status' in value) {
    if (!['adopt', 'reject', 'keep'].includes(value.status)) fail('error.statusUnknown');
    result.status = value.status;
  }
  if ('x' in value || 'y' in value) {
    const { x, y } = value;
    if (!(x === null && y === null) && !(position(x) && position(y))) fail('error.positionInvalid');
    Object.assign(result, { x, y });
  }
  if ('notes' in value) result.notes = validateNotes(value.notes);
  return result;
}

export function parseState(text) {
  if (text === null) return Object.create(null);
  try {
    const state = JSON.parse(text);
    if (state?.version !== 1 || !record(state.frames)) throw new Error();
    const map = Object.create(null);
    for (const [id, item] of Object.entries(state.frames)) map[id] = metadata(item);
    return map;
  } catch {
    throw problem(422, 'error.stateUnreadable');
  }
}

export function applyChanges(board, state, patch) {
  if (!record(patch) || Object.keys(patch).some(key => !['revision', 'changes'].includes(key)) ||
      typeof patch.revision !== 'string' || !Array.isArray(patch.changes) ||
      !patch.changes.length) fail('error.changesInvalid');
  if (board.revision !== patch.revision) throw problem(409, 'error.stale');
  if (patch.changes.length > board.frames.length) fail('error.changesInvalid');
  const ids = new Set(board.frames.map(frame => frame.id));
  const next = Object.assign(Object.create(null), state);
  for (const entry of patch.changes) {
    if (!record(entry) || !ids.delete(entry.id)) fail('error.frameMissing');
    const { id, ...values } = entry;
    if (!Object.keys(values).length) fail('error.nothingToSave');
    next[id] = { ...state[id], ...metadata(values) };
  }
  return next;
}

export function safe(value) {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// Decision keys and paths stay fixed so an agent can parse any language.
export function feedback(board, lang = messageLanguage()) {
  const lines = ['# ' + safe(board.name), '', t(lang, 'feedback.coordinates'), ''];
  for (const frame of board.frames) {
    const path = safe(frame.id).replaceAll('`', '&#96;');
    lines.push(`## ${t(lang, 'status.' + frame.status)} [${frame.status}] · \`${path}\``);
    if (frame.title) lines.push('', safe(frame.title));
    const parents = Array.isArray(frame.parents) && frame.parents.length ? frame.parents : (frame.parent ? [frame.parent] : []);
    if (parents.length) lines.push('', t(lang, 'feedback.basedOn', { parents: parents.map(safe).join(', ') }));
    if (frame.notes.length) lines.push('');
    for (const note of frame.notes) {
      lines.push(`- (${Math.round(note.x * 100)}%, ${Math.round(note.y * 100)}%) ${safe(note.text)}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
