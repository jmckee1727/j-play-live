// The studio voice's client on a slow computer: how lines are cut into parts, the order they are made
// in, and that a line no longer wanted never plays.   node test/voice_lines_test.js
const fs = require('fs'), path = require('path');
let bad = 0; const ok = (n, c, i) => { if (!c) bad++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || i == null ? '' : ': ' + JSON.stringify(i))); };
const wait = ms => new Promise(r => setTimeout(r, ms));
global.localStorage = { getItem: () => null, setItem() { } };
global.JPClock = { paused: false, whenRunning: () => Promise.resolve() };
const played = [ ], made = [ ];
let speed = 1.2;
global.JPAudio = { context: () => ({ state: 'running', destination: { }, createBuffer: (c, n, rate) => ({ duration: n / rate, getChannelData: () => new Float32Array(n) }), createGain: () => ({ gain: { }, connect() { } }),
    createBufferSource: () => { const s = { connect: g => ({ connect() { } }), start() { played.push({ at: Date.now(), s: s.buffer.duration }); s.t = setTimeout(() => s.onended && s.onended(), s.buffer.duration * 100); }, stop() { clearTimeout(s.t); } }; return s; } }) };
// Everything ten times faster than life.
global.chrome = { runtime: { id: 'x', onMessage: { addListener() { } }, sendMessage: async m => {
    if (m.type == 'tts-ensure') return { ok: true, tabId: 1 };
    if (m.op == 'load') return { ok: true, device: 'wasm', dtype: 'q8' };
    if (m.op == 'recall') return { ok: true, found: m.items.filter(t => t == 'Correct.').map(t => clip(t)) };
    if (m.op == 'generate') { made.push(m.text); const c = clip(m.text); await wait(c.ms * speed / 10); return Object.assign({ ok: true, genMs: c.ms * speed }, c); }
    return { ok: true };
} } };
function clip(t) { const s = 0.8 + 0.07 * t.length, a = new Int16Array(24000 * s | 0); a.fill(900, 9600, a.length - 14400); return { text: t, rate: 24000, ms: s * 1000, pcm: Buffer.from(a.buffer).toString('base64') }; }
const N = new Function(fs.readFileSync(path.join(__dirname, '..', 'neural.js'), 'utf8') + '\nreturn JPNeural;')();
(async () => {
    const S = N.splitLine;
    ok('a clause at a time', S('And our returning champion, a park ranger from Duluth, Minnesota, whose cash winnings total $20,800 ... Mark Ellison!').join('|') == 'And our returning champion,|a park ranger from Duluth, Minnesota,|whose cash winnings total $20,800 ...|Mark Ellison!', S('And our returning champion, a park ranger from Duluth, Minnesota, whose cash winnings total $20,800 ... Mark Ellison!'));
    const texts = [ 'In the U.S. Senate, J. F. K. sat next to him.', 'Yes.', 'One, two, three', 'This "novel, of sorts," is by Woolf.', 'x'.repeat(200), 'It is 3,000 miles from New York to L.A. by air, more or less, depending on the route taken by the pilot that day' ];
    ok('no word is lost or moved', texts.every(t => S(t).join(' ') == t));
    ok('short lines stay whole', S('Yes, that\'s right.').length == 1 && S('Rivers of the World.').length == 1);
    await N.load('wasm');
    ok('no graphics chip: taken as slow until timed', N.slow);
    await N.keep([ 'Correct.', 'Right.' ], 'v', 1);
    let t0 = Date.now(); await N.speak('Correct.', { voice: 'v' });
    ok('a kept line plays at once, without the engine', !made.includes('Correct.') && played[0].at - t0 < 40, played[0].at - t0);
    ok('the silence in front of it is gone', played[0].s < 0.8 + 0.07 * 8 - 0.3, played[0].s);
    // Urgent first: something being prefetched gives way at the next part.
    made.length = 0; played.length = 0;
    N.prefetch([ 'A long line about rivers, which flow to the sea, and lakes, which do not go anywhere at all.' ], 'v', 1, 50);
    await wait(20); const p = N.speak('Needed now, right away please.', { voice: 'v' }); await p;
    ok('an urgent line waits for one part at most', made.indexOf('Needed now, right away please.') == 1, made);
    await wait(1500);
    // Skipped while still being made.
    played.length = 0; const a = N.speak('This one takes a while to make, and is skipped before it is ready.', { voice: 'v' }); await wait(60); N.stop();
    const b = N.speak('Correct.', { voice: 'v' });
    ok('a skipped line never plays', (await a) === false && (await b) === true); await wait(1200); ok('not even later', played.length == 1, played.length);
    speed = 0.2; for (let i = 0; i < 9; i++) await N.synth('Some line of a fair length, number ' + i, 'v', 1, 0);
    ok('timed as fast: lines are made whole again', !N.slow);
    console.log(bad ? bad + ' FAILED' : 'voice lines: ok'); process.exit(bad ? 1 : 0);
})();
