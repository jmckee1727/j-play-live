// Writes test/fixtures/synthetic.html: a made-up game in the J! Archive page layout, so the
// harness and the screenshots run where j-archive.com can't be reached. Every clue and
// contestant here is invented for the tests; nothing comes from the archive.
//   node test/make_fixture.js && FIXTURE=synthetic node test/harness.js
// Also writes stress.html, whose names, clues and pictures are hard to fit on a screen (test/play_looks.js), and
// short.html, the same game with one row in each round (12 clues and Final), for the online tests.
const fs = require('fs'), path = require('path');
const NAMES = [ 'Mark', 'Holly', 'Dev' ];   // podium order, left to right
const BIOS = [
    'Mark Ellison, a park ranger from Duluth, Minnesota (whose 1-day cash winnings total $20,800)',
    'Holly Barrow, a pastry chef from Macon, Georgia',
    'Dev Anand Rao, a high school band director from Reno, Nevada',
];
const CATS = [
    { name: 'RIVERS OF THE WORLD', clues: [
        [ 'It flows north through Khartoum & Cairo before reaching the Mediterranean', 'the Nile' ],
        [ 'London, Oxford & Reading all sit on this English river', 'the Thames' ],
        [ 'By volume of water, no river on Earth comes close to this one that crosses Brazil', 'the Amazon' ],
        [ 'This river passes through 4 national capitals: Vienna, Bratislava, Budapest & Belgrade', 'the Danube' ],
        [ 'It rises in Tibet, passes through Laos & Cambodia, and fans out in a delta in southern Vietnam', 'the Mekong' ] ] },
    { name: 'IN THE KITCHEN', clues: [
        [ 'Whipped egg whites & sugar, baked until crisp, make this pie topping', 'meringue' ],
        [ 'Basil, pine nuts, garlic, olive oil & Parmesan go into this green sauce from Genoa', 'pesto' ],
        [ 'To cook pasta to this Italian phrase means "to the tooth"', 'al dente' ],
        [ 'It\'s the French term for having every ingredient measured & ready before you begin', 'mise en place' ],
        [ 'This reaction between amino acids & sugars browns your toast & your steak', 'the Maillard reaction' ] ] },
    { name: '"C" IN SCIENCE', comments: '(Host: Each response starts with that letter.)', clues: [
        [ 'Diamond & graphite are both forms of this element', 'carbon' ],
        [ 'Plants make their own food thanks to this green pigment', 'chlorophyll' ],
        [ 'It\'s the outermost layer of the Sun, seen best during a total eclipse', 'the corona' ],
        [ 'This Polish astronomer put the Sun at the center in 1543', '(Nicolaus) Copernicus' ],
        [ 'From the Greek for "color", these structures in a cell\'s nucleus carry its DNA', 'chromosomes' ] ] },
    { name: 'SHAKESPEARE', clues: [
        [ '"To be, or not to be" is this prince\'s question', 'Hamlet' ],
        [ 'Star-crossed lovers from Verona share the title of this tragedy', 'Romeo and Juliet' ],
        [ 'Three witches greet this Scottish general on a heath', 'Macbeth' ],
        [ 'Prospero, a duke turned magician, rules an island in this late play', 'The Tempest' ],
        [ 'Iago\'s whispers turn this Moorish general against his wife Desdemona', 'Othello' ] ] },
    { name: 'BY THE NUMBERS', clues: [
        [ 'The number of sides on a stop sign', 'eight' ],
        [ 'It\'s the only even prime number', 'two' ],
        [ 'The number of keys on a standard piano', '88' ],
        [ 'A gross is this many, or 12 dozen', '144' ],
        [ 'In Roman numerals, it\'s what CDXLIV works out to', '444' ] ] },
    { name: 'WORLD CAPITALS', clues: [
        [ 'The Acropolis looks down on this capital', 'Athens' ],
        [ 'This capital of Kenya has a national park inside its city limits', 'Nairobi' ],
        [ 'It sits higher than any other seat of government, over 11,000 feet up in Bolivia', 'La Paz' ],
        [ 'This South American capital\'s name comes from a phrase about fair winds', 'Buenos Aires' ],
        [ 'Formerly Frunze, it\'s the capital of Kyrgyzstan', 'Bishkek' ] ] },
];
// The hard cases for the screens: long names and notes, very long clues and words, pictures there and missing.
const link = (f, t) => '<a href="https://j-archive.com/media/' + f + '" target="_blank">' + t + '</a>';
const STRESS = CATS.map((c, i) => ({ name: [ '19TH CENTURY PRESIDENTS & THE VICE PRESIDENTS WHO FOLLOWED THEM', 'COUNTRIES THAT BORDER EXACTLY ONE OTHER COUNTRY', 'ANTIDISESTABLISHMENTARIANISM', 'BEFORE, DURING & AFTER', '"IN" & "OUT"', 'POTPOURRI' ][i],
    comments: [ '', '', '(Host: You\'ll have to tell us what the long word means.)', '(Host: Three overlapping things in every response, & all three must be there, in order.)', '', '' ][i],
    clues: c.clues.map((q, r) => r ? q : [
        [ 'Born in a log cabin in 1809, this president read borrowed books by firelight, split rails, ran a store that failed, taught himself the law & led the country through its Civil War', '(Abraham) Lincoln' ],
        [ 'On November 28, 1520, after 38 days of cold, hunger & a mutiny, 3 of his 5 ships came out of the strait that is now named for him, into an ocean so quiet he called it "Pacific"; he would not live to finish the trip around the world, but 18 of his sailors, on a ship called the Victoria, did', '(Ferdinand) Magellan' ],
        [ 'Pneumonoultramicroscopicsilicovolcanoconiosis is a disease of these', 'the lungs' ],
        [ link('wide.jpg', 'Seen here') + ', it\'s the shape a compass draws, & the ancient Greeks tried in vain to turn it into a square', 'a circle', true ],
        [ 'This tower is ' + link('tall.jpg', 'seen here') + ' at noon', 'the Eiffel Tower', true ],
        [ 'The sailor ' + link('gone.jpg', 'seen here') + ' gave his name to a continent', '(Amerigo) Vespucci', true ] ][i]) }));
