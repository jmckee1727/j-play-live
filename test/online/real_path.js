// The whole way through online play with the real extension, each player in a Chrome profile of
// their own, on the throwaway copy of the service (node test/online/local/stack.js up).
//   PW_CHROME=... OLD=<folder of an older version> [EXT=<folder instead of this one>] node test/online/real_path.js [scenario ...]
//   friends      make an account, invite link, join from the link, a drop and return, result, leaving
//   ranked       three strangers in the ranked queue, one drops and returns, ratings
//   old-guest    this version hosts, the older one joins and drops     old-host   the other way round
//   old-ranked   two of this version and one older in the ranked queue
//   tie          nobody rings in, ranked: the same place for everyone
//   host-leaves  a reload in the middle asks first; the host leaves and the guest is told at once
//   back         a guest reloads in the middle, is offered the way back and plays on
//   back-third   the same with the older version as the third player
//   back-oldhost the older version hosts: a guest who reloads is told it can't be done, and the host's game doesn't wait
//   back-host    the host reloads in the middle, and all go on together
//   back-oldguest the host reloads with an older version among the guests: not possible, it ends as before
// The extension is loaded from a copy whose only change is the service's address.
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const NEW = process.env.EXT || path.resolve(__dirname, '..', '..'), OLD = process.env.OLD;
const LIVE = /https:\/\/ckcgupksgfadhtyhycdl\.supabase\.co/g, SITE = 'https://jmckee1727.github.io/j-play-live/';
const html = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'short.html'), 'utf8');
const wait = ms => new Promise(r => setTimeout(r, ms));
const post = (u, o) => fetch('http://127.0.0.1:8100' + u, { method: 'POST', body: JSON.stringify(o) }).then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t; });
const setNet = (line, mode) => post('/net', { player: line, mode }), sql = q => post('/sql', { q });
const LINES = [ 'Ann', 'Bob', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ida', 'Jo', 'Kit', 'Lou' ];   // one connection each (stack.js)
const RUN = Date.now().toString(36).slice(-5), TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jplay-real-'));
let fails = 0, nextLine = 0;

async function player(name, src) {
    const line = LINES[nextLine++], dir = path.join(TMP, name), ext = path.join(dir, 'ext');
    const copy = (rel) => { for (const f of fs.readdirSync(path.join(src, rel), { withFileTypes: true })) { const r = path.join(rel, f.name); if (/^(\.git|test|dist|docs|store|node_modules|supabase)/.test(r)) continue; if (f.isDirectory()) { fs.mkdirSync(path.join(ext, r), { recursive: true }); copy(r); } else fs.copyFileSync(path.join(src, r), path.join(ext, r)); } };
    fs.mkdirSync(ext, { recursive: true }); copy('');
    const o = fs.readFileSync(path.join(ext, 'online.js'), 'utf8'); if (!LIVE.test(o)) throw new Error('no service address in online.js');
    fs.writeFileSync(path.join(ext, 'online.js'), o.replace(LIVE, 'http://127.0.0.1:' + (8101 + LINES.indexOf(line))));
    const ctx = await chromium.launchPersistentContext(path.join(dir, 'profile'), { channel: process.env.PW_CHROME ? undefined : 'chromium', headless: true, executablePath: process.env.PW_CHROME || undefined, viewport: { width: 1280, height: 800 },
        args: [ '--no-sandbox', '--disable-extensions-except=' + ext, '--load-extension=' + ext, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows' ] });
    await ctx.grantPermissions([ 'clipboard-read', 'clipboard-write' ], { origin: 'https://j-archive.com' }).catch(() => { });
    await ctx.route(u => !/^(http|ws):\/\/127\.0\.0\.1|^chrome/.test(u.href), r => {
        const u = r.request().url();
        if (/j-archive\.com\/showgame/.test(u)) return r.fulfill({ contentType: 'text/html', body: html });
        if (u.startsWith(SITE)) { const f = path.join(__dirname, '..', '..', new URL(u).pathname.slice(13) || 'index.html'); return fs.existsSync(f) ? r.fulfill({ path: f }) : r.abort(); }
        return r.abort();
    });
    // Quick settings, as someone in a hurry would have them; no microphone.
    await ctx.addInitScript(() => { try { if (location.host == 'j-archive.com' && !localStorage.getItem('jpLiveSettings')) localStorage.setItem('jpLiveSettings', JSON.stringify({ voiceEngine: 'system', earEngine: 'chrome', readCategories: false, intro: false, sfx: false, contestantVoices: false, micMode: 'off', settingsVersion: 6, peopleOpen: true, contestantsOn: false, buzzWindowSeconds: 2, answerSeconds: 3, ddAnswerSeconds: 3, fjSeconds: 4, autoAdvanceMs: 100, kitDismissed: true, onboardedVoice: true })); } catch (e) { } });
    const p = { name, line, ctx, src, version: JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8')).version, email: name.toLowerCase() + '-' + RUN + '@example.com', show: name + ' ' + RUN, notes: [ ] };
    await tab(p, await ctx.newPage()); return p;
}
// Follows a tab, and the extension's own side of it (its scripts run apart from the page's).
async function tab(p, page) {
    const cdp = await p.ctx.newCDPSession(page), worlds = [ ]; p.page = page;
    cdp.on('Runtime.executionContextCreated', e => { if (/J-Play Live/.test(e.context.name)) worlds.push(e.context.id); });
    cdp.on('Runtime.executionContextDestroyed', e => { const i = worlds.indexOf(e.executionContextId); if (i >= 0) worlds.splice(i, 1); });
    cdp.on('Runtime.executionContextsCleared', () => { worlds.length = 0; });
    cdp.on('Runtime.exceptionThrown', e => p.notes.push('error: ' + ((e.exceptionDetails.exception || { }).description || e.exceptionDetails.text).slice(0, 200)));
    await cdp.send('Runtime.enable');
    page.on('dialog', d => { p.notes.push(d.type() + ': ' + d.message()); (p.stay ? d.dismiss() : d.accept()).catch(() => { }); });
    p.ext = async expr => { for (const id of worlds.slice().reverse()) { try { const r = await cdp.send('Runtime.evaluate', { expression: expr, contextId: id, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails && r.result.value !== undefined) return r.result.value; } catch (e) { } } return null; };
}
const until = async (what, fn, ms) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(what + ' took too long'); await wait(200); } };
// Plays: picks, rings in, answers, wagers (in the page, so a slow test machine doesn't slow the player).
function bot(seed) {
    if (window.__bot) return 1; window.__bot = 1;
    const quiet = !seed; let r = seed; const rand = () => (r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const q = s => document.querySelector(s), key = k => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k == ' ' ? 'Space' : k, bubbles: true }));
    let lit = false, wag = null, ans = false; window.__clues = [ ];
    setInterval(() => {
        const cell = q('.jp-cell.jp-pickable'); if (cell) cell.click();
        const l = !!q('.jp-clue.jp-lit'); if (l && !lit && !quiet && rand() < 0.7) setTimeout(() => key(' '), 40 + rand() * 300); lit = l;
        const w = q('.jp-wager'); if (w && w !== wag) { wag = w; w.value = Math.max(+w.min || 0, Math.min(+w.max || 0, quiet ? 0 : 400)); w.dispatchEvent(new Event('input', { bubbles: true })); q('.jp-ok').click(); }
        const i = q('.jp-answer.jp-show .jp-input'); if (i && !ans) { const s = jpLiveDebug.state, c = s.round == 'FJ' ? (clues[61].correct_response || '') : s.current ? s.current.correct : ''; i.value = !quiet && rand() < 0.6 ? 'what is ' + String(c).replace(/<[^>]+>/g, '') : 'banana bread'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } ans = !!i;
        const n = Object.keys(jpLiveDebug.state.played || { }).length; if (!__clues.length || __clues[__clues.length - 1].n != n) __clues.push({ n, t: Date.now() });
    }, 60);
    return 1;
}
const play = (p, seed) => p.ext('(' + bot + ')(' + seed + ')');
const state = async p => JSON.parse(await p.ext(`(() => { const q = s => document.querySelector(s), t = s => (q(s) || { }).textContent || '', s = jpLiveDebug.state; return JSON.stringify({ h1: t('.jp-panel h1'), text: t('.jp-panel').replace(/\\s+/g, ' '), hint: t('.jp-hint'), note: t('.jp-away-note'), done: !!q('.jp-again'), lost: /Connection lost|left the game/.test(t('.jp-panel h1')), scores: s.scores, round: s.round, played: Object.keys(s.played || { }).length, room: s.online && s.online.room.id }); })()`) || '{}');
const shot = (p, n) => process.env.OUT ? p.page.screenshot({ path: path.join(process.env.OUT, n + '.png') }).catch(() => { }) : null;

async function signUp(p) {
    await p.page.waitForSelector('.jp-acct-email', { timeout: 40000 });
    if (!(await p.page.$('.jp-acct-name'))) { await p.page.click('.jp-acct-swap'); await p.page.waitForSelector('.jp-acct-name'); }
    await p.page.fill('.jp-acct-name', p.show); await p.page.fill('.jp-acct-email', p.email); await p.page.fill('.jp-acct-pw', 'testpass-' + p.name);
    await p.page.click('.jp-acct-go');
}
const openGame = async (p, id) => { await p.page.goto('https://j-archive.com/showgame.php?game_id=' + (id || 9537)); await p.page.click('#live_btn'); await p.page.waitForSelector('.jp-online-box', { timeout: 40000 }); };
async function account(p) {     // the plain way: Sign in on the first screen
    await openGame(p); await p.page.click('.jp-online-box .jp-signin'); await signUp(p);
    await p.page.waitForSelector('.jp-online-box .jp-signout', { timeout: 40000 });
}
// The host's lobby, and the link they would send.
async function lobby(p) {
    if (await p.page.$('.jp-invite-new')) { await p.page.click('.jp-invite-new'); await signUp(p); }
    else { if (await p.page.$('.jp-online-box .jp-signin')) { await p.page.click('.jp-online-box .jp-signin'); await signUp(p); await p.page.waitForSelector('.jp-online-box .jp-signout', { timeout: 40000 }); } await p.page.click('.jp-online-box .jp-lobby'); }
    await p.page.waitForSelector('.jp-copy-link', { timeout: 40000 }).catch(async e => { throw new Error('no lobby: ' + JSON.stringify({ notes: p.notes, shows: await p.page.evaluate(() => (document.querySelector('.jp-stage') || document.body).textContent.slice(0, 300)) })); });
    await p.page.bringToFront(); await p.page.click('.jp-copy-link'); await wait(300);
    return p.page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
}
async function viaLink(p, link) {
    await p.page.goto(link); let clicks = 0;
    if (link.startsWith(SITE)) { await p.page.click('#invite-go'); clicks++; }
    await p.page.waitForSelector('.jp-acct-email, .jp-ready', { timeout: 20000 });
    if (await p.page.$('.jp-acct-email')) await signUp(p);
    await p.page.click('button.jp-ready', { timeout: 40000 });
}
async function begin(ps) {
    await ps[0].page.waitForSelector('.jp-start-room:not([disabled])', { timeout: 20000 }); await ps[0].page.click('.jp-start-room');
    await started(ps);
}
const started = ps => Promise.all(ps.map(p => until(p.name + ' starting', async () => (await state(p)).round == 'J', 60000)));
const seeds = ps => Promise.all(ps.map((p, i) => play(p, 7919 * (i + 1) + ps[0].name.charCodeAt(0))));
async function dropAndReturn(check, ps, who, mode, s) {
    await until('three clues', async () => (await state(ps[0])).played >= 3, 60000);
    await setNet(who.line, mode); const other = ps.find(p => p !== who && p.src == NEW), t0 = Date.now(); let gone = '', back = '';
    while (Date.now() - t0 < s * 1000) { if (other && !gone) gone = (await state(other)).note; await wait(200); }
    await setNet(who.line, 'up'); while (other && Date.now() - t0 < (s + 25) * 1000 && !/back/.test(back)) { const x = await state(other); back = x.note; if (x.done) break; await wait(200); }
    if (other) { check(who.name + ' (' + who.version + ') drops off: ' + other.name + ' is told', /dropped off/.test(gone), gone); check('and when they are back', /is back/.test(back), Math.round((Date.now() - t0) / 1000 - s) + ' s later'); }
}
async function finish(check, ps, mode) {
    const end = Date.now() + 170000; let st;
    while (Date.now() < end) { st = await Promise.all(ps.map(state)); if (st.every(s => s.done || s.lost)) break; await wait(500); }
    check('everyone reaches the final screen', st.every(s => s.done && !s.lost), st.map(s => s.h1 + ' ' + s.played + (s.done ? '' : ' "' + s.hint + '"')).join(' / '));
    check('all agree on the money', st.every(s => JSON.stringify(s.scores) == JSON.stringify(st[0].scores)), st.map(s => JSON.stringify(s.scores)).join(' vs '));
    check('every clue was played', st.every(s => s.played == 12), st.map(s => s.played).join());
    await wait(1500);
    const room = st[0].room, rows = JSON.parse(await sql(`select coalesce(json_agg(json_build_object('name', p.name, 'score', r.score, 'elo', p.elo)), '[]') from results r join profiles p on p.id = r.user_id where r.room_id = '${room}'`));
    check('the service has everyone\'s result', rows.length >= ps.length && rows.every(r => st[0].scores[r.name] === r.score), JSON.stringify(rows));
    st = await Promise.all(ps.map(state));
    if (mode == 'ranked') check('each screen shows that player\'s new rating', ps.every((p, i) => { const m = /Your rating: (\d+) → (-?\d+)/.exec(st[i].text), r = rows.find(r => r.name == p.show); return m && r && +m[2] == r.elo; }), st.map(s => (/Your rating: [^)]+\)/.exec(s.text) || [ 'none' ])[0]).join(' / '));
    else check('and says it doesn\'t change a rating', st.every(s => /no rating change/.test(s.text)));
    return st;
}

