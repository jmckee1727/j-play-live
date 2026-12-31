// Online checks from the code review of 0.21.0, on the throwaway copy of the service
// (PROPOSED=1 node test/online/local/stack.js up).   PW_CHROME=... [EXT=...] node test/review/online.js [name ...]
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.resolve(process.env.EXT || path.join(__dirname, '..', '..')), NAMES = (process.env.WHO || 'Ann,Bob,Cy,Dee,Eve,Fay,Gus,Hal,Ida,Jo,Kit,Lou').split(',');
const ALL = [ 'Ann', 'Bob', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ida', 'Jo', 'Kit', 'Lou' ];
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
const html = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'short.html'), 'utf8');
const wait = ms => new Promise(r => setTimeout(r, ms));
const sql = q => fetch('http://127.0.0.1:8100/sql', { method: 'POST', body: JSON.stringify({ q }) }).then(async r => { const t = await r.text(); if (!r.ok) throw new Error(t); return t; });
const say = (n, bug, info) => console.log((bug ? 'BUG   ' : 'fine  ') + manifest.version + '  ' + n + (info == null ? '' : ': ' + (typeof info == 'string' ? info : JSON.stringify(info))));
let browser;
function stub(set) {
    try { localStorage.length; } catch (e) { return; }
    window.chrome = { runtime: { id: 'test', getURL: p => 'https://ext.test/' + p, sendMessage: () => Promise.resolve({ ok: false }), onMessage: { addListener() { } } },
        storage: { local: { get(k, cb) { const o = { }; (Array.isArray(k) ? k : [ k ]).forEach(x => { const v = localStorage.getItem('ext:' + x); if (v != null) o[x] = JSON.parse(v); }); setTimeout(() => cb(o), 0); }, set(o, cb) { for (const k in o) localStorage.setItem('ext:' + k, JSON.stringify(o[k])); if (cb) cb(); }, remove(k, cb) { (Array.isArray(k) ? k : [ k ]).forEach(x => localStorage.removeItem('ext:' + x)); if (cb) cb(); } }, onChanged: { addListener() { } } } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), 100); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    if (!localStorage.getItem('jpLiveSettings')) localStorage.setItem('jpLiveSettings', JSON.stringify(Object.assign({ voiceEngine: 'system', earEngine: 'chrome', readCategories: false, intro: false, sfx: false, contestantVoices: false, micMode: 'off', settingsVersion: 6, peopleOpen: true, contestantsOn: false, buzzWindowSeconds: 2, answerSeconds: 3, ddAnswerSeconds: 3, fjSeconds: 4, autoAdvanceMs: 100, kitDismissed: true }, set)));
}
async function player(name, set) {
    const port = 8101 + ALL.indexOf(name), ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const code = js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8').replace(/https:\/\/ckcgupksgfadhtyhycdl\.supabase\.co/g, 'http://127.0.0.1:' + port));
    const styles = css.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n');
    await ctx.route(u => !/^(http|ws):\/\/127\.0\.0\.1/.test(u.href), r => /j-archive\.com\/showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: html }) : r.abort());
    await ctx.addInitScript(stub, set || { });
    await ctx.exposeFunction('__code', () => ({ code, styles }));
    await ctx.addInitScript(() => { const go = async () => { const c = await window.__code(); const st = document.createElement('style'); st.textContent = c.styles; document.head.appendChild(st); for (const s of c.code) (0, eval)(s); }; if (document.readyState == 'loading') document.addEventListener('DOMContentLoaded', go); else go(); });
    const page = await ctx.newPage(); await page.goto('https://j-archive.com/showgame.php?game_id=9537');
    await page.click('#live_btn'); await page.click('.jp-online-box .jp-signin'); await page.fill('.jp-acct-email', 'jplay-test-' + name.toLowerCase() + '@example.com'); await page.fill('.jp-acct-pw', 'testpass-' + name); await page.click('.jp-acct-go');
    await page.waitForSelector('.jp-online-box .jp-signout', { timeout: 15000 });
    page.nm = name; page.on('dialog', d => d.accept()); return page;
}
let nextName = 0; const two = async (a, b) => Promise.all([ player(NAMES[nextName++], a), player(NAMES[nextName++], b) ]);
async function lobby(h, g) { await h.click('.jp-online-box .jp-lobby'); const code = (await h.textContent('.jp-invite-code, .jp-code')).trim().slice(-6); await g.fill('.jp-join-code', code); await g.click('.jp-join'); await g.waitForSelector('.jp-ready', { timeout: 15000 }); return code; }
async function started(h, g) { await lobby(h, g); await g.click('button.jp-ready'); await h.waitForSelector('.jp-start-room:not([disabled])', { timeout: 15000 }); await h.click('.jp-start-room'); await Promise.all([ h, g ].map(p => p.waitForFunction(() => window.jpLiveDebug && jpLiveDebug.state && jpLiveDebug.state.round == 'J', null, { timeout: 45000 }))); }
const h1 = p => p.evaluate(() => (document.querySelector('.jp-panel h1') || { }).textContent || '');
const T = {
    // The host has Lobby settings open when the guest presses Ready.
    async lobbySettings() {
        const [ h, g ] = await two(); await lobby(h, g); await wait(3000);
        await h.click('.jp-room-settings'); await h.waitForSelector('.jp-form'); await h.selectOption('.jp-form select[data-s="difficulty"]', 'champion'); await wait(200);
        await g.click('button.jp-ready'); let shut = false; for (let i = 0; i < 16 && !shut; i++) { await wait(500); shut = !(await h.$('.jp-form')); }
        const room = await sql("select settings->>'difficulty' from rooms r join room_players p on p.room_id = r.id join profiles f on f.id = p.user_id where f.name = 'Test " + h.nm + "' order by r.created_at desc limit 1");
        say('Lobby settings closes by itself when the guest gets ready, and the change is dropped', shut && room != 'champion', { closed: shut, chosen: 'champion', room }); await h.context().close(); await g.context().close();
    },
    // The guest's own connection goes: a strip says so; it goes away when they're back; for good, the game ends for them alone.
    async ownLine() {
        const net = (n, mode) => fetch('http://127.0.0.1:8100/net', { method: 'POST', body: JSON.stringify({ player: n, mode }) });
        const [ h, g ] = await two(); await started(h, g); await g.waitForSelector('.jp-board', { timeout: 20000 }); await wait(1500);
        const strip = () => g.evaluate(() => (document.querySelector('.jp-line-note') || { }).textContent || ''), t0 = Date.now(), at = () => Math.round((Date.now() - t0) / 1000);
        const until = async (f, ms) => { const e = Date.now() + ms; while (Date.now() < e) { if (await f()) return at(); await wait(250); } return null; };
        try {
            await net(g.nm, 'cut'); const said = await until(async () => /connection dropped/.test(await strip()), 45000); await net(g.nm, 'up');
            const back = await until(async () => !(await strip()), 40000); say('a guest whose own connection drops isn\'t told', said == null || back == null, { said: said + ' s', back: back + ' s' });
            await g.evaluate(() => { jpLiveDebug.state.online.ownGrace = 25000; }); await net(g.nm, 'cut');
            const over = await until(async () => /Connection lost/.test(await h1(g)), 90000); say('and never hears that it\'s over', over == null, over + ' s');
        } finally { await net(g.nm, 'up'); }
        await wait(1500); const room = await sql("select status from rooms r join room_players p on p.room_id = r.id join profiles f on f.id = p.user_id where f.name = 'Test " + h.nm + "' order by r.created_at desc limit 1");
        say('the room is closed under the others', /abandoned/.test(room), room); await h.context().close(); await g.context().close();
    },
    // "Starting in 3... 2... 1..." on the guest's screen.
    async countdown() {
        const [ h, g ] = await two(); await lobby(h, g); await g.click('button.jp-ready'); await h.waitForSelector('.jp-start-room:not([disabled])', { timeout: 15000 });
        await g.evaluate(() => { window.__n = [ ]; setInterval(() => { const m = /Starting in (\d+)/.exec((document.querySelector('.jp-online-status') || { }).textContent || ''); if (m && __n[__n.length - 1] != m[1]) __n.push(m[1]); }, 30); });
        await h.click('.jp-start-room'); await g.waitForFunction(() => window.jpLiveDebug && jpLiveDebug.state && jpLiveDebug.state.round == 'J', null, { timeout: 30000 });
        const n = await g.evaluate(() => __n.join(' ')); say('the guest\'s countdown counts the wrong way', n != '3 2 1', n); await h.context().close(); await g.context().close();
    },
    // The host has the board and takes two and a half minutes to pick.
    async slowHost() {
        const [ h, g ] = await two(); await started(h, g); const ctl = await h.evaluate(() => jpLiveDebug.state.control + '|' + jpLiveDebug.state.online.me); const t0 = Date.now(); let t = '';
        while (Date.now() - t0 < 140000) { await wait(1000); t = await h1(g); if (/lost|over|left/i.test(t)) break; }
        say('the host thinks for over two minutes: the other player\'s game ends', /lost/i.test(t), { after: Math.round((Date.now() - t0) / 1000) + ' s', guest: t, control: ctl, room: await sql("select status from rooms r join room_players p on p.room_id = r.id join profiles f on f.id = p.user_id where f.name = 'Test " + h.nm + "' order by r.created_at desc limit 1") }); await h.context().close(); await g.context().close();
    },
    // Names typed for people at this keyboard, in the account's results, and who can read them.
    async typedNames() {
        const [ a, b ] = await two(); const id = Date.now().toString(36);
        await a.evaluate(id => { const L = JSON.parse(localStorage.getItem('jpLiveScores') || '[]'); L.push({ id, date: new Date().toISOString(), game: 'x', gameId: '9001', player: 'You', score: 100, place: 1, won: true, answered: 1, correct: 1, contestants: [ ], others: [ { name: 'Little Timmy Smith', score: 5 } ] }); localStorage.setItem('jpLiveScores', JSON.stringify(L)); }, id);
        await a.reload(); await wait(500); await a.click('#live_btn'); await a.waitForSelector('.jp-online-box .jp-signout', { timeout: 15000 }); await wait(2500);
        const kept = await sql("select opponents from results where local_id = '" + id + "'");
        const port = 8101 + ALL.indexOf(b.nm), seen = await b.evaluate(async o => { const t = JSON.parse(JSON.parse(localStorage.getItem('ext:jpLiveAuth'))).access_token, key = 'sb_publishable_yuyifKD-n51bRtmdzH_vlA_EdUgeJWX'; const r = await fetch('http://127.0.0.1:' + o.port + '/rest/v1/results?select=opponents,user_id&local_id=eq.' + o.id, { headers: { apikey: key, authorization: 'Bearer ' + t } }); return r.text(); }, { port, id });
        say('a name typed for Player 2 goes to the service', /Timmy/.test(kept), kept); say('and any other signed-in player can read it', /Timmy/.test(seen), seen.slice(0, 200)); await a.context().close(); await b.context().close();
    },
    // Paused, away from the keyboard, still in line: a match turns up and nobody answers.
    async offerWhilePaused() {
        await sql("update meta set value = '4' where key = 'pair_after'"); const [ a, b ] = await two({ buzzWindowSeconds: 15 });
        await a.click('.jp-online-box .jp-unrated'); if (!await a.$('.jp-queue-play')) return say('a match offer', false, 'this version can\'t play while waiting');
        await a.click('.jp-queue-play'); await a.waitForSelector('.jp-pickable'); await a.click('.jp-pickable'); await a.waitForSelector('.jp-clue.jp-lit'); await a.keyboard.press('Escape'); await a.waitForSelector('.jp-resume');
        await b.click('.jp-online-box .jp-unrated'); await a.waitForSelector('.jp-match-offer', { timeout: 40000 }); await wait(32500);
        const s = await a.evaluate(() => ({ paused: JPClock.paused, menu: !!document.querySelector('.jp-dialog') }));
        say('a paused game starts running again after an unanswered match offer', !s.paused && !s.menu, s); await a.context().close(); await b.context().close();
    },
    // Ringing in with Space at the moment the offer appears.
    async offerSpace() {
        await sql("update meta set value = '4' where key = 'pair_after'"); const [ a, b ] = await two({ buzzWindowSeconds: 15 });
        await a.click('.jp-online-box .jp-unrated'); await a.click('.jp-queue-play'); await a.waitForSelector('.jp-pickable'); await a.click('.jp-pickable'); await b.click('.jp-online-box .jp-unrated');
        let tab = null; a.context().on('page', p => { tab = p; }); await a.waitForSelector('.jp-match-offer', { timeout: 40000 }); await wait(120); await a.keyboard.press('Space'); await wait(1500);
        say('Space meant for the buzzer accepts the match', !!tab, { opened: !!tab }); await a.context().close(); await b.context().close();
    },
    // The other player has left for good; the one still there asks for a reversal.
    async voteAlone() {
        const [ h, g ] = await two({ answerSeconds: 4 }); await started(h, g); await g.keyboard.press('Escape'); await g.click('.jp-quit'); await wait(1500);
        await h.waitForSelector('.jp-pickable', { timeout: 20000 }); await h.click('.jp-pickable'); await h.waitForSelector('.jp-clue.jp-lit', { timeout: 25000 }); await h.keyboard.press('Space'); await h.waitForSelector('.jp-answer.jp-show'); await wait(60); await h.fill('.jp-input', 'banana'); await h.keyboard.press('Enter');
        await h.waitForSelector('.jp-picking-now', { timeout: 20000 }); await h.keyboard.press('y'); await h.waitForSelector('.jp-vote-panel', { timeout: 8000 }); const t0 = Date.now(), first = await h.textContent('.jp-vote-panel');
        await h.waitForFunction(() => !document.querySelector('.jp-vote-panel'), null, { timeout: 70000, polling: 50 });
        const s = await h.evaluate(() => ({ outcome: jpLiveDebug.state.results[0].outcome, score: jpLiveDebug.state.scores[jpLiveDebug.state.online.me] })), sec = Math.round((Date.now() - t0) / 1000);
        say('alone in the game, a reversal waits for the player who left and is refused', s.outcome == 'wrong', { seconds: sec, result: s, panel: first.slice(-90) }); await h.context().close(); await g.context().close();
    },
    // A vote that is decided: does everyone get to read the outcome?
    async verdictSeen() {
        const [ h, g ] = await two({ answerSeconds: 4 }); await started(h, g);
        for (const p of [ h, g ]) await p.evaluate(() => { window.__seen = [ ]; setInterval(() => { const e = document.querySelector('.jp-vote-result'); if (e && __seen[__seen.length - 1] != e.textContent) __seen.push(e.textContent); }, 30); });
        await h.waitForSelector('.jp-pickable', { timeout: 20000 }); await h.click('.jp-pickable'); await h.waitForSelector('.jp-clue.jp-lit', { timeout: 25000 }); await h.keyboard.press('Space'); await h.waitForSelector('.jp-answer.jp-show'); await wait(60); await h.fill('.jp-input', 'banana'); await h.keyboard.press('Enter');
        await h.waitForSelector('.jp-picking-now', { timeout: 20000 }); await h.keyboard.press('y'); await g.waitForSelector('.jp-vote-yes', { timeout: 8000 }); await g.click('.jp-vote-yes'); await wait(4500);
        const s = [ await h.evaluate(() => __seen), await g.evaluate(() => __seen) ]; say('the outcome of a vote is not shown to the other players', !s[1].length, { host: s[0], guest: s[1] });
        // and when the host takes back an answer of their own
        await h.waitForSelector('.jp-pickable', { timeout: 20000 }); const n = await h.getAttribute('.jp-pickable', 'data-num'); await h.click('.jp-pickable'); await h.waitForSelector('.jp-clue.jp-lit', { timeout: 25000 }); await h.keyboard.press('Space'); await h.waitForSelector('.jp-answer.jp-show'); await wait(60);
        await h.fill('.jp-input', await h.evaluate(n => jpLiveDebug.clueInfo(+n).correct.replace(/<[^>]+>/g, ''), n)); await h.keyboard.press('Enter');
        await h.waitForSelector('.jp-picking-now', { timeout: 20000 }); await h.evaluate(() => { __seen.length = 0; }); await h.keyboard.press('n'); await wait(4500);
        say('the outcome of taking back your own answer is not shown', !(await h.evaluate(() => __seen)).length, await h.evaluate(() => __seen)); await h.context().close(); await g.context().close();
    },
    // In line for a match, then into a friend's lobby.
    async lineThenLobby() {
        const [ a, b ] = await two(); await a.click('.jp-online-box .jp-unrated'); await wait(2500); if (!await a.$('.jp-queue-play')) return say('in line, then a lobby', false, 'not possible in this version');
        await a.click('.jp-queue-play'); await a.waitForSelector('.jp-pickable'); await a.keyboard.press('Escape'); await a.click('.jp-restart'); await a.waitForSelector('.jp-online-box .jp-signout');
        await b.click('.jp-online-box .jp-lobby'); const code = (await b.textContent('.jp-invite-code, .jp-code')).trim().slice(-6); await a.fill('.jp-join-code', code); await a.click('.jp-join'); await a.waitForSelector('.jp-ready'); await wait(1500);
        const n = await sql("select count(*) from queue q join profiles p on p.id = q.user_id where p.name = 'Test " + a.nm + "'"); say('still in line for strangers after joining a friend\'s lobby', n == '1', 'rows in the queue: ' + n); await a.context().close(); await b.context().close();
    },
};
(async () => {
    browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox', '--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults', '--disable-background-timer-throttling', '--disable-renderer-backgrounding' ] });
    const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(T); let line = Promise.resolve();
    const go = async n => { try { await T[n](); } catch (e) { console.log('??    ' + manifest.version + '  ' + n + ': ' + e.message.split('\n').slice(0, 3).join(' ')); } };
    await Promise.all(want.map(n => /^(offer|line)/.test(n) ? (line = line.then(() => go(n))) : go(n)));
    await browser.close();
})();
