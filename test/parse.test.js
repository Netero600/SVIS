import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tokenizeOptions, parseAnswer, buildQuestions } from '../lib/parse.js';
import { isWriteInCorrect, similarity } from '../public/lib/match.js';
import { seededShuffle, buildDeck, gradeChoice, computeStats, applyWriteInLimit } from '../public/lib/quiz.js';

const keys = (o) => o.map((x) => x.key).join('');

test('options: newline, inline, uppercase, no-space, dash, comma-trailing', () => {
  assert.equal(keys(tokenizeOptions('a) x\nb) y\nc) z')), 'ABC');
  assert.equal(keys(tokenizeOptions('A) x B) y C) z')), 'ABC');
  assert.equal(keys(tokenizeOptions('a)hl7\nb)ftp\nc)pop3')), 'ABC');
  assert.equal(keys(tokenizeOptions('a - EU AI Act \nb - AI Regulation\nc - Risk AI')), 'ABC');
  const o = tokenizeOptions('a) Nahlásiť to,\nb) Jasne deklarovať,\nc) Spomenúť,\nd) Neriešiť.');
  assert.equal(o[0].text, 'Nahlásiť to'); assert.equal(o[3].text, 'Neriešiť.');
  // inline list with a prefix ("Možnosti: ...") and a missing letter: only the consecutive run a,b is taken
  assert.equal(keys(tokenizeOptions('Možnosti: a) záľuby, b) dobrovoľníctvo, e) všetky')), 'AB');
  assert.equal(keys(tokenizeOptions('Možnosti: a) x, b) y, c) z, d) w, e) všetky uvedené')), 'ABCDE');
});
test('options: no markers -> []', () => {
  assert.deepEqual(tokenizeOptions('Farbu a tvar, Otázku a odpoveď'), []);
});

const opts = tokenizeOptions('a) 1\nb) 2\nc) 3\nd) 4\ne) 5');
test('answers: all the letter formats', () => {
  const t = (raw, exp) => assert.deepEqual(parseAnswer(raw, opts), { mode: 'choice', correct: exp }, raw);
  t('b', ['B']); t('B)', ['B']); t(' B', ['B']); t('b.', ['B']); t('d.)', ['D']); t('A.', ['A']);
  t('a), b)', ['A', 'B']); t('a, b, c', ['A', 'B', 'C']); t('b,c', ['B', 'C']); t('a)c)', ['A', 'C']);
  t('a b c d e ', ['A', 'B', 'C', 'D', 'E']); t('A,B', ['A', 'B']); t('a),b),c)', ['A', 'B', 'C']);
  t('Správna odpoveď: A', ['A']); t('Správne: B', ['B']); t('Správna odpoveď: b)', ['B']);
  t('Správna odpoveď: všetky (e)', ['E']);
  t('a) je správna odpoveď ', ['A']);
});
test('answers: letter + direct answer text -> write-in', () => {
  const o = tokenizeOptions('A) Personal Identification Number\nB) Payment Internet Network');
  assert.deepEqual(parseAnswer('A) Personal Identification Number', o), { mode: 'text', expected: 'Personal Identification Number' });
  assert.deepEqual(parseAnswer('Správna odpoveď: B) Payment Internet Network', o), { mode: 'text', expected: 'Payment Internet Network' });
});
test('answers: no extractable letter -> write-in', () => {
  assert.equal(parseAnswer('Overleaf', opts).mode, 'text');
  assert.equal(parseAnswer('hl7', opts).mode, 'text');
  assert.equal(parseAnswer('b', []).mode, 'text'); // letter but no options to point at
  assert.equal(parseAnswer('f', opts).mode, 'text'); // letter not among options
});

