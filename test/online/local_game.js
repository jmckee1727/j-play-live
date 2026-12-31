// Whole online games between real browser pages, on the throwaway copy of the service
// (node test/online/local/stack.js up), with connections dropped in the middle.
//   PW_CHROME=... node test/online/local_game.js [scenario ...]
// Up to four scenarios run side by side, three players each. Scenarios:
//   clean         nobody drops
//   guest-cut     a guest's Wi-Fi goes off for 12 s          guest-hole   a guest's connection goes dead for 12 s
//   host-cut      the host's Wi-Fi goes off for 15 s         host-hole    the host's connection goes dead for 15 s
//   host-gone     the host never comes back: the others are told, and nothing is scored
//   two           two players only
//   back-reload   a guest reloads in the middle of a clue and gets back in      back-two     the same, two players
//   back-close    a guest's tab closes and opens again 6 s later                back-twice   two reloads
//   back-picker   a guest reloads with the board waiting for their pick         back-buzz    after ringing in, before answering
//   back-dd       at their Daily Double's wager                                 back-round   between the two rounds
//   back-final    just before the last round: plays it                          back-late    in the last round: sees how it ends
//   back-vote     while the others vote on a ruling   back-pause   while the game is paused for everyone   back-hostvote  the host, during a vote
//   back-ready    while the host waits for this one to finish hearing the clue: it stops waiting
//   back-tabs     a second tab waits until the first is closed                  back-host    the HOST reloads in the middle of a clue: all go on together
//   back-hostpick between clues         back-hostfinal before the last round      back-hosttwo two players, twice
//   back-hostlate in the last round: it ends, as before          back-hostslow  too late: it ends, as before
//   lobby-blip    the host's connection drops for a few seconds in the lobby
//   three         three strangers meet in the ranked queue
// and with stack.js started with PROPOSED=1:
//   match         two strangers meet in the unrated queue
//   busy          one plays another game while waiting, is asked, and joins in a new tab
//   decline       the same, but says no: the other goes back in line
//   saved         never online together: one's finished game, offered, is played against by the other
//   ghost         one of the two is gone before the match starts: the other goes back in line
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
    try { localStorage.length; } catch (e) { return; }      // the blank page before the first one
    window.chrome = { runtime: { id: 'test', getURL: p => 'https://ext.test/' + p, sendMessage: () => Promise.resolve({ ok: false }), onMessage: { addListener() { } } },
        storage: { local: { get(k, cb) { const o = { }; (Array.isArray(k) ? k : [ k ]).forEach(x => { const v = localStorage.getItem('ext:' + x); if (v != null) o[x] = JSON.parse(v); }); setTimeout(() => cb(o), 0); }, set(o, cb) { for (const k in o) localStorage.setItem('ext:' + k, JSON.stringify(o[k])); if (cb) cb(); }, remove(k, cb) { (Array.isArray(k) ? k : [ k ]).forEach(x => localStorage.removeItem('ext:' + x)); if (cb) cb(); } }, onChanged: { addListener() { } } } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), 200); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    if (!localStorage.getItem('jpLiveSettings')) localStorage.setItem('jpLiveSettings', JSON.stringify({ voiceEngine: 'system', earEngine: 'chrome', readCategories: false, intro: false, sfx: false, contestantVoices: false, micMode: 'off', settingsVersion: 6, peopleOpen: true, contestantsOn: false, buzzWindowSeconds: 2, answerSeconds: 3, ddAnswerSeconds: 3, fjSeconds: 4, autoAdvanceMs: 100, kitDismissed: true }));
}
async function player(browser, name, log) {
    const port = 8101 + NAMES.indexOf(name), ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const code = js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8').replace(/https:\/\/ckcgupksgfadhtyhycdl\.supabase\.co/g, 'http://127.0.0.1:' + port) + '\n//# sourceURL=' + f);
    const styles = css.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n');
    ctx.on('page', p => p.on('pageerror', e => { log.push(name + ' page error: ' + e.message); fails++; }));
    await ctx.route(u => !/^(http|ws):\/\/127\.0\.0\.1/.test(u.href), r => /j-archive\.com\/showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: html }) : /^https:\/\/ext\.test\/fonts\//.test(r.request().url()) ? r.fulfill({ path: path.join(EXT, new URL(r.request().url()).pathname), headers: { 'access-control-allow-origin': '*' } }) : r.abort());
    await ctx.addInitScript(stub);
    // Every page load gets the extension's scripts, as Chrome would do it.
    await ctx.exposeFunction('__code', () => ({ code, styles }));
    await ctx.addInitScript(() => { const go = async () => { const c = await window.__code(); const st = document.createElement('style'); st.textContent = c.styles; document.head.appendChild(st); for (const s of c.code) (0, eval)(s); }; if (document.readyState == 'loading') document.addEventListener('DOMContentLoaded', go); else go(); });   // a tab opened by a page can be ready already
    const page = await ctx.newPage();
    await page.goto('https://j-archive.com/showgame.php?game_id=9537');
    await page.click('#live_btn');
    await page.click('.jp-online-box .jp-signin');
    await page.fill('.jp-acct-email', 'jplay-test-' + name.toLowerCase() + '@example.com'); await page.fill('.jp-acct-pw', 'testpass-' + name);
    await page.click('.jp-acct-go');
    await page.waitForSelector('.jp-online-box .jp-signout', { timeout: 40000 }).catch(async e => { throw new Error('signing in: ' + (await page.textContent('.jp-online-slot').catch(() => 'no box')).replace(/\s+/g, ' ').slice(0, 300)); });
    return { name, page, ctx };
}
// Plays: picks, rings in, answers, wagers. Runs in the page itself, so a slow test machine doesn't slow the player.
function bot(seed) {
    let r = seed; const rand = () => (r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const q = s => document.querySelector(s), key = k => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k == ' ' ? 'Space' : k, bubbles: true }));
    let lit = false, wag = null, ans = false; window.__clues = [ ];
    setInterval(() => {
        if (window.__still && (window.__still.now = window.__still.now || eval(window.__still.when))) return;
        const cell = q('.jp-cell.jp-pickable'); if (cell) cell.click();
        const l = !!q('.jp-clue.jp-lit'); if (l && !lit && !window.__quiet && rand() < (window.__still ? 1 : 0.7)) setTimeout(() => key(' '), 40 + rand() * 300); lit = l;
        const v = q('.jp-vote-yes'); if (v) v.click(); if (window.__calls) { const c = q('.jp-hint button[data-call="' + window.__calls + '"]'); if (c && !/Mark me wrong/.test(c.textContent)) { c.click(); if (window.__calls == 'pause') window.__calls = ''; } }
        const w = q('.jp-wager'); if (w && w !== wag) { wag = w; w.value = Math.max(+w.min || 0, Math.min(+w.max || 0, 400)); w.dispatchEvent(new Event('input', { bubbles: true })); q('.jp-ok').click(); }
        const i = q('.jp-answer.jp-show .jp-input'); if (i && !ans) { const s = jpLiveDebug.state, c = s.round == 'FJ' ? (clues[61].correct_response || '') : s.current ? s.current.correct : ''; i.value = window.__still || rand() < 0.6 ? 'what is ' + String(c).replace(/<[^>]+>/g, '') : 'banana bread'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } ans = !!i;
        const n = Object.keys(jpLiveDebug.state.played || { }).length; if (!__clues.length || __clues[__clues.length - 1].n != n) __clues.push({ n, t: Date.now() });
    }, 60);
}
const state = p => p.page.evaluate(() => ({ h1: (document.querySelector('.jp-panel h1') || { }).textContent || '', text: (document.querySelector('.jp-panel') || { }).textContent || '', hint: (document.querySelector('.jp-hint') || { }).textContent, away: !!document.querySelector('.jp-away-note'), done: !!document.querySelector('.jp-again'), lost: /Connection lost/.test((document.querySelector('.jp-panel h1') || { }).textContent || ''), round: jpLiveDebug.state.round, scores: jpLiveDebug.state.scores, played: Object.keys(jpLiveDebug.state.played || { }).length, room: jpLiveDebug.state.online && jpLiveDebug.state.online.room.id }));

