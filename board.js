// board.js -- original boards: play a board of your own clues, no J! Archive page needed.
//
// The game engine (archive.js + live.js) reads its game from a J! Archive page's
// layout. JPBoard.render() writes that same layout from a plain board object, so the
// whole engine (host voice, ring-in, spoken answers, Daily Doubles, the final round)
// plays clues that someone wrote themselves. board.html is the page that picks or
// builds a board and then loads the engine; test/harness.js (BOARD=...) plays one too.
//
// A board (JSON):
//   {
//     "title": "Family Night #1",            // shown in the top bar
//     "author": "Ann",                       // optional
//     "values": [200, 400, 600, 800, 1000],  // optional; the second round doubles them
//     "rounds": [                            // one or two rounds of up to 6 categories
//       { "categories": [
//           { "name": "RIVERS", "comment": "",        // comment: optional, read by the host
//             "clues": [ { "clue": "This river flows through Cairo", "answer": "the Nile" },
//                        { "clue": "...", "answer": "...", "dd": true },   // a Daily Double
//                        null, ... ] }                  // null: an empty square
//       ] }
//     ],
//     "final": { "category": "WORLD CAPITALS", "clue": "...", "answer": "Quito" }   // optional
//   }
// Answers follow the archive's convention: an optional leading part in parentheses
// ("(Alexander Graham) Bell") may be left out by the player.

