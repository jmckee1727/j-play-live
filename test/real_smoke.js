// The real extension in a real browser on a real J! Archive page: the setup screen, the
// one-click studio voice (a real download into a throwaway profile), how long this computer
// takes to make a clue, a few clues of play, and a challenge link.
//   PW_CHROME=/path/to/chrome [HEADED=1] node test/real_smoke.js [outdir]
// Needs direct network to j-archive.com and huggingface.co. Touches no account.
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const EXT = path.resolve(__dirname, '..'), OUT = process.argv[2] || '/tmp/jp-real';
const GAME = process.env.GAME || '9537';
let fails = 0;
function check(name, ok, info) { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info != null ? ' — ' + String(info).slice(0, 300) : '')); if (!ok) fails++; }
(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-real-'));
    const ctx = await chromium.launchPersistentContext(dir, { channel: process.env.PW_CHROME ? undefined : 'chromium', executablePath: process.env.PW_CHROME || undefined, headless: !process.env.HEADED, viewport: { width: 1280, height: 800 },
        args: [ '--disable-extensions-except=' + EXT, '--load-extension=' + EXT, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required' ] });
    const page = await ctx.newPage(), cdp = await ctx.newCDPSession(page), worlds = [ ], bad = [ ];
    cdp.on('Runtime.executionContextCreated', e => { if (/J-Play Live/.test(e.context.name)) worlds.push(e.context.id); });
    cdp.on('Runtime.executionContextsCleared', () => { worlds.length = 0; });
    cdp.on('Runtime.exceptionThrown', e => { if (worlds.indexOf(e.exceptionDetails.executionContextId) >= 0) bad.push(((e.exceptionDetails.exception || { }).description || e.exceptionDetails.text || '').slice(0, 200)); });   // the extension's own errors, not the archive page's
    await cdp.send('Runtime.enable');
    const inExt = async expr => { const r = await cdp.send('Runtime.evaluate', { expression: expr, contextId: worlds[worlds.length - 1], returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception || { }).description || r.exceptionDetails.text); return r.result.value; };
    const url = 'https://j-archive.com/showgame.php?game_id=' + GAME;

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#live_btn', { timeout: 30000 });
    // The voice is offered from the second visit on: as if its button had been pressed.
    await page.evaluate(() => localStorage.setItem('jpLiveSettings', JSON.stringify({ settingsVersion: 6, kitOpen: true })));
    await page.click('#live_btn');
    await page.waitForSelector('.jp-setup-panel .jp-start');
    await page.waitForSelector('.jp-kit-go', { timeout: 30000 }).catch(() => { });
    await page.screenshot({ path: OUT + '/1-setup.png' });
    check('setup screen', await page.isVisible('.jp-seg'), await page.textContent('.jp-intro h1'));
    const caps = await inExt('JPNeural.caps()');
    console.log('computer:', JSON.stringify({ webgpu: caps.webgpu, gpu: caps.gpu, cores: caps.cores, memory: caps.deviceMemory }));
    check('the studio voice is offered', await page.isVisible('.jp-kit-go'), await page.textContent('.jp-kit').catch(() => ''));

    let t0 = Date.now();
    if (await page.isVisible('.jp-kit-go')) {
        await page.click('.jp-kit-go');
        await page.waitForTimeout(1500);
        await page.screenshot({ path: OUT + '/2-downloading.png' });
        await page.waitForFunction(() => { const k = document.querySelector('.jp-kit'); return k && k.dataset.mode == 'done'; }, null, { timeout: 900000 });
        console.log('voice and ear downloaded and loaded in', Math.round((Date.now() - t0) / 1000), 's');
        await page.screenshot({ path: OUT + '/3-ready.png' });
        check('the studio voice loaded', await inExt('JPNeural.ready'), await inExt('JSON.stringify(JPNeural.state)'));
        check('the studio ear loaded', await inExt('JPEar.ready'));
        const time = async label => { const r = JSON.parse(await inExt('(async () => { const out = [ ]; for (const t of [ "This river flows north through Khartoum and Cairo before reaching the Mediterranean.", "Basil, pine nuts, garlic, olive oil and Parmesan go into this green sauce from Genoa.", "Prospero, a duke turned magician, rules an island in this late play." ]) { const r = await JPNeural.synth(t, "am_michael", 1.01 + Math.random() / 100, 0); out.push({ sound: r.ms, made: r.genMs }); } return JSON.stringify({ on: JPNeural.state.device, clues: out }); })()')); console.log('time to make a clue, ' + label + ':', JSON.stringify(r)); };
        await time('as loaded');
        if (caps.webgpu && process.env.CPU) { await inExt('JPNeural.load("wasm").then(() => 1)'); await time('on the CPU'); await inExt('JPNeural.load("webgpu").then(() => 1)'); }
    }
    // A few clues of play, with the wait before each line of speech.
    await inExt(`(() => { window.__w = [ ]; const s = JPNeural.speak, st = AudioBufferSourceNode.prototype.start; let c = null; JPNeural.speak = function(t) { c = { t: t.slice(0, 40), at: performance.now(), wait: null }; __w.push(c); return s.apply(this, arguments); }; AudioBufferSourceNode.prototype.start = function() { if (c && c.wait == null) c.wait = Math.round(performance.now() - c.at); return st.apply(this, arguments); }; return 1; })()`);
    await page.waitForTimeout(+process.env.SETUP_MS || 12000);   // someone reading the setup screen
    await page.click('.jp-start');
    await page.waitForSelector('.jp-board', { timeout: 120000 });
    await page.waitForSelector('.jp-clue.jp-lit', { timeout: 180000 });
    await page.screenshot({ path: OUT + '/4-clue.png' });
    await page.keyboard.press('Space');
    await page.waitForTimeout(600);
    await page.screenshot({ path: OUT + '/5-answering.png' });
    await page.waitForTimeout(45000);
    console.log('silence before each line, ms:', await inExt('JSON.stringify(__w.map(x => [ x.t, x.wait ]))'));
    check('clues were played', (await inExt('jpLiveDebug.state.stats.clues')) >= 2, await inExt('jpLiveDebug.state.stats.clues'));

    await page.goto('about:blank');
    await page.goto(url + '#jplive-challenge=' + encodeURIComponent('Dana~12400~9800'), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.jp-challenge', { timeout: 30000 });
    check('a challenge link opens the game with the score to beat', /Dana scored \$12,400/.test(await page.textContent('.jp-challenge')));
    await page.screenshot({ path: OUT + '/6-challenge.png' });
    check('no script errors', !bad.length, [ ...new Set(bad) ].slice(0, 4).join(' | '));
    await ctx.close();
    console.log(fails ? fails + ' FAILED' : 'real smoke: ok');
    process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL ' + e.message.split('\n')[0]); process.exit(1); });
