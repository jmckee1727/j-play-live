// Whole online games between real browser pages, on the throwaway copy of the service
// (node test/online/local/stack.js up), with connections dropped in the middle.
//   PW_CHROME=... node test/online/local_game.js [scenario ...]
// Up to four scenarios run side by side, three players each. Scenarios:
//   clean         nobody drops
//   guest-cut     a guest's Wi-Fi goes off for 12 s          guest-hole   a guest's connection goes dead for 12 s
//   host-cut      the host's Wi-Fi goes off for 15 s         host-hole    the host's connection goes dead for 15 s
//   host-gone     the host never comes back: the others are told, and nothing is scored
//   two           two players only
//   match         the unrated queue, two players (needs the stack started with PROPOSED=1)
// Checks: everyone reaches the final screen with the same money, the service has the result, and
// how long the game stood still.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = process.env.EXT || path.resolve(__dirname, '..', '..');
const NAMES = [ 'Ann', 'Bob', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ida', 'Jo', 'Kit', 'Lou' ];
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
const html = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'short.html'), 'utf8');
const wait = ms => new Promise(r => setTimeout(r, ms));
const post = (u, o) => fetch('http://127.0.0.1:8100' + u, { method: 'POST', body: JSON.stringify(o) }).then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t; });
const setNet = (player, mode) => post('/net', { player, mode });
const sql = q => post('/sql', { q });
let fails = 0;

function stub() {
    window.chrome = { runtime: { id: 'test', getURL: p => 'https://ext.test/' + p, sendMessage: () => Promise.resolve({ ok: false }), onMessage: { addListener() { } } },
        storage: { local: { get(k, cb) { const o = { }; (Array.isArray(k) ? k : [ k ]).forEach(x => { const v = localStorage.getItem('ext:' + x); if (v != null) o[x] = JSON.parse(v); }); setTimeout(() => cb(o), 0); }, set(o, cb) { for (const k in o) localStorage.setItem('ext:' + k, JSON.stringify(o[k])); if (cb) cb(); }, remove(k, cb) { (Array.isArray(k) ? k : [ k ]).forEach(x => localStorage.removeItem('ext:' + x)); if (cb) cb(); } }, onChanged: { addListener() { } } } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), 200); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    if (!localStorage.getItem('jpLiveSettings')) localStorage.setItem('jpLiveSettings', JSON.stringify({ voiceEngine: 'system', earEngine: 'chrome', readCategories: false, intro: false, sfx: false, contestantVoices: false, micMode: 'off', settingsVersion: 6, contestantsOn: false, buzzWindowSeconds: 2, answerSeconds: 3, ddAnswerSeconds: 3, fjSeconds: 4, autoAdvanceMs: 100, kitDismissed: true }));
}
async function player(browser, name, log) {
    const port = 8101 + NAMES.indexOf(name), ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage();
    const code = js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8').replace(/https:\/\/ckcgupksgfadhtyhycdl\.supabase\.co/g, 'http://127.0.0.1:' + port) + '\n//# sourceURL=' + f);
    const styles = css.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n');
    page.on('pageerror', e => { log.push(name + ' page error: ' + e.message); fails++; });
    await page.route(u => !/^(http|ws):\/\/127\.0\.0\.1/.test(u.href), r => /j-archive\.com\/showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: html }) : r.abort());
    await page.addInitScript(stub);
    // Every page load gets the extension's scripts, as Chrome would do it.
    await page.exposeFunction('__code', () => ({ code, styles }));
    await page.addInitScript(() => { document.addEventListener('DOMContentLoaded', async () => { const c = await window.__code(); const st = document.createElement('style'); st.textContent = c.styles; document.head.appendChild(st); for (const s of c.code) (0, eval)(s); }); });
    await page.goto('https://j-archive.com/showgame.php?game_id=9537');
    await page.click('#live_btn');
    await page.click('.jp-online-box .jp-signin');
    await page.fill('.jp-acct-email', 'jplay-test-' + name.toLowerCase() + '@example.com'); await page.fill('.jp-acct-pw', 'testpass-' + name);
    await page.click('.jp-acct-go');
    await page.waitForSelector('.jp-online-box .jp-signout', { timeout: 15000 });
    return { name, page, ctx };
}
// Plays: picks, rings in, answers, wagers. Runs in the page itself, so a slow test machine doesn't slow the player.
function bot(seed) {
    let r = seed; const rand = () => (r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const q = s => document.querySelector(s), key = k => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k == ' ' ? 'Space' : k, bubbles: true }));
    let lit = false, wag = null, ans = false; window.__clues = [ ];
    setInterval(() => {
        const cell = q('.jp-cell.jp-pickable'); if (cell) cell.click();
        const l = !!q('.jp-clue.jp-lit'); if (l && !lit && rand() < 0.7) setTimeout(() => key(' '), 40 + rand() * 300); lit = l;
        const w = q('.jp-wager'); if (w && w !== wag) { wag = w; w.value = Math.max(+w.min || 0, Math.min(+w.max || 0, 400)); w.dispatchEvent(new Event('input', { bubbles: true })); q('.jp-ok').click(); }
        const i = q('.jp-answer.jp-show .jp-input'); if (i && !ans) { const s = jpLiveDebug.state, c = s.round == 'FJ' ? (clues[61].correct_response || '') : s.current ? s.current.correct : ''; i.value = rand() < 0.6 ? 'what is ' + String(c).replace(/<[^>]+>/g, '') : 'banana bread'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } ans = !!i;
        const n = Object.keys(jpLiveDebug.state.played || { }).length; if (!__clues.length || __clues[__clues.length - 1].n != n) __clues.push({ n, t: Date.now() });
    }, 60);
}
const state = p => p.page.evaluate(() => ({ h1: (document.querySelector('.jp-panel h1') || { }).textContent || '', text: (document.querySelector('.jp-panel') || { }).textContent || '', hint: (document.querySelector('.jp-hint') || { }).textContent, away: !!document.querySelector('.jp-away-note'), done: !!document.querySelector('.jp-again'), lost: /Connection lost/.test((document.querySelector('.jp-panel h1') || { }).textContent || ''), scores: jpLiveDebug.state.scores, played: Object.keys(jpLiveDebug.state.played || { }).length, room: jpLiveDebug.state.online && jpLiveDebug.state.online.room.id }));

