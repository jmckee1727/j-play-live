// What another player's computer sends is cut down to the kinds of value the game expects.
// node test/messages_test.js
const fs = require('fs'), vm = require('vm'), path = require('path');
const ctx = vm.createContext({ console, setTimeout, clearTimeout, setInterval, clearInterval, Promise, Date, Math, JSON, isFinite, Object, Array, String, window: { } });
const JPOnline = vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'online.js'), 'utf8') + '\n;window.JPOnline', ctx);
const clean = JPOnline.cleanMessage;
let bad = 0;
const ok = (n, c, info) => { console.log((c ? 'ok     ' : 'FAILED ') + n + (c ? '' : ': ' + JSON.stringify(info))); if (!c) bad++; };
const same = (a, b) => JSON.stringify(a) == JSON.stringify(b);
const src = fs.readFileSync(path.join(__dirname, '..', 'live.js'), 'utf8');
const sent = [ ...new Set([ ...src.matchAll(/JPOnline\.send\('(\w+)'/g) ].map(m => m[1])) ];
ok('every message the game sends is known (' + sent.length + ')', sent.every(t => clean({ t, from: 'a' })), sent.filter(t => !clean({ t, from: 'a' })));
const real = [
    { t: 'startclue', num: 7, round: 'DJ', control: 'Ann', seq: 3 }, { t: 'pick', num: 7, round: 'J' },
    { t: 'buzzwin', num: 7, attempt: 1, type: 'contestant', who: 'Ken', right: false, off: 210, times: [ { who: 'Ann', off: 300 } ] },
    { t: 'response', num: 7, attempt: 1, typed: 'the nile', phrases: [ [ 'what is the nile', 'the nile' ] ], interim: '' },
    { t: 'fjanswer', got: { typed: 'x', phrases: [ ], interim: 'y' } }, { t: 'fjanswer', forced: true, who: 'Ann', got: { typed: '', phrases: [ ], interim: '' } },
    { t: 'scores', num: 7, seq: 9, scores: { Ann: -200, 'Bob 2': 1400 } },
    { t: 'finished', deltas: { 'id-1': { before: 1200, after: 1216, delta: 16 } }, scores: { Ann: 1 }, verdicts: [ { vid: 'fj:Ann', outcome: 'right', yes: 2, no: 0, of: 2, want: 'right' } ] },
    { t: 'interlude', id: 2, kind: 'vote', vid: '7:Ann', who: 'Ann', want: 'right', said: 'a <b>', correct: 'c', label: 'l', caller: 'id-1' },
    { t: 'interlude_end', id: 2, control: 'Ann', scores: { Ann: 5 }, seq: 4 }, { t: 'countdown', left: 3 }, { t: 'abort', reason: 'why' }, { t: 'ballot', vid: 'v', yes: true },
    { t: 'state', to: 'id-1', stage: 'play', round: 'DJ', control: 'Ann', scores: { Ann: -200, 'Bob 2': 1400 }, played: [ 1, 2, 31 ], last: 31, sseq: 9, cseq: 3, iseq: 1, names: [ 'Ann', 'Bob 2' ], hs: { Ann: { b: 2, s: 0 } }, voted: [ '7:Ann' ],
      recs: [ { id: 0, k: 'clue', n: 1, w: 'Ann', a: 200, o: 'right', s: 'the nile' } ], crecs: [ { w: 'Ken', n: 2, y: false, d: false } ], traj: [ [ 1, 200, 0 ] ] },
    { t: 'replay', since: { 'id-1': 12 } }, { t: 'pong', to: 'id-1', t0: 5, th: 6 }, { t: 'lights', num: 7, attempt: 1, at: 99 }, { t: 'left' },
];
for (const m of real) { const p = Object.assign({ }, m, { from: 'host', n: 4, ts: 5 }), c = clean(p); ok('a proper ' + m.t + ' comes through whole', c && Object.keys(p).every(k => same(c[k], p[k])), c); }
const M = '<b>x</b>', junk = [ M, { a: M }, [ M ], null, true, NaN, 1e999, { __proto__: { x: 1 } } ];
const numbers = /^(played|sseq|cseq|iseq|last|num|attempt|seq|id|n|ts|at|off|rtt|amount|before|after|delta|yes|no|of|left|seconds|t0|th|right|forced)$/;
let leaks = [ ];
(function walk() {
    for (const m of real.concat(sent.map(t => ({ t })))) for (const j of junk) {
        const p = { t: m.t, from: 'host', n: j }; for (const k of [ 'num', 'attempt', 'seq', 'id', 'at', 'off', 'rtt', 'amount', 'yes', 'no', 'of', 'left', 'seconds', 't0', 'th', 'right', 'who', 'control', 'said', 'typed', 'other' ]) p[k] = j;
        p.scores = { Ann: j }; p.deltas = { a: { before: j, after: j, delta: j } }; p.times = [ { who: 'Ann', off: j } ]; p.since = { a: j }; p.played = [ j ]; p.traj = [ [ j, j ], j ]; p.recs = [ { id: j, n: j, a: j } ]; p.crecs = [ { n: j, y: j } ]; p.hs = { Ann: { b: j, s: j } };
        const c = clean(p);
        (function look(o, k) { if (o && typeof o == 'object') { for (const q in o) look(o[q], q); } else if ((numbers.test(k) || k == 'Ann') && typeof o != 'number' && typeof o != 'boolean') leaks.push([ m.t, k, o ]); else if (k == 'other') leaks.push([ m.t, k ]); })(c, '');
    }
})();
ok('text never comes through where a number belongs, and unknown fields are left out', !leaks.length, leaks.slice(0, 5));
ok('long text is cut short', clean({ t: 'response', from: 'a', typed: 'x'.repeat(9999) }).typed.length <= 400);
ok('only the host can hand the game over', (() => { const c2 = vm.createContext({ console, setTimeout, clearTimeout, window: { } }); return /'state'/.test(fs.readFileSync(path.join(__dirname, '..', 'online.js'), 'utf8').match(/const HOST_ONLY = [^\n]+/)[0]); })());
ok('a message of an unknown kind is ignored', clean({ t: 'constructor', from: 'a' }) === null && clean({ t: 'nope', from: 'a' }) === null && clean('x') === null && clean({ t: 'left' }) === null);
process.exit(bad ? 1 : 0);