var JPBoard = (function() {
    'use strict';

    const DEFAULT_VALUES = [ 200, 400, 600, 800, 1000 ];
    const MAX_TEXT = 600;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function(c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    // Clue text: plain text only (no links or markup), trimmed, one line.
    function text(s) { return esc(String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)); }
    function money(n) { return '$' + Number(n).toLocaleString('en-US'); }

    // Checks a board; returns { ok, errors: [...], clues: n }.
    function validate(b) {
        let errors = [ ], count = 0;
        if (!b || typeof b != 'object') return { ok: false, errors: [ 'The board is empty.' ], clues: 0 };
        if (!Array.isArray(b.rounds) || !b.rounds.length) errors.push('A board needs at least one round.');
        else if (b.rounds.length > 2) errors.push('A board has at most two rounds (the final round is separate).');
        let values = b.values || DEFAULT_VALUES;
        if (!Array.isArray(values) || values.length != 5 || values.some(function(v) { return !(+v > 0); }))
            errors.push('"values" must be five positive amounts.');
        (b.rounds || [ ]).slice(0, 2).forEach(function(r, ri) {
            let cats = (r && r.categories) || [ ];
            if (!cats.length || cats.length > 6) errors.push('Round ' + (ri + 1) + ' needs 1 to 6 categories.');
            let dds = 0;
            cats.forEach(function(c, ci) {
                if (!c || !String(c.name || '').trim()) errors.push('Round ' + (ri + 1) + ', category ' + (ci + 1) + ' has no name.');
                let clues = (c && c.clues) || [ ];
                if (clues.length > 5) errors.push('Round ' + (ri + 1) + ', "' + (c.name || '') + '" has more than 5 clues.');
                clues.forEach(function(q, qi) {
                    if (!q) return;
                    if (!String(q.clue || '').trim() || !String(q.answer || '').trim())
                        errors.push('Round ' + (ri + 1) + ', "' + (c.name || '') + '", clue ' + (qi + 1) + ' needs both a clue and an answer.');
                    else count++;
                    if (q.dd) dds++;
                });
            });
            if (dds > 2) errors.push('Round ' + (ri + 1) + ' has more than two Daily Doubles.');
        });
        if (b.final && (!String(b.final.clue || '').trim() || !String(b.final.answer || '').trim() || !String(b.final.category || '').trim()))
            errors.push('The final round needs a category, a clue and an answer.');
        if (!count) errors.push('The board has no clues.');
        return { ok: !errors.length, errors: errors, clues: count };
    }

    function categoryCell(name, comment) {
        return '<td class="category"><table><tr><td class="category_name">' + text(name) + '</td></tr>' +
               '<tr><td class="category_comments">' + text(comment) + '</td></tr></table></td>';
    }

    // One round's table in the archive's layout. letter: 'J' | 'DJ'. order: a counter object.
    function roundHtml(round, letter, values, mult, order) {
        let cats = round.categories.slice(0, 6);
        let html = '<table class="round"><tr>';
        for (let c = 0; c < 6; c++) html += cats[c] ? categoryCell(cats[c].name, cats[c].comment) : categoryCell('', '');
        html += '</tr>';
        for (let row = 1; row <= 5; row++) {
            html += '<tr>';
            for (let col = 1; col <= 6; col++) {
                let cat = cats[col - 1], q = cat && cat.clues ? cat.clues[row - 1] : null;
                if (!q || !String(q.clue || '').trim() || !String(q.answer || '').trim()) { html += '<td class="clue"></td>'; continue; }
                let id = 'clue_' + letter + '_' + col + '_' + row, value = values[row - 1] * mult;
                html += '<td class="clue"><table><tr><td><div><table class="clue_header"><tr>' +
                        '<td class="clue_unstuck" id="' + id + '_stuck">&nbsp;</td>' +
                        '<td class="' + (q.dd ? 'clue_value_daily_double' : 'clue_value') + '">' + (q.dd ? 'DD: ' : '') + money(value) + '</td>' +
                        '<td class="clue_order_number">' + (++order.n) + '</td>' +
                        '</tr></table></div></td></tr>' +
                        '<tr><td id="' + id + '" class="clue_text">' + text(q.clue) + '</td></tr>' +
                        '<tr><td id="' + id + '_r" class="clue_text" style="display:none;"><em class="correct_response">' + text(q.answer) + '</em><table width="100%"><tr></tr></table></td></tr>' +
                        '</table></td>';
            }
            html += '</tr>';
        }
        return html + '</table>';
    }

    // The board as archive-layout HTML (the inside of #content).
    function toHtml(b) {
        let values = (b.values || DEFAULT_VALUES).map(Number);
        let title = String(b.title || 'Original board').trim();
        let html = '<div id="game_title"><h1>' + text(title) + '</h1></div>' +
                   '<div id="game_comments">' + (b.author ? 'Board by ' + text(b.author) : '') + '</div>' +
                   // The engine wants three podium names; original boards have no broadcast contestants.
                   '<table id="jp-board-podiums" style="display:none"><tr>' +
                   '<td class="score_player_nickname">Contestant 1</td><td class="score_player_nickname">Contestant 2</td><td class="score_player_nickname">Contestant 3</td></tr></table>';
        let order = { n: 0 };
        html += '<div id="jeopardy_round"><h2>Round 1</h2>' + roundHtml(b.rounds[0], 'J', values, 1, order) + '</div>';
        order.n = 0;
        if (b.rounds[1]) html += '<div id="double_jeopardy_round"><h2>Round 2</h2>' + roundHtml(b.rounds[1], 'DJ', values, 2, order) + '</div>';
        else {
            // The final round's category is always the 13th category on the page: hold places 7-12.
            html += '<div style="display:none"><table><tr>';
            for (let i = 0; i < 6; i++) html += categoryCell('', '');
            html += '</tr></table></div>';
        }
        if (b.final) {
            html += '<div id="final_jeopardy_round"><h2>Final Round</h2><table class="final_round">' +
                    '<tr>' + categoryCell(b.final.category, b.final.comment) + '</tr>' +
                    '<tr><td class="clue"><table>' +
                    '<tr><td id="clue_FJ" class="clue_text">' + text(b.final.clue) + '</td></tr>' +
                    '<tr><td id="clue_FJ_r" class="clue_text" style="display:none;"><table width="100%"><tr></tr></table><em class="correct_response">' + text(b.final.answer) + '</em></td></tr>' +
                    '</table><var id="clue_FJ_stuck"></var></td></tr></table></div>';
        }
        return html;
    }

    // Writes the board into the page (before archive.js loads) and marks the page as an
    // original board, which live.js reads (no broadcast contestants, no online play).
    function render(b, doc) {
        doc = doc || document;
        let v = validate(b);
        if (!v.ok) throw new Error(v.errors.join(' '));
        let content = doc.getElementById('content');
        if (!content) { content = doc.createElement('div'); content.id = 'content'; doc.body.appendChild(content); }
        content.innerHTML = toHtml(b);
        doc.title = String(b.title || 'Original board').trim();
        (doc.defaultView || window).JP_CUSTOM_BOARD = { title: doc.title, author: b.author || '', clues: v.clues };
        return v;
    }

    // An empty board for the editor: n rounds of 6 categories x 5 clues.
    function blank(rounds) {
        let mk = function() { return { categories: [ 0, 1, 2, 3, 4, 5 ].map(function() { return { name: '', comment: '', clues: [ null, null, null, null, null ] }; }) }; };
        let b = { title: '', author: '', values: DEFAULT_VALUES.slice(), rounds: [ mk() ] };
        if (rounds == 2) b.rounds.push(mk());
        b.final = null;
        return b;
    }

    // Drops empty categories/clues an editor leaves behind, so a half-written board still plays.
    function tidy(b) {
        let out = JSON.parse(JSON.stringify(b));
        out.rounds = (out.rounds || [ ]).map(function(r) {
            let cats = (r.categories || [ ]).filter(function(c) { return c && (String(c.name || '').trim() || (c.clues || [ ]).some(function(q) { return q && String(q.clue || '').trim(); })); });
            cats.forEach(function(c) {
                if (!String(c.name || '').trim()) c.name = 'Category';
                c.clues = (c.clues || [ ]).map(function(q) { return q && String(q.clue || '').trim() && String(q.answer || '').trim() ? q : null; });
            });
            return { categories: cats };
        }).filter(function(r) { return r.categories.length; });
        if (out.final && !(String(out.final.clue || '').trim() && String(out.final.answer || '').trim())) out.final = null;
        if (out.final && !String(out.final.category || '').trim()) out.final.category = 'Final';
        return out;
    }

    return { validate: validate, toHtml: toHtml, render: render, blank: blank, tidy: tidy, DEFAULT_VALUES: DEFAULT_VALUES };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = JPBoard;

// vim: et sw=4
