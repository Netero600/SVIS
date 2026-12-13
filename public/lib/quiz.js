import { isWriteInCorrect, similarity, normalize } from './match.js';

// ------------------------------------------------------------ seeded random
function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function rngFromSeed(seed) { return mulberry32(xmur3(String(seed))()); }

/** Deterministic Fisher-Yates: same seed + same pool => same order. */
export function seededShuffle(items, seed) {
  const rnd = rngFromSeed(seed);
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const optLen = (o) => o.text.trim().length;
/** Longest option (in characters) of an a/b/c/d question. */
export const maxOptionLength = (q) => Math.max(0, ...q.options.map(optLen));
/** Would the length limit turn this question into a write-in? Only single-answer a/b/c/d questions qualify. */
export const qualifiesForWriteIn = (q, limit) =>
  limit > 0 && q.mode === 'choice' && q.correct.length === 1 && maxOptionLength(q) <= limit;

/**
 * Returns the questions as they should be displayed. Qualifying a/b/c/d questions become write-in:
 * the expected answer is the text of the correct option, and the options stay available for the Check view.
 * Options and correct letters are kept on the object so the bias statistics still see the original question.
 */
export function applyWriteInLimit(questions, limit) {
  if (!(limit > 0)) return questions;
  return questions.map((q) => {
    if (!qualifiesForWriteIn(q, limit)) return q;
    const right = q.options.find((o) => o.key === q.correct[0]);
    return { ...q, mode: 'text', converted: true, expected: right.text, answerRaw: `${right.key}) ${right.text}` };
  });
}

/** Build a deck: filter by type, shuffle by seed, take the first `count` (null/0 = all). */
export function buildDeck(all, { types, count, seed }) {
  const pool = all.filter((q) => types.has(q.type));
  const shuffled = seededShuffle(pool, seed);
  const n = count > 0 ? Math.min(count, shuffled.length) : shuffled.length;
  return shuffled.slice(0, n);
}

// ------------------------------------------------------------ grading
export function gradeChoice(q, selected) {
  return selected.size === q.correct.length && q.correct.every((k) => selected.has(k));
}
export function gradeText(q, typed) { return isWriteInCorrect(typed, q.expected); }
export function matchPercent(q, typed) { return Math.round(similarity(typed, q.expected) * 100); }

// ------------------------------------------------------------ statistics
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

export function computeStats(qs) {
  // `choice` = every question that has a/b/c/d options in the sheet (used for the bias charts, even when
  // the write-in limit currently displays some of them as write-in). `shown*` = what the user actually sees.
  const choice = qs.filter((q) => q.options.length >= 2);
  const shownChoice = qs.filter((q) => q.mode === 'choice');
  const shownText = qs.filter((q) => q.mode === 'text');
  const converted = qs.filter((q) => q.converted).length;
  const multiQs = shownChoice.filter((q) => q.correct.length > 1);
  const multi = multiQs.length;
  const multiAvg = multi ? sum(multiQs.map((q) => q.correct.length)) / multi : 0;

  // --- which letter is correct
  const keys = [...new Set(choice.flatMap((q) => q.options.map((o) => o.key)))].sort();
  const letters = keys.map((key) => {
    const count = choice.filter((q) => q.correct.includes(key)).length;
    const offered = choice.filter((q) => q.options.some((o) => o.key === key)).length;
    // expected count if the right answer(s) were placed uniformly at random among the options
    const expected = sum(choice.filter((q) => q.options.some((o) => o.key === key)).map((q) => q.correct.length / q.options.length));
    return { key, count, offered, pct: choice.length ? count / choice.length : 0, expected, expectedPct: choice.length ? expected / choice.length : 0 };
  });

  // --- option length vs correctness
  const len = optLen;
  const groups = { shortest: { opts: 0, hit: 0 }, middle: { opts: 0, hit: 0 }, longest: { opts: 0, hit: 0 } };
  let correctLenSum = 0, correctN = 0, wrongLenSum = 0, wrongN = 0;
  const ext = {
    longest: { n: 0, hit: 0, expected: 0 },
    shortest: { n: 0, hit: 0, expected: 0 },
  };
  let analysed = 0, allOpts = 0, allCorrect = 0;
  for (const q of choice) {
    if (q.options.length < 2) continue;
    analysed++;
    const lens = q.options.map(len);
    const max = Math.max(...lens), min = Math.min(...lens);
    const maxUnique = lens.filter((l) => l === max).length === 1;
    const minUnique = lens.filter((l) => l === min).length === 1;
    const chance = q.correct.length / q.options.length;
    q.options.forEach((o, i) => {
      const ok = q.correct.includes(o.key);
      allOpts++; if (ok) allCorrect++;
      if (ok) { correctLenSum += lens[i]; correctN++; } else { wrongLenSum += lens[i]; wrongN++; }
      let g = null;
      if (maxUnique && lens[i] === max) g = 'longest';
      else if (minUnique && lens[i] === min) g = 'shortest';
      else if (lens[i] !== max && lens[i] !== min) g = 'middle';
      if (g) { groups[g].opts++; if (ok) groups[g].hit++; }
    });
    if (maxUnique) {
      ext.longest.n++; ext.longest.expected += chance;
      if (q.correct.includes(q.options[lens.indexOf(max)].key)) ext.longest.hit++;
    }
    if (minUnique) {
      ext.shortest.n++; ext.shortest.expected += chance;
      if (q.correct.includes(q.options[lens.indexOf(min)].key)) ext.shortest.hit++;
    }
  }
  const rate = (g) => (g.opts ? g.hit / g.opts : 0);
  return {
    total: qs.length, choice: shownChoice.length, text: shownText.length, converted, multi, multiAvg,
    single: shownChoice.length - multi, mcq: choice.length,
    letters,
    length: {
      analysed,
      baseRate: allOpts ? allCorrect / allOpts : 0,
      groups: Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, { ...g, rate: rate(g) }])),
      longest: { ...ext.longest, pct: ext.longest.n ? ext.longest.hit / ext.longest.n : 0, chancePct: ext.longest.n ? ext.longest.expected / ext.longest.n : 0 },
      shortest: { ...ext.shortest, pct: ext.shortest.n ? ext.shortest.hit / ext.shortest.n : 0, chancePct: ext.shortest.n ? ext.shortest.expected / ext.shortest.n : 0 },
      avgCorrect: correctN ? correctLenSum / correctN : 0,
      avgWrong: wrongN ? wrongLenSum / wrongN : 0,
    },
  };
}

export { normalize };