async function scenario(browser, name, who) {
    const log = [ ], check = (n, ok, info) => { log.push((ok ? 'PASS ' : 'FAIL ') + name + ': ' + n + (info != null ? ' — ' + String(info).slice(0, 260) : '')); if (!ok) fails++; };
    const t0 = Date.now();
    try {
        const ps = await Promise.all(who.map(n => player(browser, n, log))), host = ps[0];
        if (name == 'match') for (const p of ps) await p.page.click('.jp-online-box .jp-unrated');
        else {
            await host.page.click('.jp-online-box .jp-lobby');
            const code = (await host.page.textContent('.jp-invite-code, .jp-code')).trim().slice(-6);
            for (const p of ps.slice(1)) { await p.page.fill('.jp-join-code', code); await p.page.click('.jp-join'); await p.page.click('.jp-ready', { timeout: 15000 }); }
            await host.page.waitForSelector('.jp-start-room:not([disabled])', { timeout: 15000 });
            await host.page.click('.jp-start-room');
        }
        const tq = Date.now();
        for (const p of ps) await p.page.waitForFunction(() => window.jpLiveDebug && jpLiveDebug.state && jpLiveDebug.state.round == 'J', null, { timeout: 35000 }).catch(async e => { log.push('     ' + p.name + ' stuck at ' + JSON.stringify((await state(p)).text.slice(0, 200)) + ' log: ' + (await p.page.evaluate(() => JPOnline.log.slice(-14).map(e => e.m.slice(0, 110)).join(' | ')))); throw e; });
        if (name == 'match') check('two players in the queue get a game', true, Math.round((Date.now() - tq) / 1000) + ' s');
        await Promise.all(ps.map((p, i) => p.page.evaluate(bot, 7919 * (i + 1 + who[0].charCodeAt(0)))));
        const drop = { 'guest-cut': [ 1, 'cut', 12 ], 'guest-hole': [ 1, 'hole', 12 ], 'host-cut': [ 0, 'cut', 15 ], 'host-hole': [ 0, 'hole', 15 ], 'host-gone': [ 0, 'cut', 0 ] }[name];
        if (drop) {
            await ps[1].page.waitForFunction(() => Object.keys(jpLiveDebug.state.played).length >= 3, null, { timeout: 60000 });
            const victim = ps[drop[0]]; await setNet(victim.name, drop[1]);
            if (drop[2]) { await wait(drop[2] * 1000); if (drop[0] == 0 && drop[1] == 'cut') check('the others see that the host dropped off', (await state(ps[1])).away); await setNet(victim.name, 'up'); }
            else {
                const watch = ps.slice(1), end = Date.now() + 75000; let st;
                while (Date.now() < end) { st = await Promise.all(watch.map(state)); if (st.every(s => s.lost)) break; await wait(500); }
                check('the others are told the host is gone', st.every(s => s.lost), st.map(s => s.h1).join(' / '));
                check('nothing is scored', await sql(`select count(*) from results where room_id='${st[0].room || (await state(host)).room}'`) == '0');
                await setNet(victim.name, 'up'); for (const p of ps) await p.ctx.close(); return log;
            }
        }
        const end = Date.now() + 150000; let st;
        while (Date.now() < end) { st = await Promise.all(ps.map(state)); if (st.every(s => s.done || s.lost)) break; await wait(500); }
        check('everyone reaches the final screen', st.every(s => s.done && !s.lost), st.map(s => s.h1 + ' ' + s.played + ' "' + (s.done ? '' : s.hint) + '"').join(' / '));
        check('all agree on the money', st.every(s => JSON.stringify(s.scores) == JSON.stringify(st[0].scores)), st.map(s => JSON.stringify(s.scores)).join(' vs '));
        check('every clue was played', st.every(s => s.played == 12), st.map(s => s.played).join(','));
        if (st[0].room) check('the service has the result', await sql(`select status || ' ' || (select count(*) from results where room_id = r.id) from rooms r where id='${st[0].room}'`) == 'done ' + ps.length);
        const gaps = await Promise.all(ps.map(p => p.page.evaluate(() => { let m = 0; for (let i = 1; i < __clues.length; i++) m = Math.max(m, __clues[i].t - __clues[i - 1].t); return m; })));
        log.push('     ' + name + ': longest time between two clues ' + (Math.max(...gaps) / 1000).toFixed(1) + ' s; whole game ' + Math.round((Date.now() - t0) / 1000) + ' s');
        if (log.some(l => /^FAIL/.test(l))) for (const p of ps) log.push('     ' + p.name + ' log: ' + (await p.page.evaluate(() => JPOnline.log.slice(-12).map(e => e.m.slice(0, 80)).join(' | '))));
        for (const p of ps) await p.ctx.close();
    } catch (e) { check('ran', false, e.message.split('\n')[0]); }
    return log;
}
(async () => {
    const want = process.argv.slice(2).length ? process.argv.slice(2) : [ 'clean', 'guest-cut', 'guest-hole', 'host-cut' ];
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox', '--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults', '--disable-background-timer-throttling', '--disable-renderer-backgrounding' ] });
    let next = 0;
    const logs = await Promise.all(want.slice(0, 4).map(s => { const n = s == 'two' || s == 'match' ? 2 : 3, who = NAMES.slice(next, next + n); next += n; return scenario(browser, s, who); }));
    logs.forEach(l => console.log(l.join('\n')));
    await browser.close();
    console.log(fails ? fails + ' FAILED' : 'local online games: ok');
    process.exit(fails ? 1 : 0);
})();