const SCEN = {
    friends: async check => {
        const [ a, b ] = await Promise.all([ player('Ann', NEW), player('Bob', NEW) ]);
        await openGame(a); const link = await lobby(a); check('an account, then a link to send', /#join=/.test(link), link); await shot(a, 'friends-1-lobby');
        await viaLink(b, link); check('the link leads into the lobby', true); await shot(b, 'friends-2-joined');
        await begin([ a, b ]); await seeds([ a, b ]); await dropAndReturn(check, [ a, b ], b, 'cut', 12);
        await finish(check, [ a, b ], 'custom'); await shot(b, 'friends-3-final');
        // Again, and this time the guest leaves in the middle.
        await b.page.click('.jp-again'); await b.page.waitForSelector('.jp-online-box .jp-signout', { timeout: 40000 });
        await openGame(a, 9538); const l2 = await lobby(a); await b.page.goto('about:blank'); await viaLink(b, l2); await begin([ a, b ]); await play(a, 5);
        await until('a clue', async () => (await state(a)).played >= 1, 60000);
        await leave(b);
        check('leaving takes you back to the page', await b.page.evaluate(() => { const r = document.querySelector('#jp_live'); return !r || getComputedStyle(r).display == 'none'; }));
        const s = await state(a); check('the one who stayed is told', /Bob .*left the game/.test(s.note), s.note); await shot(a, 'friends-4-left');
        return [ a, b ];
    },
    ranked: (check) => queue(check, [ NEW, NEW, NEW ], [ 'Cy', 'Dee', 'Eve' ]),
    // Nobody ever rings in: the same money, so the same place and no rating points either way.
    tie: async check => {
        const names = [ 'Pat', 'Quin', 'Ray' ], ps = await Promise.all(names.map(n => player(n, NEW))); await Promise.all(ps.map(account));
        await Promise.all(ps.map(p => p.page.click('.jp-online-box .jp-ranked'))); await started(ps); await Promise.all(ps.map(p => play(p, 0)));
        const st = await finish(check, ps, 'ranked');
        check('a tie, and nobody\'s rating moves', st.every(s => /tie/.test(s.h1) && /\(\+0\)/.test(s.text)), st.map(s => s.h1).join(' / ')); await shot(ps[0], 'tie'); return ps;
    },
    'old-ranked': (check) => queue(check, [ NEW, OLD, NEW ], [ 'Fay', 'Gus', 'Hal' ]),
    'old-guest': (check) => mixed(check, NEW, OLD, [ 'Ida', 'Jo' ]),
    'old-host': (check) => mixed(check, OLD, NEW, [ 'Kit', 'Lou' ]),
    back: check => backIn(check, [ 'Abe', 'Bea' ], [ NEW, NEW ], 1),
    'back-third': check => backIn(check, [ 'Cal', 'Deb', 'Eli' ], [ NEW, NEW, OLD ], 1),
    'back-host': check => backIn(check, [ 'Ivy', 'Jan', 'Kim' ], [ NEW, NEW, NEW ], 0),
    'back-oldguest': async check => {
        const ps = await threesome([ 'Lea', 'Mia', 'Ned' ], [ NEW, OLD, NEW ]); await reloadIn(check, ps, ps[0]);
        const s = await until('the answer', async () => { const s = await state(ps[0]); return /older version/.test(s.text) && s; }, 40000); check('with an older guest, the host is told', true, s.text);
        await until('the others being told', async () => (await Promise.all(ps.slice(1).map(state))).every(x => x.lost), 60000); check('and the others are told as before', true); return ps;
    },
    'back-oldhost': async check => {
        const ps = await threesome([ 'Flo', 'Gil', 'Hue' ], [ OLD, NEW, OLD ]); await reloadIn(check, ps, ps[1]);
        const s = await until('the answer', async () => { const s = await state(ps[1]); return /older version/.test(s.text) && s; }, 40000), told = Date.now();
        check('with an older host, it says so', true, s.text); await shot(ps[1], 'Gil-back-4-oldhost');
        await finish(check, [ ps[0], ps[2] ], 'custom').catch(() => { }); const l = await longest(ps[0], told); check('and nobody waited for it'      /* the older version itself can wait 20 s when a tab closes while a clue is read */, l < 11, 'longest time between two clues ' + l + ' s'); return ps;
    },
    // The host leaves: the game was running on that computer, so it's over at once. And a reload in the middle asks first.
    'host-leaves': async check => {
        const [ a, b ] = await Promise.all([ player('Max', NEW), player('Nel', NEW) ]);
        await openGame(a); const link = await lobby(a); await viaLink(b, link); await begin([ a, b ]);
        await b.page.click('.jp-stage').catch(() => { }); b.stay = true; await b.page.reload({ timeout: 4000 }).catch(() => { }); b.stay = false;
        check('reloading in the middle asks first', b.notes.some(n => /beforeunload/.test(n)) && (await state(b)).round == 'J', b.notes.join()); b.notes.length = 0;
        await seeds([ a, b ]); await until('two clues', async () => (await state(a)).played >= 2, 60000);
        await leave(a); const t0 = Date.now(); let s; do { s = await state(b); await wait(200); } while (!s.lost && Date.now() - t0 < 60000);
        check('the guest is told at once', s.lost && Date.now() - t0 < 5000, Math.round((Date.now() - t0) / 1000) + ' s: ' + s.text); await shot(b, 'host-left');
        check('nothing is scored', await sql(`select count(*) from results r join profiles p on p.id = r.user_id where p.name = '${b.show}'`) == '0'); return [ a, b ];
    },
};
async function threesome(names, srcs) {
    const ps = await Promise.all(names.map((n, i) => player(n, srcs[i])));
    await openGame(ps[0]); const link = await lobby(ps[0]); await Promise.all(ps.slice(1).map(p => viaLink(p, link))); await begin(ps); await seeds(ps); return ps;
}
async function reloadIn(check, ps, g) {
    await until('three clues', async () => (await state(ps[0])).played >= 3, 60000); const t0 = Date.now();
    await g.page.reload(); await g.page.waitForSelector('.jp-get-back', { timeout: 20000 }); await shot(g, g.name + '-back-1-offer'); check('after a reload the way back is offered', true);
    await g.page.click('.jp-get-back'); await wait(700); await shot(g, g.name + '-back-2-waiting');
    return t0;
}
// since: gaps that began before then don't count
const longest = (p, since) => p.ext('(() => { let m = 0; for (let i = 1; i < __clues.length; i++) if (__clues[i - 1].t > ' + (since || 0) + ') m = Math.max(m, __clues[i].t - __clues[i - 1].t); return m / 1000; })()');
async function backIn(check, names, srcs, g, noted) {
    const ps = await threesome(names, srcs), t0 = await reloadIn(check, ps, ps[g]);
    await until('back in', async () => (await state(ps[g])).round, 40000); check('and back in', true, ((Date.now() - t0) / 1000).toFixed(1) + ' s');
    await play(ps[g], 31337); await wait(400); await shot(ps[g], ps[g].name + '-back-3-in');
    await finish(check, ps, 'custom'); const l = await longest(ps[0]); check('the others didn\'t wait for it', l < 11, 'longest time between two clues ' + l + ' s'); return ps;
}
const leave = async p => { await p.page.click('.jp-pause-btn'); await p.page.click('.jp-quit:visible'); await wait(1200); };
async function queue(check, srcs, names) {
    const ps = await Promise.all(names.map((n, i) => player(n, srcs[i]))); await Promise.all(ps.map(account));
    await Promise.all(ps.map(p => p.page.click('.jp-online-box .jp-ranked')));
    await started(ps); check('three strangers are matched (' + ps.map(p => p.version).join(', ') + ')', true);
    await seeds(ps); const host = (await sql(`select p.name from rooms r join profiles p on p.id = r.host where r.id = '${(await state(ps[0])).room}'`));
    await dropAndReturn(check, ps, ps.find(p => p.show != host && p.src == OLD) || ps.find(p => p.show != host), 'cut', 12);
    await finish(check, ps, 'ranked'); await shot(ps[0], names[0] + '-final'); return ps;
}
async function mixed(check, hostSrc, guestSrc, names) {
    const ps = await Promise.all([ player(names[0], hostSrc), player(names[1], guestSrc) ]);
    await openGame(ps[0]); const link = await lobby(ps[0]); check(ps[0].version + ' makes a link', /join=/.test(link), link);
    await viaLink(ps[1], link); await begin(ps); check(ps[1].version + ' joins from it and the game starts', true);
    await seeds(ps); await dropAndReturn(check, ps, ps[1], 'cut', 12);
    await finish(check, ps, 'custom'); await shot(ps[0], names[0] + '-final'); await shot(ps[1], names[1] + '-final'); return ps;
}
(async () => {
    const want = process.argv.slice(2).length ? process.argv.slice(2) : [ 'friends', 'ranked' ];
    if (want.some(w => /old|third/.test(w)) && !OLD) throw new Error('OLD=<folder> is needed for ' + want.join(' '));
    let line = Promise.resolve();     // the ranked queue is one line for everyone: those take turns
    await Promise.all(want.map(async w => {
        const t0 = Date.now(), check = (n, ok, info) => { if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + w + ': ' + n + (info != null && info !== '' ? ' — ' + String(info).slice(0, 300) : '')); };
        const go = async () => { let ps = [ ]; try { ps = await SCEN[w](check); } catch (e) { check('ran', false, e.message.split('\n').slice(0, 3).join(' ')); } for (const p of ps) if (p.notes.length) console.log('     ' + w + ' ' + p.name + ' (' + p.version + '): ' + p.notes.slice(0, 6).join(' | ')); for (const p of ps) await p.ctx.close(); console.log('     ' + w + ': ' + Math.round((Date.now() - t0) / 1000) + ' s'); };
        if (/ranked|^tie/.test(w)) return line = line.then(go); return go();
    }));
    fs.rmSync(TMP, { recursive: true, force: true });
    console.log(fails ? fails + ' FAILED' : 'the online path: ok'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
