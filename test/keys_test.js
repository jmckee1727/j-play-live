// A game with no mouse: the setup screen, the board and the wager by keyboard, on the made-up game.
//   PW_CHROME=... node test/keys_test.js
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.resolve(__dirname, '..'), manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
let bad = 0; const ok = (n, c, i) => { if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + n + (i == null ? '' : ' — ' + i)); };
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', e => ok('page error ' + e.message, false));
    await page.route('**/*', r => /showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8') }) : r.abort());
    await page.addInitScript(() => {
        window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: async () => ({ ok: false }), onMessage: { addListener() { } } }, storage: { local: { get(k, cb) { cb({ }); }, set(o, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
        Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), 30); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
        window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
        localStorage.setItem('jpLiveSettings', JSON.stringify({ voiceEngine: 'system', earEngine: 'chrome', micMode: 'off', sfx: false, intro: false, readCategories: false, contestantVoices: false, contestantsOn: false, settingsVersion: 6, autoAdvanceMs: 60, buzzWindowSeconds: 1 }));
    });
    await page.goto('https://j-archive.com/showgame.php?game_id=9537');
    for (const f of css) await page.addStyleTag({ content: fs.readFileSync(path.join(EXT, f), 'utf8') });
    await page.evaluate(cs => { for (const c of cs) (0, eval)(c); window.__wired = !!document.getElementById('live_btn').onclick; }, js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')));
    ok('Play Live works from the moment it is there', await page.evaluate(() => window.__wired));
    await page.click('#live_btn'); await page.waitForSelector('.jp-start', { timeout: 10000 }).catch(async e => { console.log('state:', await page.evaluate(() => { const r = document.querySelector('#jp_live'), b = document.querySelector('.jp-start'); return JSON.stringify({ root: r && r.style.display, cls: r && r.className, stage: r && r.querySelector('.jp-stage').innerHTML.slice(0, 300), rect: b && b.getBoundingClientRect(), vis: b && getComputedStyle(b).visibility }); })); throw e; });
    await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('jp-start'), null, { timeout: 5000 });
    await page.keyboard.press('Tab');
    ok('Tab moves on from Start', await page.evaluate(() => document.activeElement.classList.contains('jp-all-settings')));
    await page.keyboard.press('Enter'); ok('Enter opens Settings, on its tabs', await page.waitForFunction(() => document.activeElement && document.activeElement.getAttribute('role') == 'tab', null, { timeout: 3000 }).then(() => true, () => false));
    await page.keyboard.press('ArrowRight'); ok('arrows change the tab', await page.evaluate(() => document.activeElement.dataset.tab == 'sound' && !document.querySelector('#jp-tabp-sound').hidden && document.querySelector('#jp-tabp-game').hidden));
    await page.keyboard.press('Escape'); ok('Esc closes it, back on the Settings button', await page.evaluate(() => !document.querySelector('.jp-dialog') && document.activeElement.classList.contains('jp-all-settings')));
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Space');
    await page.waitForSelector('.jp-cell.jp-pickable', { timeout: 15000 }); ok('Space on Start starts the game', true);
    const at = () => page.evaluate(() => { const c = document.querySelector('.jp-kbd'); if (!c) return null; const all = [ ...document.querySelectorAll('.jp-value') ], i = all.indexOf(c); return (i % 6 + 1) + ',' + (Math.floor(i / 6) + 1); });
    const press = async (...k) => { for (const x of k) await page.keyboard.press(x); };
    await press('Enter'); ok('Enter with nothing marked picks nothing', !(await page.$('.jp-clue')));
    await press('ArrowDown'); ok('the first arrow marks the top left clue', await at() == '1,1', await at());
    await press('ArrowRight', 'ArrowRight', 'ArrowDown'); ok('arrows move over the board', await at() == '3,2', await at());
    await press('ArrowUp', 'ArrowUp'); ok('and stop at its edge', await at() == '3,1', await at());
    const num = await page.evaluate(() => +document.querySelector('.jp-kbd').dataset.num);
    await press('Enter'); await page.waitForSelector('.jp-clue', { timeout: 5000 });
    ok('Enter picks the marked clue', await page.evaluate(n => jpLiveDebug.state.current && jpLiveDebug.state.current.num == n, num));
    await page.waitForSelector('.jp-cell.jp-pickable', { timeout: 20000 });
    await press('ArrowDown', 'ArrowRight', 'ArrowRight'); ok('past a clue already played, to what is left in its column', await at() == '3,2', await at());
    await press('ArrowRight', 'ArrowRight', 'Space'); await page.waitForSelector('.jp-clue', { timeout: 5000 }); ok('the ring-in key picks too', true);
    await browser.close();
    console.log(bad ? bad + ' FAILED' : 'keyboard: ok'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message.split('\n')[0]); process.exit(1); });
