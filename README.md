# Question trainer

    npm start        # or: node server.js        → http://localhost:3000

Needs Node 18+. No dependencies, no build step.

- Pulls the Google Sheet live on every page load (the sheet must be shared "Anyone with the link can view").
- If the sheet can't be reached it falls back to the last downloaded copy (`data/cache.csv`), then to the bundled
  snapshot (`data/fallback.csv`, student IDs removed). A banner tells you which one you're looking at.
- `PORT=4000 npm start`, `SHEET_ID=… SHEET_GID=… npm start` (other tab), `OFFLINE=1 npm start` (never touch Google).
- Shareable links: the URL keeps `seed`, `n`, `types` and `wl` (write-in length limit).
- `npm test` runs the parser / matching / shuffle tests.

## Saved progress
Answers and "checked" state are saved automatically in the browser's `localStorage`, per generated set (seed + lecture
types + count + write-in limit). Close the tab or the browser and come back: opening `http://localhost:3000` restores the
last settings and answers. Switching to another seed keeps the old set's progress, and returning to it restores it.
- Generate with unchanged settings keeps your answers. Use **Reset all** to start that set over.
- **Clear saved data** (top right) deletes everything stored by the app.
- Storage belongs to the address you open: `localhost:3000` and `localhost:4000` (or another browser) are separate.
- Progress is tied to question text, so edits elsewhere in the sheet don't shift it. Editing a question's text resets that question.

## Write-in length limit
Optional field. A question with exactly one correct answer whose longest option is at most N characters is shown as a
write-in question (expected answer = the text of the correct option). Questions with several correct answers always stay
a/b/c/d. The bias charts keep analysing the original a/b/c/d questions.

## Rules implemented
- Only rows whose column headed `0` is exactly `1` are used.
- Options are tokenised from `a)`, `A)`, `a.`, `a -`, `a)text`, newline- or comma-separated lists.
- Correct answers: `b`, `B)`, `a), b)`, `a,b,c`, `a b c d e`, `Správna odpoveď: A` … → set of letters; multi-answer needs the exact set.
- Write-in when no letter can be extracted, or when the answer is a letter *plus* the answer text (`b) Jasne deklarovať …`).
  Flip `LETTER_PLUS_TEXT_AS_WRITEIN` in `lib/parse.js` to make those normal a/b/c/d questions instead.
- Write-in is correct at ≥ 50 % similarity after lowercasing, removing diacritics, spaces and punctuation
  (similarity = 1 − edit distance / longer length).
