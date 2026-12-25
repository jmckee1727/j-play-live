// Pictures of a clue from start to finish, and checks that nothing in them is cut off, covered or too small.
// The made-up game, no network; the host's lines are held where a picture is wanted.
//   PW_CHROME=/path/to/chrome node test/play_looks.js [outdir] [flow ...]      flows: game stress many voice money
// SIZE=1366x650 (default). REDUCED=1 asks for reduced motion. EXT=<folder> looks at another version.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = process.env.EXT || path.resolve(__dirname, '..');
const OUT = process.argv[2] || '/tmp/jp-play';
const flows = process.argv.slice(3);
const [ W, H ] = (process.env.SIZE || '1366x650').split('x').map(Number);
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const css = manifest.content_scripts.map(c => c.css || [ ]).flat(), js = manifest.content_scripts.map(c => c.js || [ ]).flat();
const fixture = f => fs.readFileSync(path.join(__dirname, 'fixtures', f + '.html'), 'utf8');
const BASE = { voiceEngine: 'system', earEngine: 'chrome', readCategories: false, intro: false, sfx: false, contestantVoices: false, micMode: 'off', settingsVersion: 6, onboardedVoice: true,
    difficulty: 'custom', customMedian: 6000, customSpread: 'normal', buzzWindowSeconds: 12, answerSeconds: 20, ddAnswerSeconds: 20, fjSeconds: 30, autoAdvanceMs: 60000, lockoutMs: 700 };
const STUB = `
window.chrome = { runtime: { id: 'test', getURL: p => 'https://ext.test/' + p, sendMessage: async () => ({ ok: false }), onMessage: { addListener() { } }, lastError: null },
  storage: { local: { get(k, cb) { cb({ }); }, set(o, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
window.__hold = null; window.__held = null; window.__said = [ ];
Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { __said.push(u.text); const end = () => setTimeout(() => u.onend && u.onend(), 30); if (window.__hold && new RegExp(__hold).test(u.text)) { window.__held = end; window.__hold = null; } else end(); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
window.__go = () => { const f = window.__held; window.__held = null; if (f) f(); };
`;
// A drawn picture for the clues that have one: 640 by 440, or tall.
const PICTURE = (w, h) => '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><rect width="100%" height="100%" fill="#8ac"/><circle cx="50%" cy="50%" r="120" fill="#e95"/></svg>';

