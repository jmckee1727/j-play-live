// ghost.js -- a finished game, small enough to send, that can be played against.
//
// A "run" is what one person did in one archived game: for every clue, whether
// they rang in, how long after the lights, and whether they were right; their
// Daily Double and Final Jeopardy! wagers as a share of what they could wager.
// Nothing they said or typed is in it. As text it is 123 characters, so it fits
// in a link: a friend who opens it plays the same game with that person at a
// podium, ringing in when they did and knowing what they knew.

var JPGhost = (function() {
    'use strict';
    const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    // One clue is 12 bits: 3 for what happened, 9 for the time in hundredths of a second (or the wager's share).
    const NONE = 0, RIGHT = 1, WRONG = 2, LATE = 3, RIGHT2 = 4, WRONG2 = 5, BET_RIGHT = 6, BET_WRONG = 7;
    const LENGTH = 123;           // a version digit, 60 clues, Final Jeopardy!
    function pack(code, n) { let v = code << 9 | Math.max(0, Math.min(511, Math.round(n) || 0)); return ABC[v >> 6] + ABC[v & 63]; }

    // run: { clues: { num: { right, t, again } | { late: true, t } | { bet: 0..1, right } }, fj: { bet, right } | null }
    function encode(run) {
        let out = '1';
        for (let n = 1; n <= 60; n++) {
            let c = run.clues[n];
            out += !c ? pack(NONE, 0) : c.bet != null ? pack(c.right ? BET_RIGHT : BET_WRONG, c.bet * 511) : c.late ? pack(LATE, c.t / 10) : pack(c.again ? (c.right ? RIGHT2 : WRONG2) : (c.right ? RIGHT : WRONG), c.t / 10);
        }
        return out + (run.fj ? pack(run.fj.right ? BET_RIGHT : BET_WRONG, run.fj.bet * 511) : pack(NONE, 0));
    }
    // Text from a link or the service: exactly the right shape, or null.
    function decode(s) {
        if (typeof s != 'string' || s.length != LENGTH || s[0] != '1' || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
        let run = { clues: { }, fj: null, right: 0, wrong: 0 };
        for (let n = 1; n <= 61; n++) {
            let v = ABC.indexOf(s[2 * n - 1]) << 6 | ABC.indexOf(s[2 * n]), code = v >> 9, x = v & 511, c = null;
            if (code == BET_RIGHT || code == BET_WRONG) c = { bet: x / 511, right: code == BET_RIGHT };
            else if (n == 61) { if (code != NONE) return null; }
            else if (code == LATE) c = { late: true, t: x * 10 };
            else if (code != NONE) c = { right: code == RIGHT || code == RIGHT2, t: x * 10, again: code >= RIGHT2 };
            if (!c) continue;
            if (!c.late) run[c.right ? 'right' : 'wrong']++;
            if (n == 61) run.fj = c; else run.clues[n] = c;
        }
        return run.right + run.wrong ? run : null;
    }

    // How often they were right, a little toward the middle for someone who hardly rang in.
    function accuracy(run) { return (run.right + 2) / (run.right + run.wrong + 3); }
    // A coin that lands the same way every time this clue of this run comes up.
    function coin(run, num) {
        let h = 2166136261, s = num + '|' + run.right + '|' + run.wrong + '|' + JSON.stringify(run.clues[num] || '') + JSON.stringify(run.fj);
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
        h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
        return (h >>> 0) / 4294967296;
    }
    // What they do on a clue now that the lights are on. missed: someone has already been wrong on it.
    // null: they stay quiet. Where somebody beat them to it that day, nobody knows what they'd have
    // said: how often they were right in the rest of the game decides.
    function ring(run, num, missed, windowMs) {
        let c = run.clues[num];
        if (!c || c.bet != null) return null;
        let t = Math.max(60, c.t);
        if (c.again && !missed) t = Math.max(t, windowMs * 0.6);          // that day they waited for somebody else's miss
        if (t >= windowMs) return null;
        return { t: t, right: c.late ? coin(run, num) < accuracy(run) : c.right };
    }
    // A Daily Double they land on: as they played it, if they found it that day.
    function dailyDouble(run, num, max) {
        let c = run.clues[num];
        if (c && c.bet != null) return { wager: Math.round(c.bet * max / 100) * 100, right: c.right };
        return { wager: null, right: c && !c.late ? c.right : coin(run, num) < accuracy(run) };
    }
    function final(run, score) {
        if (run.fj) return { wager: Math.min(score, Math.round(run.fj.bet * score)), right: run.fj.right };
        return { wager: null, right: coin(run, 61) < accuracy(run) };
    }
    return { encode: encode, decode: decode, ring: ring, dailyDouble: dailyDouble, final: final, accuracy: accuracy, LENGTH: LENGTH };
})();
