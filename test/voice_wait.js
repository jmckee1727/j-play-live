// How long the player waits on the studio voice: a stand-in engine takes GEN ms to make each
// line (a slow CPU is around 1500-4000), and the run times the silences.
//   RTF=1.2: instead, a line of N seconds takes 1.2 x N seconds to make, and the lines are as long as
//   real ones (a computer without a graphics chip: 0.85 on a recent Mac, 1.2 to 2 on slower ones).
//   DISK=1: a second game on the same computer (the engine still has the lines it made in the first).
//   GEN=2000 PW_CHROME=... [EXT=/other/checkout] node test/voice_wait.js
// Prints: Start pressed -> first word of the introductions, silence before each opening line
// (introductions, categories), and clue shown -> clue read for clues picked out of order.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = process.env.EXT || path.resolve(__dirname, '..');
const GEN = +process.env.GEN || 2000, PICKS = +process.env.PICKS || 5;
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8');
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox', '--autoplay-policy=no-user-gesture-required' ] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', e => console.log('page error', e.message));
    await page.route('**/*', r => /j-archive\.com\/showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: html }) : r.abort());
    if (process.env.KIT) await page.addInitScript(() => { window.__kit = true; });   // nothing downloaded yet: the one-click download first
    await page.addInitScript(g => {
        window.__store = { }; window.__ls = [ ];
        const engine = async m => {
            if (m.type == 'tts-ensure') return { ok: true, tabId: 1 };
            if (m.op == 'caps') return { ok: true, webgpu: false, cores: 8, deviceMemory: 8, cached: window.__kit ? { } : { q8: true }, loaded: !!window.__loaded, sizesMB: { fp32: 326, q8: 92 } };
            if (m.op == 'recall') { return { ok: true, found: window.__disk ? m.items.map(t => { const i16 = new Int16Array(36000).fill(900, 9600, 21600), y = new Uint8Array(i16.buffer); let b = ''; for (let i = 0; i < y.length; i += 0x8000) b += String.fromCharCode.apply(null, y.subarray(i, i + 0x8000)); return { text: t, rate: 24000, pcm: btoa(b), ms: 1500 }; }) : [ ] }; }
            if (m.op == 'voices') return { ok: true, voices: [ ] };
            if (m.op == 'load') { await new Promise(r => setTimeout(r, 300)); window.__loaded = true; return { ok: true, device: 'wasm', dtype: 'q8' }; }
            if (m.op == 'generate' && g.rtf) {
                const len = 0.75 + 0.075 * m.text.length / (m.speed || 1), known = false;   // measured on the real voice: about 1 s of it is silence at the ends
                // One line at a time, as in the real engine.
                const job = (window.__q || Promise.resolve()).then(async () => { if (!known) await new Promise(r => setTimeout(r, 120 + 1000 * g.rtf * len)); }); window.__q = job; await job;
                (window.__made = window.__made || [ ]).push([ m.text, Math.round(performance.now()), known ]);
                const i16 = new Int16Array(Math.round(24000 * len)); for (let i = 9600; i < i16.length - 14400; i++) i16[i] = i % 100 < 50 ? 900 : -900; const by = new Uint8Array(i16.buffer); let b = ''; for (let i = 0; i < by.length; i += 0x8000) b += String.fromCharCode.apply(null, by.subarray(i, i + 0x8000));
                return { ok: true, rate: 24000, pcm: btoa(b), ms: Math.round(len * 1000), genMs: Math.round(120 + 1000 * g.rtf * len) };
            }
            if (m.op == 'generate') { await new Promise(r => setTimeout(r, g.gen)); return { ok: true, rate: 24000, pcm: btoa(String.fromCharCode.apply(null, new Uint8Array(48000 * 0.8))), ms: 800, genMs: g.gen }; }
            return { ok: false };
        };
        window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: engine, onMessage: { addListener(f) { __ls.push(f); } } }, storage: { local: { get(k, cb) { cb({ }); }, set(o, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
        localStorage.setItem('jpLiveSettings', JSON.stringify({ voiceEngine: 'neural', earEngine: 'chrome', micMode: 'off', sfx: false, contestantVoices: false, settingsVersion: 6, contestantsOn: true, autoAdvanceMs: 100, buzzWindowSeconds: 2 }));
    }, { gen: GEN, rtf: +process.env.RTF || 0 });
    if (+process.env.RTF) await page.addInitScript(f => localStorage.setItem('jpVoicePace', JSON.stringify({ d: 'q8', f })), +process.env.RTF);
    if (process.env.DISK) await page.addInitScript(() => { window.__disk = true; });
    await page.goto('https://j-archive.com/showgame.php?game_id=9537');
    for (const f of css) await page.addStyleTag({ content: fs.readFileSync(path.join(EXT, f), 'utf8') });
    await page.evaluate(cs => { for (const c of cs) (0, eval)(c); }, js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')));
    // Every line: when it was asked for, when its sound started.
    await page.evaluate(() => {
        window.__lines = [ ];
        const speak = JPNeural.speak, start = AudioBufferSourceNode.prototype.start;
        let cur = null;
        // wait: asked to first sound. silent: every silence in the line, also between its parts.
        JPNeural.speak = function(t) { const me = cur = { t, asked: performance.now(), wait: null, sound: 0, silent: null }; __lines.push(me); const p = speak.apply(this, arguments); p.then(() => { me.silent = Math.round(Math.max(0, performance.now() - me.asked - me.sound)); }, () => { }); return p; };
        AudioBufferSourceNode.prototype.start = function() { if (cur && this.buffer && this.buffer.sampleRate == 24000) { if (cur.wait == null) cur.wait = Math.round(performance.now() - cur.asked); cur.sound += this.buffer.duration * 1000; } return start.apply(this, arguments); };
    });
    if (process.env.KIT) await page.evaluate(() => localStorage.setItem('jpLiveSettings', JSON.stringify({ settingsVersion: 6, kitOpen: true })));
    await page.click('#live_btn');
    if (process.env.KIT) await page.click('.jp-kit-go');
    await page.waitForTimeout(+process.env.SETUP_MS || 6000);   // someone reading the setup screen
    await page.click('.jp-start');
    await page.waitForSelector('.jp-board', { timeout: 240000 });
    await page.waitForFunction(() => jpLiveDebug.state.phase == 'pick' || document.querySelector('.jp-clue'), null, { timeout: 240000 });
    const opening = await page.evaluate(() => __lines.filter(l => l.wait != null).map(l => [ l.wait, l.silent == null ? l.wait : Math.max(l.wait, l.silent - 60), l.t.slice(0, 40) ]));
    console.log('opening lines:', opening.length, '· first word after', opening[0][0], 'ms · all the silences together', opening.reduce((a, b) => a + b[1], 0), 'ms');
    if (process.env.VERBOSE) opening.forEach(o => console.log('   ', o[0], o[1], o[2]));
    // Take the board and pick from the bottom up, the order the prefetch expects least.
    const waits = [ ];
    for (let i = 0; i < PICKS; i++) {
        await page.evaluate(() => { const G = jpLiveDebug.state; Object.defineProperty(G, 'control', { get: () => 'You', set() { }, configurable: true }); });
        await page.waitForSelector('.jp-cell.jp-pickable', { timeout: 60000 });
        await page.waitForTimeout(1200);                       // choosing
        const n = await page.evaluate(() => { const cells = [ ...document.querySelectorAll('.jp-cell.jp-pickable') ]; const c = cells[cells.length - 1]; const r = c.getBoundingClientRect(); return { num: +c.dataset.num, x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
        await page.mouse.move(n.x, n.y); await page.waitForTimeout(350);
        const before = await page.evaluate(() => __lines.length);
        await page.mouse.click(n.x, n.y);
        await page.waitForFunction(b => __lines.slice(b).some(l => l.wait != null), before, { timeout: 60000 });
        waits.push(await page.evaluate(b => __lines.slice(b).find(l => l.wait != null).wait, before));
        await page.waitForFunction(() => jpLiveDebug.state.phase == 'pick', null, { timeout: 60000 });
    }
    console.log('clue shown -> read, picked out of order:', waits.join(', '), 'ms');
    await browser.close();
})().catch(e => { console.log('FAILED', e.message.split('\n')[0]); process.exit(1); });
