// daily.js -- today's game: one short game a day (the first round and the final), the same for
// everyone who plays that day, and a result to share that gives nothing away. The date alone picks the game, so there is nothing to ask a
// server; what you did with it stays in the extension's own storage on this computer.
var JPDaily = (function() {
    const KEY = 'jpLiveDaily', FIRST_DAY = '2027-01-01';      // the day of game 1
    // The archive games the pick is made from. The step has no factor in common with the count, so no
    // game comes back until all of them have had their day (almost seven years).
    const FROM = 7000, COUNT = 2500, STEP = 1489, OFFSET = 611;
    const TRIES = 12;       // a game the archive has only in part is passed over for the one after it
    const ENOUGH = 27;      // of the first round's 30 clues; a few left on the board at the end are normal

    function pad(n) { return String(n).padStart(2, '0'); }
    function dayKey(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
    function dayCount(key) { let p = String(key).split('-').map(Number); return Math.round(Date.UTC(p[0], p[1] - 1, p[2]) / 864e5); }
    // 1 on the first day. A clock set to before that still gets a game.
    function number(key) { return dayCount(key || dayKey()) - dayCount(FIRST_DAY) + 1; }
    function mod(a, n) { return ((a % n) + n) % n; }
    // The game for a day; attempts 1, 2, ... are the ones to fall back on, in the same order for everyone.
    function gameFor(key, attempt) { return FROM + mod((number(key) - 1) * STEP + OFFSET + (attempt || 0), COUNT); }
    function attemptOf(key, id) { for (let i = 0; i < TRIES; i++) if (gameFor(key, i) == +id) return i; return -1; }
    // Enough of a game to play? parts, as found on its page: { clues, people, final }.
    function complete(parts) { return parts.clues >= ENOUGH && parts.people == 3 && !!parts.final; }

    // ---- kept on this computer: { game: { day: id }, done: { day: result } } ----
    let store = null; try { store = chrome.storage.local; } catch (e) { }
    function read(cb) {
        let fit = function(v) { v = v || { }; cb({ game: Object.assign({ }, v.game), done: Object.assign({ }, v.done) }); };
        if (store) { store.get([ KEY ], function(r) { fit(r && r[KEY]); }); return; }
        let v = null; try { v = JSON.parse(localStorage.getItem(KEY)); } catch (e) { }
        fit(v);
    }
    function write(v, cb) {
        for (let part of [ v.game, v.done ]) for (let k of Object.keys(part).sort().slice(0, -400)) delete part[k];
        if (store) { let o = { }; o[KEY] = v; store.set(o, function() { if (cb) cb(); }); return; }
        try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { }
        if (cb) cb();
    }
    // The game that turned out to be the day's, so the links go straight to it.
    function settle(key, id, cb) { read(function(v) { if (v.game[key] == +id) { if (cb) cb(); return; } v.game[key] = +id; write(v, cb); }); }
    // The first finish of the day is the one that counts. A call corrected afterwards belongs to that same run.
    function finish(key, res, cb) {
        read(function(v) {
            let old = v.done[key], mine = !old || old.run == res.run;
            if (!mine || JSON.stringify(old) == JSON.stringify(res)) { cb(v, mine); return; }
            v.done[key] = res; write(v, function() { cb(v, true); });
        });
    }
    // Daily games in a row, up to today, or to yesterday while today's is still to play.
    function streak(done, key) {
        let have = { }, n = 0, d = dayCount(key || dayKey());
        for (let k in done) if (/^\d{4}-\d{2}-\d{2}$/.test(k)) have[dayCount(k)] = true;
        if (!have[d]) d--;
        while (have[d]) { n++; d--; }
        return n;
    }

    // ---- the result to share: the money, and a mark for each of your answers in order. ----
    // Never a category, a clue, an answer, or which show it was.
    function money(n) { return (n < 0 ? '-$' : '$') + String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
    // recs: [ { round: 'J' | 'DJ' | 'FJ', outcome: 'right' | 'wrong' | 'none' } ]. Two shapes as well as two colors.
    function marks(recs, round) {
        return recs.filter(function(r) { return r.round == round && r.outcome != 'none'; }).map(function(r) { return r.outcome == 'right' ? '\u{1F7E9}' : '\u274C'; }).join('');
    }
    const PLACES = [ '', 'won', 'came 2nd', 'came 3rd', 'came 4th' ];
    function name(key) { let n = number(key); return n > 0 ? 'Daily game #' + n : 'Daily game'; }
    // res: { run, score, place, of, level, one, two, fin }
    function rows(res) { return [ [ res.two ? 'Round 1' : 'Round', res.one ], [ 'Round 2', res.two ], [ 'Final', res.fin ] ].filter(function(r) { return r[1]; }).map(function(r) { return r[0] + ' ' + r[1]; }); }
    function shareText(key, res, link) {
        return [ 'J-Play Live ' + name(key).toLowerCase(), money(res.score) + (res.of > 1 && PLACES[res.place] ? ', ' + PLACES[res.place] : '') + (res.level ? ' (' + res.level + ')' : '') ]
            .concat(rows(res), link).join('\n');
    }

    return { here: '', TRIES: TRIES, COUNT: COUNT, FROM: FROM, dayKey: dayKey, number: number, name: name, gameFor: gameFor, attemptOf: attemptOf, complete: complete,
        read: read, settle: settle, finish: finish, streak: streak, money: money, marks: marks, rows: rows, shareText: shareText };
})();
if (typeof module !== 'undefined') module.exports = JPDaily;
