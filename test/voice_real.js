// The real studio voice on this computer's processor, in the real extension: how long each build of the
// voice takes to make the same lines, that parts come out as speech, and that stock lines are kept.
//   [PW_CHROME=...] node test/voice_real.js      (headed: xvfb-run on a server; downloads about 420 MB)
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const EXT = path.resolve(__dirname, '..');
let bad = 0; const ok = (n, c, i) => { if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + n + (i == null ? '' : ' — ' + String(i).slice(0, 400))); };
const LINES = [ 'It flows north through Khartoum and Cairo before reaching the Mediterranean.', 'This Polish astronomer put the Sun at the center in 1543.', 'It rises in Tibet, passes through Laos and Cambodia, and fans out in a delta in southern Vietnam.' ];
(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-voice-')), html = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8');
    const ctx = await chromium.launchPersistentContext(dir, { channel: process.env.PW_CHROME ? undefined : 'chromium', executablePath: process.env.PW_CHROME || undefined, headless: false, args: [ '--no-sandbox', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT, '--autoplay-policy=no-user-gesture-required' ] });
    await ctx.route('https://j-archive.com/**', r => r.fulfill({ contentType: 'text/html', body: html }));
    const page = await ctx.newPage(), cdp = await ctx.newCDPSession(page), worlds = [ ];
    cdp.on('Runtime.executionContextCreated', e => { if (/J-Play Live/.test(e.context.name)) worlds.push(e.context.id); });
    cdp.on('Runtime.executionContextsCleared', () => { worlds.length = 0; });
    await cdp.send('Runtime.enable');
    const inExt = async expr => { const r = await cdp.send('Runtime.evaluate', { expression: '(async () => (' + expr + '))()', contextId: worlds[worlds.length - 1], returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception || { }).description || r.exceptionDetails.text); return r.result.value; };
    const open = async () => { await page.goto('https://j-archive.com/showgame.php?game_id=9537'); await page.waitForSelector('#live_btn'); await page.waitForTimeout(1500); };
    await open();
    const caps = await inExt('JPNeural.caps()'); console.log('computer:', JSON.stringify({ gpu: caps.gpu, cores: caps.cores, memory: caps.deviceMemory, isolated: caps.crossOriginIsolated }));
    const pace = { };
    for (const dtype of [ 'q8', 'fp32' ]) {
        let t = Date.now(); await inExt(`JPNeural.load('wasm', '${dtype}')`); const load = Date.now() - t;
        const runs = [ ]; for (let round = 0; round < 2; round++) for (const l of LINES) runs.push(await inExt(`JPNeural.rpc('generate', { text: ${JSON.stringify(l)}, voice: 'am_michael', speed: 1 }).then(r => [ r.genMs, r.ms ])`));
        pace[dtype] = runs.reduce((a, r) => a + r[0], 0) / runs.reduce((a, r) => a + r[1], 0);
        console.log(dtype + ': loaded in ' + Math.round(load / 1000) + ' s; ms to make / ms long: ' + runs.map(r => r.join('/')).join('  ') + '; pace ' + pace[dtype].toFixed(2));
    }
    ok('the full-size voice is the faster one on the processor', pace.fp32 < pace.q8, 'pace ' + pace.fp32.toFixed(2) + ' against ' + pace.q8.toFixed(2));
    const parts = await inExt(`Promise.all(JPNeural.splitLine(${JSON.stringify(LINES[2])}).map(t => JPNeural.synth(t, 'am_michael', 1, 0).then(c => { let p = 0, on = 0; for (const x of c.pcm) { p = Math.max(p, Math.abs(x)); if (Math.abs(x) > 300) on++; } return { t, ms: c.ms, peak: p, loud: +(on / c.pcm.length).toFixed(2) }; })))`);
    ok('each part is speech', parts.length > 1 && parts.every(p => p.peak > 3000 && p.loud > 0.1 && p.ms > 600), JSON.stringify(parts));
    const played = await inExt(`(async () => { const t = performance.now(); const done = await JPNeural.speak(${JSON.stringify(LINES[2])}, { voice: 'am_michael', speed: 1 }); return [ done, Math.round(performance.now() - t) ]; })()`);
    const long = parts.reduce((a, p) => a + p.ms, 0); ok('and they play one after the other', played[0] && played[1] > long * 0.5 && played[1] < long * 1.1, played[1] + ' ms for ' + long + ' ms of parts');
    await inExt(`JPNeural.keep([ 'Correct.' ], 'am_michael', 1).then(() => JPNeural.synth('Correct.', 'am_michael', 1, 0)).then(() => 1)`); await page.waitForTimeout(800);
    await open();
    const kept = await inExt(`JPNeural.rpc('recall', { items: [ 'Correct.', 'Never said.' ], voice: 'am_michael', speed: 1 }).then(r => r.found.map(f => [ f.text, f.ms, f.pcm.length > 1000 ]))`);
    ok('a stock line is still there after the page is reloaded', kept.length == 1 && kept[0][0] == 'Correct.' && kept[0][2], JSON.stringify(kept));
    await ctx.close(); console.log(bad ? bad + ' FAILED' : 'real voice: ok'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message.split('\n')[0]); process.exit(1); });
