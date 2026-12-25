// The real extension in a real Chromium: right after installing, the welcome page opens by itself; its button
// opens a game with the first screen up; the sample clue works; no new permission is asked for.
//   xvfb-run -a node test/welcome_test.js   (needs a full Chromium: the headless shell loads no extensions)
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const EXT = path.resolve(__dirname, '..');
let bad = 0; const ok = (n, c, i) => { if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + n + (i == null || c ? '' : ': ' + i)); };
(async () => {
    const m = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
    ok('permissions as before (a new one would switch the extension off for everyone who has it)', JSON.stringify([ m.permissions, m.host_permissions ]) == JSON.stringify([ [ 'offscreen', 'storage' ], [ 'https://*.j-archive.com/showgame*', 'https://huggingface.co/*', 'https://*.hf.co/*' ] ]));
    // Only what the store package holds, so a file missing from build.sh shows up here.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jpl-pkg-'));
    const list = fs.readFileSync(path.join(EXT, 'build.sh'), 'utf8').split('zip -q -r "$OUT" \\')[1].split("-x '")[0].replace(/\\\n/g, ' ').trim().split(/\s+/);
    for (const f of list) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.copyFileSync(path.join(EXT, f), path.join(dir, f)); }
    require('child_process').execFileSync(process.execPath, [ path.join(__dirname, 'make_fixture.js') ]);
    const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8');
    const ctx = await chromium.launchPersistentContext(path.join(os.tmpdir(), 'jpl-prof-' + Date.now()), { headless: false, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox', '--disable-extensions-except=' + dir, '--load-extension=' + dir ], viewport: { width: 1280, height: 800 } });
    await ctx.route('https://j-archive.com/**', r => r.fulfill({ contentType: 'text/html', body: html }));
    let page = null; for (let i = 0; i < 60 && !page; i++) { page = ctx.pages().find(p => /welcome\.html$/.test(p.url())); if (!page) await new Promise(r => setTimeout(r, 250)); }
    ok('the welcome page opens after installing', !!page); if (!page) throw new Error('no welcome page');
    page.on('pageerror', e => ok('page error ' + e.message, false));
    await page.waitForSelector('.try-go');
    await page.click('.try-go'); await page.keyboard.press('Space'); ok('too early is said so', /Too early/.test(await page.textContent('.try-say')));
    await page.waitForSelector('.try.lit', { timeout: 15000 }); await page.keyboard.press('Space'); await page.keyboard.type('pesto'); await page.keyboard.press('Enter');
    ok('ring in and answer', /Right/.test(await page.textContent('.try-say')));
    await page.click('#play'); await page.waitForSelector('#jp_live .jp-start', { timeout: 15000 });
    ok('its button opens a game ready to start', /You against/.test(await page.textContent('.jp-intro')) && /game_id=\d+$/.test(page.url()), page.url());
    const [ sw ] = ctx.serviceWorkers();
    await sw.evaluate(() => new Promise(r => chrome.storage.local.set({ jpLivePlayed: { 9537: { t: 'Show #9999, aired 2026-12-01', d: '2026-12-02T01:00:00.000Z', s: 1, n: 1, next: '9538' } }, jpLiveLast: { id: '9537', t: 'Show #9999, aired 2026-12-01', next: '9538' } }, r)));
    const again = await ctx.newPage(); await again.goto(page.url().startsWith('chrome') ? page.url() : 'chrome-extension://' + sw.url().split('/')[2] + '/welcome.html');
    await again.waitForFunction(() => /Welcome back/.test(document.getElementById('title').textContent), null, { timeout: 5000 });
    ok('someone who has played is offered the next game', /game_id=9538#jplive-next$/.test(await again.getAttribute('#play', 'href')));
    await ctx.close();
    console.log(bad ? bad + ' FAILED' : 'welcome: ok'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message.split('\n')[0]); process.exit(1); });