async function scenario(browser, name, who) {
    const log = [ ], check = (n, ok, info) => { log.push((ok ? 'PASS ' : 'FAIL ') + name + ': ' + n + (info != null ? ' — ' + String(info).slice(0, 260) : '')); if (!ok) fails++; };
    const t0 = Date.now();
    try {
        const ps = await Promise.all(who.map(n => player(browser, n, log))), host = ps[0];
        if (name == 'saved') {
            // Never online together: one finishes a game and offers it; the other plays against it; the first hears.
            const [ a, b ] = ps, finish = async (p, seed) => { await p.page.click('.jp-start'); await p.page.waitForFunction(() => jpLiveDebug.state.round == 'J', null, { timeout: 40000 }); await p.page.evaluate(bot, seed); await p.page.waitForSelector('.jp-again', { timeout: 150000 }); };
            const setup = async p => { await p.page.goto('https://j-archive.com/showgame.php?game_id=9538'); await wait(800); await p.page.click('#live_btn'); await p.page.waitForSelector('.jp-online-box .jp-signout', { timeout: 40000 }); await wait(1200); };
            check('nothing to play against yet', !(await b.page.isVisible('.jp-saved-go')));
            await finish(a, 4242);
            await a.page.waitForSelector('.jp-offer-yes', { timeout: 10000 });
            check('nothing is offered before the yes', await sql('select count(*) from saved_games') == '0');
            await a.page.click('.jp-offer-yes'); await wait(1200);
            check('after the yes, the game is there for others', await sql('select count(*) from saved_games') == '1');
            await a.page.goto('about:blank');
            await setup(b);
            check('the other one is offered it', await b.page.isVisible('.jp-saved-go'), await b.page.textContent('.jp-saved').catch(() => ''));
            await Promise.all([ b.page.waitForURL(/game_id=9537/, { timeout: 10000 }), b.page.click('.jp-saved-go') ]);
            await b.page.waitForSelector('.jp-challenge', { timeout: 40000 });
            const pods = await b.page.evaluate(() => [ ...document.querySelectorAll('.jp-pname') ].map(x => x.textContent));
            check('and plays with them at a podium', pods.includes('Test ' + who[0]), pods.join());
            await finish(b, 99); await wait(1500);
            const st = await state(b);
            check('the result is kept', await sql('select score || \' \' || their_score from saved_game_plays') == st.scores.You + ' ' + st.scores['Test ' + who[0]], JSON.stringify(st.scores));
            await setup(b); check('not the same game twice', !(await b.page.isVisible('.jp-saved-go')));
            await setup(a); const news = await a.page.textContent('.jp-news').catch(() => '');
            check('the first one hears about it', news.includes('Test ' + who[1]) && /played against your game/.test(news), news);
            await setup(a); check('once', !(await a.page.$('.jp-news')));
            await a.page.click('.jp-saved-stop'); await wait(800); check('and can take the game back', await sql('select count(*) from saved_games') == '0');
            for (const p of ps) await p.ctx.close(); return log;
        }
        if (/^(match|three|busy|decline|ghost)$/.test(name)) {
            // Whether two are enough is the service's call (supabase/proposed/02): ask it for a short wait here.
            if (name != 'three') await sql("update meta set value = '8' where key = 'pair_after'");
            const queue = (p, m) => p.page.click('.jp-online-box .jp-' + m);
            if (name == 'busy' || name == 'decline') {
                await queue(host, 'unrated'); await host.page.click('.jp-queue-play');
                await host.page.waitForFunction(() => jpLiveDebug.state.round == 'J', null, { timeout: 40000 });
                await host.page.evaluate(bot, 99);
                check('still in line while playing', await host.page.isVisible('.jp-wait-chip'));
                await wait(4000); await queue(ps[1], 'unrated');
                await host.page.waitForSelector('.jp-match-offer', { timeout: 40000 });
                const n0 = (await state(host)).played;
                if (name == 'decline') {
                    await host.page.click('.jp-offer-no');
                    const back = await ps[1].page.waitForSelector('.jp-queue-note', { timeout: 40000 }).then(e => e.textContent(), () => '');
                    check('the other player goes back in line', /back in line/.test(back), back);
                    await ps[1].page.waitForFunction(() => /Waiting/.test(document.querySelector('.jp-queue-time').textContent), null, { timeout: 8000 });
                    await wait(3000);
                    check('and is waiting again', await sql("select count(*) from queue q join profiles p on p.id = q.user_id where p.name = 'Test " + who[1] + "' and room_id is null") == '1');
                    check('the game that was going on goes on', (await state(host)).played > n0 || !(await host.page.$('.jp-dialog')));
                    check('and that player is out of the line', !(await host.page.$('.jp-wait-chip')));
                    // Closing the tab leaves the line at once; nobody should be matched with an empty chair.
                    await ps[1].page.goto('https://j-archive.com/showgame.php?game_id=1'); await wait(1500);
                    check('leaving the page leaves the line', await sql("select count(*) from queue q join profiles p on p.id = q.user_id where p.name = 'Test " + who[1] + "'") == '0');
                    for (const p of ps) await p.ctx.close(); return log;
                }
                const [ tab ] = await Promise.all([ host.ctx.waitForEvent('page'), host.page.click('.jp-offer-join') ]);
                await wait(6000);
                check('the first game stays paused in its tab', !!(await host.page.$('.jp-dialog .jp-resume')) && (await state(host)).played <= n0 + 1);
                host.page = tab;
            } else if (name == 'ghost') {
                await queue(host, 'unrated'); await wait(3000); await setNet(host.name, 'cut'); await queue(ps[1], 'unrated');
                const back = await ps[1].page.waitForSelector('.jp-queue-note', { timeout: 125000 }).then(e => e.textContent(), () => '');
                check('matched with someone who left: back in line', /back in line/.test(back), back);
                await setNet(host.name, 'up'); for (const p of ps) await p.ctx.close(); return log;
            } else for (const p of ps) await queue(p, name == 'three' ? 'ranked' : 'unrated');
        }
        else {
            await host.page.click('.jp-online-box .jp-lobby');
            const code = (await host.page.textContent('.jp-invite-code, .jp-code')).trim().slice(-6);
            if (name == 'lobby-blip') {      // the connection drops for a few seconds while the host waits: the lobby is still there afterwards
                await setNet(host.name, 'cut'); await wait(7000); await setNet(host.name, 'up'); await wait(4000);
                check('a short drop does not close the lobby', !(await host.page.$('.jp-code, .jp-invite-code') === null) && !/lobby closed/i.test(await host.page.textContent('.jp-panel')), (await host.page.textContent('.jp-panel')).replace(/\s+/g, ' ').slice(0, 200));
            }
            for (const p of ps.slice(1)) { await p.page.fill('.jp-join-code', code); await p.page.click('.jp-join'); await p.page.click('button.jp-ready', { timeout: 40000 }); }
            await host.page.waitForSelector('.jp-start-room:not([disabled])', { timeout: 40000 }).catch(async e => { throw new Error('the lobby: ' + (await Promise.all(ps.slice().reverse().map(async p => p.name + ' sees: ' + (await p.page.textContent('.jp-panel')).replace(/\s+/g, ' ').replace(/^.*?(Copy code|Leave)/, '').slice(0, 330)))).join(' | ')); });
            await host.page.click('.jp-start-room');
        }
        const tq = Date.now();
        for (const p of ps) await p.page.waitForFunction(() => window.jpLiveDebug && jpLiveDebug.state && jpLiveDebug.state.round == 'J', null, { timeout: 45000 }).catch(async e => { log.push('     ' + p.name + ' stuck at ' + JSON.stringify((await state(p)).text.slice(0, 200)) + ' log: ' + (await p.page.evaluate(() => JPOnline.log.slice(-14).map(e => e.m.slice(0, 110)).join(' | ')))); throw e; });
        if (/match|three|busy/.test(name)) check('the queue makes a game', true, Math.round((Date.now() - tq) / 1000) + ' s');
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
        const back = /^back-(.+)$/.exec(name);
        if (back) {
            const kind = back[1], g = /^host/.test(kind) ? host : ps[1], others = ps.filter(p => p !== g);
            const when = { reload: 'n >= 3 && s.phase == "clue"', two: 'n >= 3 && s.phase == "clue"', twice: 'n >= 2 && s.phase == "clue"', close: 'n >= 3', tabs: 'n >= 3', host: 'n >= 3 && s.phase == "clue"', hosttwo: 'n >= 3 && s.phase == "clue"', hostpick: 'n >= 3 && s.phase == "pick"', hostfinal: 'n == 12 && s.phase == "other"', hostlate: 's.round == "FJ" && !!document.querySelector(".jp-clue") && !document.querySelector(".jp-wager-panel") && !!document.querySelector(".jp-answer.jp-show")', hostslow: 'n >= 3', picker: 'n >= 2 && !!document.querySelector(".jp-cell.jp-pickable")', buzz: '!!document.querySelector(".jp-answer.jp-show .jp-input")', dd: '!!document.querySelector(".jp-wager") && s.round != "FJ"', round: 'n == 6 && s.phase == "other"', final: 'n == 12', vote: '!!document.querySelector(".jp-vote-panel") && n >= 2', hostvote: '!!document.querySelector(".jp-vote-panel") && n >= 2', pause: '!!document.querySelector(".jp-resume-online")', ready: 'n >= 3 && s.phase == "clue" && window.__slowed', late: 's.round == "FJ" && !!document.querySelector(".jp-wager")' }[kind];
            if (kind == 'ready') await g.page.evaluate(() => { const sp = speechSynthesis.speak.bind(speechSynthesis), clue = () => jpLiveDebug.state.phase == 'clue' && Object.keys(jpLiveDebug.state.played).length >= 3; speechSynthesis.speak = u => { if (clue()) { setTimeout(() => { window.__slowed = true; }, 1500); setTimeout(() => u.onend && u.onend(), 15000); } else sp(u); }; });
            if (/vote/.test(kind)) for (const p of ps) await p.page.evaluate(() => { window.__calls = 'vote'; });
            if (kind == 'pause') { await wait(6000); await ps[2].page.evaluate(() => { window.__calls = 'pause'; }); }
            if (/picker|buzz|dd|late/.test(kind)) { await g.page.evaluate(w => { window.__still = { when: '(() => { const s = jpLiveDebug.state, n = Object.keys(s.played).length; return ' + w + '; })()' }; }, when); if (/buzz|dd/.test(kind)) for (const p of others) await p.page.evaluate(() => { window.__quiet = true; }); }     // at that moment this one just sits there
            await g.page.waitForFunction('(() => { const s = jpLiveDebug.state, n = Object.keys(s.played).length; return ' + when + '; })()', null, { timeout: 100000, polling: 30 });
            if (kind == 'late') await wait(1500);
            const before = await state(g), t1 = Date.now();
            const reopen = async page => { page.on('dialog', d => d.accept().catch(() => { })); g.page = page; };
            if (kind == 'close') { await g.page.close(); await wait(6000); await reopen(await g.ctx.newPage()); await g.page.goto('https://j-archive.com/showgame.php?game_id=9537'); }
            else if (kind == 'tabs') { const old = g.page; await reopen(await g.ctx.newPage()); await g.page.goto('https://j-archive.com/showgame.php?game_id=9537'); await g.page.click('.jp-get-back', { timeout: 40000 }); await wait(4000); check('a second tab waits', /another tab/.test((await state(g)).text), (await state(g)).text); await old.close(); }
            else { await reopen(g.page); await g.page.reload(); }
            if (/hostlate|hostslow/.test(kind)) {
                await wait(1500); if (kind == 'hostlate') check('the host is not offered a way back', !(await g.page.$('.jp-get-back')));
                const e = Date.now() + 60000; let st; do { await wait(500); st = await Promise.all(others.map(state)); } while (Date.now() < e && !st.every(s => s.lost));
                check('the others are told, as before', st.every(s => s.lost), st.map(s => s.h1).join(' / ')); if (kind == 'hostslow') { await g.page.click('.jp-get-back'); await wait(3000); const x = await state(g); check('and so is the host', /over for you/.test(x.h1), x.text); } for (const p of ps) await p.ctx.close(); return log;
            }
            const enter = async () => { if (kind != 'tabs') await g.page.click('.jp-get-back', { timeout: 40000 }); await g.page.evaluate(() => { window.__in = 0; const t = setInterval(() => { if (jpLiveDebug.state.round) { window.__in = Date.now(); clearInterval(t); } }, 20); }); await g.page.waitForFunction(() => jpLiveDebug.state.round, null, { timeout: 60000 }); await g.page.evaluate(bot, 31337); };
            if (kind == 'pause') setTimeout(() => ps[2].page.click('.jp-resume-online').catch(() => { }), 7000);
            await enter();
            for (const p of others) await p.page.evaluate(() => { window.__quiet = false; });
            if (/twice|hosttwo/.test(kind)) { await g.page.waitForFunction(() => Object.keys(jpLiveDebug.state.played).length >= 6 && jpLiveDebug.state.phase == 'clue', null, { timeout: 60000 }); await g.page.reload(); await enter(); }
            const now = await state(g);
            if (/vote/.test(kind)) await g.page.evaluate(() => { window.__calls = 'vote'; });
            check('back in the game', !!now.round || now.played > 0, before.played + ' clues before, ' + now.played + ' now, ' + ((Date.now() - t1) / 1000).toFixed(1) + ' s');
        }
        const end = Date.now() + 150000; let st;
        while (Date.now() < end) { st = await Promise.all(ps.map(state)); if (st.every(s => s.done || s.lost)) break; await wait(500); }
        check('everyone reaches the final screen', st.every(s => s.done && !s.lost), st.map(s => s.h1 + ' ' + s.played + ' "' + (s.done ? '' : s.hint) + '"').join(' / '));
        check('all agree on the money', st.every(s => JSON.stringify(s.scores) == JSON.stringify(st[0].scores)), st.map(s => JSON.stringify(s.scores)).join(' vs '));
        check('every clue was played', st.every(s => s.played == 12), st.map(s => s.played).join(','));
        if (back) {
            const rec = await Promise.all(ps.map(p => p.page.evaluate(() => { const s = jpLiveDebug.state; return JSON.stringify([ s.results.filter(r => r.kind != 'fj').map(r => [ r.num, r.who, r.kind, r.outcome, r.amount, r.value, r.category, r.said ]), s.trajectory.filter(t => t.num).map(t => [ t.num, t.label, t.scores ]), s.humans.map(h => [ h, jpLiveDebug.coryatScore(h), (s.hstats[h] || { }).buzzWins || 0 ]) ]); })));
            check('and on every clue so far, who and how much', rec.every(r => r == rec[0]), rec.every(r => r == rec[0]) ? '' : rec.map(r => r.length).join() + ' ' + (() => { let i = 0; const o = rec.find(r => r != rec[0]); while (rec[0][i] == o[i]) i++; return rec[0].slice(Math.max(0, i - 60), i + 60) + ' <> ' + o.slice(Math.max(0, i - 60), i + 60); })());
            if (back[1] == 'ready') { const m = await ps[0].page.evaluate(() => { let m = 0; for (let i = 1; i < __clues.length; i++) m = Math.max(m, __clues[i].t - __clues[i - 1].t); return m; }); check('the others don\'t wait for a page that is gone', m < 12000, m + ' ms between two clues'); }
            check('nothing is left to come back to', !(await ps[1].page.evaluate(() => localStorage.getItem('jpLiveRoom'))));
        }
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
    // The unrated queue is one line for everyone, so its scenarios take turns; the rest run beside them.
    let next = 0, last = Promise.resolve();
    const logs = await Promise.all(want.map(s => {
        const n = /^(two|back-two|back-hosttwo|match|busy|decline|ghost|saved)$/.test(s) ? 2 : 3, who = NAMES.slice(next, next + n); next += n;
        if (who.length < n) throw new Error('twelve players are not enough for ' + want.join(' '));
        if (!/^(match|busy|decline|ghost)$/.test(s)) return scenario(browser, s, who);
        return last = last.then(() => scenario(browser, s, who));
    }));
    logs.forEach(l => console.log(l.join('\n')));
    await browser.close();
    console.log(fails ? fails + ' FAILED' : 'local online games: ok');
    process.exit(fails ? 1 : 0);
})();
