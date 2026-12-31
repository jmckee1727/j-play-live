// How long a game takes, at the settings a new player starts with: the clock runs faster, and the host's
// lines last as long as the real voice takes (about 14 letters a second). The player rings in on about
// 4 clues in 10 and takes 3 seconds to answer.   PW_CHROME=... node test/how_long.js [full|short] [times faster, 8]
const { chromium } = require('playwright'), fs = require('fs'), path = require('path');
const EXT = path.resolve(__dirname, '..'), LENGTH = process.argv[2] || 'full', K = +process.argv[3] || 8;
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8')), file = f => fs.readFileSync(path.join(EXT, f), 'utf8');
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] }), page = await browser.newPage();
    await page.route('**/*', r => /showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8') }) : r.abort());
    await page.addInitScript(({ K, LENGTH }) => {
        const T0 = Date.now(), P0 = performance.now(), now = Date.now.bind(Date), pn = performance.now.bind(performance), st = window.setTimeout.bind(window), si = window.setInterval.bind(window);
        Date.now = () => T0 + (now() - T0) * K; performance.now = () => P0 + (pn() - P0) * K; window.setTimeout = (f, ms, ...a) => st(f, (ms || 0) / K, ...a); window.setInterval = (f, ms, ...a) => si(f, Math.max(4, (ms || 0) / K), ...a);
        window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: async () => ({ ok: false }), onMessage: { addListener() { } } }, storage: { local: { get(k, cb) { cb({ }); }, set(v, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
        Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), 250 + u.text.length / 14 * 1000); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
        window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
        localStorage.setItem('jpLiveSettings', JSON.stringify({ micMode: 'off', settingsVersion: 6, gameLength: LENGTH }));
    }, { K, LENGTH });
    await page.goto('https://j-archive.com/showgame.php?game_id=9537');
    for (const f of css) await page.addStyleTag({ content: file(f) });
    await page.evaluate(cs => { for (const c of cs) (0, eval)(c); }, js.map(file));
    await page.click('#live_btn'); await page.waitForSelector('.jp-start');
    await page.evaluate(() => { let lit = null, ans = null, wag = null, n = 0; const q = s => document.querySelector(s); window.__marks = { start: Date.now() };
        setInterval(() => { const G = jpLiveDebug.state; if (q('.jp-board') && !__marks.board) __marks.board = Date.now(); if (G.round == 'DJ' && !__marks.DJ) __marks.DJ = Date.now(); if (G.round == 'FJ' && !__marks.FJ) __marks.FJ = Date.now(); if (q('.jp-final-panel') && !__marks.end) __marks.end = Date.now();
            const cells = [ ...document.querySelectorAll('.jp-cell.jp-pickable') ]; if (cells.length && !window.__picking) { window.__picking = true; setTimeout(() => { window.__picking = false; const c = q('.jp-cell.jp-pickable'); if (c) c.click(); }, 2500); }
            const l = q('.jp-clue.jp-lit'); if (l && l !== lit && n++ % 5 < 2) setTimeout(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })), 700); lit = l || null;
            const w = q('.jp-wager'); if (w && w !== wag) { wag = w; setTimeout(() => { w.value = Math.min(1000, +w.max); w.dispatchEvent(new Event('input', { bubbles: true })); const b = q('.jp-ok'); if (b) b.click(); }, 4000); }
            const i = q('.jp-answer.jp-show .jp-input'); if (i && !ans) { const c = G.round == 'FJ' ? clues[61].correct_response : G.current && G.current.correct; setTimeout(() => { i.value = String(c || '').replace(/<[^>]+>/g, ''); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }, 3000); } ans = i || null; }, 100); });
    await page.click('.jp-start');
    await page.waitForFunction(() => __marks.end, null, { timeout: 3600000 / K });
    const m = await page.evaluate(() => ({ m: __marks, r: jpLiveDebug.state.results.length, s: jpLiveDebug.state.scores })), min = (a, b) => b ? ((b - a) / 60000).toFixed(1) : '-';
    console.log(LENGTH, 'game, minutes:', min(m.m.start, m.m.end), '| to the board', min(m.m.start, m.m.board), '| second round from', min(m.m.start, m.m.DJ), '| final from', min(m.m.start, m.m.FJ), '|', JSON.stringify(m.s));
    await browser.close();
})();
