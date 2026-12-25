// The first screen and Settings: every control saves what it says, the window opens the same before and
// during a game, nothing sticks out of a small window, and someone new can get from "Play Live" to a game
// or to an account form in the steps they should take.   PW_CHROME=... node test/settings_test.js
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.resolve(__dirname, '..'), manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
let bad = 0; const ok = (n, c, i) => { if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + n + (i == null || c ? '' : ': ' + i)); };
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] });
    async function open(settings, size, scores) {
        const page = await browser.newPage({ viewport: size || { width: 1280, height: 800 } });
        page.on('pageerror', e => ok('page error ' + e.message, false));
        page.on('dialog', d => { ok('a browser alert: ' + d.message(), false); d.dismiss(); });
        await page.route('**/*', r => /showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), 'utf8') }) : r.abort());
        await page.addInitScript(o => {
            window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: async () => ({ ok: false }), onMessage: { addListener() { } } }, storage: { local: { get(k, cb) { setTimeout(() => cb({ }), 0); }, set(o, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
            Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), 30); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
            window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
            window.webkitSpeechRecognition = class { start() { } stop() { } abort() { } };
            if (o.s && !sessionStorage.seeded) { sessionStorage.seeded = 1; localStorage.setItem('jpLiveSettings', JSON.stringify(o.s)); }
            if (o.n) localStorage.setItem('jpLiveScores', JSON.stringify([ { id: 'a', date: '2026-12-02T20:00:00.000Z', game: 'Show #9000', gameId: '9000', score: 5000, won: false, contestants: [ ], others: [ ] } ]));
        }, { s: settings, n: scores });
        await page.goto('https://j-archive.com/showgame.php?game_id=9537');
        for (const f of css) await page.addStyleTag({ content: fs.readFileSync(path.join(EXT, f), 'utf8') });
        await page.evaluate(cs => { for (const c of cs) (0, eval)(c); }, js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')));
        return page;
    }
    const saved = p => p.evaluate(() => JSON.parse(localStorage.getItem('jpLiveSettings') || '{}'));
    const QUIET = { voiceEngine: 'system', earEngine: 'chrome', micMode: 'off', sfx: false, intro: false, readCategories: false, contestantVoices: false, settingsVersion: 6 };

    // ---- someone new
    let p = await open(null);
    ok('the archive page: one button to play, the rest folded away', await p.evaluate(() => [ ...document.querySelectorAll('button') ].filter(b => b.id && b.offsetParent && b.checkVisibility()).map(b => b.id).join() == 'live_btn'));
    await p.waitForSelector('.jp-continue'); ok('the corner panel offers the game on this page', /Play this game/.test(await p.textContent('.jp-continue-go')));
    await p.click('.jp-continue-go'); await p.waitForSelector('.jp-start');
    ok('how to play is there for someone new', await p.isVisible('.jp-how'));
    ok('nothing dead on the first screen', !(await p.isVisible('.jp-podiums')) && !(await p.isVisible('.jp-pause-btn')) && !(await p.isVisible('.jp-timer')));
    ok('no JEOPARDY! wordmark', /J-Play Live/.test(await p.textContent('.jp-brand')));
    ok('alone, there is nothing about other people or a better voice', !(await p.isVisible('.jp-people')) && !(await p.isVisible('.jp-kit')) && !(await p.isVisible('.jp-door-voice')) && await p.isVisible('.jp-door-people'));
    await p.click('.jp-door-people'); ok('Play with people opens beside it', await p.isVisible('.jp-people [data-q=playerCount]') && !(await p.isVisible('.jp-door-people')) && (await saved(p)).peopleOpen === true);
    await p.click('.jp-people-close'); ok('and closes again', !(await p.isVisible('.jp-people')) && await p.isVisible('.jp-door-people')); await p.click('.jp-door-people');
    if (await p.$('.jp-invite-new')) { await p.click('.jp-invite-new'); ok('Invite a friend goes to the account form', await p.isVisible('.jp-acct-name')); await p.keyboard.press('Escape'); ok('Esc goes back from it', await p.isVisible('.jp-start')); }
    await p.click('[data-q=difficulty] [data-v=hard]'); await p.click('[data-q=micMode] [data-v=off]'); await p.click('[data-q=playerCount] [data-v="2"]');
    let s = await saved(p); ok('the quick choices are saved', s.difficulty == 'hard' && s.micMode == 'off' && s.playerCount === 2, JSON.stringify([ s.difficulty, s.micMode, s.playerCount ]));
    await p.fill('.jp-players-wrap [data-i="1"] .jp-pname', 'Priya'); await p.click('.jp-players-wrap [data-i="1"] .jp-key-btn'); await p.keyboard.press('k');
    s = await saved(p); ok('a second player has a name and a key', s.players[1].name == 'Priya' && s.players[1].key == 'k'); ok('and is in the title', /You and Priya|two of you/.test(await p.textContent('.jp-intro')));
    await p.close();

    // ---- every control in Settings
    p = await open(QUIET, null, true); await p.click('#live_btn'); await p.waitForSelector('.jp-start');
    ok('how to play folds away after a finished game', !(await p.isVisible('.jp-how')) && await p.isVisible('.jp-how-again'));
    await p.click('.jp-all-settings');
    const want = { };
    for (const tab of [ 'game', 'sound', 'answer', 'more' ]) {
        await p.click('[data-tab=' + tab + ']');
        if (tab == 'answer') { ok('answering by typing: nothing about microphones', !(await p.isVisible('.jp-mic-device'))); await p.selectOption('[data-s=micMode]', 'always'); }
        const keys = await p.$$eval('#jp-tabp-' + tab + ' [data-s]', els => els.filter(e => e.checkVisibility()).map(e => e.dataset.s));
        ok(tab + ': ' + keys.length + ' settings, none cut off', keys.length > 1 && await p.evaluate(t => { const pg = document.querySelector('.jp-tab-pages').getBoundingClientRect(); return [ ...document.querySelectorAll('#jp-tabp-' + t + ' *') ].every(e => { const b = e.getBoundingClientRect(); return !b.width || (b.right <= pg.right + 13 && b.left >= pg.left - 1); }); }, tab));
        for (const k of keys) {
            if (k == 'hostVoice' || k == 'neuralVoice' || k == 'playerCount') continue;           // one entry here / rebuilt as you go
            const el = p.locator('#jp-tabp-' + tab + ' [data-s="' + k + '"]').first(), type = await el.evaluate(e => e.tagName == 'SELECT' ? 'select' : e.type);
            const before = (await saved(p))[k]; let v;
            if (type == 'checkbox') { await el.click(); v = await el.isChecked(); }
            else if (type == 'select') { v = await el.evaluate(e => [ ...e.options ].filter(o => !o.disabled && o.value != e.value)[0].value); await el.selectOption(v); }
            else { const scale = +(await el.getAttribute('data-scale')) || 1, min = +(await el.getAttribute('min')), step = +(await el.getAttribute('step')); v = +(min + step * 2).toFixed(2); await el.fill(String(v)); await el.press('Tab'); v = Math.round(v * scale); }
            const now = (await saved(p))[k]; want[k] = now; ok(k + ' is saved', String(now) == String(v) && String(now) != String(before), before + ' -> ' + now + ', wanted ' + v);
        }
    }
    await p.click('[data-tab=game]'); const n = p.locator('[data-s=answerSeconds]');
    await n.fill('900'); await n.press('Tab'); ok('a number too big is brought back in range', (await saved(p)).answerSeconds == 15 && await n.inputValue() == '15');
    await n.fill(''); await n.press('Tab'); ok('an emptied number keeps its value', (await saved(p)).answerSeconds == 15 && await n.inputValue() == '15');
    await p.selectOption('[data-s=difficulty]', 'custom'); ok('own speed shows its two controls', await p.isVisible('[data-s=customMedian]'));
    await p.selectOption('.jp-opening', '01'); s = await saved(p); ok('before the first clue: one choice, two settings', s.intro === false && s.readCategories === true);
    await p.click('[data-tab=sound]'); const music = (await saved(p)).fjMusic; await p.click('.jp-fj-music'); ok('the final music is a switch', (await saved(p)).fjMusic != music);
    await p.click('.jp-settings-win .jp-resume'); ok('Done closes it', !(await p.$('.jp-dialog')));
    await p.reload(); s = await saved(p); ok('still there after a reload', [ 'sfx', 'mediaCredit', 'voicePick', 'upper' ].every(k => String(s[k]) == String(want[k])));
    await p.close();

    // ---- reset, and Settings during a game
    p = await open(Object.assign({ }, QUIET, { difficulty: 'champion', upper: false, players: [ { name: 'Ann', key: 'g' }, { name: 'Bob', key: 'a' }, { name: 'Cy', key: 'l' } ], contestantsOn: true }), null, true);
    await p.click('#live_btn'); await p.waitForSelector('.jp-start'); await p.click('.jp-start'); await p.waitForSelector('.jp-board', { timeout: 15000 });
    ok('in a game the scores and Pause are back', await p.isVisible('.jp-podiums') && await p.isVisible('.jp-pause-btn'));
    await p.click('.jp-settings-btn'); ok('the same window during a game', await p.isVisible('.jp-settings-win .jp-tabs') && /Back to the game/.test(await p.textContent('.jp-settings-win .jp-resume')));
    await p.click('[data-tab=more]'); await p.click('.jp-reset'); s = await saved(p); ok('reset asks once more', s.difficulty == 'champion');
    await p.click('.jp-reset'); s = await saved(p); ok('reset puts settings back and keeps names', s.difficulty == 'easy' && s.upper === true && s.players[0].name == 'Ann' && s.players[0].key == ' ', JSON.stringify([ s.difficulty, s.upper, s.players[0] ]));
    ok('scores survive a reset', await p.evaluate(() => JSON.parse(localStorage.getItem('jpLiveScores')).length == 1));
    await p.keyboard.press('Escape'); ok('Esc goes back to the game', !(await p.$('.jp-dialog')) && await p.isVisible('.jp-podiums'));
    await p.close();

    // ---- small windows
    for (const [ w, h ] of [ [ 1366, 650 ], [ 1024, 600 ], [ 760, 560 ], [ 560, 700 ] ]) {
        p = await open(Object.assign({ }, QUIET, { playerCount: 3 }), { width: w, height: h }); await p.click('#live_btn'); await p.waitForSelector('.jp-start');
        ok(w + 'x' + h + ': Start is in view with three players', await p.evaluate(() => { const b = document.querySelector('.jp-start').getBoundingClientRect(), t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return b.bottom <= innerHeight && !!t && !!t.closest('.jp-start'); }));
        await p.click('.jp-all-settings'); ok(w + 'x' + h + ': Settings fits', await p.evaluate(() => { const b = document.querySelector('.jp-settings-win').getBoundingClientRect(), d = document.querySelector('.jp-settings-win .jp-resume').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && d.bottom <= innerHeight; }));
        await p.close();
    }
    await browser.close();
    console.log(bad ? bad + ' FAILED' : 'settings: ok'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message.split('\n').slice(0, 6).join(' | ')); process.exit(1); });
