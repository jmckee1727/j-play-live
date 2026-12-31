// The daily game in a browser, on made-up archive pages: the way in, a game passed over because the archive
// has only part of it, the first screen, the end, the shared text, a second try, coming back later.
//   PW_CHROME=... node test/daily_test.js [folder for pictures]
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), D = require('../daily.js'), SHOTS = process.argv[2];
const EXT = path.resolve(__dirname, '..'), manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8')), file = f => fs.readFileSync(path.join(EXT, f), 'utf8');
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
let bad = 0; const ok = (n, c, i) => { if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || i == null ? '' : ': ' + i)); };
const whole = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8'), today = D.dayKey(), first = D.gameFor(today, 0), second = D.gameFor(today, 1), third = D.gameFor(today, 2);
const QUIET = { voiceEngine: 'system', earEngine: 'chrome', micMode: 'off', sfx: false, intro: false, readCategories: false, contestantVoices: false, settingsVersion: 6, difficulty: 'custom', customMedian: 4000, autoAdvanceMs: 0 };
const yesterday = D.dayKey(new Date(Date.now() - 864e5));
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] });
    // broken: games the archive has only in part; seed: what the extension's storage holds at first
    async function open(url, o) {
        o = Object.assign({ broken: [ ], seed: { }, w: 1366, h: 650 }, o);
        const ctx = await browser.newContext({ viewport: { width: o.w, height: o.h } }), page = await ctx.newPage(); page.visits = [ ];
        page.on('pageerror', e => ok('page error ' + e.message, false));
        await page.route('**/*', r => { const u = new URL(r.request().url()), id = +u.searchParams.get('game_id');
            if (u.hostname == 'site.test') { const f = path.join(EXT, u.pathname.slice(1)); return fs.existsSync(f) ? r.fulfill({ path: f }) : r.abort(); }
            if (!/showgame/.test(u.pathname)) return r.abort(); page.visits.push(id);
            r.fulfill({ contentType: 'text/html', body: o.broken.includes(id) ? '<title>J! Archive - Show #1, aired 1990-01-01</title><body>ERROR: No game ' + id + ' in database.</body>' : o.part == id ? whole.replace(/id="clue_J_/g, 'data-gone="') : whole }); });
        await page.addInitScript(o => {
            const real = window.chrome, get = () => JSON.parse(localStorage.getItem('ext') || '{}');
            if (location.hostname == 'j-archive.com' || location.pathname == '/welcome.html') {
                if (!sessionStorage.seeded) { sessionStorage.seeded = 1; localStorage.setItem('ext', JSON.stringify(o.seed)); localStorage.setItem('jpLiveSettings', JSON.stringify(o.s)); }
                window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: async () => ({ ok: false }), onMessage: { addListener() { } } }, storage: { local: { get(k, cb) { setTimeout(() => cb(get()), 0); }, set(v, cb) { localStorage.setItem('ext', JSON.stringify(Object.assign(get(), v))); if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
            }
            Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), 20); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
            window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.__copied = t; } } });
            if (location.hostname == 'j-archive.com') document.addEventListener('DOMContentLoaded', () => { for (const c of o.css) { const s = document.createElement('style'); s.textContent = c; document.head.appendChild(s); } for (const c of o.js) (0, eval)(c); });
        }, { seed: o.seed, s: QUIET, css: css.map(file), js: js.map(file) });
        await page.goto(url); return page;
    }
    const game = id => 'https://j-archive.com/showgame.php?game_id=' + id, at = p => +new URL(p.url()).searchParams.get('game_id'), shot = async (p, n) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, n + '.png') }); };
    const PLAYED = { jpLivePlayed: { 9537: { t: 'Show #9, aired 2025-01-02', d: '2025-06-01T10:00:00Z', s: 9000, w: true, p: 1, n: 1, next: '9538' } }, jpLiveLast: { id: '9537', t: 'Show #9, aired 2025-01-02', d: '2025-06-01T10:00:00Z', next: '9538' } };
    const answer = async (p, text) => { await p.waitForSelector('.jp-clue.jp-lit', { timeout: 20000 }); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await p.keyboard.type(text); await p.keyboard.press('Enter'); };

    async function dayOne() {
        // ---- someone new: nothing about a daily game
        let p = await open(game(500)); await p.waitForSelector('.jp-continue'); ok('someone new gets no daily game to choose', !/today/i.test(await p.textContent('.jp-continue')), await p.textContent('.jp-continue')); await p.context().close();
        p = await open(game(500), { seed: { jpLiveDaily: { game: { }, done: { [yesterday]: { run: 'y', score: 100 } } }, jpLivePlayed: { 8111: { t: 'Show #9', d: '2026-12-30T10:00:00Z', s: 100, p: 1, n: 1, daily: yesterday } }, jpLiveLast: null } }); await p.waitForSelector('.jp-continue-go'); ok('someone who has only played daily games gets today\'s', await p.textContent('.jp-continue-go') == 'Play today\'s game', await p.textContent('.jp-continue')); await p.context().close();
        // ---- from the panel, past two games the archive doesn't have in full
        p = await open(game(500), { seed: Object.assign({ jpLiveDaily: { game: { }, done: { [yesterday]: { run: 'y', score: 100 } } } }, PLAYED), broken: [ first ], part: second }); await p.waitForSelector('.jp-continue-go');
        ok('the panel leads with it', await p.textContent('.jp-continue-go') == 'Play today\'s game' && /Play the next game/.test(await p.textContent('.jp-continue-more'))); await shot(p, '1-panel');
        await p.click('.jp-continue-go'); await p.waitForSelector('.jp-start', { timeout: 15000 });
        ok('games in part are passed over', at(p) == third && p.visits.join() == [ 500, first, second, third ].join(), p.visits.join());
        ok('the first screen says what it is', /Daily game( #\d+)?\./.test(await p.textContent('.jp-daily')) && (await p.locator('.jp-setup-actions button:visible').count()) <= 4); await shot(p, '2-first-screen');
        ok('the address is clean', !new URL(p.url()).hash);
        await p.click('.jp-door-people'); await p.click('[data-q=playerCount] [data-v="2"]'); ok('two at the keyboard: not the daily game, and the length is theirs to choose', !(await p.isVisible('.jp-daily')) && await p.isVisible('[data-q=gameLength]')); await p.click('[data-q=playerCount] [data-v="1"]'); ok('one again: it is, and it\'s a short one', await p.isVisible('.jp-daily') && !(await p.isVisible('[data-q=gameLength]')) && /about 10 minutes/.test(await p.textContent('.jp-pace')));
        await p.click('.jp-start'); await answer(p, 'the Nile'); await p.waitForFunction(() => jpLiveDebug.state.results.length == 1 && jpLiveDebug.state.phase == 'pick');
        await p.waitForFunction(() => localStorage.getItem('jpLiveUnfinished'));      // written once the clue is quite over
        ok('the kept game knows its day', await p.evaluate(id => JSON.parse(localStorage.getItem('jpLiveUnfinished'))[id].daily, third) == today);
        // ---- left, and picked up on another day
        await p.evaluate(({ id, y }) => { const u = JSON.parse(localStorage.getItem('jpLiveUnfinished')); u[id].daily = '2026-12-01'; localStorage.setItem('jpLiveUnfinished', JSON.stringify(u)); }, { id: third });
        await p.reload(); await p.click('#live_btn'); await p.click('.jp-go-on'); await p.waitForSelector('.jp-board'); ok('picked up later, it keeps the day it began', await p.evaluate(() => jpLiveDebug.state.daily) == '2026-12-01');
        await p.goto(game(500)); await p.goto(game(third) + '#jplive-daily'); await p.waitForSelector('.jp-start'); await p.click('.jp-start'); await answer(p, 'the Nile'); await p.waitForFunction(() => jpLiveDebug.state.results.length == 1 && jpLiveDebug.state.phase == 'pick');
        await p.evaluate(() => jpLiveDebug.showFinalStandings()); await p.waitForSelector('.jp-daily-marks'); await p.waitForTimeout(300); await shot(p, '3-end');
        const res = await p.evaluate(t => JSON.parse(localStorage.getItem('ext')).jpLiveDaily.done[t], today), score = await p.evaluate(() => jpLiveDebug.state.scores.You);
        ok('the result is kept', res && res.score == score && res.one.length > 0, JSON.stringify(res)); ok('two days in a row', /2 days in a row/.test(await p.textContent('.jp-daily-result')), await p.textContent('.jp-daily-result'));
        await p.click('.jp-daily-copy'); const text = await p.evaluate(() => window.__copied); console.log(text); if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'shared.txt'), text);
        ok('it copies the money, the marks and the link', text.includes(D.money(score)) && text.includes(res.one) && /#daily$/.test(text));
        const words = await p.evaluate(() => { const out = [ ]; for (let i = 0; i < 13; i++) { const c = categories[i]; if (c) out.push((c.querySelector('.category_name') || c).textContent.trim()); } for (let n = 1; n < 61; n++) try { out.push(jpLiveDebug.clueInfo(n).correct); } catch (e) { } out.push(...nicknames.slice(0, 3), String(new URL(location).searchParams.get('game_id'))); return out.filter(w => w && w.length > 2); });
        ok('and gives nothing away', words.length > 40 && !words.some(w => text.toLowerCase().includes(w.toLowerCase())), words.filter(w => text.toLowerCase().includes(w.toLowerCase())).join('|'));
        // ---- a call corrected after the end follows; a second try doesn't count
        await p.evaluate(() => jpLiveDebug.setOutcome(jpLiveDebug.state.results[0], 'wrong')); await p.evaluate(() => jpLiveDebug.showFinalStandings()); await p.waitForSelector('.jp-daily-marks'); const fixed = await p.evaluate(t => JSON.parse(localStorage.getItem('ext')).jpLiveDaily.done[t], today); ok('a corrected call is in the result', fixed.one == '\u274C' && fixed.score == await p.evaluate(() => jpLiveDebug.state.scores.You), JSON.stringify(fixed));
        await p.click('.jp-again'); await p.click('.jp-start'); await p.waitForSelector('.jp-board'); await p.evaluate(() => { jpLiveDebug.state.scores.You = 77700; jpLiveDebug.showFinalStandings(); }); await p.waitForSelector('.jp-daily-marks');
        ok('a second try: the first one counts', /first try counts/.test(await p.textContent('.jp-daily-result')) && !/77,700/.test(await p.textContent('.jp-daily-result'))); await p.click('.jp-daily-copy'); ok('and is what gets copied', !/77,700/.test(await p.evaluate(() => window.__copied)));
        await p.evaluate(() => { jpLiveDebug.pushHistory('J', 1); jpLiveDebug.rewindTo(0); }); await p.waitForSelector('.jp-board'); await p.evaluate(() => { JPClock.pause(); jpLiveDebug.state.scores.You = 88800; jpLiveDebug.showFinalStandings(); }); await p.waitForSelector('.jp-daily-marks'); ok('rewound after the end: still the first try', !/88,800/.test(await p.textContent('.jp-daily-result')), await p.textContent('.jp-daily-result'));
        // ---- back on the archive
        await p.goto(game(500)); await p.waitForSelector('.jp-continue-go'); ok('played: the panel goes back to the next game after your own last one, with today\'s money', await p.textContent('.jp-continue-go') == 'Play the next game' && /9538#/.test(await p.getAttribute('.jp-continue-go', 'href')) && /Last played: Show #9,/.test(await p.textContent('.jp-continue')) && /Today's game: -?\$/.test(await p.textContent('.jp-continue')), await p.textContent('.jp-continue')); await shot(p, '4-panel-after'); await p.context().close();
    }
    async function others() {
        let p = await open(game(first), { seed: PLAYED }); await p.waitForSelector('.jp-continue-go'); await p.click('.jp-continue-go'); await p.waitForSelector('.jp-daily'); ok('already on the page of today\'s game: it opens here', at(p) == first); await p.context().close();
        p = await open(game(first), { seed: PLAYED }); await p.click('#live_btn'); await p.waitForSelector('.jp-daily'); ok('opened with Play Live, it is still the daily game', true); await p.context().close();
        p = await open(game(9537), { seed: PLAYED }); await p.click('#live_btn'); await p.waitForSelector('.jp-start'); ok('any other game has none of it', !(await p.locator('.jp-daily').count())); await p.click('.jp-start'); await p.waitForSelector('.jp-board'); await p.evaluate(() => jpLiveDebug.showFinalStandings()); ok('nor at its end', !(await p.locator('.jp-daily-copy').count()) && await p.isVisible('.jp-chal')); await p.context().close();
        p = await open(game(4) + '#jplive-daily', { seed: PLAYED }); await p.waitForSelector('.jp-daily'); ok('a link kept from another day opens today\'s', at(p) == first); await p.context().close();
        p = await open(game(first) + '#jplive-daily', { seed: PLAYED, broken: Array.from({ length: D.TRIES }, (_, i) => D.gameFor(today, i)) }); await p.waitForURL(/game_id=9537/, { timeout: 40000 }); await p.waitForSelector('.jp-start'); ok('none of them there: a game that is', true); await p.context().close();
        p = await open(game(first) + '#jplive-challenge=' + encodeURIComponent('Ann~5000~4000')); await p.waitForSelector('.jp-challenge'); ok('a friend\'s challenge on it is that challenge', await p.locator('.jp-challenge').count() == 1 && /Ann/.test(await p.textContent('.jp-challenge'))); await p.click('.jp-start'); await p.waitForSelector('.jp-board'); ok('and not the daily game', await p.evaluate(() => jpLiveDebug.state.daily === '' && !jpLiveDebug.state.short)); await p.context().close();
    }
    async function pages() {
        let p = await open('https://site.test/index.html#daily'); await p.waitForSelector('#invite:not([hidden])'); ok('the shared link\'s page offers today\'s game', await p.getAttribute('#invite-go', 'href') == game(first) + '#jplive-daily' && /today/.test(await p.textContent('#invite-title'))); await shot(p, '5-shared-link'); await p.context().close();
        p = await open('https://site.test/index.html'); ok('without it, the page is as it was', await p.isVisible('#intro') && !(await p.isVisible('#invite'))); await p.context().close();
        p = await open('https://site.test/welcome.html'); await p.waitForTimeout(200); ok('the toolbar page, someone new: their first game', /first game/.test(await p.textContent('#play'))); await p.context().close();
        p = await open('https://site.test/welcome.html', { seed: PLAYED }); await p.waitForSelector('#next'); ok('the toolbar page: today\'s game, and the next one as a link', /today/.test(await p.textContent('#play')) && /jplive-daily/.test(await p.getAttribute('#play', 'href')) && /9538#jplive-next/.test(await p.getAttribute('#next', 'href'))); await shot(p, '6-toolbar-page'); await p.context().close();
        p = await open('https://site.test/welcome.html', { seed: Object.assign({ jpLiveDaily: { game: { [today]: first }, done: { [today]: { run: 'a', score: 5200 } } } }, PLAYED) }); await p.waitForFunction(() => /5,200/.test(document.querySelector('#text').textContent)); ok('played: the next game, and how today went', /next game/.test(await p.textContent('#play'))); await p.context().close();
        p = await open(game(first) + '#jplive-daily', { seed: PLAYED, w: 900, h: 600 }); await p.waitForSelector('.jp-daily'); await p.waitForTimeout(200); const b = await p.locator('.jp-start').boundingBox(); ok('a small window: Start is in view', b.y + b.height <= 600, JSON.stringify(b)); await shot(p, '7-first-screen-small'); await p.context().close();
    }
    async function wholeGame() {
        // ---- a daily game played to the end, answering most clues, some of them wrong
        const p = await open(game(first) + '#jplive-daily', { seed: PLAYED, h: 768 }); await p.waitForSelector('.jp-start'); await p.evaluate(() => { const s = jpLiveDebug.settings; s.difficulty = 'medium'; s.answerSeconds = 3; }); await p.click('.jp-start');
        await p.evaluate(() => { let n = 0, seen = null; const key = (k, el) => (el || document).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k == ' ' ? 'Space' : k, bubbles: true }));
            setInterval(() => { const g = jpLiveDebug.state, box = document.querySelector('.jp-input'), open = document.querySelector('.jp-answer.jp-show'), clue = document.querySelector('.jp-clue.jp-lit'), cell = document.querySelector('.jp-cell.jp-pickable'), wager = document.querySelector('.jp-wager-panel input');
                if (wager && wager.offsetParent) { wager.value = '200'; wager.dispatchEvent(new Event('input', { bubbles: true })); const b = document.querySelector('.jp-wager-panel button'); if (b) b.click(); return; }
                if (open) { if (box.dataset.n == g.results.length) return; box.dataset.n = g.results.length; const c = g.current && jpLiveDebug.clueInfo(g.current.num); box.value = n++ % 4 == 2 || !c ? 'banana bread' : c.abbrev || c.correct; key('Enter', box); return; }
                if (clue && seen != g.current.num && g.current.num % 2) { seen = g.current.num; setTimeout(() => key(' '), 60); return; }
                if (cell && document.querySelector('.jp-picking-now')) cell.click(); }, 40); });
        await p.waitForSelector('.jp-daily-marks', { timeout: 280000 }); await p.waitForTimeout(400); await shot(p, '3-end-of-a-whole-game'); await p.click('.jp-daily-copy'); const text = await p.evaluate(() => window.__copied); console.log(text); if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'shared-whole-game.txt'), text);
        ok('a whole game: a line for each round', /Round .+\nFinal .+\nhttps/.test(text) && !/Round 2/.test(text), text); ok('and its marks are your answers', (text.match(/\u{1F7E9}|\u274C/gu) || [ ]).length == await p.evaluate(() => jpLiveDebug.state.results.filter(r => r.outcome != 'none').length)); await p.context().close();
    }
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    await Promise.all([ dayOne, others, pages, wholeGame ].map(f => f().catch(e => ok(f.name + ' ran', false, e.message.split('\n').slice(0, 3).join(' ')))));
    await browser.close(); console.log(bad ? bad + ' failed' : 'all passed'); process.exit(bad ? 1 : 0);
})();
