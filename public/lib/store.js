// Progress persistence in localStorage.
//
// Layout (one key):  { v: 1, last: {...settings}, sets: { [signature]: { at, answers, checked } } }
//   - A "set" is identified by its signature (seed + types + count + write-in limit). The deck itself is not stored,
//     because the same signature always rebuilds the same deck. Only the user's answers are.
//   - answers: { [questionId]: ['A','C'] | 'typed text' },  checked: [questionId, ...]
//   - Question ids are content hashes (see lib/parse.js), so progress survives edits and row shifts in the sheet.
//   - Every call is wrapped in try/catch: private mode, disabled storage or a full quota must never break the app.

const KEY = 'question-trainer:v1';
const MAX_SETS = 40; // oldest sets are dropped beyond this

const empty = () => ({ v: 1, last: null, sets: {} });

function read() {
  try {
    const o = JSON.parse(localStorage.getItem(KEY));
    if (o && o.v === 1 && o.sets && typeof o.sets === 'object') return o;
  } catch { /* corrupt or unavailable: start clean */ }
  return empty();
}

function write(o) {
  try {
    const ids = Object.keys(o.sets);
    if (ids.length > MAX_SETS) {
      ids.sort((a, b) => o.sets[a].at - o.sets[b].at).slice(0, ids.length - MAX_SETS).forEach((id) => delete o.sets[id]);
    }
    localStorage.setItem(KEY, JSON.stringify(o));
    return true;
  } catch { return false; }
}

export function storageAvailable() {
  try {
    const k = KEY + ':probe';
    localStorage.setItem(k, '1'); localStorage.removeItem(k);
    return true;
  } catch { return false; }
}

/** Stable identity of a generated set. */
export function signature({ types, allTypes, count, seed, limit }) {
  const t = types.length === allTypes.length ? 'ALL' : [...types].sort().join('|');
  return [seed, count || 0, limit || 0, t].join('::');
}

export function loadLast() { return read().last; }
export function saveLast(last) { const o = read(); o.last = last; return write(o); }

export function loadProgress(sig) {
  const s = read().sets[sig];
  return s ? { answers: s.answers || {}, checked: s.checked || [] } : null;
}

/** Stores the progress of a set; an empty progress removes the entry. */
export function saveProgress(sig, { answers, checked }) {
  const o = read();
  if (!Object.keys(answers).length && !checked.length) delete o.sets[sig];
  else o.sets[sig] = { at: Date.now(), answers, checked };
  return write(o);
}

export function clearAll() {
  try { localStorage.removeItem(KEY); return true; } catch { return false; }
}
