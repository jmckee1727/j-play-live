// A spoken answer, end to end, in the real extension: a recorded voice stands in for the microphone, the
// listening model that runs on this computer hears it, and the judge rules on it. The made-up game is served
// in place of the archive's page, so the first clue's answer is known (the Nile).
//   say -v Samantha -o nile.wav --data-format=LEI16@48000 "[[slnc 1200]] What is the Nile? [[slnc 1800]]"      (macOS)
//   node test/spoken_real.js nile.wav [outdir]
// Downloads the listening model (about 210 MB) into a throwaway profile. No window, no real microphone, no account.
// What it leaves out: the microphone itself, and Chrome's own question about it.
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const EXT = path.resolve(__dirname, '..'), WAV = path.resolve(process.argv[2] || 'nile.wav'), OUT = process.argv[3] || '/tmp/jp-spoken';
let fails = 0; const check = (n, ok, i) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (i != null ? ': ' + String(i).slice(0, 300) : '')); if (!ok) fails++; };
(async () => {
    if (!fs.existsSync(WAV)) throw new Error('no recording at ' + WAV);
    fs.mkdirSync(OUT, { recursive: true });
    require('child_process').execFileSync(process.execPath, [ path.join(__dirname, 'make_fixture.js') ]);
    const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8');
    const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'jp-spoken-')), { channel: process.env.PW_CHROME ? undefined : 'chromium', executablePath: process.env.PW_CHROME || undefined, headless: true, viewport: { width: 1280, height: 800 },
        args: [ '--disable-extensions-except=' + EXT, '--load-extension=' + EXT, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + WAV, '--autoplay-policy=no-user-gesture-required' ] });
    await ctx.route('https://j-archive.com/**', r => /showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: html }) : r.abort());
    const page = await ctx.newPage(), cdp = await ctx.newCDPSession(page), worlds = [ ];
    cdp.on('Runtime.executionContextCreated', e => { if (/J-Play Live/.test(e.context.name)) worlds.push(e.context.id); });
    cdp.on('Runtime.executionContextsCleared', () => { worlds.length = 0; });
    await cdp.send('Runtime.enable');
    const inExt = async x => { const r = await cdp.send('Runtime.evaluate', { expression: x, contextId: worlds[worlds.length - 1], returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception || { }).description || r.exceptionDetails.text); return r.result.value; };
    const until = async (x, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await inExt(x)) return true; await page.waitForTimeout(100); } return false; };
    const url = 'https://j-archive.com/showgame.php?game_id=9537';
    await page.goto(url);
    // The contestants are slow, the time to answer is long, and nothing else is said.
    await page.evaluate(() => localStorage.setItem('jpLiveSettings', JSON.stringify({ voiceEngine: 'system', earEngine: 'studio', micMode: 'always', sfx: false, intro: false, readCategories: false, contestantVoices: false, difficulty: 'custom', customMedian: 4000, customSpread: 0.4, buzzWindowSeconds: 15, answerSeconds: 12, settingsVersion: 6 })));
    await page.reload(); await page.waitForSelector('#live_btn');
    await inExt(`(() => { speechSynthesis.speak = u => setTimeout(() => u.onend && u.onend(new Event('end')), 60); return 1; })()`);      // the built-in voice would come out of the computer's speakers
    await page.click('#live_btn'); await page.waitForSelector('.jp-start');
    const t0 = Date.now(), caps = await inExt('JPEar.caps()');
    await inExt('JPEar.load("base", ' + (caps.webgpu ? '"webgpu"' : '"wasm"') + ').then(() => 1)');
    check('the listening model loaded', await inExt('JPEar.ready'), Math.round((Date.now() - t0) / 1000) + ' s, on ' + await inExt('JPEar.state.device'));
    await inExt('JPEar.enabled = true');
    await page.click('.jp-start');
    check('the microphone is settled and the board comes up', await page.waitForSelector('.jp-board', { timeout: 20000 }).then(() => true, () => false), await page.textContent('.jp-stage').then(t => t.slice(0, 60)));
    await page.waitForSelector('.jp-clue.jp-lit', { timeout: 30000 }); console.log('clue:', await page.textContent('.jp-clue-text'));
    await page.keyboard.press('Space'); await page.waitForSelector('.jp-answer.jp-show'); const t1 = Date.now();
    await page.waitForTimeout(700); await page.screenshot({ path: OUT + '/listening.png' });
    const done = await until('jpLiveDebug.state.results.length > 0', 25000), rec = done ? JSON.parse(await inExt('JSON.stringify(jpLiveDebug.state.results[0])')) : { };
    check('it heard the answer', /nile/i.test(rec.said || ''), '"' + (rec.said || '') + '" after ' + ((Date.now() - t1) / 1000).toFixed(1) + ' s');
    check('and ruled it right', rec.outcome == 'right', rec.outcome); await page.screenshot({ path: OUT + '/ruled.png' });
    console.log('microphone log:', (await inExt('JSON.stringify(JPEar.log.slice(-12))')).slice(0, 1500));
    await ctx.close(); console.log(fails ? fails + ' FAILED' : 'spoken answer: ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL ' + e.message.split('\n')[0]); process.exit(1); });
