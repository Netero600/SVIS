import { clearAll, loadLast, loadProgress, saveLast, saveProgress, signature, storageAvailable } from './lib/store.js';
import { applyWriteInLimit, buildDeck, computeStats, gradeChoice, gradeText, matchPercent, qualifiesForWriteIn } from './lib/quiz.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 1) => (x * 100).toFixed(d).replace(/\.0$/, '') + '%';
const randomSeed = () => Math.random().toString(36).slice(2, 8);

const state = {
  all: [], pool: [], types: [], selectedTypes: new Set(), deck: [], seed: '', scope: 'deck',
  answers: new Map(),   // id -> Set (choice) | string (text)
  checked: new Set(),   // ids whose answer is revealed
  cards: new Map(),     // id -> { update() }
  sig: '',              // signature of the current set (key for saved progress)
};

// ------------------------------------------------------------------ load
async function load(refresh = false) {
  $('#source').textContent = 'Loading…';
  const res = await fetch('/api/questions' + (refresh ? '?refresh=1' : ''));
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  state.all = data.questions;
  const counts = new Map();
  for (const q of state.all) counts.set(q.type, (counts.get(q.type) || 0) + 1);
  state.types = [...counts.keys()].sort();
  state.typeCounts = counts;

  const label = { live: 'Live from Google Sheet', cache: 'Last downloaded copy (sheet unreachable)', fallback: 'Bundled snapshot (sheet unreachable)' }[data.source];
  $('#source').innerHTML = `${esc(label)} · <strong>${data.questions.length}</strong> valid questions of ${data.stats.totalRows} rows · ${new Date(data.fetchedAt).toLocaleTimeString()}`;
  const banner = $('#banner');
  if (data.source !== 'live') {
    banner.hidden = false;
    banner.innerHTML = `<strong>Showing ${data.source === 'cache' ? 'the last downloaded copy' : 'the bundled snapshot'}.</strong> ${data.errors.map(esc).join(' ')}`;
  } else banner.hidden = true;
  return data;
}

// ------------------------------------------------------------------ controls
function readUrl() {
  const p = new URLSearchParams(location.search);
  return { seed: p.get('seed'), n: p.get('n'), types: p.get('types'), wl: p.get('wl') };
}
function writeUrl(count, limit) {
  const p = new URLSearchParams();
  p.set('seed', state.seed);
  if (count) p.set('n', count);
  if (limit) p.set('wl', limit);
  if (state.selectedTypes.size !== state.types.length) p.set('types', [...state.selectedTypes].join('|'));
  history.replaceState(null, '', '?' + p);
}

function renderTypeChips() {
  const box = $('#types');
  box.innerHTML = '';
  for (const t of state.types) {
    const label = document.createElement('label');
    label.className = 'chip' + (state.selectedTypes.has(t) ? ' on' : '');
    label.innerHTML = `<input type="checkbox" ${state.selectedTypes.has(t) ? 'checked' : ''}> <span>${esc(t)}</span> <span class="n">${state.typeCounts.get(t)}</span>`;
    label.querySelector('input').addEventListener('change', (e) => {
      e.target.checked ? state.selectedTypes.add(t) : state.selectedTypes.delete(t);
      label.classList.toggle('on', e.target.checked);
      updatePool();
    });
    box.append(label);
  }
}
function poolSize() { return state.all.filter((q) => state.selectedTypes.has(q.type)).length; }
function updatePool() {
  const n = poolSize();
  $('#pool').textContent = `${n} available in selected types`;
  $('#count').max = n;
  $('#count').placeholder = `all (${n})`;
  updateLimitHint();
}
const readLimit = () => { const v = parseInt($('#wl').value, 10); return Number.isFinite(v) && v > 0 ? v : 0; };
function updateLimitHint() {
  const limit = readLimit();
  const hit = limit ? state.all.filter((q) => state.selectedTypes.has(q.type) && qualifiesForWriteIn(q, limit)).length : 0;
  $('#wl-hint').textContent = limit ? `${hit} single-answer question${hit === 1 ? '' : 's'} would become write-in` : 'Off. Single-answer questions whose longest option is at most this many characters become write-in.';
}