(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] });
    const errors = [ ];
    async function open(file, settings, also) {
        const ctx = await browser.newContext({ viewport: { width: W, height: H }, timezoneId: 'America/New_York', reducedMotion: process.env.REDUCED ? 'reduce' : 'no-preference' });
        const page = await ctx.newPage(), html = fixture(file);
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', route => {
            const u = new URL(route.request().url());
            if (u.hostname == 'ext.test') { const f = path.join(EXT, u.pathname); return fs.existsSync(f) ? route.fulfill({ path: f, headers: { 'access-control-allow-origin': '*' } }) : route.abort(); }
            if (/showgame/.test(u.pathname)) return route.fulfill({ contentType: 'text/html', body: html });
            if (/wide\.jpg/.test(u.pathname)) return route.fulfill({ contentType: 'image/svg+xml', body: PICTURE(640, 440) });
            if (/tall\.jpg/.test(u.pathname)) return route.fulfill({ contentType: 'image/svg+xml', body: PICTURE(400, 900) });
            return route.abort();
        });
        await page.addInitScript(STUB); if (also) await page.addInitScript(also);
        await page.addInitScript(s => localStorage.setItem('jpLiveSettings', JSON.stringify(s)), Object.assign({ }, BASE, settings));
        await page.goto('https://j-archive.com/showgame.php?game_id=9537', { waitUntil: 'domcontentloaded' });
        for (const f of css) await page.addStyleTag({ content: fs.readFileSync(path.join(EXT, f), 'utf8') });
        await page.evaluate(cs => { for (const c of cs) (0, eval)(c); }, js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8') + '\n//# sourceURL=' + f));
        await page.click('#live_btn'); await page.waitForSelector('.jp-start');
        // helpers
        page.hold = re => page.evaluate(r => { window.__hold = r; }, re.source);
        page.held = () => page.waitForFunction(() => window.__held, null, { timeout: 30000 });
        page.go = () => page.evaluate(() => __go());
        page.settle = ms => page.waitForTimeout(ms || 350);
        page.start = () => page.click('.jp-start');
        page.dress = (scores, played) => page.evaluate(({ scores, played }) => { const G = jpLiveDebug.state; Object.assign(G.scores, scores); for (const n of played || [ ]) G.played[n] = true;
            document.querySelectorAll('.jp-podium').forEach(p => { const s = G.scores[p.dataset.who], e = p.querySelector('.jp-pscore'); e.textContent = (s < 0 ? '-$' : '$') + Math.abs(s).toLocaleString('en-US'); e.classList.toggle('jp-neg', s < 0); }); }, { scores, played });
        page.shot = async name => { await page.screenshot({ path: path.join(OUT, name + '.png') }); const bad = await page.evaluate(look); for (const b of bad) errors.push(name + ': ' + b); console.log(name + (bad.length ? '  <- ' + bad.join('; ') : '')); };
        return page;
    }
    // What a player would call broken: words cut off or outside their box, words over words, words too small to read.
    function look() {
        const root = document.querySelector('#jp_live'), bad = [ ], shown = e => { const s = getComputedStyle(e), b = e.getBoundingClientRect(); return s.visibility != 'hidden' && +s.opacity > 0.05 && b.width > 1 && b.height > 1; };
        const words = [ ], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (w.nextNode()) { const t = w.currentNode, e = t.parentElement; if (!t.data.trim() || !shown(e) || e.closest('.jp-dialog, .jp-empty, .jp-unread, script, style, option')) continue; let clamp = e; while (clamp && getComputedStyle(clamp).webkitLineClamp == 'none') clamp = clamp.parentElement; if (clamp) continue; /* cut short on purpose, with an ellipsis */ const g = document.createRange(); g.selectNodeContents(t); const r = [ ...g.getClientRects() ].filter(c => c.width > 1); if (!r.length) continue;
            const c = { left: Math.min(...r.map(x => x.left)), right: Math.max(...r.map(x => x.right)), top: Math.min(...r.map(x => x.top)), bottom: Math.max(...r.map(x => x.bottom)) }, s = t.data.trim().slice(0, 28), fs = parseFloat(getComputedStyle(e).fontSize);
            if (c.left < -1 || c.right > innerWidth + 1 || c.top < -1 || c.bottom > innerHeight + 1) bad.push('"' + s + '" runs off the screen');
            if (fs < 11.9) bad.push('"' + s + '" is ' + fs.toFixed(1) + 'px');
            for (let p = e; p && p !== root; p = p.parentElement) { const o = getComputedStyle(p); if (/hidden|clip/.test(o.overflow + o.overflowX) && o.textOverflow != 'ellipsis') { const b = p.getBoundingClientRect(); if (c.left < b.left - 1 || c.right > b.right + 1 || c.top < b.top - fs * 0.2 || c.bottom > b.bottom + fs * 0.2) { bad.push('"' + s + '" is cut off by .' + p.className); break; } } }
            words.push({ e, c, s, fs });
        }
        const box = document.querySelector('.jp-clue'), text = document.querySelector('.jp-clue-text');
        for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length; j++) { const a = words[i], b = words[j]; if (a.e.contains(b.e) || b.e.contains(a.e)) continue; const y = Math.min(a.fs, b.fs) * 0.35; if (a.c.left < b.c.right - 2 && a.c.right > b.c.left + 2 && a.c.top + y < b.c.bottom - y && a.c.bottom - y > b.c.top + y) { const f = a.e.closest('.jp-clue-sub, .jp-hint, .jp-clue-text, .jp-pline, .jp-clue-cat'); if (f && f === b.e.closest('.jp-clue-sub, .jp-hint, .jp-clue-text, .jp-pline, .jp-clue-cat')) continue; bad.push('"' + a.s + '" lies over "' + b.s + '"'); } }
        const ans = document.querySelector('.jp-answer.jp-show'); if (ans && box) { const r = ans.getBoundingClientRect(); for (const x of words) if (box.contains(x.e) && x.c.bottom - x.fs * 0.2 > r.top + 1 && x.c.top < r.bottom) bad.push('the answer box covers "' + x.s + '"'); }
        if (box) for (const m of box.querySelectorAll('img')) { const r = m.getBoundingClientRect(), b = box.getBoundingClientRect(); if (r.bottom > b.bottom - 18 || r.top < b.top || r.width < 60 || r.height < 60) bad.push('the picture is ' + Math.round(r.width) + ' by ' + Math.round(r.height) + ', ' + Math.round(b.bottom - r.bottom) + 'px above the foot'); if (ans && r.bottom > ans.getBoundingClientRect().top + 1) bad.push('the answer box covers the picture'); }
        if (text && box.dataset.fit == '1' && parseFloat(getComputedStyle(text).fontSize) < Math.min(20, innerHeight * 0.03)) bad.push('the clue is in ' + getComputedStyle(text).fontSize);
        return [ ...new Set(bad) ].slice(0, 6);
    }
    const spot = p => p.evaluate(() => { const t = document.querySelector('.jp-clue-text').getBoundingClientRect(); return [ t.left, t.top, t.width, t.height ].map(Math.round).join(','); });
    const right = () => { const c = jpLiveDebug.state.current; return 'What is ' + c.correct.replace(/<[^>]+>/g, '') + '?'; };
    const say = async (p, words) => { await p.fill('.jp-input', words); await p.keyboard.press('Enter'); };
    const pickClue = async (p, num) => { await p.waitForSelector('.jp-pickable'); await p.evaluate(n => document.querySelector('.jp-cell[data-num="' + n + '"]').click(), num); };
    const lit = p => p.waitForSelector('.jp-clue.jp-lit', { timeout: 30000 });
    const next = p => p.keyboard.press('Space');
    const SCORES = { Mark: 3400, Holly: -600, Dev: 5200, You: 4200 };
    const PLAYED = [ 2, 3, 5, 8, 9, 14, 15, 20 ];

    const FLOWS = {
        // One clue you get, one you miss, one nobody gets.
        game: async () => {
            const p = await open('synthetic', { readCategories: true });
            await p.hold(/SHAKESPEARE|Shakespeare/i); await p.start(); await p.held(); await p.dress(SCORES, PLAYED); await p.settle(); await p.shot('01-categories');
            await p.hold(/north through/); await p.go(); await p.waitForSelector('.jp-picking', { timeout: 30000 }); await p.settle(150); await p.shot('02-they-pick');
            await p.held(); await p.settle(); await p.shot('03-reading'); const was = await spot(p);
            await p.keyboard.press('Space'); await p.settle(150); await p.shot('04-too-early'); await p.settle(1500);
            await p.go(); await lit(p); await p.settle(150); await p.shot('05-ring-in');
            await p.keyboard.press('Space'); await p.settle(); await p.shot('06-answer');
            const a = await p.evaluate(right); await p.hold(/Yes|Correct|it\.|Right/); await say(p, a); await p.held(); await p.settle(); await p.shot('07-right'); if ((await spot(p)).split(',').some((v, i) => Math.abs(v - was.split(',')[i]) > 1)) errors.push('the clue moved: ' + was + ' to ' + await spot(p));
            await p.go(); await p.settle(500); await p.shot('08-after');
            await next(p); await p.waitForSelector('.jp-pickable'); await p.settle(500); await p.shot('09-your-pick');
            await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowRight'); await p.settle(200); await p.shot('10-keys');
            await pickClue(p, 4); await lit(p); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show');
            await p.hold(/No|Sorry|incorrect/); await say(p, 'What is a very long wrong answer that somebody typed in a hurry?'); await p.held(); await p.settle(); await p.shot('11-wrong');
            await p.hold(/Yes|Correct|it\.|Right|No|Sorry|incorrect/); await p.go(); await lit(p); await p.settle(40); await p.shot('12-others-may'); if (!await p.$('.jp-clue.jp-theirs') || await p.$('.jp-tone-go')) errors.push('after your miss it looks as if you could ring in');
            await p.held(); await p.settle(); await p.shot('13-their-answer');
            await p.go(); await p.waitForFunction(() => jpLiveDebug.state.phase == 'pick'); await p.settle(); await p.shot('14-after-theirs');
            await p.context().close();
            const q = await open('synthetic', { buzzWindowSeconds: 1.2 });
            await q.start(); await q.waitForSelector('.jp-podium'); await q.dress(SCORES, PLAYED.concat([ 1, 4 ])); await q.evaluate(() => { jpLiveDebug.state.control = 'You'; document.querySelectorAll('.jp-podium').forEach(x => x.classList.toggle('jp-control', x.dataset.who == 'You')); }); await q.hold(/The correct response/);
            await pickClue(q, 6); await q.held(); await q.settle(); await q.shot('15-nobody'); if (/Now!|press/.test(await q.textContent('.jp-foot') + await q.textContent('.jp-clue-foot'))) errors.push('it still says to press after the time has run out'); await q.context().close();
        },
        // Long names, notes, long clues, pictures there and missing.
        stress: async () => {
            const p = await open('stress', { readCategories: true });
            await p.hold(/PRESIDENTS|Presidents/i); await p.start(); await p.held(); await p.dress(Object.assign({ }, SCORES, { Dev: 28600, You: 101200 })); await p.settle(); await p.shot('20-long-categories');
            await p.hold(/^Mark|^In 1|Jeopardy/); await p.evaluate(() => { jpLiveDebug.state.control = 'You'; document.querySelectorAll('.jp-podium').forEach(x => x.classList.toggle('jp-control', x.dataset.who == 'You')); }); await p.go();
            let i = 21;
            for (const [ num, name ] of [ [ 1, 'long-clue' ], [ 2, 'longest-clue' ], [ 3, 'long-word' ], [ 4, 'picture' ], [ 5, 'tall-picture' ], [ 6, 'missing-picture' ], [ 7, 'short-clue' ] ]) {
                await p.evaluate(() => { window.__hold = null; if (window.__held) __go(); }); await p.waitForTimeout(100);
                await pickClue(p, num); await lit(p); await p.settle(500); await p.shot(i + '-' + name);
                await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await p.settle(200); await p.shot(i + '-' + name + '-answer');
                const a = await p.evaluate(right); await say(p, a); await p.waitForFunction(() => jpLiveDebug.state.phase == 'pick'); await p.settle(200); await p.shot(i + '-' + name + '-right'); await next(p); i++;
            }
            await p.context().close();
        },
        // Two and three people at one keyboard, with the contestants: up to six cards.
        many: async () => {
            for (const n of [ 2, 3 ]) {
                const p = await open('synthetic', { playerCount: n, players: [ { name: 'Alexandria', key: ' ' }, { name: 'Bob', key: 'a' }, { name: 'Cy', key: 'l' } ], mousePlayer: 0 });
                await p.start(); await p.waitForSelector('.jp-podium'); await p.dress({ Mark: 3400, Holly: -600, Dev: 15200, Alexandria: 14200, Bob: -1200, Cy: 800 }, PLAYED);
                await lit(p); await p.settle(200); await p.shot('3' + n + 'a-ring-in');
                await p.keyboard.press('a'); await p.waitForSelector('.jp-answer.jp-show'); await p.settle(200); await p.shot('3' + n + 'b-answer');
                await say(p, 'What is the Rhine?'); await p.settle(400); await p.shot('3' + n + 'c-missed');
                await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await say(p, await p.evaluate(right)); await p.settle(400); await p.shot('3' + n + 'd-right');
                await next(p); await p.waitForSelector('.jp-pickable'); await p.settle(300); await p.shot('3' + n + 'e-pick'); await p.context().close();
            }
        },
        // Answering and picking by voice: what the microphone hears shows beside the box.
        voice: async () => {
            const p = await open('synthetic', { micMode: 'always', answerSeconds: 20 }, () => {
                window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { const on = document.querySelector('.jp-answer.jp-show'); setTimeout(() => this.onstart && this.onstart(), 5); if (on || window.__pickWords) setTimeout(() => this.onresult && this.onresult({ resultIndex: 0, results: [ Object.assign([ { transcript: on ? 'what is' : window.__pickWords, confidence: 0.9 } ], { isFinal: false }) ] }), 60); } stop() { setTimeout(() => this.onend && this.onend(), 5); } abort() { this.stop(); } };
                Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [ ], getAudioTracks: () => [ ] }), enumerateDevices: async () => [ ], addEventListener() { } } }); navigator.permissions.query = async () => ({ state: 'granted', addEventListener() { } }); });
            await p.start(); await p.waitForSelector('.jp-podium'); await p.dress(SCORES, PLAYED); await p.evaluate(() => { jpLiveDebug.state.control = 'You'; document.querySelectorAll('.jp-podium').forEach(x => x.classList.toggle('jp-control', x.dataset.who == 'You')); window.__pickWords = 'something'; }); await p.waitForSelector('.jp-pickable'); await p.settle(400); await p.shot('50-voice-pick');
            await pickClue(p, 4); await lit(p); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await p.settle(400); await p.shot('51-voice-answer'); await p.context().close();
        },
        // Daily Doubles, the end of a round and Final.
        money: async () => {
            const p = await open('synthetic', { });
            await p.start(); await p.waitForSelector('.jp-podium'); await p.dress(SCORES, PLAYED); await p.evaluate(() => { jpLiveDebug.state.control = 'You'; document.querySelectorAll('.jp-podium').forEach(x => x.classList.toggle('jp-control', x.dataset.who == 'You')); });
            await p.waitForSelector('.jp-pickable'); const dd = await p.evaluate(() => { for (let n = 1; n <= 30; n++) if (jpLiveDebug.clueInfo(n).dd) return n; });
            await p.hold(/found the Daily Double/); await pickClue(p, dd); await p.held(); await p.settle(400); await p.shot('40-daily-double'); if (/Click a clue/.test(await p.textContent('.jp-foot'))) errors.push('it still says to pick a clue on a Daily Double');
            await p.go(); await p.waitForSelector('.jp-wager'); await p.settle(); await p.shot('41-wager'); await p.fill('.jp-wager', '2000'); await p.click('.jp-ok');
            await p.waitForSelector('.jp-answer.jp-show'); await p.settle(); await p.shot('42-daily-double-clue');
            await say(p, 'What is the Moon?'); await p.waitForFunction(() => jpLiveDebug.state.phase == 'pick'); await p.settle(); await p.shot('43-daily-double-missed');
            await p.evaluate(() => { const G = jpLiveDebug.state; for (let n = 1; n <= 30; n++) if (n != 26 && n != 27) G.played[n] = true; G.control = 'You'; }); await next(p);
            await pickClue(p, 26); await lit(p); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await say(p, await p.evaluate(right)); await p.waitForFunction(() => jpLiveDebug.state.phase == 'pick');
            await p.hold(/last clue of the round/); await next(p); await p.held(); await p.settle(); await p.shot('44-last-clue');
            await p.go(); await lit(p); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await say(p, 'What is nothing?'); await p.waitForFunction(() => jpLiveDebug.state.phase == 'pick'); await next(p);
            await p.waitForSelector('.jp-roundend'); await p.settle(400); await p.shot('45-round-end');
            await p.evaluate(() => { const G = jpLiveDebug.state; for (let n = 31; n <= 60; n++) if (n % 30 != 1) G.played[n] = true; }); await next(p); await p.waitForFunction(() => jpLiveDebug.state.round == 'DJ'); await p.settle(400); await p.shot('46-double');
            await lit(p); await p.keyboard.press('Space'); await p.waitForSelector('.jp-answer.jp-show'); await say(p, await p.evaluate(right)); await p.waitForFunction(() => jpLiveDebug.state.phase == 'pick'); await next(p);
            await p.waitForSelector('.jp-roundend'); await p.settle(200); await next(p); await p.waitForSelector('.jp-wager', { timeout: 20000 }); await p.settle(); await p.shot('47-final-wager'); await p.fill('.jp-wager', '1000'); await p.click('.jp-ok');
            await p.waitForSelector('.jp-answer.jp-show', { timeout: 20000 }); await p.settle(); await p.shot('48-final-clue');
            await say(p, 'What is the Mayflower?'); await p.settle(1200); await p.shot('49-final-responses'); await p.context().close();
        },
    };
    await Promise.all((flows.length ? flows : Object.keys(FLOWS)).map(async f => { try { await FLOWS[f](); } catch (e) { console.log(f, 'FAILED', e.message.split('\n')[0]); errors.push(f + ': ' + e.message.split('\n')[0]); } }));
    await browser.close();
    console.log(errors.length ? errors.length + ' to look at: ' + errors.filter(e => /moved|FAILED|looks as|still says/.test(e)).join('; ') : 'every screen: ok');
    process.exit(errors.length ? 1 : 0);
})();
