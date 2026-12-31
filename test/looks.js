// Pictures of the main screens, on the made-up game (test/make_fixture.js): no network, no
// extension install; the scripts run in the page with a small stand-in for chrome.*.
//   PW_CHROME=/path/to/chrome node test/looks.js [outdir] [screen ...]
// SIZE=1280x800 (default). Screens: page setup setup-returning settings board clue answer final challenge
// invite lobby. Also prints how long the page's own scripts take to load.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = process.env.EXT || path.resolve(__dirname, '..');
const OUT = process.argv[2] || '/tmp/jp-looks';
const only = process.argv.slice(3);
const [ W, H ] = (process.env.SIZE || '1280x800').split('x').map(Number);
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const html = fs.readFileSync(path.join(__dirname, 'fixtures', (process.env.FIXTURE || 'synthetic') + '.html'), 'utf8');
const css = manifest.content_scripts.map(c => c.css || [ ]).flat(), js = manifest.content_scripts.map(c => c.js || [ ]).flat();
const BASE = { voiceEngine: 'system', earEngine: 'chrome', readCategories: false, intro: false, sfx: false, contestantVoices: false, micMode: 'off', settingsVersion: 6, onboardedVoice: true };
const PEOPLE = Object.assign({ }, BASE, { peopleOpen: true });

const STUB = `
window.__store = window.__store || { };
window.chrome = { runtime: { id: 'test', getURL: p => 'https://ext.test/' + p, sendMessage: m => Promise.resolve(window.__engine ? window.__engine(m) : { ok: false, error: 'no engine' }), onMessage: { addListener(f) { (window.__ls = window.__ls || [ ]).push(f); } }, lastError: null },
  storage: { local: { get(k, cb) { let o = { }; (Array.isArray(k) ? k : [ k ]).forEach(x => { if (x in __store) o[x] = __store[x]; }); cb(o); }, set(o, cb) { Object.assign(__store, o); if (cb) cb(); }, remove(k, cb) { (Array.isArray(k) ? k : [ k ]).forEach(x => delete __store[x]); if (cb) cb(); } }, onChanged: { addListener() { } } } };
window.__emit = m => (window.__ls || [ ]).forEach(f => f(m, { }, () => { }));
Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), window.__slow ? 60000 : 60); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
`;