function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
let count = 0;
// Who responded, cycling through the shapes the archive records: one right, a rebound, nobody.
function outcome(i) {
    const a = NAMES[i % 3], b = NAMES[(i + 1) % 3];
    if (i % 7 == 3) return { wrong: [ a ], right: [ b ] };
    if (i % 11 == 5) return { wrong: [ ], right: [ ] };
    return { wrong: [ ], right: [ a ] };
}
function td(cls, text) { return '<td class="' + cls + '">' + text + '</td>'; }
function round(letter, mult, dds, rows, from) {
    from = from || CATS;
    const cats = letter == 'J' ? from : from.slice().reverse();
    let h = '<table class="round"><tr>', order = 0;
    for (const c of cats) h += '<td class="category"><table><tr>' + td('category_name', esc(c.name)) + '</tr><tr>' + td('category_comments', c.comments || '') + '</tr></table></td>';
    h += '</tr>';
    for (let row = 1; row <= rows; row++) {
        h += '<tr>';
        for (let col = 1; col <= 6; col++) {
            const q = cats[col - 1].clues[row - 1], id = 'clue_' + letter + '_' + col + '_' + row, dd = dds.indexOf(col + '_' + row) >= 0, o = outcome(count++);
            if (dd) { o.right = [ o.right[0] || NAMES[0] ]; o.wrong = [ ]; }
            const value = '$' + (row * 200 * mult).toLocaleString('en-US');
            const cells = o.wrong.map(w => td('wrong', w)).join('') + (o.right.length ? o.right.map(r => td('right', r)).join('') : td('wrong', 'Triple Stumper'));
            const said = o.wrong.map(w => '(' + w + ': What is something else?)<br>').join('') || (o.right.length ? '' : '...<br>');
            h += '<td class="clue"><table><tr><td><div><table class="clue_header"><tr><td class="clue_unstuck" id="' + id + '_stuck">&nbsp;</td>' +
                td(dd ? 'clue_value_daily_double' : 'clue_value', (dd ? 'DD: ' : '') + value) + td('clue_order_number', '<a href="#">' + (++order) + '</a>') + '</tr></table></div></td></tr>' +
                '<tr><td id="' + id + '" class="clue_text">' + (q[2] ? q[0] : esc(q[0])) + '</td></tr>' +
                '<tr><td id="' + id + '_r" class="clue_text" style="display:none;">' + said + '<em class="correct_response">' + esc(q[1]) + '</em><br><br><table width="100%"><tr>' + cells + '</tr></table></td></tr></table></td>';
        }
        h += '</tr>';
    }
    return h + '</table>';
}
function final(rows) {
    return rows.map(r => '<tr>' + td(r[1], r[0]) + '<td rowspan="2" valign="top">' + r[2] + '</td></tr><tr><td>' + r[3] + '</td></tr>').join('');
}
const page = (rows, ddJ, ddDJ, from) => '<!DOCTYPE html><html><head><meta charset="utf-8"><title>J! Archive - Show #9999, aired 2026-12-01</title></head><body><div id="content">' +
    '<div id="game_title"><h1>Show #9999 - Tuesday, December 1, 2026</h1></div><div id="game_comments"></div>' +
    '<table><tr><td><a href="showgame.php?game_id=9536">[&lt;&lt; previous game]</a></td><td><a href="showgame.php?game_id=9538">[next game &gt;&gt;]</a></td></tr></table>' +
    '<div id="contestants">' + BIOS.slice().reverse().map(b => '<p class="contestants">' + b + '</p>').join('') + '</div>' +
    '<div id="jeopardy_round"><h2>Jeopardy! Round</h2>' + round('J', 1, ddJ, rows, from) + '<table><tr>' + NAMES.map(n => td('score_player_nickname', n)).join('') + '</tr></table></div>' +
    '<div id="double_jeopardy_round"><h2>Double Jeopardy! Round</h2>' + round('DJ', 2, ddDJ, rows, from) + '</div>' +
    '<div id="final_jeopardy_round"><h2>Final Jeopardy! Round</h2><table class="final_round"><tr><td class="category"><div><table><tr>' + td('category_name', 'FAMOUS SHIPS') + '</tr><tr>' + td('category_comments', '') + '</tr></table></div></td></tr>' +
    '<tr><td class="clue"><table><tr><td id="clue_FJ" class="clue_text">In 1620 its 102 passengers signed a compact aboard this ship before going ashore</td></tr>' +
    '<tr><td id="clue_FJ_r" class="clue_text" style="display:none;"><table width="100%">' +
    final([ [ 'Dev', 'wrong', 'What is the Speedwell?', '$3,000' ], [ 'Holly', 'right', 'What is the Mayflower?', '$5,000' ], [ 'Mark', 'right', 'What is the Mayflower?', '$6,200' ] ]) +
    '</table><em class="correct_response">the Mayflower</em></td></tr></table><var id="clue_FJ_stuck"></var></td></tr></table></div>' +
    '</div></body></html>';
fs.mkdirSync(path.join(__dirname, 'fixtures'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'fixtures', 'synthetic.html'), page(5, [ '4_4' ], [ '2_4', '5_3' ]));
count = 0;
fs.writeFileSync(path.join(__dirname, 'fixtures', 'short.html'), page(1, [ ], [ '3_1' ]));
count = 0;
fs.writeFileSync(path.join(__dirname, 'fixtures', 'stress.html'), page(5, [ '4_4' ], [ '2_4', '5_3' ], STRESS));
console.log('wrote fixtures/synthetic.html, short.html and stress.html');
