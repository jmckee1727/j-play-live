// tryit.js -- one clue to try, on the install page and on the page that opens after installing:
// the host "reads", the lights come on, you ring in and answer. It teaches the one rule nobody
// guesses (wait for the lights). The clues are made up for this page; nothing is loaded or sent.
(function() {
    'use strict';
    const CLUES = [
        { cat: 'In the kitchen', value: 200, text: 'Basil, pine nuts, garlic, olive oil and Parmesan go into this green sauce from Genoa', answer: 'pesto', ok: /\bpesto\b/i },
        { cat: 'World capitals', value: 400, text: 'This capital of Kenya has a national park inside its city limits', answer: 'Nairobi', ok: /\bna[iy]?r[oa]b[iy]\b/i },
        { cat: 'By the numbers', value: 600, text: 'It\'s the only even prime number', answer: 'two', ok: /\b(two|2)\b/i },
    ];
    const box = document.getElementById('tryit'); if (!box) return;
    const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let i = 0, score = 0, phase = 'idle', timers = [ ], lockedUntil = 0;
    const $ = function(s) { return box.querySelector(s); };
    const later = function(f, ms) { timers.push(setTimeout(f, ms)); };
    const clear = function() { timers.forEach(clearTimeout); timers = [ ]; };
    const say = function(html) { $('.try-say').innerHTML = html; };
    const lights = function(c) { box.classList.remove('lit', 'locked'); if (c) box.classList.add(c); };

    function draw() {
        const c = CLUES[i];
        box.innerHTML = '<div class="try-cat"></div><div class="try-text"></div><div class="try-say" role="status" aria-live="polite"></div>';
        $('.try-cat').innerHTML = c.cat + '<b>$' + c.value + '</b>';
        $('.try-text').innerHTML = c.text.split(' ').map(function(w) { return '<span>' + w + '</span>'; }).join(' ');
        lights();
    }
    function idle() { clear(); phase = 'idle'; draw(); say('<button type="button" class="btn try-go">Try a clue</button>'); $('.try-go').onclick = function(e) { e.stopPropagation(); box.focus({ preventScroll: true }); read(); }; }
    function read() {
        clear(); draw(); phase = 'reading';
        say('Wait for the lights.');
        const words = box.querySelectorAll('.try-text span'), step = 270;
        words.forEach(function(w, n) { if (calm) w.classList.add('on'); else later(function() { w.classList.add('on'); }, 200 + n * step); });
        later(open, 200 + words.length * step + 250);
    }
    function open() {
        const wait = lockedUntil - Date.now();
        if (wait > 0) { later(open, wait); return; }
        phase = 'open'; lights('lit');
        say('Now! Press <kbd>Space</kbd> or click.');
        later(function() { phase = 'done'; lights(); say('Time ran out. It was ' + CLUES[i].answer + '. ' + next()); bindNext(); }, 6000);
    }
    function ring() {
        if (phase == 'reading') {      // too early: locked out for a moment, as in the game
            lockedUntil = Date.now() + 700; lights('locked'); say('<span class="bad">Too early.</span> Wait for the lights.');
            later(function() { if (phase == 'reading') lights(); }, 500);
        } else if (phase == 'open') {
            clear(); phase = 'answer'; lights();
            say('<input type="text" aria-label="Your answer" placeholder="Your answer" autocomplete="off" autocapitalize="off" spellcheck="false"><button type="button" class="btn">Answer</button>');
            const inp = $('input'), go = function() { if (phase == 'answer') judge(inp.value); };
            inp.focus({ preventScroll: true });
            inp.onkeydown = function(e) { e.stopPropagation(); if (e.key == 'Enter') { e.preventDefault(); go(); } };
            $('.try-say .btn').onclick = function(e) { e.stopPropagation(); go(); };
        }
    }
    function judge(said) {
        const c = CLUES[i], right = c.ok.test(said); phase = 'done'; score += right ? c.value : -c.value;
        say((right ? '<span class="good">Right.</span>' : '<span class="bad">No, it\'s ' + c.answer + '.</span>') + ' You have ' + (score < 0 ? '-$' : '$') + Math.abs(score) + '. ' + next()); bindNext();
    }
    function next() { return '<button type="button" class="btn">' + (i < CLUES.length - 1 ? 'Next clue' : 'Again') + '</button>'; }
    function bindNext() { const b = $('.try-say .btn'); b.onclick = function(e) { e.stopPropagation(); if (i < CLUES.length - 1) i++; else { i = 0; score = 0; } box.focus({ preventScroll: true }); read(); }; b.focus({ preventScroll: true }); }

    box.tabIndex = 0; box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Try a clue');
    box.addEventListener('mousedown', function(e) { if (!e.target.closest('button, input')) { if (phase == 'idle') return; e.preventDefault(); ring(); } });
    // Space rings in while a clue is on, wherever the focus is, unless it's on something Space already works.
    document.addEventListener('keydown', function(e) {
        if (e.key != ' ' || (phase != 'reading' && phase != 'open')) return;
        if (e.target.closest && e.target.closest('input, textarea, select, a, summary, button')) return;
        e.preventDefault(); if (!e.repeat) ring();
    });
    idle();
})();
