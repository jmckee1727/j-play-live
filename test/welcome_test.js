// The real extension in a real Chromium: right after installing, a game opens by itself with the first screen up
// (or the welcome page, when the archive doesn't answer, whose button leads to the same); the sample clue works; no new permission is asked for.
//   xvfb-run -a node test/welcome_test.js, or HEADLESS=1 node test/welcome_test.js   (needs a full Chromium: the headless shell loads no extensions)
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
    const ctx = await chromium.launchPersistentContext(path.join(os.tmpdir(), 'jpl-prof-' + Date.now()), { headless: !!process.env.HEADLESS, channel: process.env.HEADLESS && !process.env.PW_CHROME ? 'chromium' : undefined, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox', '--disable-extensions-except=' + dir, '--load-extension=' + dir ], viewport: { width: 1280, height: 800 } });
    await ctx.route('https://j-archive.com/**', r => r.fulfill({ contentType: 'text/html', body: html }));
    const find = async re => { for (let i = 0; i < 60; i++) { const p = ctx.pages().find(p => re.test(p.url())); if (p) return p; await new Promise(r => setTimeout(r, 250)); } return null; };
    // A cold machine can take a while to start the extension at all; the tab's 15 seconds count from there.
    const up = Date.now(), worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 45000 }).catch(() => null);
    ok('the extension starts', !!worker || !!ctx.serviceWorkers()[0], 'no worker after ' + (Date.now() - up) + ' ms; tabs: ' + ctx.pages().map(p => p.url()).join(' '));
    const own = await find(/welcome\.html$|showgame\.php\?game_id=9537/); ok('a tab opens by itself after installing', !!own); console.log('     it opened ' + (own ? own.url() : 'nothing')); 
    // Whether the archive can be reached from here is chance, so both answers are played out, and the addresses opened here.
    const first = there => ctx.serviceWorkers()[0].evaluate(async t => { const f = self.fetch, c = chrome.tabs.create; let url; self.fetch = async () => { if (!t) throw new Error('offline'); return new Response('x'); }; chrome.tabs.create = async o => { url = o.url; }; try { await openFirstGame(); } finally { self.fetch = f; chrome.tabs.create = c; } return url; }, there);
    const url = await first(true); ok('it is the first game', /game_id=9537#jplive-first$/.test(url), url);
    const game = await ctx.newPage(); await game.goto(url); await game.waitForSelector('#jp_live .jp-start', { timeout: 15000 });
    ok('ready to start: one press from here', await game.waitForFunction(() => document.activeElement.classList.contains('jp-start'), null, { timeout: 3000 }).then(() => true, () => false));
    ok('with a way on for someone who came from a friend\'s link', await game.isVisible('.jp-from-friend')); await game.screenshot({ path: path.join(os.tmpdir(), 'jpl-first.png') }); await game.close();
    const other = await first(false); ok('the welcome page when the archive does not answer', /welcome\.html$/.test(other), other);
    const page = await ctx.newPage(); await page.goto(other);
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
    await again.waitForSelector('#next'); ok('someone who has played is offered today\'s game', /#jplive-daily$/.test(await again.getAttribute('#play', 'href')));
    ok('and the next game as a link', /game_id=9538#jplive-next$/.test(await again.getAttribute('#next', 'href')));
    await ctx.close();
    console.log(bad ? bad + ' FAILED' : 'welcome: ok'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message.split('\n')[0]); process.exit(1); });
