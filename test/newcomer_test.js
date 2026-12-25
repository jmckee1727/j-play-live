// What someone new runs into: ringing in too early, pausing in the middle of an answer, being caught
// typing by the clock, leaving a game unfinished, a blocked microphone, a download that stops. Also the
// contrast and size of the words on the main screens.   PW_CHROME=... node test/newcomer_test.js
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.resolve(__dirname, '..'), manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
let bad = 0; const ok = (n, c, i) => { if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || i == null ? '' : ': ' + i)); };
const QUIET = { voiceEngine: 'system', earEngine: 'chrome', micMode: 'off', sfx: false, intro: false, readCategories: false, contestantVoices: false, settingsVersion: 6 };
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] });
    async function open(settings, o) {
        o = o || { };
        const page = await browser.newPage({ viewport: { width: 1366, height: 650 } });
        page.on('pageerror', e => ok('page error ' + e.message, false));
        await page.route('**/*', r => /showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8') }) : r.abort());
        await page.addInitScript(o => {
            window.__engine = m => ({ ok: false }); window.__say = 30; window.__mic = o.mic || 'granted'; window.__asked = 0;
            window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: async m => window.__engine(m), onMessage: { addListener() { } } }, storage: { local: { get(k, cb) { setTimeout(() => cb({ }), 0); }, set(o, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
            Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), window.__say); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
            window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
            window.webkitSpeechRecognition = class { start() { } stop() { } abort() { } };
            Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: window.__mic }) } });
            Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => [ ], addEventListener() { }, removeEventListener() { }, getUserMedia: async () => { window.__asked++; await new Promise(r => setTimeout(r, 700)); window.__mic = window.__answer || 'granted'; if (window.__mic == 'denied') throw new DOMException('no', 'NotAllowedError'); return { getTracks: () => [ { stop() { } } ], getAudioTracks: () => [ ] }; } } });
            if (o.s && !sessionStorage.seeded) { sessionStorage.seeded = 1; localStorage.setItem('jpLiveSettings', JSON.stringify(o.s)); }
        }, { s: settings, mic: o.mic });
        await page.goto('https://j-archive.com/showgame.php?game_id=9537');
        await load(page); return page;
    }
    async function load(page) {
        for (const f of css) await page.addStyleTag({ content: fs.readFileSync(path.join(EXT, f), 'utf8') });
        await page.evaluate(cs => { for (const c of cs) (0, eval)(c); }, js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')));
        await page.click('#live_btn'); await page.waitForSelector('.jp-start');
    }
    const G = (p, f) => p.evaluate(f), hint = p => p.textContent('.jp-hint');
    const SLOW = Object.assign({ }, QUIET, { difficulty: 'custom', customMedian: 4000, customSpread: 0.4, buzzWindowSeconds: 15 });

    async function ringing() {
        // ---- too early, in words, and "Now!" only once a press counts
        const p = await open(Object.assign({ }, SLOW, { lockoutMs: 600 })); await p.click('.jp-start'); await p.waitForSelector('.jp-board');
        await G(p, () => { window.__say = 1500; }); await p.waitForSelector('.jp-clue');
        await p.waitForTimeout(100); await p.keyboard.press('Space');
        ok('too early: the clue says so', /Too early/.test(await p.textContent('.jp-early'))); ok('and the frame is red', await p.isVisible('.jp-clue.jp-locked'));
        let seen = await p.evaluate(async () => {        // keep pressing until the lights, then watch the line
            const press = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })), clue = document.querySelector('.jp-clue');
            while (!clue.classList.contains('jp-lit')) { press(); await new Promise(r => setTimeout(r, 40)); }
            const now = /Now!/.test(document.querySelector('.jp-hint').textContent), red = clue.classList.contains('jp-locked');
            const t0 = performance.now(); while (!/Now!/.test(document.querySelector('.jp-hint').textContent) && performance.now() - t0 < 3000) await new Promise(r => setTimeout(r, 10));
            const t = performance.now() - t0; await new Promise(r => setTimeout(r, 30)); press(); await new Promise(r => setTimeout(r, 60));
            return { now, red, t, answering: document.querySelector('.jp-answer').classList.contains('jp-show'), left: !!document.querySelector('.jp-early') };
        });
        ok('lights on while locked out: no "Now!" yet, the frame stays red', !seen.now && seen.red, JSON.stringify(seen)); ok('"Now!" comes when the lockout ends', seen.t > 300 && seen.t < 900, seen.t); ok('and that press rings in', seen.answering && !seen.left);

        // ---- pause in the middle of an answer
        await p.keyboard.type('the N'); await p.click('.jp-pause-btn'); await p.waitForSelector('.jp-resume'); await p.click('.jp-resume'); await p.waitForSelector('.jp-resuming'); ok('resuming in a clue: a moment first, with the clock still stopped', await G(p, () => JPClock.paused)); await p.waitForFunction(() => !JPClock.paused); await p.waitForTimeout(80); await p.keyboard.type('ile');
        ok('after a pause the typing goes on where it was', await p.inputValue('.jp-input') == 'the Nile', await p.inputValue('.jp-input'));
        await p.keyboard.press('Enter'); await p.waitForFunction(() => jpLiveDebug.state.results.length == 1);
        ok('and it is judged', await G(p, () => jpLiveDebug.state.results[0].outcome) == 'right');
        await p.waitForFunction(() => document.querySelector('.jp-picking-now')); ok('your pick is marked on your own card', /Your pick/.test(await hint(p)) && await p.isVisible('.jp-podium.jp-you.jp-control'));
        await p.close();
    }
    async function mash() {
        // ---- on Easy, pressing again and again doesn't keep you locked out
        const p = await open(Object.assign({ }, QUIET, { difficulty: 'easy' })); await p.click('.jp-start'); await p.waitForSelector('.jp-board'); await G(p, () => { window.__say = 700; Math.random = () => 0.5; }); await p.waitForSelector('.jp-clue');
        const t = await p.evaluate(async () => { const press = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })), clue = document.querySelector('.jp-clue'); let t0 = 0; for (let i = 0; i < 400; i++) { press(); if (!t0 && clue.classList.contains('jp-lit')) t0 = performance.now(); if (document.querySelector('.jp-answer.jp-show')) return performance.now() - t0; await new Promise(r => setTimeout(r, 30)); } return -1; });
        ok('Easy: a nervous player still gets in', t >= 0 && t < 700, t); await p.close();
    }
    async function clock() {
        // ---- the clock runs out in the middle of a word
        const p = await open(Object.assign({ }, SLOW, { answerSeconds: 2 })); await p.click('.jp-start'); await p.waitForSelector('.jp-clue.jp-lit', { timeout: 20000 }); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show');
        ok('the clock runs along the answer box too', await p.isVisible('.jp-answer-time'));
        await p.waitForTimeout(1300); await p.keyboard.type('the Nile', { delay: 220 });
        await p.keyboard.press('Enter'); await p.waitForFunction(() => jpLiveDebug.state.results.length == 1);
        ok('caught typing by the clock: you get to finish', await G(p, () => jpLiveDebug.state.results[0].outcome) == 'right', await G(p, () => jpLiveDebug.state.results[0].said)); await p.close();
        const q = await open(Object.assign({ }, SLOW, { answerSeconds: 2 })); await q.click('.jp-start'); await q.waitForSelector('.jp-clue.jp-lit', { timeout: 20000 }); await q.keyboard.press('Space'); await q.waitForSelector('.jp-answer.jp-show'); const t0 = Date.now();
        await q.waitForFunction(() => jpLiveDebug.state.results.length == 1); ok('typing nothing still runs out on time', Date.now() - t0 < 2600, Date.now() - t0); ok('and it says that time ran out', /Time's up/.test(await q.textContent('.jp-clue-sub')), await q.textContent('.jp-clue-sub')); await q.close();
    }
    async function unfinished() {
        // ---- leave and come back
        const p = await open(Object.assign({ }, QUIET, { difficulty: 'custom', customMedian: 60, autoAdvanceMs: 0 })); await p.click('.jp-start');
        await p.waitForFunction(() => Object.keys(jpLiveDebug.state.played).length >= 4 && Object.keys(JSON.parse(localStorage.getItem('jpLiveUnfinished') || '{}')).length, null, { timeout: 40000 });
        await p.click('.jp-pause-btn'); ok('quitting says the game is saved', /Save and quit/.test(await p.textContent('.jp-quit')));
        await p.click('.jp-quit'); const was = await G(p, () => JSON.parse(localStorage.getItem('jpLiveUnfinished'))['9537']);
        ok('the archive page says so too', /Continue your game/.test(await p.textContent('#live_btn'))); await p.click('#live_btn'); await p.waitForSelector('.jp-go-on:not([hidden])'); ok('the first screen offers to go on', /Continue your game/.test(await p.textContent('.jp-go-on')) && /Start over/.test(await p.textContent('.jp-start')));
        await p.click('.jp-door-people'); await p.click('[data-q=playerCount] [data-v="2"]'); ok('not for other players', !(await p.isVisible('.jp-go-on'))); await p.click('[data-q=playerCount] [data-v="1"]');
        await p.click('.jp-go-on'); await p.waitForSelector('.jp-board'); await p.click('.jp-pause-btn');
        const now = await G(p, () => ({ s: jpLiveDebug.state.scores, n: Object.keys(jpLiveDebug.state.played).length }));
        ok('the board and the money are as they were', JSON.stringify(now.s) == JSON.stringify(was.scores) && now.n == Object.keys(was.played).length, JSON.stringify([ now, was.scores ]));
        await p.click('.jp-restart'); await p.waitForSelector('.jp-start'); ok('nothing left over on the first screen', !(await hint(p)).trim(), await hint(p));
        await p.waitForTimeout(400); ok('still nothing a moment later', !(await hint(p)).trim(), await hint(p)); await p.close();
    }
    async function corrections() {
        // ---- a call corrected after the clue, then quit: the kept game has the corrected money
        const p = await open(Object.assign({ }, QUIET, { difficulty: 'custom', customMedian: 4000, autoAdvanceMs: 0 })); await p.click('.jp-start');
        await p.waitForSelector('.jp-clue.jp-lit', { timeout: 20000 }); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await p.keyboard.type('banana bread'); await p.keyboard.press('Enter');
        await p.waitForFunction(() => jpLiveDebug.state.phase == 'pick' && Object.keys(JSON.parse(localStorage.getItem('jpLiveUnfinished') || '{}')).length && jpLiveDebug.state.results.length, null, { timeout: 30000 });
        const kept = () => G(p, () => { const u = JSON.parse(localStorage.getItem('jpLiveUnfinished'))['9537'], g = jpLiveDebug.state; return { u: u.scores, g: g.scores, r: u.results[0] && u.results[0].outcome, n: u.results.length, c: u.stats.correct }; });
        const was = await kept(); await G(p, () => jpLiveDebug.setOutcome(jpLiveDebug.state.results[0], 'right')); const now = await kept();
        ok('a corrected call is in the game kept for later', JSON.stringify(now.u) == JSON.stringify(now.g) && now.u.You > 0 && was.u.You < 0 && now.r == 'right' && now.c == 1, JSON.stringify([ was, now ]));
        // On the next clue, corrected while it's still going: that clue isn't in the kept game, so its money isn't either.
        await p.waitForSelector('.jp-picking-now'); await p.click('.jp-pickable'); await p.waitForSelector('.jp-clue.jp-lit', { timeout: 20000 }); const kept2 = await kept(); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await p.keyboard.type('banana bread');
        await G(p, () => { speechSynthesis.speak = u => setTimeout(() => u.onend && u.onend(), 1500); }); await p.keyboard.press('Enter');
        await p.waitForFunction(() => jpLiveDebug.state.results.length == 2 && jpLiveDebug.state.results[1].outcome == 'wrong'); await G(p, () => jpLiveDebug.setOutcome(jpLiveDebug.state.results[1], 'right')); const mid = await kept();
        ok('a call corrected before its clue is over leaves the kept game as it was', JSON.stringify(mid.u) == JSON.stringify(kept2.u) && mid.n == kept2.n && mid.g.You > mid.u.You, JSON.stringify([ kept2, mid ])); await p.close();
    }
    async function mic() {
        const TALK = Object.assign({ }, QUIET, { micMode: 'always' });
        let p = await open(TALK, { mic: 'prompt' }); await p.waitForFunction(() => /Choose Allow/.test(document.querySelector('.jp-mic-first').textContent)); await p.click('.jp-start');
        ok('Chrome asks before the first clue, with nothing running', /Allow the microphone/.test(await p.textContent('.jp-stage')) && !(await p.isVisible('.jp-board'))); await p.waitForSelector('.jp-board'); ok('allowed: the game starts', await G(p, () => window.__asked) >= 1, await G(p, () => window.__asked)); await p.close();
        p = await open(TALK, { mic: 'prompt' }); await G(p, () => { window.__answer = 'denied'; }); await p.click('.jp-start'); await p.waitForSelector('.jp-mic-again');
        ok('refused: it says what to do', /blocked/.test(await p.textContent('.jp-stage h1'))); await p.click('.jp-mic-again'); await p.waitForSelector('.jp-mic-again'); await p.keyboard.press('Escape'); ok('Esc goes back', await p.isVisible('.jp-start'));
        await p.click('.jp-start'); await p.waitForSelector('.jp-mic-type'); await p.click('.jp-mic-type'); await p.waitForSelector('.jp-board'); ok('Play by typing starts the game, answered by typing', await G(p, () => jpLiveDebug.settings.micMode) == 'off'); await p.close();
        // ---- the voice download stops halfway
        p = await open(null); await G(p, () => { window.__tries = 0; window.__engine = m => m.op == 'caps' ? { ok: true, webgpu: true, cores: 8, deviceMemory: 8, cached: { }, sizesMB: { fp32: 326, fp16: 163, q8: 92 } } : m.op == 'ear-caps' ? { ok: true, webgpu: true, cached: { }, sizesMB: { base: { webgpu: 206, wasm: 77 }, small: { webgpu: 586, wasm: 240 } } } : m.op == 'voices' ? { ok: true, voices: [ ] } : m.op == 'load' ? (window.__tries++, { ok: false, error: 'Failed to fetch' }) : { ok: true }; });
        await p.click('.jp-cancel'); await p.click('#live_btn');
        await p.waitForTimeout(500); ok('the better voice waits until you have played', !(await p.isVisible('.jp-door-voice')) && !(await p.isVisible('.jp-kit')));
        await G(p, () => localStorage.setItem('jpLiveScores', JSON.stringify([ { id: 'a', gameId: '1', date: new Date().toISOString(), player: 'You', score: 5, coryat: 5, place: 1, won: true, answered: 1, correct: 1, contestants: [ ] } ]))); await p.click('.jp-cancel'); await p.click('#live_btn');
        await p.waitForSelector('.jp-door-voice:not([hidden])', { timeout: 4000 }).catch(() => null); await p.click('.jp-door-voice').catch(() => null);
        if (await p.waitForSelector('.jp-kit-go', { timeout: 4000 }).catch(() => null)) {
            await p.click('.jp-kit-go'); await p.waitForSelector('.jp-kit-retry'); ok('a failed download says so, and that you can play', /didn't finish/.test(await p.textContent('.jp-kit')) && /play now/.test(await p.textContent('.jp-kit')));
            await p.click('.jp-kit-retry'); await p.waitForFunction(() => window.__tries > 1); ok('Try again tries again', true);
        } else ok('the voice is offered', false);
        await p.close();
    }
    async function words() {
        // ---- every word on the main screens: contrast 4.5 (3 for large type), nothing under 12 px
        const p = await open(QUIET), audit = name => p.evaluate(() => {
            const lum = c => { const f = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; }, rgba = s => (s.match(/[\d.]+/g) || [ ]).map(Number), over = (a, b) => { const k = a[3] == null ? 1 : a[3]; return [ 0, 1, 2 ].map(i => a[i] * k + b[i] * (1 - k)); };
            const out = [ ], w = document.createTreeWalker(document.querySelector('#jp_live'), NodeFilter.SHOW_TEXT);
            while (w.nextNode()) { const e = w.currentNode.parentElement, t = w.currentNode.textContent.trim(); if (!t || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || e.closest('option, :disabled, .jp-empty')) continue; const cs = getComputedStyle(e); const chain = [ ]; for (let x = e; x; x = x.parentElement) chain.unshift(rgba(getComputedStyle(x).backgroundColor)); let bg = [ 255, 255, 255 ]; for (const c of chain) if (c.length) bg = over(c, bg);
                const fg = over(rgba(cs.color), bg), a = lum(fg), b = lum(bg), r = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), px = parseFloat(cs.fontSize), big = px >= 24 || (px >= 18.6 && +cs.fontWeight >= 700); if (r < (big ? 3 : 4.5) || px < 12) out.push(t.slice(0, 30) + ' ' + r.toFixed(1) + ' ' + px.toFixed(0) + 'px'); } return [ ...new Set(out) ]; }).then(x => ok(name + ': every word is readable', !x.length, x.slice(0, 6).join(' | ')));
        await audit('first screen'); await p.click('.jp-all-settings'); for (const t of [ 'game', 'sound', 'answer', 'more' ]) { await p.click('[data-tab=' + t + ']'); await audit('settings, ' + t); } await p.click('.jp-resume');
        await p.click('.jp-start'); await p.waitForSelector('.jp-board'); await audit('board'); await p.waitForSelector('.jp-clue.jp-lit', { timeout: 20000 }); await p.click('.jp-pause-btn'); await audit('clue and pause');
        for (const x of [ 'results', 'rewind' ]) { await p.click('.jp-show-' + x); await audit(x); } await p.click('.jp-quit');
        await p.click('#live_btn'); await p.click('.jp-start'); await p.evaluate(() => jpLiveDebug.showFinalStandings()); await audit('end of the game'); await p.close();
        const i = await open(Object.assign({ }, QUIET, { intro: true })); await G(i, () => { window.__say = 900; }); await i.click('.jp-start'); await i.waitForSelector('.jp-meet-card.jp-now'); ok('introductions: a card for each player, no scores yet', await i.locator('.jp-meet-card').count() == 4 && !(await i.isVisible('.jp-podiums')));
        await i.keyboard.press('Space'); await i.waitForSelector('.jp-board'); ok('Space skips to the board, with the scores back', await i.isVisible('.jp-podiums')); await i.close();
    }
    await Promise.all([ ringing, mash, clock, unfinished, corrections, mic, words ].map(f => f().catch(e => ok(f.name + ' ran', false, e.message.split('\n').slice(0, 2).join(' ')))));
    await browser.close(); console.log(bad ? bad + ' failed' : 'all passed'); process.exit(bad ? 1 : 0);
})();
