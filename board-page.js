// board-page.js -- the Original boards page (board.html): pick, make, open and play
// boards of your own clues. Boards are kept in the extension's storage on this computer.
//
// Playing: the board goes to sessionStorage, the page reloads with ?play=1, board.js
// writes the board in the archive's layout, and the game's own scripts load on top,
// exactly as they do on a J! Archive page.
(function() {
    'use strict';

    const KEY = 'jpBoards';          // chrome.storage.local: { id: { board, saved } }
    const PLAY_KEY = 'jpBoardPlay';  // sessionStorage: the board to play after the reload
    const ENGINE = [ 'archive.js', 'clock.js', 'audio.js', 'judge.js', 'wagers.js', 'interpret.js', 'reader.js', 'names.js', 'neural.js', 'ear.js', 'live.js' ];
    const STARTER = 'boards/starter-general.json';
    const $ = function(id) { return document.getElementById(id); };
    let editing = null;   // { id, board }

    // ---- storage ------------------------------------------------------------------
    function hasStorage() { return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local; }
    function loadAll() {
        return new Promise(function(res) {
            if (!hasStorage()) { try { res(JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { res({ }); } return; }
            chrome.storage.local.get([ KEY ], function(o) { res((o && o[KEY]) || { }); });
        });
    }
    function saveAll(all) {
        return new Promise(function(res) {
            if (!hasStorage()) { localStorage.setItem(KEY, JSON.stringify(all)); res(); return; }
            let o = { }; o[KEY] = all; chrome.storage.local.set(o, res);
        });
    }
    function newId() { return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

    // ---- play -----------------------------------------------------------------------
    function play(board) {
        let b = JPBoard.tidy(board), v = JPBoard.validate(b);
        if (!v.ok) throw new Error(v.errors.join('\n'));
        sessionStorage.setItem(PLAY_KEY, JSON.stringify(b));
        location.href = 'board.html?play=1';
    }
    function loadScript(src) {
        return new Promise(function(res, rej) {
            let s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function() { rej(new Error('could not load ' + src)); };
            document.body.appendChild(s);
        });
    }
    function loadCss(href) { let l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l); }
    async function startPlay() {
        let board;
        try { board = JSON.parse(sessionStorage.getItem(PLAY_KEY) || 'null'); } catch (e) { board = null; }
        if (!board) { location.replace('board.html'); return; }
        document.body.classList.add('jpb-playing');
        let content = $('content'); content.hidden = false;
        JPBoard.render(board);
        loadCss('stylecontent.css'); loadCss('live.css');
        for (let f of ENGINE) await loadScript(f);
        let back = document.createElement('a');
        back.href = 'board.html'; back.textContent = '← Boards'; back.className = 'jpb-backlink';
        back.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:1;color:#0a2a8a;font:14px sans-serif';
        document.body.appendChild(back);
        // archive.js builds the Play Live button on load: open the game's setup at once.
        for (let i = 0; i < 50; i++) {
            let btn = $('live_btn');
            if (btn) { btn.click(); return; }
            await new Promise(function(r) { setTimeout(r, 100); });
        }
    }

    // ---- home -----------------------------------------------------------------------
    function showError(el, msg) { el.textContent = msg || ''; el.hidden = !msg; }
    function clueCount(b) { return JPBoard.validate(JPBoard.tidy(b)).clues; }
    async function renderList() {
        let all = await loadAll(), ids = Object.keys(all).sort(function(a, b) { return (all[b].saved || 0) - (all[a].saved || 0); });
        let ul = $('jpb-list'); ul.textContent = '';
        $('jpb-list-empty').hidden = ids.length > 0;
        ids.forEach(function(id) {
            let e = all[id], li = document.createElement('li');
            let name = document.createElement('span'); name.className = 'jpb-name'; name.textContent = e.board.title || 'Untitled board';
            let meta = document.createElement('span'); meta.className = 'jpb-meta';
            meta.textContent = clueCount(e.board) + ' clues' + (e.board.author ? ' · by ' + e.board.author : '');
            li.appendChild(name); li.appendChild(meta);
            [ [ 'Play', function() { try { play(e.board); } catch (err) { showError($('jpb-home-error'), err.message); } } ],
              [ 'Edit', function() { openEditor(id, e.board); } ],
              [ 'Download', function() { download(e.board); } ],
              [ 'Delete', async function() { if (!confirm('Delete "' + (e.board.title || 'Untitled board') + '"?')) return; let a = await loadAll(); delete a[id]; await saveAll(a); renderList(); } ] ]
            .forEach(function(x) { let b = document.createElement('button'); b.className = 'jpb-btn'; b.textContent = x[0]; b.onclick = x[1]; li.appendChild(b); });
            ul.appendChild(li);
        });
    }
    function download(board) {
        let blob = new Blob([ JSON.stringify(board, null, 1) ], { type: 'application/json' });
        let a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (String(board.title || 'board').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'board') + '.json';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function() { URL.revokeObjectURL(a.href); }, 1000);
    }

    // ---- editor ---------------------------------------------------------------------
    function fullBoard(b) {
        // The editor always shows 6 x 5 squares per round; missing ones are blank.
        let out = JPBoard.blank((b.rounds || [ ]).length > 1 ? 2 : 1);
        out.title = b.title || ''; out.author = b.author || ''; out.values = (b.values || JPBoard.DEFAULT_VALUES).slice();
        (b.rounds || [ ]).slice(0, 2).forEach(function(r, ri) {
            (r.categories || [ ]).slice(0, 6).forEach(function(c, ci) {
                let t = out.rounds[ri].categories[ci];
                t.name = c.name || ''; t.comment = c.comment || '';
                (c.clues || [ ]).slice(0, 5).forEach(function(q, qi) { t.clues[qi] = q ? { clue: q.clue || '', answer: q.answer || '', dd: !!q.dd } : null; });
            });
        });
        out.final = b.final ? { category: b.final.category || '', clue: b.final.clue || '', answer: b.final.answer || '' } : null;
        return out;
    }
    function openEditor(id, board) {
        editing = { id: id || null, board: fullBoard(board || JPBoard.blank(1)) };
        $('jpb-home').hidden = true; $('jpb-editor').hidden = false;
        let b = editing.board;
        $('jpb-title').value = b.title; $('jpb-author').value = b.author; $('jpb-rounds').value = String(b.rounds.length);
        $('jpb-fcat').value = b.final ? b.final.category : ''; $('jpb-fclue').value = b.final ? b.final.clue : ''; $('jpb-fans').value = b.final ? b.final.answer : '';
        drawGrids();
        showError($('jpb-edit-error'), '');
        window.scrollTo(0, 0);
    }
    function drawGrids() {
        let b = editing.board, host = $('jpb-grids'); host.textContent = '';
        b.rounds.forEach(function(r, ri) {
            let sec = document.createElement('div'); sec.className = 'jpb-round';
            let h = document.createElement('h3'); h.textContent = b.rounds.length > 1 ? 'Round ' + (ri + 1) : 'The board'; sec.appendChild(h);
            let grid = document.createElement('div'); grid.className = 'jpb-grid';
            r.categories.forEach(function(c, ci) {
                let col = document.createElement('div'); col.className = 'jpb-cat';
                let name = document.createElement('input'); name.className = 'jpb-cname'; name.placeholder = 'Category ' + (ci + 1); name.maxLength = 60; name.value = c.name;
                name.oninput = function() { c.name = name.value; };
                col.appendChild(name);
                for (let qi = 0; qi < 5; qi++) {
                    let q = c.clues[qi] || { clue: '', answer: '', dd: false };
                    c.clues[qi] = q;
                    let box = document.createElement('div'); box.className = 'jpb-clue';
                    let val = document.createElement('div'); val.className = 'jpb-val';
                    let amt = document.createElement('span'); amt.textContent = '$' + b.values[qi] * (ri + 1);
                    let ddl = document.createElement('label'); let dd = document.createElement('input'); dd.type = 'checkbox'; dd.checked = !!q.dd; dd.onchange = function() { q.dd = dd.checked; };
                    ddl.appendChild(dd); ddl.appendChild(document.createTextNode('DD'));
                    val.appendChild(amt); val.appendChild(ddl);
                    let clue = document.createElement('textarea'); clue.placeholder = 'Clue'; clue.maxLength = 600; clue.value = q.clue; clue.oninput = function() { q.clue = clue.value; };
                    let ans = document.createElement('input'); ans.placeholder = 'Answer'; ans.maxLength = 200; ans.value = q.answer; ans.oninput = function() { q.answer = ans.value; };
                    box.appendChild(val); box.appendChild(clue); box.appendChild(ans);
                    col.appendChild(box);
                }
                grid.appendChild(col);
            });
            sec.appendChild(grid); host.appendChild(sec);
        });
    }
    function readEditor() {
        let b = editing.board;
        b.title = $('jpb-title').value.trim(); b.author = $('jpb-author').value.trim();
        let fc = $('jpb-fcat').value.trim(), fq = $('jpb-fclue').value.trim(), fa = $('jpb-fans').value.trim();
        b.final = (fq || fa) ? { category: fc, clue: fq, answer: fa } : null;
        return b;
    }
    async function saveEditor() {
        let b = readEditor(), t = JPBoard.tidy(b), v = JPBoard.validate(t);
        if (!v.ok) { showError($('jpb-edit-error'), v.errors.join('\n')); return null; }
        let all = await loadAll(), id = editing.id || newId();
        all[id] = { board: t, saved: Date.now() };
        await saveAll(all);
        editing.id = id;
        showError($('jpb-edit-error'), '');
        return t;
    }
    function closeEditor() { editing = null; $('jpb-editor').hidden = true; $('jpb-home').hidden = false; renderList(); }

    // ---- wiring ---------------------------------------------------------------------
    function wire() {
        $('jpb-play-starter').onclick = async function() {
            try { let r = await fetch(STARTER); play(await r.json()); } catch (e) { showError($('jpb-home-error'), 'The starter board did not load: ' + e.message); }
        };
        $('jpb-new').onclick = function() { openEditor(null, null); };
        $('jpb-open').onchange = function() {
            let f = this.files && this.files[0]; if (!f) return;
            let rd = new FileReader();
            rd.onload = async function() {
                try {
                    let b = JSON.parse(rd.result), v = JPBoard.validate(JPBoard.tidy(b));
                    if (!v.ok) throw new Error(v.errors.join('\n'));
                    let all = await loadAll(); all[newId()] = { board: JPBoard.tidy(b), saved: Date.now() }; await saveAll(all);
                    showError($('jpb-home-error'), ''); renderList();
                } catch (e) { showError($('jpb-home-error'), 'That file is not a board this page can read.\n' + e.message); }
            };
            rd.readAsText(f);
            this.value = '';
        };
        $('jpb-rounds').onchange = function() {
            let b = readEditor(), n = +this.value;
            if (n == 2 && b.rounds.length == 1) b.rounds.push(JPBoard.blank(1).rounds[0]);
            if (n == 1 && b.rounds.length == 2) b.rounds.pop();
            drawGrids();
        };
        $('jpb-save').onclick = async function() { if (await saveEditor()) closeEditor(); };
        $('jpb-save-play').onclick = async function() { let t = await saveEditor(); if (t) play(t); };
        $('jpb-export').onclick = function() { download(JPBoard.tidy(readEditor())); };
        $('jpb-cancel').onclick = closeEditor;
        renderList();
    }

    if (/[?&]play=1\b/.test(location.search)) startPlay().catch(function(e) { document.body.classList.remove('jpb-playing'); showError($('jpb-home-error'), 'The game did not start: ' + e.message); });
    else wire();
})();