function generate(scroll = true) {
  flushSave(); // write the previous set's progress before switching
  state.seed = $('#seed').value.trim() || randomSeed();
  $('#seed').value = state.seed;
  const raw = parseInt($('#count').value, 10);
  const count = Number.isFinite(raw) && raw > 0 ? raw : 0;
  const limit = readLimit();
  state.pool = applyWriteInLimit(state.all, limit);
  state.deck = buildDeck(state.pool, { types: state.selectedTypes, count, seed: state.seed });
  state.answers.clear(); state.checked.clear();
  state.sig = signature({ types: [...state.selectedTypes], allTypes: state.types, count, seed: state.seed, limit });
  const restored = restoreProgress();
  lastSaved = JSON.stringify(serialize());
  writeUrl(count, limit);
  saveLast({ seed: state.seed, n: count || '', wl: limit || '', scope: state.scope, types: state.selectedTypes.size === state.types.length ? null : [...state.selectedTypes] });
  renderDeck(); renderStats(); updateProgress();
  setNote(restored.answered || restored.checked ? `Restored your saved progress: ${restored.answered} answered, ${restored.checked} checked.` : null);
  if (scroll) window.scrollTo({ top: $('#progress').offsetTop - 12, behavior: 'smooth' });
}

// ------------------------------------------------------------------ saved progress
const canSave = storageAvailable();
let saveTimer = null;

/** Fills state.answers / state.checked from localStorage for the current set. Unknown or changed questions are ignored. */
function restoreProgress() {
  const saved = canSave ? loadProgress(state.sig) : null;
  let answered = 0, checked = 0;
  if (!saved) return { answered, checked };
  for (const q of state.deck) {
    const a = saved.answers[q.id];
    if (q.mode === 'choice' && Array.isArray(a)) {
      const sel = new Set(a.filter((k) => q.options.some((o) => o.key === k)));
      if (sel.size) { state.answers.set(q.id, sel); answered++; }
    } else if (q.mode === 'text' && typeof a === 'string' && a.trim()) {
      state.answers.set(q.id, a); answered++;
    }
    if (saved.checked.includes(q.id)) { state.checked.add(q.id); checked++; }
  }
  return { answered, checked };
}

function serialize() {
  const answers = {}, checked = [];
  for (const q of state.deck) {
    const a = state.answers.get(q.id);
    if (a instanceof Set ? a.size : a && a.trim()) answers[q.id] = a instanceof Set ? [...a].sort() : a;
    if (state.checked.has(q.id)) checked.push(q.id);
  }
  return { answers, checked };
}
let lastSaved = ''; // JSON of what storage already holds for the current set, so unchanged state is not rewritten
function persistNow() {
  saveTimer = null;
  if (!canSave) return;
  const data = serialize(), json = JSON.stringify(data);
  if (json === lastSaved) return;
  const ok = saveProgress(state.sig, data);
  if (ok) lastSaved = json;
  setNote(ok ? `Saved in this browser at ${new Date().toLocaleTimeString()}.` : 'Could not save: browser storage is full or blocked.');
}
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(persistNow, 300); }
function flushSave() { if (saveTimer) { clearTimeout(saveTimer); persistNow(); } }
function setNote(text) {
  $('#p-note').textContent = text ?? (canSave ? 'Progress is saved automatically in this browser.' : 'Browser storage is unavailable, so progress will not be saved.');
}
// closing the tab or switching away inside the debounce window must not lose the last click
addEventListener('pagehide', flushSave);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });

// ------------------------------------------------------------------ cards
function renderDeck() {
  const deck = $('#deck');
  deck.innerHTML = '';
  state.cards.clear();
  if (!state.deck.length) { deck.innerHTML = '<p class="empty">No questions match the selected types.</p>'; return; }
  const frag = document.createDocumentFragment();
  state.deck.forEach((q, i) => frag.append(buildCard(q, i)));
  deck.append(frag);
}

const isChecked = (q) => state.checked.has(q.id);
const answerOf = (q) => state.answers.get(q.id) ?? (q.mode === 'choice' ? new Set() : '');
function isAnswered(q) { const a = answerOf(q); return q.mode === 'choice' ? a.size > 0 : a.trim() !== ''; }
function isCorrect(q) { return q.mode === 'choice' ? gradeChoice(q, answerOf(q)) : gradeText(q, answerOf(q)); }

