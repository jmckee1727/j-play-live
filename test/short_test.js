// The short game (one round and the final) in a browser, on a small made-up game: choosing it, leaving and
// picking it up, the end, High scores apart from whole games, and a friend's challenge made from one.
//   PW_CHROME=... node test/short_test.js [folder for pictures]
const fs = require('fs'), path = require('path'), SHOTS = process.argv[2];
const EXT = path.resolve(__dirname, '..'), manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat(), file = f => fs.readFileSync(path.join(EXT, f), 'utf8');
let bad = 0; const ok = (n, c, i) => { if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || i == null ? '' : ': ' + String(i).slice(0, 300))); };
(async () => {
    const { chromium } = require('playwright');
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] });
    const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'short.html'), 'utf8');
    async function open(url, body, settings) {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } }), page = await ctx.newPage();
        page.on('pageerror', e => ok('page error ' + e.message, false));
        await page.route('**/*', r => { const u = new URL(r.request().url()); if (u.hostname == 'site.test') { const f = path.join(EXT, u.pathname.slice(1)); return fs.existsSync(f) ? r.fulfill({ path: f }) : r.abort(); } return /showgame/.test(u.pathname) ? r.fulfill({ contentType: 'text/html', body: body || html }) : r.abort(); });
        await page.addInitScript(o => {
            if (location.hostname != 'j-archive.com') return;
            window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: async () => ({ ok: false }), onMessage: { addListener() { } } }, storage: { local: { get(k, cb) { cb({ }); }, set(v, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
            Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { (window.__said = window.__said || [ ]).push(u.text); setTimeout(() => u.onend && u.onend(), 20); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
            window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
            if (!localStorage.getItem('jpLiveSettings')) localStorage.setItem('jpLiveSettings', JSON.stringify({ voiceEngine: 'system', earEngine: 'chrome', micMode: 'off', sfx: false, fjMusic: 'off', intro: false, readCategories: false, contestantVoices: false, difficulty: 'custom', customMedian: 1400, settingsVersion: 6, autoAdvanceMs: 60, fjSeconds: 2, gameLength: o.length || 'full' }));
            document.addEventListener('DOMContentLoaded', () => { for (const c of o.css) { const s = document.createElement('style'); s.textContent = c; document.head.appendChild(s); } for (const c of o.js) (0, eval)(c); });
        }, { css: css.map(file), js: js.map(file), length: settings });
        await page.goto(url); return page;
    }
    const GAME = 'https://j-archive.com/showgame.php?game_id=9537', shot = async (p, n) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
    const pressed = p => p.textContent('[data-q=gameLength] [aria-pressed=true]');
    // Plays until `upTo` clues are done (or to the end), right every time.
    const play = (p, upTo) => p.evaluate(upTo => { clearInterval(window.__bot); let lit = null, wag = null, ans = null; const q = s => document.querySelector(s), G = () => jpLiveDebug.state;
        window.__bot = setInterval(() => { const cells = [ ...document.querySelectorAll('.jp-cell.jp-pickable') ]; if (upTo && Object.keys(G().played).length >= upTo) { clearInterval(window.__bot); window.__stopped = true; return; } if (cells.length) cells[0].click();
            const l = q('.jp-clue.jp-lit'); if (l && l !== lit) setTimeout(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })), 200); lit = l || null;
            const w = q('.jp-wager'); if (w && w !== wag) { wag = w; w.value = Math.round(+w.max / 2); w.dispatchEvent(new Event('input', { bubbles: true })); q('.jp-ok').click(); }
            const i = q('.jp-answer.jp-show .jp-input'); if (i && !ans) { const s = G(), c = s.round == 'FJ' ? clues[61].correct_response : s.current && s.current.correct; i.value = 'what is ' + String(c || '').replace(/<[^>]+>/g, ''); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } ans = i || null; }, 30); }, upTo);

    let p = await open(GAME); await p.click('#live_btn'); await p.waitForSelector('.jp-start');
    ok('a whole game unless you say otherwise, and it says how long', await pressed(p) == 'Whole game' && /about 20 minutes/.test(await p.textContent('.jp-pace')));
    await p.click('[data-q=gameLength] [data-v=short]'); ok('Short says how long too', await pressed(p) == 'Short' && /One round and the final: about 10 minutes/.test(await p.textContent('.jp-pace')), await p.textContent('.jp-pace')); await shot(p, '1-short-chosen');
    ok('everyone is on the stage', await p.locator('.jp-stand').count() == 4 && await p.locator('.jp-stand.jp-you').count() == 1);
    await p.click('.jp-start'); await play(p, 2); await p.waitForFunction(() => window.__stopped, null, { timeout: 60000 }); await p.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('jpLiveUnfinished') || '{}')).some(u => Object.keys(u.played).length >= 2));
    // left, the other length chosen meanwhile, and picked up: it stays the short game it was
    await p.goto(GAME); await p.click('#live_btn'); ok('the choice is remembered', await pressed(p) == 'Short'); await p.click('[data-q=gameLength] [data-v=full]'); ok('beside Continue it says how long the game left here is', /left here is a short one/.test(await p.textContent('.jp-pace')), await p.textContent('.jp-pace')); await p.click('.jp-go-on'); await p.waitForSelector('.jp-board'); await play(p);
    await p.waitForSelector('.jp-roundend', { timeout: 60000 }); const mid = await p.textContent('.jp-roundend'); ok('the end of the round says what comes next', /One clue to go/.test(mid) && /You got \d+ of \d+ right/.test(mid) && await p.locator('.jp-bars li').count() == 4, mid); await p.waitForTimeout(700); await shot(p, '2-one-to-go');
    await p.waitForSelector('.jp-final-panel', { timeout: 60000 }); await p.evaluate(() => clearInterval(window.__bot));
    const end = await p.evaluate(() => { const G = jpLiveDebug.state, e = JSON.parse(localStorage.getItem('jpLiveScores')); return { nums: Object.keys(G.played).map(Number), short: e[0].short, fj: e[0].fj.played, said: window.__said.join(' '), link: jpLiveDebug.challengeLink('Priya', G.recorded), score: G.scores.You }; });
    ok('picked up, it went from the first round to the final', end.nums.every(n => n < 31 || n > 60) && end.fj == 1 && !/Double Jeopardy/.test(end.said), JSON.stringify(end.nums)); ok('and is kept as a short game', end.short === true);
    ok('the end says so', /Short game/.test(await p.textContent('.jp-final-panel')) && /short games/.test(await p.textContent('.jp-tiles')));
    ok('a win: paper from the top, then none', await p.locator('.jp-confetti i').count() > 20); await p.waitForTimeout(6000); ok('it clears up', !(await p.locator('.jp-confetti').count()));
    ok('and it offers no daily game', !/today.s game/i.test(await p.textContent('.jp-final-panel'))); await shot(p, '3-end');
    // High scores: with a whole game beside it, each has its own list
    await p.evaluate(() => { const l = JSON.parse(localStorage.getItem('jpLiveScores')); l.push(Object.assign({ }, l[0], { id: 'w', short: undefined, score: 31000, game: 'Show #77' })); localStorage.setItem('jpLiveScores', JSON.stringify(l)); });
    await p.click('.jp-final-panel .jp-scores'); ok('High scores opens on the short ones', await p.textContent('.jp-length-pick .jp-on') == 'Short games' && !/31,000/.test(await p.textContent('table.jp-scores'))); await shot(p, '4-scores');
    await p.click('.jp-length-pick [data-short=""]'); ok('whole games are a press away', /31,000/.test(await p.textContent('table.jp-scores')) && await p.locator('table.jp-scores tr').count() == 2); await p.context().close();
    // With nothing to wager, the screen before the last clue doesn't promise a wager
    p = await open(GAME, null, 'short'); await p.click('#live_btn'); await p.click('.jp-start'); await p.waitForSelector('.jp-board'); await p.evaluate(() => { const G = jpLiveDebug.state; G.scores[G.humans[0]] = -400; jpLiveDebug.showRoundEnd('J'); });
    const low = await p.textContent('.jp-roundend'); ok('below $0: no wager is promised', /takes more than \$0/.test(low) && !/then wager/.test(low), low); await p.context().close();
    // "Not now" to an online game that was left: a reload doesn't bring the question back, the first screen keeps the offer
    p = await open(GAME, null, 'full'); await p.evaluate(() => localStorage.setItem('jpLiveRoom', JSON.stringify({ room: '11111111-2222-3333-4444-555555555555', game: 9537, t: Date.now(), names: [ 'Bob' ], lockouts: 0 })));
    await p.goto(GAME); await p.waitForFunction(() => /Your online game/.test((document.querySelector('.jp-panel') || { }).textContent), null, { timeout: 15000 }); await p.click('.jp-panel .jp-cancel'); await p.waitForSelector('.jp-start');
    await p.goto(GAME); await p.waitForSelector('#live_btn'); await p.waitForTimeout(1500); ok('Not now holds after a reload', !(await p.locator('.jp-panel').count())); await p.click('#live_btn'); await p.waitForSelector('.jp-start'); ok('and the way back is still offered', await p.isVisible('.jp-get-back')); await p.context().close();
    // The challenge, by way of the page it's sent through
    p = await open(end.link.replace(/^.*?#/, 'https://site.test/index.html#')); await p.waitForSelector('#invite:not([hidden])'); const go = await p.getAttribute('#invite-go', 'href');
    ok('a challenge from a short game says it\'s short', /10 minutes/.test(await p.textContent('#invite-text')) && /~s$/.test(decodeURIComponent(go)), go); await p.context().close();
    p = await open(go); await p.waitForSelector('.jp-start'); ok('and is played as one, with no length to choose', /short version/.test(await p.textContent('.jp-challenge')) && !(await p.isVisible('[data-q=gameLength]')) && /10 minutes/.test(await p.textContent('.jp-pace'))); await shot(p, '5-challenge');
    ok('the friend is on the stage', /Priya/.test(await p.textContent('.jp-lineup'))); await p.click('.jp-start'); await play(p); await p.waitForSelector('.jp-final-panel', { timeout: 90000 });
    const theirs = await p.evaluate(() => ({ nums: Object.keys(jpLiveDebug.state.played).map(Number), priya: jpLiveDebug.state.scores.Priya })); ok('one round and the final for them as well', theirs.nums.every(n => n < 31 || n > 60) && theirs.priya != null, JSON.stringify(theirs)); await p.context().close();
    p = await open(GAME + '#jplive-challenge=' + encodeURIComponent('Ann~5000~4000')); await p.waitForSelector('.jp-start'); ok('a challenge from a whole game is a whole one', /20 minutes/.test(await p.textContent('.jp-pace')) && !/short/.test(await p.textContent('.jp-challenge'))); await p.context().close();
    // Pages the archive has only in part: Short, chosen before, with no first round; a whole game with no second round
    p = await open(GAME, html.replace(/id="clue_J_/g, 'data-gone="'), 'short'); await p.click('#live_btn'); await p.waitForSelector('.jp-start'); ok('no first round: no length to choose', !(await p.isVisible('[data-q=gameLength]'))); await p.click('.jp-start'); await p.waitForSelector('.jp-board', { timeout: 15000 }); ok('and the round that is there is played', await p.evaluate(() => jpLiveDebug.state.round) == 'DJ'); await p.context().close();
    p = await open(GAME, html.replace(/id="clue_DJ_/g, 'data-gone="')); await p.click('#live_btn'); await p.waitForSelector('.jp-start'); ok('no second round: it says a short game', !(await p.isVisible('[data-q=gameLength]')) && /10 minutes/.test(await p.textContent('.jp-pace'))); await p.click('.jp-start'); await play(p); await p.waitForSelector('.jp-roundend', { timeout: 60000 }); ok('and nothing is promised that isn\'t there', /One clue to go/.test(await p.textContent('.jp-roundend'))); await p.context().close();
    await browser.close(); console.log(bad ? bad + ' failed' : 'all passed'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