(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox', '--autoplay-policy=no-user-gesture-required' ] });
    const errors = [ ];
    async function open(settings, hash, store, local) {
        const ctx = await browser.newContext({ viewport: { width: W, height: H }, timezoneId: 'America/New_York' });
        const page = await ctx.newPage();
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', route => {
            const u = new URL(route.request().url());
            if (u.hostname == 'ext.test') { const f = path.join(EXT, u.pathname); return fs.existsSync(f) ? route.fulfill({ path: f, headers: { 'access-control-allow-origin': '*' } }) : route.abort(); }
            if (u.hostname == 'j-archive.com' && /showgame/.test(u.pathname)) return route.fulfill({ contentType: 'text/html', body: html });
            return route.abort();
        });
        await page.addInitScript(STUB + (store ? 'Object.assign(__store, ' + JSON.stringify(store) + ');' : ''));
        await page.addInitScript(o => { if (o.s) localStorage.setItem('jpLiveSettings', JSON.stringify(o.s)); for (const k in o.l || { }) localStorage.setItem(k, JSON.stringify(o.l[k])); }, { s: settings, l: local });
        await page.goto('https://j-archive.com/showgame.php?game_id=9537' + (hash || ''), { waitUntil: 'domcontentloaded' });
        for (const f of css) await page.addStyleTag({ content: fs.readFileSync(path.join(EXT, f), 'utf8') });
        const code = js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8') + '\n//# sourceURL=' + f);
        page.loadMs = await page.evaluate(cs => { let t = { }; const t0 = performance.now(); for (const c of cs) { const a = performance.now(); (0, eval)(c); t[(c.match(/sourceURL=(.*)$/) || [ ])[1]] = +(performance.now() - a).toFixed(1); } t.total = +(performance.now() - t0).toFixed(1); return t; }, code);
        await page.waitForTimeout(200);
        return page;
    }
    const start = async page => { await page.click('#live_btn'); await page.waitForTimeout(500); };
    // A computer with a graphics processor and nothing downloaded yet.
    const engine = (page, has) => page.evaluate(has => { window.__engine = m => m.op == 'caps' ? { ok: true, webgpu: true, gpu: { vendor: 'apple' }, cores: 8, deviceMemory: 8, cached: has ? { fp32: true } : { }, sizesMB: { fp32: 326, fp16: 163, q8: 92 } } : m.op == 'ear-caps' ? { ok: true, webgpu: true, cached: has ? { base: { webgpu: true } } : { }, sizesMB: { base: { webgpu: 206, wasm: 77 }, small: { webgpu: 586, wasm: 240 } } } : m.op == 'voices' ? { ok: true, voices: [ ] } : m.op == 'load' ? new Promise(() => { }) : { ok: true, tabId: 1 }; }, !!has);
    const LOBBY = { room: { id: 'r', code: 'QKZTRB', host: 'a', mode: 'custom', status: 'lobby', archive_game_id: 9537, settings: { contestantsOn: true, difficulty: 'medium', buzzWindowSeconds: 5, answerSeconds: 5 } },
        players: [ { user_id: 'a', name: 'Dana', ranked_games: 3, elo: 1233, mic: 'ok', ready: false }, { user_id: 'b', name: 'Priya', ranked_games: 9, elo: 1312, mic: 'ok', ready: true }, { user_id: 'c', name: 'Marcus', ranked_games: 0, mic: null, ready: false } ] };
    const SCREENS = {
        page: async () => open(BASE),
        setup: async () => { const p = await open(null); await engine(p); await start(p); await p.waitForTimeout(900); return p; },
        kit: async () => { const p = await open({ kitOpen: true, settingsVersion: 6 }); await engine(p); await start(p); await p.waitForTimeout(900); await p.click('.jp-kit-go'); await p.waitForTimeout(300); await p.evaluate(() => { JPNeural.state.progress = { loaded: 141e6, total: 342e6 }; __emit({ type: 'tts-event', event: 'progress', loaded: 141e6, total: 342e6 }); }); await p.waitForTimeout(200); return p; },
        'setup-returning': async () => { const p = await open(BASE); await start(p); return p; },
        'setup-played': async () => { const row = i => ({ id: 's' + i, gameId: String(9000 + i), date: new Date(Date.now() - i * 864e5).toISOString(), player: 'You', score: 9000 + i * 100, coryat: 8000, place: 1, won: true, answered: 20, correct: 15, contestants: [ ] }); const p = await open(null, '', null, { jpLiveScores: [ row(1), row(2) ] }); await engine(p); await start(p); await p.waitForTimeout(900); return p; },
        'setup-three': async () => { const p = await open(Object.assign({ }, BASE, { playerCount: 3 })); await start(p); return p; },
        intro: async () => { const p = await open(Object.assign({ }, BASE, { intro: true })); await start(p); await p.evaluate(() => { window.__slow = true; speechSynthesis.speak = u => setTimeout(() => u.onend && u.onend(), window.__said++ > 2 ? 60000 : 60); window.__said = 0; }); await p.click('.jp-start'); await p.waitForSelector('.jp-meet'); await p.waitForTimeout(1600); return p; },
        early: async () => { const p = await open(BASE); await start(p); await p.click('.jp-start'); await p.waitForSelector('.jp-board'); await p.evaluate(() => { speechSynthesis.speak = u => setTimeout(() => u.onend && u.onend(), 4000); }); await p.waitForSelector('.jp-clue', { timeout: 30000 }); await p.waitForTimeout(300); await p.keyboard.press('Space'); await p.waitForTimeout(150); return p; },
        'mic-ask': async () => { const p = await open(null); await p.evaluate(() => { window.webkitSpeechRecognition = window.webkitSpeechRecognition || class { start() { } stop() { } abort() { } }; navigator.permissions.query = async () => ({ state: 'prompt' }); const md = { getUserMedia: () => new Promise(() => { }), enumerateDevices: async () => [ ], addEventListener() { } }; Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: md }); }); await start(p); await p.click('.jp-start'); await p.waitForTimeout(500); return p; },
        categories: async () => { const p = await open(Object.assign({ }, BASE, { readCategories: true })); await start(p); await p.evaluate(() => { window.__said = 0; speechSynthesis.speak = u => setTimeout(() => u.onend && u.onend(), window.__said++ > 2 ? 60000 : 300); }); await p.click('.jp-start'); await p.waitForTimeout(2500); return p; },
        'mic-blocked': async () => { const p = await open(Object.assign({ }, BASE, { micMode: 'always' })); await p.evaluate(() => { window.webkitSpeechRecognition = window.webkitSpeechRecognition || class { start() { } stop() { } abort() { } }; navigator.permissions.query = async () => ({ state: 'denied' }); if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => { throw new DOMException('x', 'NotAllowedError'); } } }); }); await start(p); await p.click('.jp-start'); await p.waitForTimeout(500); return p; },
        'kit-failed': async () => { const p = await open({ kitOpen: true, settingsVersion: 6 }); await engine(p); await start(p); await p.waitForTimeout(900); await p.evaluate(() => { const was = window.__engine; window.__engine = m => m.op == 'load' ? { ok: false, error: 'Failed to fetch' } : was(m); }); await p.click('.jp-kit-go'); await p.waitForTimeout(700); return p; },
        'continue': async () => { const p = await midgame(6, 'board'); await p.click('.jp-pause-btn'); await p.click('.jp-quit'); await start(p); return p; },
        settings: async () => { const p = await open(BASE); await start(p); await p.click('.jp-all-settings'); await p.waitForTimeout(300); return p; },
        'settings-have': async () => { const p = await open(null); await engine(p, true); await start(p); await p.click('.jp-all-settings'); await p.click('[data-tab=sound]'); await p.waitForTimeout(700); return p; },
        'settings-sound': async () => { const p = await open(null); await engine(p); await start(p); await p.click('.jp-all-settings'); await p.click('[data-tab=sound]'); await p.waitForTimeout(700); return p; },
        'settings-answer': async () => { const p = await open(null); await engine(p); await start(p); await p.click('.jp-all-settings'); await p.click('[data-tab=answer]'); await p.waitForTimeout(700); return p; },
        'settings-more': async () => { const p = await open(null); await engine(p); await start(p); await p.click('.jp-all-settings'); await p.click('[data-tab=more]'); await p.waitForTimeout(700); return p; },
        'setup-two': async () => { const p = await open(Object.assign({ }, BASE, { playerCount: 2 })); await start(p); return p; },
        board: async () => { const p = await open(BASE); await start(p); await p.click('.jp-start'); await p.waitForSelector('.jp-board', { timeout: 15000 }); await p.waitForTimeout(700); return p; },
        clue: async () => { const p = await open(Object.assign({ }, BASE, { buzzWindowSeconds: 15, difficulty: 'custom', customMedian: 4000 })); await start(p); await p.click('.jp-start'); await p.waitForSelector('.jp-clue.jp-lit', { timeout: 30000 }); await p.waitForTimeout(100); return p; },
        answer: async () => { const p = await SCREENS.clue(); await p.keyboard.press('Space'); await p.waitForTimeout(400); return p; },
        final: async () => { const p = await open(BASE); await start(p); await p.click('.jp-start'); await p.waitForSelector('.jp-board', { timeout: 15000 }); await p.evaluate(() => { const G = jpLiveDebug.state; G.scores = { Mark: 14200, Holly: 9800, Dev: 3000, You: 18600 }; let s = { Mark: 0, Holly: 0, Dev: 0, You: 0 }; for (let i = 1; i <= 60; i++) { const w = [ 'You', 'Mark', 'Holly', 'You', 'Dev' ][i % 5]; s[w] += 400; G.trajectory.push({ num: i, round: i <= 30 ? 'J' : 'DJ', label: 'Clue ' + i, scores: Object.assign({ }, s) }); } jpLiveDebug.showFinalStandings(); }); await p.waitForTimeout(500); return p; },
        challenge: async () => { const p = await open(BASE, '#jplive-challenge=' + encodeURIComponent('Dana~12400~9800')); await p.waitForTimeout(1200); return p; },
        lobby: async () => { const p = await open(BASE); await start(p); await p.evaluate(st => { Object.defineProperty(JPOnline, 'user', { get: () => ({ id: 'a' }) }); JPOnline.roomState = async () => st; JPOnline.warmup = () => { }; jpLiveDebug.lobby(st); }, LOBBY); await p.waitForTimeout(400); return p; },
    };
    // For the store: the same screens with a game well under way (only when asked for by name).
    const midgame = async (n, stop, extra) => {
        const p = await open(Object.assign({ }, BASE, { autoAdvanceMs: 60, difficulty: 'custom', customMedian: 700, customSpread: 'normal', buzzWindowSeconds: 8 }, extra)); await start(p); await p.click('.jp-start');
        await p.evaluate(({ n, stop }) => { let ans = null, lit = null; const played = () => Object.keys(jpLiveDebug.state.played || { }).length, q = s => document.querySelector(s); window.__bot = setInterval(() => {
            const cells = [ ...document.querySelectorAll('.jp-cell.jp-pickable') ]; if (cells.length) { if (stop == 'board' && played() >= n) { clearInterval(window.__bot); window.__there = true; return; } cells[(played() * 7) % cells.length].click(); }
            const l = q('.jp-clue.jp-lit'); if (l && l !== lit) { lit = l; if (stop == 'clue' && played() >= n) { clearInterval(window.__bot); window.__there = true; return; } if (played() % 5 != 1 && played() % 5 != 3) document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })); } if (!l) lit = null;
            const w = q('.jp-wager'); if (w && ((stop == 'wager' && jpLiveDebug.state.round != 'FJ') || (stop == 'fjwager' && jpLiveDebug.state.round == 'FJ'))) { clearInterval(window.__bot); window.__there = true; return; } if (w) { window.__wagered = jpLiveDebug.state.round; w.value = Math.max(+w.min || 0, Math.min(+w.max, 1000)); w.dispatchEvent(new Event('input', { bubbles: true })); q('.jp-ok').click(); }
            const i = q('.jp-answer.jp-show .jp-input'); if (i && window.__wagered && ((stop == 'ddclue' && window.__wagered != 'FJ') || (stop == 'fjanswer' && window.__wagered == 'FJ'))) { clearInterval(window.__bot); window.__there = true; return; } if (i && !ans) { const c = jpLiveDebug.state.current; i.value = 'What is ' + String(c ? c.correct : '').replace(/<[^>]+>/g, '') + '?'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); if (stop == 'response' && played() >= n) { clearInterval(window.__bot); jpLiveDebug.settings.autoAdvanceMs = 60000; window.__there = true; return; } } ans = i;
        }, 25); }, { n, stop });
        // To the final round without playing 60 clues: all but one in each round count as played.
        if (/^fj/.test(stop)) await p.evaluate(() => { const G = jpLiveDebug.state; for (let n = 1; n <= 60; n++) if (n % 30 != 1) G.played[n] = true; });
        if (stop == 'end') { await p.waitForSelector('.jp-final-panel', { timeout: 240000 }); await p.evaluate(() => clearInterval(window.__bot)); await p.waitForTimeout(400); return p; }
        await p.waitForFunction(() => window.__there, null, { timeout: 60000 }); await p.waitForTimeout(stop == 'response' ? 500 : 150); return p;
    };
    // The rest of the screens, for a look at every one (also only by name; 'more' is all of them).
    const seeded = async () => { const p = await midgame(6, 'board'); return p; };
    const online = async f => { const p = await open(BASE); await start(p); await p.evaluate(st => { const u = { id: 'a' }; Object.defineProperty(JPOnline, 'user', { get: () => u }); Object.defineProperty(JPOnline, 'signedIn', { get: () => true }); Object.defineProperty(JPOnline, 'profile', { get: () => ({ name: 'Dana', elo: 1233, ranked_games: 3, ranked_coryat_sum: 30000 }) });
        JPOnline.enqueue = async () => { }; JPOnline.matchMe = async () => null; JPOnline.dequeue = async () => { }; JPOnline.onlineNow = async () => ({ waiting: { unrated: 1 }, pair_after: 45 }); JPOnline.warmup = () => { }; JPOnline.leaderboard = async () => [ 'Priya 1312 9 11200', 'Dana 1233 3 10000', 'Marcus 1190 5 8200' ].map((x, i) => { const [ name, elo, n, c ] = x.split(' '); return { name, elo: +elo, ranked_games: +n, avg_coryat: +c, id: name, ranked_firsts: 4 - i, ranked_seconds: 2, ranked_thirds: i, best_coryat: +c + 4000 }; }); }); if (f) await f(p); await p.waitForTimeout(500); return p; };
    const again = async p => { await p.evaluate(() => jpLiveDebug.setup()); await p.waitForTimeout(400); };
    const MORE = {
        'setup-in': () => online(again), signup: async () => { const p = await open(PEOPLE); await start(p); await p.click('.jp-invite-new'); await p.waitForTimeout(300); return p; }, signin: async () => { const p = await open(PEOPLE); await start(p); await p.click('.jp-signin'); await p.waitForTimeout(300); return p; },
        queue: () => online(async p => { await again(p); await p.click('.jp-unrated'); }), leaderboard: () => online(async p => { await again(p); await p.click('.jp-leaderboard'); }),
        pause: async () => { const p = await seeded(); await p.click('.jp-pause-btn'); return p; }, 'pause-settings': async () => { const p = await seeded(); await p.click('.jp-settings-btn'); return p; },
        results: async () => { const p = await seeded(); await p.click('.jp-pause-btn'); await p.click('.jp-show-results'); return p; }, rewind: async () => { const p = await seeded(); await p.click('.jp-pause-btn'); await p.click('.jp-show-rewind'); return p; },
        roundend: async () => { const p = await seeded(); await p.evaluate(() => { JPClock.pause(); jpLiveDebug.showRoundEnd('J'); }); await p.waitForTimeout(1400); return p; }, scores: async () => { const p = await open(BASE); await start(p); await p.evaluate(() => document.querySelector('.jp-scores').click()); return p; },
        dd: () => midgame(0, 'wager'), 'dd-clue': () => midgame(0, 'ddclue'), fjcat: () => midgame(0, 'fjwager'), fj: () => midgame(0, 'fjanswer'),
        'lobby-guest': async () => { const p = await open(BASE); await start(p); await p.evaluate(st => { Object.defineProperty(JPOnline, 'user', { get: () => ({ id: st.players[st.players.length - 1].user_id }) }); JPOnline.roomState = async () => st; JPOnline.warmup = () => { }; jpLiveDebug.lobby(st); }, LOBBY); await p.waitForTimeout(400); return p; },
        lost: () => online(p => p.evaluate(() => jpLiveDebug.lost())), waiting: () => online(p => p.evaluate(() => jpLiveDebug.waiting({ room: { id: 'r', host: 'b', mode: 'unrated', status: 'playing', archive_game_id: 9537 }, players: [ { user_id: 'a', name: 'Dana' }, { user_id: 'b', name: 'Priya' } ] }))),
    };
    // The end of a game played all the way (a minute or two), with some history behind it.
    const finished = async extra => { const p = await midgame(99, 'end', extra); await p.evaluate(() => {
        const mine = JSON.parse(localStorage.getItem('jpLiveScores'))[0], day = 86400000, list = [ mine ];
        [ [ 9800, 7400, 2, false ], [ 14200, 11600, 1, true ], [ 3000, 5200, 3, false ], [ 21400, 15800, 1, true ], [ 12600, 9000, 1, true ], [ -400, 1800, 4, false ], [ 17000, 12200, 1, true ] ].forEach((x, i) => list.unshift(Object.assign({ }, mine, { id: 'old' + i, gameId: 9500 + i, title: 'Show #' + (9400 + i * 7) + ', aired 2026-11-' + (10 + i), date: new Date(Date.now() - day * (i + 1)).toISOString(), score: x[0], coryat: x[1], place: x[2], won: x[3], answered: 24, correct: 14 + i })));
        localStorage.setItem('jpLiveScores', JSON.stringify(list)); jpLiveDebug.showFinalStandings(); }); await p.waitForTimeout(300); return p; };
    Object.assign(MORE, { 'final-full': () => finished(), 'final-short': () => midgame(99, 'end', { gameLength: 'short' }), 'scores-full': async () => { const p = await finished(); await p.click('.jp-final-panel .jp-scores'); await p.waitForTimeout(300); return p; } });
    const STORE = { 'your-pick': () => midgame(9, 'board'), 'store-1-clue': () => midgame(14, 'clue'), 'store-2-board': () => midgame(12, 'board'), 'store-3-response': () => midgame(17, 'response') };
    for (const name of (only[0] == 'all' ? Object.keys(SCREENS).concat(Object.keys(MORE)) : only[0] == 'more' ? Object.keys(MORE) : only.length ? only : Object.keys(SCREENS))) {
        try {
            const p = await (SCREENS[name] || STORE[name] || MORE[name])();
            if (name == 'page') console.log('script load, ms:', JSON.stringify(p.loadMs));
            await p.screenshot({ path: path.join(OUT, name + '.png') });
            const over = await p.evaluate(() => { const r = document.querySelector('#jp_live'); if (!r || r.style.display == 'none') return ''; const bad = [ ]; r.querySelectorAll('*').forEach(e => { const b = e.getBoundingClientRect(); if (b.width && (b.right > innerWidth + 1 || b.left < -1) && getComputedStyle(e).position != 'absolute') bad.push(e.className); }); return bad.slice(0, 4).join(' | '); });
            // A button lying over words, over another button, or sticking out of its panel is a mistake wherever it is.
            const over2 = await p.evaluate(() => { const r = document.querySelector('#jp_live'); if (!r || r.style.display == 'none') return ''; const bad = [ ], shown = e => { const b = e.getBoundingClientRect(); return b.width > 1 && b.height > 1 && getComputedStyle(e).visibility != 'hidden' && (!e.checkVisibility || e.checkVisibility()); };
                r.querySelectorAll('.jp-panel, .jp-dialog').forEach(box => { if (r.querySelector('.jp-dialog') && !box.closest('.jp-dialog')) return; const B = box.getBoundingClientRect(), btns = [ ...box.querySelectorAll('button') ].filter(shown);
                    const words = [ ]; const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT); while (w.nextNode()) { const t = w.currentNode; if (!t.data.trim() || !shown(t.parentElement)) continue; const g = document.createRange(); g.selectNodeContents(t); let view = B; for (let e = t.parentElement; e && e !== box; e = e.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(e).overflowY)) { const v = e.getBoundingClientRect(); view = { top: Math.max(view.top, v.top), bottom: Math.min(view.bottom, v.bottom) }; } for (const c of g.getClientRects()) if (c.top < view.bottom && c.bottom > view.top) words.push({ t, c: { left: c.left, right: c.right, top: Math.max(c.top, view.top), bottom: Math.min(c.bottom, view.bottom) } }); }
                    for (const b of btns) { const c = b.getBoundingClientRect(); if (c.left < B.left - 1 || c.right > B.right + 1) bad.push('"' + b.textContent.trim() + '" sticks out'); for (const x of words) if (!b.contains(x.t) && !x.t.parentElement.contains(b) && x.c.left < c.right - 2 && x.c.right > c.left + 2 && x.c.top < c.bottom - 3 && x.c.bottom > c.top + 3) { bad.push('"' + b.textContent.trim() + '" covers "' + x.t.data.trim().slice(0, 30) + '"'); break; } } });
                return [ ...new Set(bad) ].slice(0, 5).join('; '); });
            if (over2) errors.push(name + ': ' + over2);
            console.log(name, 'ok', (over ? 'OVERFLOW ' + over : '') + (over2 ? ' MISPLACED ' + over2 : ''));
            await p.context().close();
        } catch (e) { console.log(name, 'FAILED', e.message.split('\n')[0]); errors.push(name + ': ' + e.message.split('\n')[0]); }
    }
    await browser.close();
    console.log('page errors:', errors.length, [ ...new Set(errors) ].slice(0, 8));
    if (process.env.STRICT) process.exit(errors.filter(e => !/Failed to fetch/.test(e)).length ? 1 : 0);
})();
