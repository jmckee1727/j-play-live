// The real extension in a real Chromium: a tab looking for a match gets its ticks from the service
// worker, also while it is hidden (background.js, 'queue-beat').   node test/beat_test.js
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jpl-ext-')), src = path.join(__dirname, '..');
    for (const f of [ 'manifest.json', 'background.js', 'icons', 'offscreen', 'vendor' ]) fs.cpSync(path.join(src, f), path.join(dir, f), { recursive: true });
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    m.content_scripts = [ { matches: [ 'https://*.j-archive.com/*' ], js: [ 'probe.js' ] } ];
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    fs.writeFileSync(path.join(dir, 'probe.js'), "let n = 0; const p = chrome.runtime.connect({ name: 'queue-beat' }); p.onMessage.addListener(() => { document.documentElement.dataset.beats = ++n; document.documentElement.dataset.hidden = document.hidden; });");
    const ctx = await chromium.launchPersistentContext(path.join(dir, 'profile'), { headless: false, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox', '--disable-extensions-except=' + dir, '--load-extension=' + dir ] });
    await ctx.route('https://j-archive.com/**', r => r.fulfill({ contentType: 'text/html', body: '<title>x</title>' }));
    const page = await ctx.newPage(); await page.goto('https://j-archive.com/showgame.php?game_id=1');
    await new Promise(r => setTimeout(r, 6000));
    const front = +(await page.evaluate(() => document.documentElement.dataset.beats) || 0);
    const other = await ctx.newPage(); await other.bringToFront();
    await new Promise(r => setTimeout(r, 40000));                       // longer than a service worker lives without work
    const back = +(await page.evaluate(() => document.documentElement.dataset.beats) || 0);
    await ctx.close();
    const ok = front >= 1 && back - front >= 7;
    console.log((ok ? 'PASS' : 'FAIL') + ' ticks: ' + front + ' in front, ' + (back - front) + ' more in 40 s behind another tab');
    process.exit(ok ? 0 : 1);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
