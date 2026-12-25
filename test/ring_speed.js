// How quickly the lights show and a press is taken, on a computer slowed down 6 times (SLOW=6), and how much
// the browser lays out while the clock runs. Compare versions with EXT=<folder>.
//   PW_CHROME=... [EXT=...] node test/ring_speed.js
const { chromium } = require('playwright'), fs = require('fs'), path = require('path');
const EXT = process.env.EXT || path.resolve(__dirname, '..'), manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat(), N = +process.env.N || 12;
const mid = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)].toFixed(0), top = a => Math.max(...a).toFixed(0);
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] });
    const page = await browser.newPage({ viewport: { width: 1366, height: 650 } }), cdp = await page.context().newCDPSession(page);
    await page.route('**/*', r => { const u = new URL(r.request().url()), f = path.join(EXT, u.pathname); return /showgame/.test(u.pathname) ? r.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8') }) : u.hostname == 'ext.test' && fs.existsSync(f) ? r.fulfill({ path: f, headers: { 'access-control-allow-origin': '*' } }) : r.abort(); });
    await page.addInitScript(() => {
        window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: async () => ({ ok: false }), onMessage: { addListener() { } } }, storage: { local: { get(k, cb) { cb({ }); }, set(o, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
        Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => { window.__spoke = performance.now(); if (u.onend) u.onend(); }, 250); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
        window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
        localStorage.setItem('jpLiveSettings', JSON.stringify({ voiceEngine: 'system', earEngine: 'chrome', micMode: 'off', sfx: false, intro: false, readCategories: false, contestantVoices: false, contestantsOn: false, settingsVersion: 6, autoAdvanceMs: 0, buzzWindowSeconds: 4 }));
    });
    await page.goto('https://j-archive.com/showgame.php?game_id=9537');
    for (const f of css) await page.addStyleTag({ content: fs.readFileSync(path.join(EXT, f), 'utf8') });
    await page.evaluate(cs => { for (const c of cs) (0, eval)(c); }, js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')));
    await page.click('#live_btn'); await page.click('.jp-start'); await cdp.send('Emulation.setCPUThrottlingRate', { rate: +process.env.SLOW || 6 }); await cdp.send('Performance.enable');
    // In the page: pick, wait for the lights, press at once, answer, again. Two frames after a change, it has been drawn.
    const got = await page.evaluate(async n => {
        const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now())))), until = f => new Promise(r => { const v = f(); if (v) return r(performance.now()); const o = new MutationObserver(() => { if (f()) { o.disconnect(); r(performance.now()); } }); o.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: [ 'class' ] }); });
        const q = s => document.querySelector(s), key = (k, c) => (document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: c || k, bubbles: true, cancelable: true })), out = { read: [ ], lights: [ ], press: [ ] };
        for (let i = 0; i < n; i++) {
            await until(() => q('.jp-pickable')); q('.jp-pickable').click(); await until(() => q('.jp-clue')); if (!q('.jp-clue-text')) continue;
            const lit = await until(() => q('.jp-clue.jp-lit')); out.read.push(lit - window.__spoke); out.lights.push(await frames() - lit);
            const t = performance.now(); key(' ', 'Space'); await until(() => q('.jp-answer.jp-show')); out.press.push(performance.now() - t); await frames();
            q('.jp-input').value = 'What is ' + jpLiveDebug.state.current.correct + '?'; q('.jp-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await until(() => !q('.jp-clue'));
        } return out;
    }, N);
    await page.click('.jp-pickable'); await page.waitForSelector('.jp-clue.jp-lit'); const m = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [ x.name, x.value ])), a = await m(); await page.waitForTimeout(2500); const b = await m();
    console.log('lights on after the last word, ms (middle, worst):', mid(got.read), top(got.read), '| drawn:', mid(got.lights), top(got.lights), '| a press taken:', mid(got.press), top(got.press), '| layouts in 2.5 s of the clock:', b.LayoutCount - a.LayoutCount, ', style and layout', ((b.LayoutDuration + b.RecalcStyleDuration - a.LayoutDuration - a.RecalcStyleDuration) * 1000).toFixed(0), 'ms');
    await browser.close();
})().catch(e => { console.log('FAILED', e.message.split('\n')[0]); process.exit(1); });