function buildCard(q, index) {
  const el = document.createElement('article');
  el.className = 'card';
  el.innerHTML = `
    <div class="meta"><span>#${index + 1}</span><span class="type">${esc(q.type)}</span><span class="verdict"></span></div>
    <h3 class="q">${esc(q.question)}</h3>
    <div class="body"></div>
    <div class="result" hidden></div>
    <div class="actions">
      <button class="btn primary" data-act="check">Check</button>
      <button class="btn" data-act="reset">Reset</button>
      <a class="btn" target="_blank" rel="noopener noreferrer" href="https://www.google.com/search?q=${encodeURIComponent(q.question)}">Search online ↗</a>
    </div>`;
  const body = el.querySelector('.body');
  const result = el.querySelector('.result');
  const verdict = el.querySelector('.verdict');
  let update;

  if (q.mode === 'choice') {
    body.innerHTML = `<div class="pick-hint">Select all that apply</div><ul class="opts">${q.options.map((o) => `
      <li><button type="button" class="opt" data-key="${o.key}" aria-pressed="false"><span class="key">${o.key}</span><span class="txt">${esc(o.text)}</span><span class="mark" aria-hidden="true"></span></button></li>`).join('')}</ul>`;
    body.addEventListener('click', (e) => {
      const btn = e.target.closest('.opt'); if (!btn) return;
      const sel = new Set(answerOf(q)); // copy
      sel.has(btn.dataset.key) ? sel.delete(btn.dataset.key) : sel.add(btn.dataset.key);
      state.answers.set(q.id, sel);
      update();
    });
    update = () => {
      const sel = answerOf(q), chk = isChecked(q);
      body.querySelectorAll('.opt').forEach((b) => {
        const k = b.dataset.key, picked = sel.has(k), right = q.correct.includes(k);
        b.setAttribute('aria-pressed', picked);
        b.classList.toggle('sel', picked);
        b.classList.toggle('ok', chk && right);
        b.classList.toggle('bad', chk && picked && !right);
        b.querySelector('.mark').textContent = chk ? (right ? '✓' : picked ? '✗' : '') : '';
      });
      finish();
    };
  } else {
    body.innerHTML = `<div class="writein"><input type="text" placeholder="Write your answer…" autocomplete="off" aria-label="Your answer"></div>`;
    const input = body.querySelector('input');
    input.value = answerOf(q);
    input.addEventListener('input', () => { state.answers.set(q.id, input.value); update(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { state.checked.add(q.id); update(); } });
    update = () => {
      const chk = isChecked(q), wrap = body.querySelector('.writein');
      wrap.classList.toggle('ok', chk && isCorrect(q));
      wrap.classList.toggle('bad', chk && !isCorrect(q));
      finish();
    };
  }

  function finish() {
    const chk = isChecked(q), ok = chk && isCorrect(q);
    el.classList.toggle('is-correct', ok);
    el.classList.toggle('is-wrong', chk && !ok);
    verdict.textContent = chk ? (ok ? '✓ Correct' : isAnswered(q) ? '✗ Wrong' : '✗ Not answered') : '';
    result.hidden = !(chk && q.mode === 'text');
    if (chk && q.mode === 'text') {
      const typed = answerOf(q).trim();
      result.innerHTML = `
        <b>Correct answer (Správna odpoveď)</b><pre class="answer">${esc(q.answerRaw)}</pre>
        <b>Your answer · ${typed ? `${matchPercent(q, typed)}% match (50% or more counts as correct)` : 'empty'}</b><pre>${esc(typed || '(empty)')}</pre>
        <b>Options (Možnosti)</b><pre>${esc(q.optionsRaw || '(none)')}</pre>`;
    }
    updateProgress();
  }

  el.querySelector('[data-act=check]').addEventListener('click', () => { state.checked.add(q.id); update(); });
  el.querySelector('[data-act=reset]').addEventListener('click', () => {
    state.answers.delete(q.id); state.checked.delete(q.id);
    if (q.mode === 'text') body.querySelector('input').value = '';
    update();
  });
  state.cards.set(q.id, { update });
  update();
  return el;
}

// ------------------------------------------------------------------ progress
function updateProgress() {
  const total = state.deck.length;
  let correct = 0, wrong = 0, checked = 0;
  for (const q of state.deck) {
    if (!isChecked(q)) continue;
    checked++;
    isCorrect(q) ? correct++ : wrong++;
  }
  $('#p-correct').textContent = correct; $('#p-total').textContent = total;
  $('#p-checked').textContent = checked; $('#p-wrong').textContent = wrong;
  $('#bar-ok').style.width = total ? (correct / total) * 100 + '%' : 0;
  $('#bar-bad').style.width = total ? (wrong / total) * 100 + '%' : 0;
  scheduleSave();
}

// ------------------------------------------------------------------ statistics
function renderStats() {
  const qs = state.scope === 'all' ? state.pool : state.deck;
  const s = computeStats(qs);
  const box = $('#stats');
  if (!s.total) { box.innerHTML = '<p class="muted">No questions in scope.</p>'; return; }
  const share = (n, d) => (d ? pct(n / d) : 'n/a');

  // ---- mix
  const mix = `
    <div class="tiles">
      <div class="tile"><div class="v">${s.total}</div><div class="l">questions in scope</div></div>
      <div class="tile"><div class="v">${s.choice} <small>· ${share(s.choice, s.total)}</small></div><div class="l">a/b/c/d questions</div></div>
      <div class="tile"><div class="v">${s.text} <small>· ${share(s.text, s.total)}</small></div><div class="l">write-in questions${s.converted ? ` (${s.converted} from the length limit)` : ''}</div></div>
      <div class="tile"><div class="v">${s.single}</div><div class="l">single correct answer</div></div>
      <div class="tile"><div class="v">${s.multi}${s.multi ? ` <small>(avg ${s.multiAvg.toFixed(1)} correct)</small>` : ''}</div><div class="l">multiple correct answers</div></div>
    </div>
    <div class="stack" role="img" aria-label="a/b/c/d ${s.choice}, write-in ${s.text}">
      <i style="flex:${s.choice};background:var(--series-1)" title="a/b/c/d: ${s.choice}"></i>
      <i style="flex:${s.text || 0.0001};background:var(--series-2)" title="Write-in: ${s.text}"></i>
    </div>
    <div class="legend"><span><span class="sw s1"></span>a/b/c/d: ${s.choice} (${share(s.choice, s.total)})</span><span><span class="sw s2"></span>Write-in: ${s.text} (${share(s.text, s.total)})</span></div>`;

  // ---- letter bias
  const maxV = Math.max(1, ...s.letters.flatMap((l) => [l.count, l.expected]));
  const cols = s.letters.map((l) => `
    <div class="col" title="${l.key}: correct in ${l.count} of ${s.mcq} questions (${pct(l.pct)}); chance ≈ ${l.expected.toFixed(1)}">
      <div class="b" style="height:${(l.count / maxV) * 100}%"><div class="val"><b>${l.count}</b><small>${pct(l.pct)}</small></div></div>
      <div class="tick" style="bottom:${(l.expected / maxV) * 100}%"></div>
    </div>`).join('');
  const labels = s.letters.map((l) => `<div>${l.key}</div>`).join('');
  const letterTop = [...s.letters].sort((a, b) => b.count - a.count)[0];
  const letterBlock = `
    <div class="stat-block">
      <h3>Which letter is the correct answer?</h3>
      <p class="sub">Number of a/b/c/d questions where each letter is (one of) the correct answers. Percentages are out of ${s.mcq} a/b/c/d questions, so multi-answer questions make them add up to more than 100%.</p>
      <div class="cols">${cols}</div><div class="labels">${labels}</div>
      <div class="legend"><span><span class="sw s1"></span>Correct answers</span><span><span class="sw ch"></span>Expected if answers were spread evenly</span></div>
      ${letterTop ? `<div class="verdicts"><p>Most common correct letter: <b>${letterTop.key}</b> (${letterTop.count}× = ${pct(letterTop.pct)}; evenly spread would be ≈ ${pct(letterTop.expectedPct)}).</p>
        <p class="muted">Note: this reflects the order of the options in the sheet. If the options are shuffled randomly (while keeping the A, B, C, D labels), this distribution may no longer be correct, although that is not likely.</p></div>` : ''}
    </div>`;

  // ---- length bias
  const L = s.length;
  const bar = (label, v, chance, right) => `
    <div class="hbar"><div>${label}</div><div class="track"><div class="fill" style="width:${v * 100}%"></div><div class="tick" style="left:${chance * 100}%"></div></div><div class="v">${right}</div></div>`;
  const verdictFor = (name, e) => {
    if (!e.n) return '';
    const d = e.pct - e.chancePct;
    const tone = Math.abs(d) < 0.05 ? 'no clear pattern' : d > 0 ? `<b>more often correct than chance</b> (+${(d * 100).toFixed(0)} pts)` : `<b>less often correct than chance</b> (${(d * 100).toFixed(0)} pts)`;
    return `<p>The ${name} option is correct in <b>${e.hit} of ${e.n}</b> questions (${pct(e.pct)}). Pure chance would be ≈ ${pct(e.chancePct)}: ${tone}.</p>`;
  };
  const g = L.groups;
  const lengthBlock = `
    <div class="stat-block">
      <h3>Does the length of an option give the answer away?</h3>
      <p class="sub">Every option is ranked by its length within its question. The bar shows how often an option of that rank is a correct one. The marker line is the overall share of correct options (${pct(L.baseRate)}). A bar that reaches past the line means that rank is correct more often than average.</p>
      ${bar('Shortest option', g.shortest.rate, L.baseRate, pct(g.shortest.rate))}
      ${bar('In between', g.middle.rate, L.baseRate, pct(g.middle.rate))}
      ${bar('Longest option', g.longest.rate, L.baseRate, pct(g.longest.rate))}
      <div class="legend"><span><span class="sw s1"></span>Share of options that are correct</span><span><span class="sw ch"></span>Overall average (${pct(L.baseRate)})</span></div>
      <div class="verdicts">
        ${verdictFor('longest', L.longest)}${verdictFor('shortest', L.shortest)}
        <p>Correct options average <b>${Math.round(L.avgCorrect)}</b> characters, wrong ones <b>${Math.round(L.avgWrong)}</b>.</p>
        <p class="muted">Based on ${L.analysed} a/b/c/d questions; ties for longest/shortest are left out. Small samples swing a lot.</p>
      </div>
    </div>`;

  box.innerHTML = mix + letterBlock + lengthBlock;
}

function resetAll() {
  state.answers.clear(); state.checked.clear();
  document.querySelectorAll('.writein input').forEach((i) => (i.value = ''));
  for (const c of state.cards.values()) c.update();
}

function setScope(scope) {
  state.scope = scope;
  if (state.sig) saveLast({ ...loadLast(), scope });
  $('#scope-deck').classList.toggle('on', scope === 'deck'); $('#scope-deck').setAttribute('aria-pressed', scope === 'deck');
  $('#scope-all').classList.toggle('on', scope === 'all'); $('#scope-all').setAttribute('aria-pressed', scope === 'all');
  renderStats();
}

// ------------------------------------------------------------------ wiring
function wire() {
  $('#generate').addEventListener('click', () => generate());
  $('#dice').addEventListener('click', () => { $('#seed').value = randomSeed(); generate(); });
  for (const id of ['#seed', '#count', '#wl']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') generate(); });
  $('#wl').addEventListener('input', updateLimitHint);
  $('#types-all').addEventListener('click', () => { state.selectedTypes = new Set(state.types); renderTypeChips(); updatePool(); });
  $('#types-none').addEventListener('click', () => { state.selectedTypes.clear(); renderTypeChips(); updatePool(); });
  $('#check-all').addEventListener('click', () => { for (const q of state.deck) { state.checked.add(q.id); state.cards.get(q.id)?.update(); } });
  $('#reset-all').addEventListener('click', resetAll);
  $('#clear-saved').addEventListener('click', () => {
    if (!confirm('Delete all saved progress and settings from this browser?')) return;
    clearTimeout(saveTimer); saveTimer = null;
    clearAll();
    resetAll();
    setNote('Saved data deleted.');
  });
  $('#scope-deck').addEventListener('click', () => setScope('deck'));
  $('#scope-all').addEventListener('click', () => setScope('all'));
  $('#reload').addEventListener('click', async () => { await load(true); init(false); });
}

function init(first) {
  let url = readUrl();
  if (!url.seed && !url.n && !url.types && !url.wl) {
    // bare http://localhost:3000 : pick up where the last session left off
    const last = canSave ? loadLast() : null;
    if (last) {
      url = { seed: last.seed, n: last.n ? String(last.n) : null, wl: last.wl ? String(last.wl) : null, types: last.types ? last.types.join('|') : null };
      if (last.scope) setScope(last.scope);
    }
  }
  const wanted = url.types ? new Set(url.types.split('|').filter((t) => state.types.includes(t))) : null;
  state.selectedTypes = wanted && wanted.size ? wanted : new Set(state.types);
  renderTypeChips(); updatePool();
  $('#seed').value = url.seed || state.seed || randomSeed();
  if (url.n) $('#count').value = url.n;
  if (url.wl) $('#wl').value = url.wl;
  generate(false);
}

wire();
load().then(() => init(true)).catch((e) => { $('#source').textContent = 'Failed to load: ' + e.message; });
