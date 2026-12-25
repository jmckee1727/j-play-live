// Checks from the code review of 0.21.0, one player or one keyboard, in a real browser with a made-up game.
//   PW_CHROME=... [EXT=<folder of another version>] node test/review/solo.js [name ...]
// Each prints BUG (it happens in that version) or fine.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.resolve(process.env.EXT || path.join(__dirname, '..', '..')), FIX = path.join(__dirname, '..', 'fixtures', 'synthetic.html');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
const QUIET = { voiceEngine: 'system', earEngine: 'chrome', micMode: 'off', sfx: false, intro: false, readCategories: false, contestantVoices: false, settingsVersion: 6, kitDismissed: true };
const say = (n, bug, info) => console.log((bug ? 'BUG   ' : 'fine  ') + manifest.version + '  ' + n + (info == null ? '' : ': ' + (typeof info == 'string' ? info : JSON.stringify(info))));
let browser;
async function open(settings, o) {
    o = o || { };
    const page = await browser.newPage({ viewport: { width: 1366, height: 800 } });
    page.on('pageerror', e => console.log('page error', e.message));
    await page.route('**/*', r => /showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: o.html || fs.readFileSync(FIX, 'utf8') }) : r.abort());
    await page.addInitScript(o => {
        window.__say = 20; window.__recs = [ ];
        window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: async m => ({ ok: false }), connect: () => ({ onMessage: { addListener() { } }, disconnect() { } }), onMessage: { addListener() { } } }, storage: { local: { get(k, cb) { setTimeout(() => cb({ }), 0); }, set(o, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
        Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), window.__say); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
        window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
        window.SpeechRecognition = window.webkitSpeechRecognition = class { constructor() { window.__recs.push(this); } start() { } stop() { } abort() { } };   // say something: __hear([ 'fifteen' ], false)
        window.__hear = (words, final) => { const r = window.__recs[window.__recs.length - 1], a = words.map(t => ({ transcript: t })); a.isFinal = final; r.onresult && r.onresult({ results: [ a ] }); };
        Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'granted' }) } });
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => [ ], addEventListener() { }, removeEventListener() { }, getUserMedia: async () => ({ getTracks: () => [ { stop() { } } ], getAudioTracks: () => [ ] }) } });
        if (o.s && !sessionStorage.seeded) { sessionStorage.seeded = 1; localStorage.setItem('jpLiveSettings', JSON.stringify(o.s)); for (const k in o.store || { }) localStorage.setItem(k, o.store[k]); }
    }, { s: settings, store: o.store });
    await page.goto('https://j-archive.com/showgame.php?game_id=9537' + (o.hash || ''));
    for (const f of css) await page.addStyleTag({ content: fs.readFileSync(path.join(EXT, f), 'utf8') });
    await page.evaluate(cs => { for (const c of cs) (0, eval)(c); }, js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')));
    await page.waitForTimeout(120);
    if (!o.hash) await page.click('#live_btn');
    await page.waitForSelector('.jp-start');
    return page;
}
const G = (p, f, a) => p.evaluate(f, a), wait = ms => new Promise(r => setTimeout(r, ms));
const NOCON = Object.assign({ }, QUIET, { contestantsOn: false, buzzWindowSeconds: 15, autoAdvanceMs: 0 });
async function answer(p, text) { await p.waitForSelector('.jp-clue.jp-lit', { timeout: 15000 }); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await p.waitForTimeout(60); await p.fill('.jp-input', text); await p.keyboard.press('Enter'); }
const unf = p => G(p, () => { const u = JSON.parse(localStorage.jpLiveUnfinished || '{}')['9537']; return u && { scores: u.scores, played: Object.keys(u.played).length, results: u.results.length }; });
const pickNth = async (p, n) => { await p.waitForSelector('.jp-picking-now'); const num = await G(p, n => { const c = [ ...document.querySelectorAll('.jp-pickable') ].filter(c => !clues[c.dataset.num].dd_wager)[n || 0]; return c.dataset.num; }, n); await p.click('.jp-cell[data-num="' + num + '"]'); return num; };
const right = (p, num) => G(p, n => jpLiveDebug.clueInfo(+n).correct.replace(/<[^>]+>/g, ''), num);
const cont = async p => { await p.click('#live_btn'); await p.waitForSelector('.jp-start'); await p.click('.jp-go-on:not([hidden])'); await p.waitForSelector('.jp-pickable'); return G(p, () => ({ scores: Object.assign({ }, jpLiveDebug.state.scores), played: Object.keys(jpLiveDebug.state.played).length })); };
const T = {
    // One clue done; on the second: wrong, y during the ruling, out at once (before the clue ends). The second clue isn't in the kept game, so its money mustn't be either.
    async fixMidClueThenQuit() {
        for (const con of [ false ]) {
        const p = await open(Object.assign({ }, NOCON, { contestantsOn: con, difficulty: 'easy' })); await G(p, () => { }); await p.click('.jp-start'); let num;
        if (con) { await p.waitForSelector('.jp-podium.jp-you', { timeout: 20000 }); await p.waitForFunction(() => jpLiveDebug.state.round == 'J', null, { timeout: 20000 }); await G(p, () => { jpLiveDebug.state.control = 'You'; }); }
        if (!con) { num = await pickNth(p); await answer(p, await right(p, num)); await p.waitForSelector('.jp-picking-now', { timeout: 15000 }); } else { await p.waitForSelector('.jp-clue.jp-lit', { timeout: 20000 }); }
        const kept = await unf(p);
        await G(p, () => { window.__say = 1500; }); if (!con) await pickNth(p); await answer(p, 'banana');
        await p.waitForFunction(() => jpLiveDebug.state.results.length && jpLiveDebug.state.results[jpLiveDebug.state.results.length - 1].outcome == 'wrong'); await p.keyboard.press('y'); await wait(80);
        const after = await unf(p); await p.keyboard.press('Escape'); await p.click('.jp-quit'); await G(p, () => { window.__say = 20; });
        if (!after) { console.log('note  nothing kept yet'); await p.close(); continue; }
        const back = await cont(p); say('y during a clue, then out before it ends: the kept money includes a clue you will play again' + (con ? ' (contestants on)' : ''), JSON.stringify(kept.scores) != JSON.stringify(back.scores), { asOfTheLastClue: kept, afterY: after, continued: back }); await p.close(); }
    },
    // A kept game, then a new one on the same page; y in its first clue; out before it ends.
    async newGameOverKept() {
        const p = await open(NOCON); await p.click('.jp-start'); for (let i = 0; i < 3; i++) { const num = await pickNth(p, 1); await answer(p, await right(p, num)); await p.waitForSelector('.jp-picking-now', { timeout: 15000 }); }
        await p.keyboard.press('Escape'); await p.click('.jp-quit'); const kept = await unf(p);
        await p.click('#live_btn'); await p.waitForSelector('.jp-start'); await p.click('.jp-start'); await G(p, () => { window.__say = 1500; });
        await wait(300); await pickNth(p); await answer(p, 'banana'); await p.waitForFunction(() => jpLiveDebug.state.results.length); await p.keyboard.press('y'); await wait(80); const after = await unf(p);
        say('a correction in a new game changes the older kept game', JSON.stringify(kept) != JSON.stringify(after), { kept, after }); await p.close();
    },
    // y after the Final ruling, out before the last line: the Final is played again when you come back, so its money mustn't be kept.
    async fixFinalThenQuit() {
        const p = await open(Object.assign({ }, NOCON, { buzzWindowSeconds: 1, fjSeconds: 2 }), { html: fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'short.html'), 'utf8') });
        await p.click('.jp-start'); const n = await pickNth(p); await answer(p, await right(p, n)); await p.waitForSelector('.jp-picking-now');
        await G(p, () => { const done = jpLiveDebug.state.played; let left = { }; for (let i = 60; i > 0; i--) if (clues[i] && clues[i].id && !done[i]) { const r = i > 30; if (left[r]) done[i] = true; left[r] = 1; } window.__t = setInterval(() => { if (jpLiveDebug.state.round == 'FJ') return; const c = document.querySelector('.jp-pickable'); if (c) c.click(); const w = document.querySelector('.jp-ok'); if (w) w.click(); }, 60); });
        await p.waitForFunction(() => jpLiveDebug.state.round == 'FJ' && document.querySelector('.jp-wager'), null, { timeout: 55000 }); await G(p, () => clearInterval(__t)); const kept = await unf(p);
        const all = await G(p, () => jpLiveDebug.state.scores.You); await p.fill('.jp-wager', String(all)); await p.keyboard.press('Enter'); await p.waitForSelector('.jp-answer.jp-show', { timeout: 20000 }); await p.fill('.jp-input', 'banana'); await p.keyboard.press('Enter');
        await p.waitForFunction(() => jpLiveDebug.state.results.some(r => r.kind == 'fj'), null, { timeout: 30000, polling: 10 }); await G(p, () => { window.__say = 1500; }); await p.keyboard.press('y'); await wait(60); const after = await unf(p); await p.click('.jp-pause-btn'); await p.click('.jp-quit'); const later = await unf(p);
        say('y after the Final ruling, then out: the kept game has the money of the Final before the Final', JSON.stringify(kept.scores) != JSON.stringify((later || kept).scores), { kept, after, later }); await p.close();
    },
    // y after a ruling (or Edit results), then Save and quit: is the money kept?
    async fixThenQuit() {
        const p = await open(NOCON); await p.click('.jp-start'); await p.waitForSelector('.jp-pickable'); await p.click('.jp-pickable'); await answer(p, 'banana');
        await p.waitForSelector('.jp-picking-now'); await p.keyboard.press('y'); await wait(150);
        const live = await G(p, () => jpLiveDebug.state.scores.You); await p.keyboard.press('Escape'); await p.click('.jp-quit');
        await p.click('#live_btn'); const go = await p.$('.jp-go-on:not([hidden])'); if (!go) return say('fix a ruling, save and quit', false, 'this version doesn\'t keep unfinished games');
        await go.click(); await p.waitForSelector('.jp-pickable'); const back = await G(p, () => jpLiveDebug.state.scores.You);
        say('fix a ruling, save and quit, continue: the fix is lost', back != live, { before: live, after: back }); await p.close();
    },
    // Chrome's recognizer reports words as they come: "fifteen" on the way to "fifteen hundred".
    async spokenWager() {
        const p = await open(Object.assign({ }, NOCON, { micMode: 'toggle', voicePick: false })); await p.click('.jp-start'); await p.waitForSelector('.jp-pickable');
        const dd = await G(p, () => { for (let n in clues) if (clues[n] && clues[n].dd_wager) return n; return null; });
        await G(p, () => { jpLiveDebug.state.scores.You = 3000; }); await p.click('.jp-cell[data-num="' + dd + '"]'); await p.waitForSelector('.jp-wager'); await wait(200);
        if (!await G(p, () => window.__recs.length)) return say('spoken wager', false, 'not listening: ' + await G(p, () => document.querySelector('.jp-panel').textContent.slice(0, 200) + JPAudio.recognitionSupported() + JSON.stringify([ jpLiveDebug.settings.answerMode, jpLiveDebug.settings.micMode, JPAudio.micLog ]))); await G(p, () => { __hear([ '15' ], false); }); await wait(100); await G(p, () => { __hear([ '1500' ], true); }); await wait(300);
        const said = await G(p, () => (document.querySelector('.jp-podium.jp-you .jp-pline') || { }).textContent + ' | ' + ((document.querySelector('.jp-clue-cat-val') || { }).textContent || ''));
        const w = +(/wagers \$([\d,]+)/.exec(said) || [ 0, '-1' ])[1].replace(/,/g, '');
        say('a spoken "fifteen hundred" is taken as $15', w == 15, said); await p.close();
    },
    // A clue still on the screen when the game is restarted from the pause menu.
    async restartMidClue() {
        const p = await open(NOCON); await p.click('.jp-start'); await p.waitForSelector('.jp-pickable'); await p.click('.jp-pickable'); await p.waitForSelector('.jp-clue.jp-lit');
        await p.keyboard.press('Escape'); await p.click('.jp-restart'); await p.waitForSelector('.jp-start'); await G(p, () => document.activeElement.blur());
        await p.keyboard.press('Space'); await wait(200); await p.mouse.click(20, 400); await wait(300);
        const s = await G(p, () => ({ answer: document.querySelector('.jp-answer').classList.contains('jp-show'), hint: document.querySelector('.jp-hint').textContent, start: !!document.querySelector('.jp-start'), stats: jpLiveDebug.state.stats.buzzWins }));
        say('restart in the middle of a clue leaves its buzzer on', s.answer || s.stats > 0 || !!s.hint.trim(), s); await p.close();
    },
    // Settings and scores saved by 0.14.4, opened by this version.
    async oldData() {
        const old = { difficulty: 'hard', customMedian: 500, customSpread: 0.9, buzzKey: 'b', playerCount: 2, players: [ { name: 'Al', key: 'b' }, { name: 'Bea', key: 'k' }, { name: 'Player 3', key: 'l' } ], mousePlayer: 1, contestantsOn: false, hostVoice: 'Samantha', rate: 1.265, settingsVersion: 6, answerMode: 'typed', micMode: 'off', contestantVoices: false, contestantEngine: 'system', voicePick: false, readCategories: false, intro: false, sfx: false, fjMusic: 'off', upper: false, answerSeconds: 7, buzzWindowSeconds: 9, lockoutMs: 400, ddAnswerSeconds: 8, fjSeconds: 30, autoAdvanceMs: 1500, voiceEngine: 'system', neuralVoice: 'bm_george', neuralDevice: 'wasm', mediaCredit: 'none', micDevice: 'default', outDevice: 'default', earEngine: 'chrome', earSize: 'small', earDevice: 'auto' };
        const scores = [ { id: 'a1', date: '2026-11-01T10:00:00Z', game: 'Show #1', gameId: '9000', player: 'You', score: 12000, place: 1, won: true, coryat: 9000, dd: { n: 1, right: 1, wagers: 2000 }, fj: { played: 1, right: 1, wager: 1000 }, answered: 20, correct: 15, clues: 60, buzzWins: 20, difficulty: 'hard', contestants: [ { name: 'X', score: 1 } ], others: [ ] }, { id: 'a0', date: '2026-10-01T10:00:00Z', game: 'Show #0', gameId: '8999', score: -200, place: 3, won: false, answered: 0, correct: 0 } ];
        const p = await open(old, { store: { jpLiveScores: JSON.stringify(scores) } });
        const now = await G(p, () => jpLiveDebug.settings), diff = Object.keys(old).filter(k => JSON.stringify(now[k]) != JSON.stringify(old[k]));
        await p.click('.jp-setup-actions .jp-scores, .jp-scores'); await p.waitForSelector('.jp-stats, .jp-tiles'); const rows = await p.locator('table.jp-scores tr').count();
        say('settings or scores from 0.14.4 lost', diff.length > 0 || rows < 2, { changed: diff, rows }); await p.close();
    },
    // Two people, one of them wrong, then the other: money, control and what "y" does.
    async twoAtOneKeyboard() {
        const p = await open(Object.assign({ }, NOCON, { playerCount: 2, players: [ { name: 'Al', key: 'a' }, { name: 'Bea', key: 'b' }, { name: 'C', key: 'l' } ] })); await p.click('.jp-start'); await p.waitForSelector('.jp-pickable');
        const num = await G(p, () => +document.querySelector('.jp-pickable').dataset.num); await p.click('.jp-pickable'); await p.waitForSelector('.jp-clue.jp-lit');
        await p.keyboard.press('a'); await p.waitForSelector('.jp-answer.jp-show'); await wait(60); await p.fill('.jp-input', 'banana'); await p.keyboard.press('Enter'); await wait(300);
        await p.waitForSelector('.jp-clue.jp-lit'); await p.keyboard.press('a'); await wait(100); const again = await G(p, () => document.querySelector('.jp-answer').classList.contains('jp-show'));
        await p.keyboard.press('b'); await p.waitForSelector('.jp-answer.jp-show'); await wait(60); const right = await G(p, n => jpLiveDebug.clueInfo(n).correct.replace(/<[^>]+>/g, ''), num); await p.fill('.jp-input', right); await p.keyboard.press('Enter');
        await p.waitForSelector('.jp-picking-now'); const s = await G(p, () => ({ scores: jpLiveDebug.state.scores, control: jpLiveDebug.state.control }));
        say('two at one keyboard: wrong money or control', again || s.scores.Al != -200 || s.scores.Bea != 200 || s.control != 'Bea', s);
        // The first was right after all (Edit results): both keep the money for one clue?
        await p.keyboard.press('Escape'); await p.click('.jp-show-results'); await p.click('.jp-results tr[data-id="0"] input[value=right]'); const e = await G(p, () => ({ scores: jpLiveDebug.state.scores, control: jpLiveDebug.state.control }));
        say('two at one keyboard, the first ruled right afterwards: both are paid for the same clue', e.scores.Al == 200 && e.scores.Bea == 200, e); await p.close();
    },
    // Keyboard only: Tab to "True Daily Double" and press Enter.
    async wagerByKeyboard() {
        const p = await open(NOCON); await p.click('.jp-start'); await p.waitForSelector('.jp-pickable');
        const dd = await G(p, () => { for (let n in clues) if (clues[n] && clues[n].dd_wager) return n; return null; });
        await G(p, () => { jpLiveDebug.state.scores.You = 3000; }); await p.click('.jp-cell[data-num="' + dd + '"]'); await p.waitForSelector('.jp-wager'); await wait(200);
        await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); const on = await G(p, () => document.activeElement.textContent); await p.keyboard.press('Enter'); await wait(300);
        const s = await G(p, () => ({ still: !!document.querySelector('.jp-wager'), focus: document.activeElement.className }));
        say('Enter on "' + on.slice(0, 18) + '" does nothing but move the cursor back', s.still, s);
        if (!s.still) { await p.close(); return; }
        await p.fill('.jp-wager', '30000'); await p.keyboard.press('Enter'); await wait(300); const w = await G(p, () => document.querySelector('.jp-podium.jp-you .jp-pline').textContent);
        say('a mistyped $30,000 with $3,000 becomes a bet of everything, without a word', /3,000$/.test(w), w); await p.close();
    },
    async wagerTooBig() {
        const p = await open(NOCON); await p.click('.jp-start'); await p.waitForSelector('.jp-pickable');
        const dd = await G(p, () => { for (let n in clues) if (clues[n] && clues[n].dd_wager) return n; return null; });
        await G(p, () => { jpLiveDebug.state.scores.You = 3000; }); await p.click('.jp-cell[data-num="' + dd + '"]'); await p.waitForSelector('.jp-wager'); await wait(200);
        await p.fill('.jp-wager', '30000'); await p.keyboard.press('Enter'); await wait(300);
        const w = await G(p, () => ({ open: !!document.querySelector('.jp-wager'), says: (document.querySelector('.jp-wager-note') || { }).textContent }));
        say('a mistyped $30,000 with $3,000 becomes a bet of everything, without a word', !w.open || !/3,000/.test(w.says || ''), w); await p.close();
    },
    // The contestants switched on in the middle of a game that started without them.
    async contestantsMidGame() {
        const p = await open(NOCON); await p.click('.jp-start'); await p.waitForSelector('.jp-pickable'); await p.keyboard.press('Escape'); await p.click('.jp-show-settings'); await p.waitForSelector('.jp-form');
        const box = p.locator('.jp-form input[data-s="contestantsOn"]').first(); await box.check(); await wait(100); await p.click('.jp-resume'); await wait(200);
        const s = await G(p, () => ({ standings: jpLiveDebug.standingsSentence(), scores: jpLiveDebug.state.scores, podiums: document.querySelectorAll('.jp-podium').length }));
        say('contestants switched on during a game have no score', /NaN|undefined/.test(s.standings), s);
        await p.click('.jp-pickable'); await wait(2500); const t = await G(p, () => ({ scores: jpLiveDebug.state.scores, podiums: document.querySelectorAll('.jp-podium').length })); say('and play with no podium', t.podiums < 4 && Object.keys(t.scores).length > 1, t); await p.close();
    },
    // A friend's challenge opened by someone whose computer is set to two players.
    async challengeForTwo() {
        const run = '1' + 'IK'.repeat(3) + 'AA'.repeat(58);
        const p = await open(Object.assign({ }, NOCON, { playerCount: 2 }), { hash: '#jplive-challenge=' + encodeURIComponent('Sam~4200~3000~' + run) });
        const s = await G(p, () => ({ banner: (document.querySelector('.jp-challenge') || { }).textContent || '', podiums: [ ...document.querySelectorAll('.jp-pname') ].map(x => x.textContent) }));
        if (!s.banner) { say('a challenge with two players', false, 'no challenge links in this version'); return p.close(); }
        say('with two players set, a challenge says "Play against Sam" but Sam isn\'t there', /Play against Sam/.test(s.banner) && !s.podiums.includes('Sam'), s); await p.close();
    },
    // Leave at the Final wager and come back: same money, same place, and the game can be finished.
    async quitAtFinal() {
        const p = await open(Object.assign({ }, NOCON, { buzzWindowSeconds: 2, fjSeconds: 3 }), { html: fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'short.html'), 'utf8') });
        const drive = () => G(p, () => { window.__t = setInterval(() => { if (jpLiveDebug.state.round == 'FJ') return; const c = document.querySelector('.jp-pickable'); if (c) c.click(); const w = document.querySelector('.jp-ok'); if (w) w.click(); }, 60); });
        await p.click('.jp-start'); await p.waitForSelector('.jp-pickable'); const n = await G(p, () => +document.querySelector('.jp-pickable').dataset.num); await p.click('.jp-pickable'); await answer(p, await G(p, n => jpLiveDebug.clueInfo(n).correct.replace(/<[^>]+>/g, ''), n)); await p.waitForSelector('.jp-picking-now');
        if (!await G(p, () => /continueGame|jpLiveUnfinished/.test(Object.keys(localStorage).join()))) { say('leave at the Final wager', false, 'games aren\'t kept in this version'); return p.close(); }
        await G(p, () => { const done = jpLiveDebug.state.played; let left = { }; for (let i = 60; i > 0; i--) if (clues[i] && clues[i].id && !done[i]) { const r = i > 30; if (left[r]) done[i] = true; left[r] = 1; } });       // one clue left in each round
        await drive(); const fin = () => p.waitForFunction(() => jpLiveDebug.state.round == 'FJ' && document.querySelector('.jp-wager'), null, { timeout: 55000 });
        await fin(); const a = await G(p, () => jpLiveDebug.state.scores.You); await G(p, () => clearInterval(__t)); await p.click('.jp-pause-btn'); await p.click('.jp-quit'); await p.click('#live_btn'); await p.click('.jp-go-on'); await fin(); const b = await G(p, () => jpLiveDebug.state.scores.You);
        await p.fill('.jp-wager', '1'); await p.keyboard.press('Enter'); await p.waitForSelector('.jp-again', { timeout: 30000 }); const end = await G(p, () => ({ score: jpLiveDebug.state.scores.You, kept: JSON.parse(localStorage.getItem('jpLiveScores')).length, left: localStorage.getItem('jpLiveUnfinished') }));
        say('leaving at the Final wager and coming back goes wrong', a != b || end.kept != 1 || end.left != '{}', { a, b, end }); await p.close();
    },
};
(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] });
    const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(T);
    await Promise.all(want.map(async n => { try { await T[n](); } catch (e) { console.log('??    ' + manifest.version + '  ' + n + ': ' + e.message.split('\n').slice(0, 3).join(' ')); } }));
    await browser.close();
})();
