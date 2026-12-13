import { parseCsv } from './csv.js';
import { normalize, similarity } from '../public/lib/match.js';

// When "Správna odpoveď" holds a letter AND the direct answer text (e.g. "b) Jasne deklarovať ..."),
// treat the question as write-in (as requested). Set to false to keep those as normal a/b/c/d questions.
export const LETTER_PLUS_TEXT_AS_WRITEIN = true;

const L = 'a-hA-H';

// ---------------------------------------------------------------- options

/** Split a messy "Možnosti" cell into [{key:'A', text}]. Returns [] when it can't be tokenised (<2 options). */
export function tokenizeOptions(raw) {
  const s = String(raw ?? '').replace(/\r/g, '');
  const cands = [];
  // "a)" after start / whitespace / , ; (
  for (const m of s.matchAll(new RegExp(`(?:^|(?<=[\\s,;(]))([${L}])\\)[ \\t]*`, 'g'))) {
    cands.push({ idx: m.index, end: m.index + m[0].length, letter: m[1].toLowerCase() });
  }
  // "a." / "a:" / "a -" only at the start of a line
  for (const m of s.matchAll(new RegExp(`^[ \\t]*([${L}])(?:[.:][ \\t]+|[ \\t]*[-\\u2013\\u2014][ \\t]+)`, 'gm'))) {
    const idx = m.index + m[0].search(/\S/);
    cands.push({ idx, end: m.index + m[0].length, letter: m[1].toLowerCase() });
  }
  cands.sort((a, b) => a.idx - b.idx);

  const atLineStart = (c) => /^[ \t(]*$/.test(s.slice(s.lastIndexOf('\n', c.idx - 1) + 1, c.idx));
  const picked = [];
  let pos = 0;
  for (let code = 97; code <= 104; code++) {
    const letter = String.fromCharCode(code);
    const pool = cands.filter((c) => c.letter === letter && c.idx >= pos);
    if (!pool.length) break;
    const c = pool.find(atLineStart) ?? pool[0];
    picked.push(c);
    pos = c.end;
  }
  if (picked.length < 2) return [];
  return picked.map((c, i) => {
    const stop = i + 1 < picked.length ? picked[i + 1].idx : s.length;
    const text = s.slice(c.end, stop).replace(/[\s,;]+$/g, '').replace(/\s*\n\s*/g, ' ').trim();
    return { key: c.letter.toUpperCase(), text };
  });
}

// ---------------------------------------------------------------- correct answer

const PREFIX = /^(?:správna\s+odpoveď|správne|odpoveď)\s*[:\-]?\s*/i;

/**
 * @returns {{mode:'choice', correct:string[]} | {mode:'text', expected:string}}
 */
export function parseAnswer(raw, options) {
  const original = String(raw ?? '').trim();
  const s = original.replace(PREFIX, '').trim();
  const keys = new Set(options.map((o) => o.key));
  const asText = (expected = s) => ({ mode: 'text', expected: expected || original });
  const asChoice = (letters) => {
    const up = [...new Set(letters.map((x) => x.toUpperCase()))].sort();
    return up.length && up.every((k) => keys.has(k)) && options.length >= 2
      ? { mode: 'choice', correct: up } : null;
  };

  // 1) only letters + separators: "b", "a), b)", "a, b, c", "a b c d e", "a)c)", "d.)"
  const tokens = s.split(/[\s,;.)(/]+/).filter(Boolean);
  if (tokens.length && tokens.every((t) => /^[a-hA-H]$/.test(t))) {
    return asChoice(tokens) ?? asText();
  }

  // 2) leading letter marker(s) followed by more text: "b) Jasne deklarovať ..."
  const lead = s.match(new RegExp(`^((?:\\(?[${L}]\\s*[).]\\s*[,;]?\\s*)+)([\\s\\S]*)$`));
  if (lead) {
    const letters = [...lead[1].matchAll(new RegExp(`[${L}]`, 'g'))].map((m) => m[0]);
    const rest = lead[2].trim();
    const first = options.find((o) => o.key === letters[0].toUpperCase());
    const direct = first && similarity(rest, first.text) >= 0.6
      || (first && normalize(first.text).includes(normalize(rest)) && normalize(rest).length > 2);
    if (direct && LETTER_PLUS_TEXT_AS_WRITEIN) return asText(rest);
    return asChoice(letters) ?? asText(rest);
  }

  // 3) a bracketed letter somewhere in a sentence: "všetky (e)"
  const inline = [...s.matchAll(new RegExp(`(?:^|[\\s(])([${L}])\\)`, 'g'))].map((m) => m[1]);
  if (inline.length) return asChoice(inline) ?? asText();

  // 4) a direct answer, no letter extractable
  return asText();
}

// ---------------------------------------------------------------- whole sheet

const fold = (h) => normalize(h);

// Stable question id: a hash of the question text, so saved progress survives edits elsewhere in the sheet
// (row numbers shift whenever someone inserts or deletes a row). Identical texts get a -2, -3, ... suffix.
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

export function buildQuestions(csvText) {
  const rows = parseCsv(csvText);
  const header = rows[0] ?? [];
  const col = (name, fallback) => {
    const i = header.findIndex((h) => fold(h) === fold(name));
    return i >= 0 ? i : fallback;
  };
  const iType = col('Prednáška', 2);
  const iQ = col('Otázka', 3);
  const iOpt = col('Možnosti', 4);
  const iAns = col('Správna odpoveď', 5);
  // the validity flag: the column whose header is "0" (a formula); falls back to column H
  let iFlag = header.findIndex((h) => String(h).trim() === '0');
  if (iFlag < 0) iFlag = 7;

  const questions = [];
  const stats = { totalRows: Math.max(rows.length - 1, 0), flagColumn: iFlag, flagOne: 0, skippedEmpty: 0, duplicates: 0 };
  const seen = new Set();
  const idCount = new Map();
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const flag = Number(String(row[iFlag] ?? '').trim().replace(',', '.'));
    if (flag !== 1 || String(row[iFlag]).trim() === '') continue; // ONLY exactly 1
    stats.flagOne++;
    const question = String(row[iQ] ?? '').trim();
    const answerRaw = String(row[iAns] ?? '').trim();
    if (!question || !answerRaw) { stats.skippedEmpty++; continue; }
    const optionsRaw = String(row[iOpt] ?? '');
    const options = tokenizeOptions(optionsRaw);
    const ans = parseAnswer(answerRaw, options);
    const type = String(row[iType] ?? '').trim() || '(bez prednášky)';
    const dupKey = normalize(question) + '|' + normalize(answerRaw);
    if (seen.has(dupKey)) stats.duplicates++;
    seen.add(dupKey);
    const base = hash(normalize(question));
    const n = (idCount.get(base) || 0) + 1;
    idCount.set(base, n);
    questions.push({
      id: n === 1 ? base : `${base}-${n}`,
      row: r + 1, // spreadsheet row number
      type,
      question,
      optionsRaw: optionsRaw.trim(),
      answerRaw,
      mode: ans.mode,
      options: ans.mode === 'choice' ? options : [],
      allOptions: options, // kept for write-in questions so Check can display them
      correct: ans.mode === 'choice' ? ans.correct : [],
      expected: ans.mode === 'text' ? ans.expected : '',
    });
  }
  return { questions, stats };
}
