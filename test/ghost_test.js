// Playing against a saved game (ghost.js): the text form, and then the real thing. One player's whole
// (short, made-up) game becomes a link; a second player opens it and plays with the first at a podium.
//   PW_CHROME=... node test/ghost_test.js
const fs = require('fs'), path = require('path');
const EXT = path.resolve(__dirname, '..'), manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const js = manifest.content_scripts.map(c => c.js || [ ]).flat(), css = manifest.content_scripts.map(c => c.css || [ ]).flat();
const GH = new Function(fs.readFileSync(path.join(EXT, 'ghost.js'), 'utf8') + '\nreturn JPGhost;')();
let bad = 0; const ok = (n, c, i) => { if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + n + (i == null ? '' : ' — ' + String(i).slice(0, 300))); };
const near = (a, b) => Math.abs(a - b) <= 6;
{
    const run = { clues: { 1: { right: true, t: 430 }, 2: { right: false, t: 1200 }, 7: { late: true, t: 900 }, 9: { right: true, t: 2100, again: true }, 30: { bet: 0.5, right: true }, 60: { right: true, t: 9000 } }, fj: { bet: 1, right: false } };
    const s = GH.encode(run), d = GH.decode(s);
    ok('123 characters, safe in a link', s.length == 123 && encodeURIComponent(s) == s);
    ok('comes back as it went', d && Object.keys(d.clues).join() == '1,2,7,9,30,60' && near(d.clues[1].t, 430) && !d.clues[2].right && d.clues[7].late && d.clues[9].again && Math.abs(d.clues[30].bet - 0.5) < 0.01 && d.fj.bet == 1 && !d.fj.right && d.clues[60].t == 5110);
    ok('junk is refused', [ '', null, 5, s.slice(1), s + 'A', '2' + s.slice(1), s.replace('A', '<'), '1' + 'A'.repeat(122), { length: 123 } ].every(x => GH.decode(x) === null));
    for (let i = 0; i < 3000; i++) { let r = '1'; while (r.length < 123) r += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[Math.random() * 64 | 0]; const x = GH.decode(r); if (x) for (let n = 1; n <= 60; n++) { const g = GH.ring(x, n, i % 2, 5000); if (g && !(g.t >= 60 && g.t < 5000 && typeof g.right == 'boolean')) { ok('any text is harmless', false, r); i = 3000; break; } const q = GH.dailyDouble(x, n, 2000), f = GH.final(x, 5000); if (q.wager > 2000 || f.wager > 5000) { ok('wagers stay possible', false, r); i = 3000; break; } } }
    ok('beaten to it that day: decided the same way every time', GH.ring(d, 7, false, 5000).right === GH.ring(d, 7, true, 5000).right);
    ok('waited for a miss that day: does not jump in first', GH.ring(d, 9, false, 5000).t == 3000 && near(GH.ring(d, 9, true, 5000).t, 2100));
}
(async () => {
    const { chromium } = require('playwright');
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox' ] });
    const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'short.html'), 'utf8');
    async function play(hash, style) {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage();
        page.on('pageerror', e => ok('page error ' + e.message, false));
        await page.route('**/*', r => /showgame/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: html }) : r.abort());
        await page.addInitScript(() => {
            window.chrome = { runtime: { id: 't', getURL: p => 'https://ext.test/' + p, sendMessage: async () => ({ ok: false }), onMessage: { addListener() { } } }, storage: { local: { get(k, cb) { cb({ }); }, set(o, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } }, onChanged: { addListener() { } } } };
            Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [ ], speak(u) { setTimeout(() => u.onend && u.onend(), 20); }, cancel() { }, pause() { }, resume() { }, addEventListener() { } } });
            window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
            localStorage.setItem('jpLiveSettings', JSON.stringify({ voiceEngine: 'system', earEngine: 'chrome', micMode: 'off', sfx: false, fjMusic: 'off', intro: false, readCategories: false, contestantVoices: false, contestantsOn: true, difficulty: 'custom', customMedian: 1400, customSpread: 0.4, settingsVersion: 6, autoAdvanceMs: 60, buzzWindowSeconds: 3, answerSeconds: 3, ddAnswerSeconds: 3, fjSeconds: 3 }));
        });
        await page.goto('https://j-archive.com/showgame.php?game_id=9537' + hash);
        for (const f of css) await page.addStyleTag({ content: fs.readFileSync(path.join(EXT, f), 'utf8') });
        await page.evaluate(cs => { for (const c of cs) (0, eval)(c); }, js.map(f => fs.readFileSync(path.join(EXT, f), 'utf8')));
        if (!hash) await page.click('#live_btn');
        await page.waitForSelector('.jp-start', { timeout: 10000 });
        const setup = await page.evaluate(() => ({ banner: (document.querySelector('.jp-challenge') || { }).textContent || '', podiums: [ ...document.querySelectorAll('.jp-pname') ].map(x => x.textContent) }));
        if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/' + style + '-setup.png' });
        await page.evaluate(style => {
            const q = s => document.querySelector(s), G = () => jpLiveDebug.state; let lit = null, wag = null, ans = null;
            window.__rings = { };
            setInterval(() => {
                const cells = [ ...document.querySelectorAll('.jp-cell.jp-pickable') ]; if (cells.length) cells[0].click();
                const l = q('.jp-clue.jp-lit'); if (l && l !== lit && style != 'quiet') { const n = Object.keys(G().played).length; if (n % 4 != 0) setTimeout(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })), n % 4 == 1 ? 250 : n % 4 == 2 ? 600 : n == 3 ? 1800 : 400); } lit = l;
                const w = q('.jp-wager'); if (w && w !== wag) { wag = w; w.value = Math.round(+w.max / 2); w.dispatchEvent(new Event('input', { bubbles: true })); q('.jp-ok').click(); }
                const i = q('.jp-answer.jp-show .jp-input'); if (i && !ans) { const s = G(), c = s.round == 'FJ' ? clues[61].correct_response : s.current && s.current.correct; i.value = Object.keys(s.played).length % 8 == 2 && s.round != 'FJ' ? 'banana bread' : 'what is ' + String(c || '').replace(/<[^>]+>/g, ''); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } ans = i;
            }, 30);
        }, style);
        await page.click('.jp-start');
        await page.waitForFunction(() => document.querySelector('.jp-again'), null, { timeout: 100000 });
        const out = await page.evaluate(() => { const G = jpLiveDebug.state; return { run: jpLiveDebug.myRun(), link: jpLiveDebug.challengeLink('Priya', { score: G.scores.You, coryat: 0 }), scores: G.scores, res: (G.cresults || [ ]).filter(r => r.who == 'Priya'), mine: G.results.map(r => ({ num: r.num, kind: r.kind, outcome: r.outcome, t: r.t, amount: r.amount, max: r.max })), late: G.late, result: (document.querySelector('.jp-challenge') || { }).textContent || '', others: G.recorded.others, places: G.recorded.place }; });
        if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/' + style + '-final.png' });
        await ctx.close();
        return Object.assign(out, { setup });
    }
    const a = await play('', 'plays');
    const run = GH.decode(a.run);
    ok('a finished game becomes a run', !!run, JSON.stringify(run && run.clues));
    ok('every response is in it, right or wrong, with its time', run && a.mine.every(r => r.kind == 'fj' ? run.fj.right == (r.outcome == 'right') : run.clues[r.num] && run.clues[r.num].right == (r.outcome == 'right') && (r.kind == 'dd' || near(run.clues[r.num].t, r.t))));
    const hash = '#jplive-challenge=' + encodeURIComponent(decodeURIComponent(a.link.split('#challenge=')[1].replace(/\+/g, ' ')).split('~').slice(1).join('~'));
    const [ b, c ] = await Promise.all([ play(hash, 'quiet'), play(hash, 'plays') ]);
    ok('the friend sees who it is', /Play against Priya/.test(b.setup.banner), b.setup.banner);
    ok('and a podium for them', b.setup.podiums.map(x => x.toLowerCase()).includes('priya') && b.setup.podiums.length == 5, b.setup.podiums.join());
    const want = Object.entries(run.clues).filter(([ n, c ]) => c.bet == null && !c.late), got = b.res.filter(r => !r.dd);
    ok('they ring in on what they rang in on that day', got.length >= Math.min(3, want.length - 2) && got.every(r => run.clues[r.num]), got.length + ' of ' + Object.keys(run.clues).length);
    ok('and are right where they were right', got.every(r => run.clues[r.num].late || run.clues[r.num].right == r.right));
    ok('the final screen says how it went', /(beat|still has you|tie with)/.test(b.result) && b.result.includes('Priya'), b.result);
    ok('the saved score counts them as an opponent', b.others.some(o => o.name == 'Priya' && o.saved && o.score == b.scores.Priya));
    ok('two that play alike: a whole game, no errors', c.scores.Priya != null && /Priya/.test(c.result), JSON.stringify(c.scores));
    await browser.close();
    console.log(bad ? bad + ' FAILED' : 'saved games: ok'); process.exit(bad ? 1 : 0);
})().catch(e => { console.log('FAIL', e.message.split('\n')[0]); process.exit(1); });