test('write-in matching: normalised, case/space/diacritics-insensitive, >=50%', () => {
  assert.ok(isWriteInCorrect('  JASNE   deklarovat vyuzitie gui ', 'Jasne deklarovať využitie GUI'));
  assert.ok(isWriteInCorrect('Jasne deklarovať', 'Jasne deklarovať využitie GUI')); // 16/26 chars ≈ 62%
  assert.ok(!isWriteInCorrect('Vôbec to neriešiť', 'Jasne deklarovať využitie GUI'));
  assert.ok(!isWriteInCorrect('', 'abc'));
  assert.equal(similarity('A b-C', 'abc'), 1);
});

test('seeded shuffle is deterministic, seed-sensitive, and a permutation', () => {
  const xs = Array.from({ length: 50 }, (_, i) => i);
  assert.deepEqual(seededShuffle(xs, 'abc'), seededShuffle(xs, 'abc'));
  assert.notDeepEqual(seededShuffle(xs, 'abc'), seededShuffle(xs, 'abd'));
  assert.deepEqual([...seededShuffle(xs, 'abc')].sort((a, b) => a - b), xs);
});

test('real data: only flag==1 rows, sane parse', () => {
  const { questions, stats } = buildQuestions(readFileSync(new URL('../data/fallback.csv', import.meta.url), 'utf8'));
  assert.equal(stats.flagOne, 246);
  assert.equal(questions.length, 246);
  for (const q of questions) {
    if (q.mode === 'choice') {
      assert.ok(q.options.length >= 2 && q.correct.length >= 1);
      assert.ok(q.correct.every((k) => q.options.some((o) => o.key === k)));
      assert.ok(q.options.every((o) => o.text.length > 0));
    } else assert.ok(q.expected.length > 0);
  }
  // deck: filter + count + prefix-stability of the shuffle
  const types = new Set(['(C) Osobný brand']);
  const d1 = buildDeck(questions, { types, count: 10, seed: 'x' });
  const d2 = buildDeck(questions, { types, count: 20, seed: 'x' });
  assert.equal(d1.length, 10); assert.ok(d1.every((q) => q.type === '(C) Osobný brand'));
  assert.deepEqual(d1.map((q) => q.id), d2.slice(0, 10).map((q) => q.id));
  const s = computeStats(questions);
  assert.equal(s.choice + s.text, 246);
});

test('grading: multi-answer needs the exact set', () => {
  const q = { correct: ['A', 'C'] };
  assert.ok(gradeChoice(q, new Set(['C', 'A'])));
  assert.ok(!gradeChoice(q, new Set(['A'])));
  assert.ok(!gradeChoice(q, new Set(['A', 'B', 'C'])));
});

test('write-in length limit: single-answer only, inclusive, bias stats unaffected', () => {
  const mk = (id, correct, texts) => ({ id, type: 't', question: 'q', mode: 'choice', correct,
    options: texts.map((text, i) => ({ key: 'ABCDE'[i], text })), expected: '', answerRaw: correct.join(',') });
  const qs = [
    mk('short1', ['B'], ['aa', 'bbbbb', 'cc']),            // longest = 5, single answer
    mk('short2', ['A', 'B'], ['aa', 'bbbbb', 'cc']),       // longest = 5 but TWO correct: stays a/b/c/d
    mk('long1', ['A'], ['aa', 'bbbbbbbbbb', 'cc']),        // longest = 10
  ];
  const out = applyWriteInLimit(qs, 5);
  assert.deepEqual(out.map((q) => q.mode), ['text', 'choice', 'choice']);
  assert.equal(out[0].expected, 'bbbbb'); assert.equal(out[0].answerRaw, 'B) bbbbb');
  assert.equal(applyWriteInLimit(qs, 4).every((q) => q.mode === 'choice'), true); // 5 > 4
  assert.equal(applyWriteInLimit(qs, 0), qs); // off
  const st = computeStats(out);
  assert.equal(st.text, 1); assert.equal(st.converted, 1); assert.equal(st.choice, 2);
  assert.equal(st.mcq, 3);                       // bias charts still use all 3
  assert.equal(st.multi, 1); assert.equal(st.multiAvg, 2);
  assert.equal(st.letters.find((l) => l.key === 'B').count, 2);
});
