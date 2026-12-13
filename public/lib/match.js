// Text normalisation + similarity. Shared by the server-side parser and the browser.

// lowercase, strip diacritics, drop everything that isn't a letter/digit (so spaces and punctuation vanish)
export function normalize(s) {
  return String(s ?? '')
    .normalize('NFD').replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// 0..1: share of the (normalised) strings that matches: 1 - editDistance / longerLength
export function similarity(a, b) {
  const x = normalize(a), y = normalize(b);
  const max = Math.max(x.length, y.length);
  if (!max) return 0;
  return 1 - levenshtein(x, y) / max;
}

export const WRITE_IN_THRESHOLD = 0.5;

export function isWriteInCorrect(typed, expected) {
  if (!normalize(typed)) return false;
  return similarity(typed, expected) >= WRITE_IN_THRESHOLD;
}
