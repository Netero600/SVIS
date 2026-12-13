import test from 'node:test';
import assert from 'node:assert/strict';

function mockStorage({ failWrites = false } = {}) {
  const m = new Map();
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (failWrites) throw new Error('QuotaExceededError'); m.set(k, String(v)); },
    removeItem: (k) => m.delete(k),
  };
  return m;
}
const store = await import('../public/lib/store.js');
const types = ['(A) x', '(B) y', '(C) z'];

test('signature: same set => same id, "ALL" when every type selected, order independent', () => {
  const base = { allTypes: types, count: 0, seed: 's', limit: 0 };
  assert.equal(store.signature({ ...base, types }), store.signature({ ...base, types: [...types].reverse() }));
  assert.notEqual(store.signature({ ...base, types }), store.signature({ ...base, types: ['(A) x'] }));
  assert.notEqual(store.signature({ ...base, types }), store.signature({ ...base, types, seed: 't' }));
  assert.notEqual(store.signature({ ...base, types }), store.signature({ ...base, types, limit: 20 }));
});

test('progress round-trip, per set, and empty progress removes the entry', () => {
  mockStorage();
  store.saveProgress('s1', { answers: { q1: ['A', 'C'], q2: 'text' }, checked: ['q1'] });
  store.saveProgress('s2', { answers: { q9: ['B'] }, checked: [] });
  assert.deepEqual(store.loadProgress('s1'), { answers: { q1: ['A', 'C'], q2: 'text' }, checked: ['q1'] });
  assert.deepEqual(store.loadProgress('s2').answers, { q9: ['B'] });
  assert.equal(store.loadProgress('nope'), null);
  store.saveProgress('s1', { answers: {}, checked: [] });
  assert.equal(store.loadProgress('s1'), null);
  assert.ok(store.loadProgress('s2')); // other sets untouched
});

test('last settings round-trip and clearAll', () => {
  mockStorage();
  store.saveLast({ seed: 'abc', n: 30 });
  assert.deepEqual(store.loadLast(), { seed: 'abc', n: 30 });
  store.clearAll();
  assert.equal(store.loadLast(), null);
});

test('corrupt storage is ignored, failing storage does not throw', () => {
  const m = mockStorage();
  m.set('question-trainer:v1', '{not json');
  assert.equal(store.loadLast(), null);
  assert.equal(store.loadProgress('x'), null);
  mockStorage({ failWrites: true });
  assert.equal(store.saveProgress('s', { answers: { q: ['A'] }, checked: [] }), false);
  assert.equal(store.storageAvailable(), false);
});

test('keeps at most 40 sets, dropping the oldest', async () => {
  mockStorage();
  const realNow = Date.now; let t = 1000;
  Date.now = () => t++;
  for (let i = 0; i < 45; i++) store.saveProgress('set' + i, { answers: { q: ['A'] }, checked: [] });
  Date.now = realNow;
  assert.equal(store.loadProgress('set0'), null);
  assert.equal(store.loadProgress('set4'), null);
  assert.ok(store.loadProgress('set5'));
  assert.ok(store.loadProgress('set44'));
});
