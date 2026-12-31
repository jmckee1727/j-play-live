// live.js -- the "Play Live" game mode.
//
// Uses the data that archive.js scraped from the J! Archive page (clues,
// values, who rang in right/wrong and in what order, Daily Double and Final
// Jeopardy! wagers) to run a game you play in real time:
//
//   * the host reads each clue aloud (JPAudio.speak)
//   * when the reading ends the "lights" come on and the buzzers arm
//   * the original contestants who responded in the broadcast try to ring in,
//     each at a randomized reaction time set by the difficulty
//   * if you win the buzz, you answer by voice (or typing) and JPJudge decides
//   * scores, board control, Daily Doubles and Final Jeopardy! all follow
//     the show's rules, using the archived outcomes for the contestants
//
// Everything is a small state machine driven by async functions. Each flow
// captures `runToken` and bails out if the game is quit or restarted.

var liveActive = false;   // archive.js checks this to stay out of the way
var startLiveGame;        // wired to the "Play Live" button in archive.js

(function() {
    'use strict';

    const YOU = 'You';

    const DEFAULTS = {
        difficulty: 'easy',      // easy | medium | hard | champion | custom
        gameLength: 'full',      // full | short: one round and Final Jeopardy!
        customMedian: 500,       // ms, when difficulty == custom
        customSpread: 0.65,      // log-normal sigma: 0.4 tight, 0.65 normal, 0.9 wide
        buzzKey: ' ',            // player 1's key (kept in sync with players[0].key)
        playerCount: 1,          // humans at the keyboard: 1, 2 or 3
        players: [ { name: 'You', key: ' ' }, { name: 'Player 2', key: 'a' }, { name: 'Player 3', key: 'l' } ],
        mousePlayer: 0,          // which player a mouse click rings in for (-1: nobody)
        contestantsOn: true,     // play against the broadcast's contestants (off: only the humans)
        hostVoice: '',           // voice name; '' = auto
        rate: 1.15,                   // the host's reading speed; shown to the user relative to this (1.15 reads as 1.00×)
        settingsVersion: 6,
        answerMode: 'speech',    // speech | typed (follows micMode: 'off' = typed)
        micMode: 'always',       // 'always' = the mic stays open for the whole game (steadier sound); 'toggle' = opens only while the game listens; 'off' = type your responses
        contestantVoices: true,
        contestantEngine: 'neural',   // 'neural' (studio voices, when the host uses one) or 'system'
        voicePick: true,              // pick clues by voice ("Science for 600") when answering by voice
        readCategories: true,
        intro: true,                  // the host introduces the contestants (and the returning champion) before the first round
        sfx: true,
        fjMusic: 'calm',              // Final Jeopardy! think music: 'calm' (the built-in tune, or sounds/think.*) or 'off'
        upper: true,
        answerSeconds: 5,
        buzzWindowSeconds: 5,
        lockoutMs: 250,
        ddAnswerSeconds: 8,
        fjSeconds: 30,
        autoAdvanceMs: 800,           // wait after a clue resolves before moving on (click/Space skips it)
        voiceEngine: 'neural',        // 'neural' = studio voice (on-device model), 'system' = OS voice
        neuralVoice: 'am_michael',
        neuralDevice: 'auto',         // auto | webgpu | wasm
        kitDismissed: false,          // "Not now" on the setup screen's studio voice offer (it stays under All settings)
        mediaCredit: 'half',          // when a clue's picture/audio/video is missing from the archive: what the contestants' responses are worth -- 'half' (default), 'none', or 'full' (as on TV). Yours always count in full.
        micDevice: 'auto',            // which microphone the studio ear opens: 'auto' (built-in when a headset is the default), 'default', or a device id
        outDevice: 'default',         // where the game's own sounds play: 'default' (system) or a device id
        earEngine: 'studio',          // 'studio' (on-device Whisper, when downloaded) or 'chrome' (Chrome's built-in recognizer)
        earSize: 'base',              // 'base' | 'small'
        earDevice: 'auto',            // 'auto' | 'webgpu' | 'wasm'
    };
    // Reaction times are log-normal: the median is what the difficulty
    // promises, nobody rings in impossibly early, and there's a long right
    // tail for the clues nobody is sure about (a second or two of thinking,
    // occasionally almost the whole window). sigma 0.65 puts about 16% of
    // ring-ins under 0.52x the median and 16% over 1.9x; 2.5% over 3.6x.
    const BASE_RATE = 1.15;           // what the speed slider calls 1.00×
    const DIFFICULTY = {
        easy:     { median: 1500, sigma: 0.65, label: 'Easy (contestants typically ring in ~1.5 s after the lights)' },
        medium:   { median: 500,  sigma: 0.65, label: 'Medium (~0.5 s)' },
        hard:     { median: 300,  sigma: 0.65, label: 'Hard (~0.3 s)' },
        champion: { median: 200,  sigma: 0.6,  label: 'Champion (~0.2 s)' },
        custom:   { median: 500, sigma: 0.65, label: 'Custom' },
    };
    const HOST_RIGHT = [ 'Yes.', 'Correct.', 'That\'s it.', 'Right.', 'Yes, that\'s right.' ];
    // A clue built around a picture, video or audio file. The contestants had
    // it on TV; you mostly don't (the archive rarely hosts the media), so by
    // default their money doesn't move on these -- they ring in and respond as
    // broadcast, control of the board follows, but for no credit.
    function mediaClue(info) { return !!(info && info.media && info.media.length); }
    // Missing = the archive lacks at least one of the clue's files (the probe
    // result; a probe still pending when the money is settled counts as missing).
    function mediaMissing(info) { return mediaClue(info) && (!info.mediaStatus || info.mediaStatus.missing > 0); }
    // What a contestant's response on this clue is worth: the full value unless
    // the media is missing, then per the Media clues setting (half by default).
    function othersCredit(info, value) {
        if (!mediaMissing(info) || S.mediaCredit == 'full' || S.mediaCredit == 'broadcast') return value;
        if (S.mediaCredit == 'none') return 0;
        return Math.round(value / 2 / 100) * 100 || Math.round(value / 2);
    }
    function creditNote(credit, value) { return credit == value ? '' : ' <span class="jp-note">(' + (credit ? 'half credit' : 'no credit') + ' for the show\'s contestants: media missing)</span>'; }
    const TIME_UP = 'Time\'s up.';
    const HOST_WRONG = [ 'No.', 'Sorry, no.', 'That is incorrect.', 'No, sorry.' ];

    let S = Object.assign({ }, DEFAULTS);
    let G = null;          // game state
    let U = null;          // UI element refs
    let runToken = 0;
    let handlers = { buzz: null, override: null, cont: null, pick: null, submit: null, inputBuzz: null };
    let voiceMap = { };    // contestant -> SpeechSynthesisVoice
    let hostVoice = null;

    // ------------------------------------------------------------ utilities

    function alive(tok) { return liveActive && tok === runToken; }

    // All game waits run on JPClock so the Pause button freezes them.
    function sleep(ms, tok) {
        return new Promise(function(resolve) {
            JPClock.setTimeout(function() { resolve(alive(tok)); }, ms);
        });
    }

    // Sleep that can be cut short with a click, the buzz key, or Enter.
    function pause(ms, tok) {
        if (online()) return sleep(ms, tok);
        return new Promise(function(resolve) {
            let t = JPClock.setTimeout(done, ms);
            function done() { JPClock.clearTimeout(t); handlers.cont = null; resolve(alive(tok)); }
            handlers.cont = done;
        });
    }

    function gauss(mean, sd) {
        let u = 0, v = 0;
        while (u === 0) u = Math.random();
        while (v === 0) v = Math.random();
        return mean + sd * Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
    }

    function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }

    function money(n) {
        let s = String(Math.abs(Math.round(n)));
        s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        return (n < 0 ? '-$' : '$') + s;
    }

    function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function h(tag, cls, html) {
        let e = document.createElement(tag);
        if (cls) e.className = cls;
        if (html != null) e.innerHTML = html;
        return e;
    }

    function loadSettings() {
        try {
            let saved = JSON.parse(localStorage.getItem('jpLiveSettings') || '{}');
            if (saved.customMean && !saved.customMedian) saved.customMedian = saved.customMean;   // pre-0.4.1 settings
            delete saved.customMean; delete saved.customSd;
            // Settings saved before the default speed went up keep an untouched 1.00 slider: move it with the default.
            if (!(saved.settingsVersion >= 2)) { if (saved.rate == null || +saved.rate == 1) saved.rate = 1.08; saved.settingsVersion = 2; }
            // v3: the default speed became 1.15 and the pauses between clues shorter; settings still at the old defaults follow.
            if (!(saved.settingsVersion >= 3)) {
                if (saved.rate == null || Math.abs(+saved.rate - 1.08) < 0.001) saved.rate = DEFAULTS.rate;
                if (saved.autoAdvanceMs == null || +saved.autoAdvanceMs == 1200 || +saved.autoAdvanceMs == 1800) saved.autoAdvanceMs = DEFAULTS.autoAdvanceMs;
                saved.settingsVersion = 3;
            }
            // v4: media clues went from "no credit" to "half credit" by default; the old default follows.
            if (!(saved.settingsVersion >= 4)) { if (saved.mediaCredit == null || saved.mediaCredit == 'none') saved.mediaCredit = 'half'; if (saved.mediaCredit == 'broadcast') saved.mediaCredit = 'full'; saved.settingsVersion = 4; }
            // v5: one Microphone setting (whole game / while listening / off) replaces "How you answer".
            if (!(saved.settingsVersion >= 5)) { if (saved.micMode == null) saved.micMode = saved.answerMode == 'typed' ? 'off' : 'always'; saved.settingsVersion = 5; }
            // v6: players (offline multiplayer); player 1's key is the old buzz key.
            if (!(saved.settingsVersion >= 6)) { if (!saved.players) { saved.players = clone(DEFAULTS.players); if (saved.buzzKey) saved.players[0].key = saved.buzzKey; } saved.settingsVersion = 6; }
            S = Object.assign({ }, DEFAULTS, saved);
        } catch (e) { S = Object.assign({ }, DEFAULTS); }
        S.answerMode = S.micMode == 'off' ? 'typed' : 'speech';
        if (!Array.isArray(S.players) || S.players.length < 3) S.players = clone(DEFAULTS.players);
        S.buzzKey = S.players[0].key || ' ';
        applyDevices();
    }
    function saveSettings() {
        try {
            let out = S;
            if (online() && G.online.overlay) {   // the room's timing and contestants, not yours: keep what you had
                let saved = JSON.parse(localStorage.getItem('jpLiveSettings') || '{}');
                out = Object.assign({ }, S); for (let k in G.online.overlay) { if (k in saved) out[k] = saved[k]; else delete out[k]; }
            }
            localStorage.setItem('jpLiveSettings', JSON.stringify(out));
        } catch (e) { }
        applyDevices();
    }
    // Back to how it was on the first day. What isn't a preference stays: names, and answers to one-time questions.
    function resetSettings() {
        let keep = { }; for (let k of [ 'players', 'challengeName', 'ratingAsked', 'offerGames', 'onboardedVoice' ]) if (S[k] != null) keep[k] = S[k];
        keep.players = clone(DEFAULTS.players).map(function(p, i) { return { name: (keep.players && keep.players[i] || p).name, key: p.key }; });
        let room = online() && G.online.overlay ? clone(G.online.overlay) : null;
        S = Object.assign({ }, DEFAULTS, keep); if (room) Object.assign(S, room);
        S.answerMode = S.micMode == 'off' ? 'typed' : 'speech'; S.buzzKey = S.players[0].key;
        saveSettings(); JPAudio.setEnabled(S.sfx); setupVoices(); applyMicHold();
    }
    function applyDevices() {
        if (typeof JPEar !== 'undefined' && JPEar.setMicPreference) JPEar.setMicPreference(S.micDevice || 'auto');
        if (JPAudio.setOutput) JPAudio.setOutput(S.outDevice || 'default');
    }
    // "Microphone: on for the whole game": the stream is held open from the
    // first clue to the end, so the input device never starts and stops
    // mid-game (which is what makes headphones hiccup). Audio is only used
    // while the game is listening; the rest is discarded. Off between games.
    function applyMicHold() {
        if (typeof JPEar === 'undefined' || !JPEar.setHold) return;
        JPEar.setHold(!!(liveActive && G && G.round && !G.recorded && S.micMode == 'always' && S.answerMode == 'speech'));
    }

    // mult scales the median for this particular ring-in (clue difficulty, rebounds).
    function reaction(mult) {
        let d = S.difficulty == 'custom' ? { median: +S.customMedian || 500, sigma: +S.customSpread || 0.65 } : (DIFFICULTY[S.difficulty] || DIFFICULTY.easy);
        let z = gauss(0, 1);
        return clamp(d.median * (mult || 1) * Math.exp(d.sigma * z), 90, 4900);
    }

    // How much slower than the difficulty's median a ring-in on this clue
    // should be. The archive doesn't record ring-in times, but it does record
    // how hard a clue was: its row on the board (the $200 row is answered on
    // reflex, the bottom row after a think), whether it took a miss before
    // someone got it (a rebound ring-in is a more hesitant one), and, rarely,
    // an ellipsis in the transcription before anyone responded (time passed).
    const ROW_MULT = { 1: 0.8, 2: 0.9, 3: 1.0, 4: 1.15, 5: 1.3 };
    function ringInMult(info, isRebound) {
        let m = ROW_MULT[info.row] || 1;
        if (isRebound) m *= 1.35;
        if (info.slowStart) m *= 1.6;
        return m;
    }

    // ----------------------------------------------------- archive adapters

    function archiveNames() {
        return nicknames.slice(0, 3).filter(function(n) { return n && !/Coryat/.test(n); });
    }
    // The contestants in this game: the broadcast's, unless they're switched off.
    // Settled when a game starts: switching them on or off in the middle counts from the next one.
    function realNames() { return (G && G.round && G.contestants != null ? G.contestants : S.contestantsOn !== false) ? archiveNames() : [ ]; }
    // Someone's saved game played along at a podium of its own (ghost.js): from a friend's link or the service.
    function ghostNames() { return G && G.ghost && !G.online ? [ G.ghost.name ] : [ ]; }
    function isGhost(who) { return ghostNames().indexOf(who) >= 0; }
    // The humans at the keyboard: 'You' alone, or the named players of an
    // offline multiplayer game. Every player, contestants first, then humans.
    function humans() { return (G && G.humans && G.humans.length) ? G.humans : [ YOU ]; }
    function isHuman(who) { return humans().indexOf(who) >= 0; }
    // Podium order, left to right. The returning champion stands at the first
    // podium: the show's (J! Archive lists the podiums left to right, champion
    // first), or you, while you're on a win streak (G.champ, set at the start of
    // a game); then the show's contestants in their own order sit to your right.
    function allPlayers() { return youChampion() ? humans().concat(realNames(), ghostNames()) : realNames().concat(ghostNames(), humans()); }
    function youChampion() { return !!(G && G.champ); }
    function nameOf(who) { return who == YOU ? 'you' : who; }
    // The names for a game from the settings: trimmed, unique, never a contestant's.
    function humanNames() {
        let count = clamp(+S.playerCount || 1, 1, 3), taken = archiveNames(), out = [ ];
        for (let i = 0; i < count; i++) {
            let nm = String((S.players[i] || { }).name || '').trim() || (i == 0 ? YOU : 'Player ' + (i + 1));
            if (count == 1) nm = YOU;
            while (taken.indexOf(nm) >= 0 || out.indexOf(nm) >= 0) nm += ' 2';
            out.push(nm);
        }
        return out;
    }
    function humanKey(i) { return ((S.players[i] || { }).key || [ ' ', 'a', 'l' ][i] || ' '); }
    function keyName(k) { return k == ' ' ? 'Space' : k == 'Shift' ? 'Shift' : k == 'Enter' ? 'Enter' : k.length == 1 ? k.toUpperCase() : k; }

    function categoryInfo(idx) {
        let el = categories[idx];
        if (!el) return { name: '', comments: '' };
        let n = el.querySelector('.category_name'), c = el.querySelector('.category_comments');
        return { name: n ? n.innerText.trim() : el.innerText.trim(), comments: c ? c.innerText.trim() : '' };
    }

    function roundOf(num) { return num <= 30 ? 'J' : num <= 60 ? 'DJ' : 'FJ'; }

    function roundNums(round) {
        let out = [ ];
        let lo = round == 'J' ? 1 : 31, hi = round == 'J' ? 30 : 60;
        for (let n = lo; n <= hi; n++)
            if (clues[n] && clues[n].id) out.push(n);
        return out;
    }

    function roundMaxValue(round) {
        let nums = roundNums(round), m = 0;
        for (let n of nums) m = Math.max(m, clues[n].value || 0);
        return m || (round == 'J' ? 1000 : 2000);
    }

    function roundLowest(round) {
        let nums = roundNums(round), lo = Infinity;
        for (let n of nums) {
            let p = position(n);
            if (p && clues[n].value) lo = Math.min(lo, clues[n].value / p.row);
        }
        return isFinite(lo) ? lo : (round == 'J' ? 200 : 400);
    }

    function position(num) {
        let c = clues[num];
        if (!c || !c.id) return null;
        let m = c.id.match(/^clue_(J|DJ)_(\d)_(\d)$/);
        if (!m) return null;
        return { col: +m[2], row: +m[3], catIdx: (m[1] == 'J' ? 0 : 6) + (+m[2] - 1) };
    }

    // Wrong responders' actual (mis)responses, when the archive recorded them
    // in the banter, e.g. "(Mark: What is a mirror?)".
    function wrongResponseText(clue, who) {
        let html = clue.raw_response_html || '';
        let re = new RegExp('\\(' + who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\s*([^)]*?\\?)\\)', 'i');
        let m = re.exec(html);
        if (m) return JPJudge.stripHtml(m[1]).trim();
        return '';
    }

    // How a response to this clue is phrased ("Who is", "What are", ...): see interpret.js.
    function questionWord(info) {
        return JPInterpret.phrase({ category: info.category.name, clueText: info.queryText, answer: info.abbrev || info.correct });
    }

    function clueInfo(num) {
        let c = clues[num];
        let info = { num: num, id: c.id, value: c.value || 0, dd: !!c.dd_wager, dd_wager: c.dd_wager || 0,
                     queryHtml: '', queryText: '', correct: '', abbrev: '', right: [ ], wrong: [ ], sequence: [ ],
                     media: [ ], category: { name: '', comments: '' }, ok: true };
        let p = position(num);
        if (p) info.category = categoryInfo(p.catIdx);
        try {
            finishClueParsing(c);
            info.queryHtml = c.query || '';
            info.correct = c.correct_response || '';
            info.abbrev = c.abbrev_response || info.correct;
            info.right = (c.right || [ ]).slice();
            info.wrong = (c.wrong || [ ]).slice();
        } catch (e) {
            info.ok = false;
            info.queryHtml = (document.getElementById(c.id) || { innerHTML: '' }).innerHTML;
            let r = document.getElementById(c.id + '_r');
            let m = r ? r.innerHTML.match(/class="correct_response">(.*?)<\/em>/) : null;
            info.correct = m ? m[1] : '(unknown)';
            info.abbrev = info.correct;
        }
        // Media links inside the clue.
        let m, re = /<a href="([^"]+?)"/g;
        while ((m = re.exec(info.queryHtml)) !== null) info.media.push(m[1]);
        // Linked words stay in the text (the link is just the media); JPReader makes it readable.
        info.queryText = JPReader.clueToSpeech(info.queryHtml.replace(/<a [^>]*>(.*?)<\/a>/g, '$1'));
        info.phrase = questionWord(info);
        // Broadcast response sequence: the wrong ones first (in order), then the right one.
        for (let w of info.wrong) info.sequence.push({ who: w, right: false });
        for (let r of info.right) info.sequence.push({ who: r, right: true });
        // Only real contestants can ring in.
        let names = realNames();
        info.sequence = info.sequence.filter(function(x) { return names.indexOf(x.who) >= 0; });
        info.row = p ? p.row : 3;
        // "..." in the transcription before anyone rang in: the room went quiet
        // first. Host lines that call on a contestant ("(Ken: Mark?)") mean a
        // ring-in already happened, so those don't count.
        info.slowStart = false;
        let banter = String(c.raw_response_html || '').split('<table')[0].replace(/<[^>]+>/g, ' ');
        if (banter.indexOf('...') >= 0) {
            let before = banter.split('...')[0]
                .replace(/\[[^\]]*\]/g, ' ')                                     // [Laughter], [Applause]
                .replace(/\(([A-Z][a-z]+):([^)]*)\)/g, function(all, who, said) {   // host asides that don't involve a contestant
                    if (names.indexOf(who) >= 0) return 'X';
                    return names.some(function(n) { return said.indexOf(n) >= 0; }) ? 'X' : ' ';
                });
            info.slowStart = before.trim() === '';
        }
        return info;
    }

    function fjInfo() {
        let c = clues[61];
        if (!c || !c.id || !c.fj_order) return null;
        let info = { queryHtml: c.query || '', correct: c.correct_response || '', category: categoryInfo(12), players: { } };
        info.queryText = JPReader.clueToSpeech(info.queryHtml.replace(/<a [^>]*>(.*?)<\/a>/g, '$1'));
        info.abbrev = info.correct;
        info.phrase = questionWord(info);
        for (let o of c.fj_order) {
            let html = c.response[o.who] || '';
            let m = html.match(/^<p>[^:]*:\s*(.*?)<p>/);
            info.players[o.who] = { right: !!o.right, wager: Math.abs(c.scores[o.who] || 0), response: m ? JPJudge.stripHtml(m[1]).trim() : (o.right ? info.correct : '') };
        }
        return info;
    }

    // A contestant's Final wager in this game comes from JPWagers.finalWager,
    // the textbook game theory applied to the live scores (yours included).

    // ------------------------------------------------------------------ UI

    // The show's typefaces ship with the extension: a Korinna-like serif for
    // the clues (Averia Serif Libre Bold: wide, soft, low-contrast letters) and
    // a compressed grotesque for the board (Anton).
    function installFonts() {
        if (document.getElementById('jp-live-fonts')) return;
        let url = function(f) { try { return chrome.runtime.getURL('fonts/' + f); } catch (e) { return null; } };
        let clue = url('AveriaSerifLibre-Bold.ttf'), board = url('Anton-Regular.ttf');
        if (!clue || !board) return;
        let st = document.createElement('style');
        st.id = 'jp-live-fonts';
        st.textContent = '@font-face { font-family: "JP Clue"; src: url("' + clue + '") format("truetype"); font-display: swap; }\n' +
                         '@font-face { font-family: "JP Board"; src: url("' + board + '") format("truetype"); font-display: swap; }';
        (document.head || document.documentElement).appendChild(st);
    }

    // J-Play Live's own mark, as on its icon: the ring-in button.
    const BUZZER = '<svg class="jp-buzzer" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="#fc3"/><circle cx="16" cy="16" r="10.5" fill="#fff"/><circle cx="16" cy="16" r="5.5" fill="#e2231a"/></svg>';
    // The three moves of the game, drawn: the host's voice, the lights and the button, your answer.
    const HOW_ART = {
        listen: '<svg viewBox="0 0 64 48" aria-hidden="true"><rect x="5" y="9" width="30" height="30" rx="5" fill="#2f45d8"/><path d="M12 18h16M12 24h16M12 30h9" stroke="#fff" stroke-width="3" stroke-linecap="round"/><path d="M42 17q4 7 0 14M49 12q8 12 0 24" fill="none" stroke="#fc3" stroke-width="3.5" stroke-linecap="round"/></svg>',
        ring: '<svg viewBox="0 0 64 48" aria-hidden="true"><path d="M32 3v7M14 9l4 6M50 9l-4 6M5 24h7M52 24h7" stroke="#fc3" stroke-width="3.5" stroke-linecap="round"/><circle cx="32" cy="29" r="15.5" fill="#fc3"/><circle cx="32" cy="29" r="11" fill="#fff"/><circle cx="32" cy="29" r="6" fill="#e2231a"/></svg>',
        answer: '<svg viewBox="0 0 64 48" aria-hidden="true"><path d="M12 6h40a6 6 0 0 1 6 6v17a6 6 0 0 1-6 6H30L19 44v-9h-7a6 6 0 0 1-6-6V12a6 6 0 0 1 6-6z" fill="#fff"/><path d="M21 21l8 8 15-16" fill="none" stroke="#1f9d4d" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    };
    // Before a game there are no scores, no clock and nothing to pause: those parts step aside.
    function atHome(on) { if (U) { U.root.classList.toggle('jp-home', on); U.root.classList.remove('jp-meeting', 'jp-picking-now'); } }
    function isHome() { return !!U && U.root.classList.contains('jp-home'); }

    function buildOverlay() {
        if (U) return;
        installFonts();
        let root = h('div');
        root.id = 'jp_live';
        root.style.display = 'none';
        root.innerHTML =
            '<div class="jp-top"><div class="jp-brand">' + BUZZER + '<span>J-Play Live</span></div><div class="jp-round"></div><div class="jp-date" hidden></div><div class="jp-cat"></div><div class="jp-val"></div>' +
            '<button class="jp-top-btn jp-pause-btn" type="button">Pause</button><button class="jp-top-btn jp-settings-btn" type="button">Settings</button>' +
            '<button class="jp-top-btn jp-fs-btn" type="button" title="Full screen" aria-label="Full screen"></button><div class="jp-timer"><div class="jp-timer-fill"></div></div></div>' +
            '<div class="jp-stage"></div><div class="jp-answer-dock">' +
            '<div class="jp-answer"><div class="jp-mic"></div><input class="jp-input" type="text" autocomplete="off" spellcheck="false" placeholder="Type your response" aria-label="Your response">' +
            '<div class="jp-heard"></div><div class="jp-answer-time" aria-hidden="true"><div class="jp-timer-fill"></div></div></div></div>' +
            '<div class="jp-podiums"></div>' +
            '<div class="jp-foot"><div class="jp-hint"></div></div>';
        document.body.appendChild(root);
        U = {
            root: root,
            round: root.querySelector('.jp-round'),
            date: root.querySelector('.jp-date'),
            cat: root.querySelector('.jp-cat'),
            val: root.querySelector('.jp-val'),
            timer: root.querySelector('.jp-timer'),
            timerFills: [ ...root.querySelectorAll('.jp-timer-fill') ],
            stage: root.querySelector('.jp-stage'),
            answer: root.querySelector('.jp-answer'),
            input: root.querySelector('.jp-input'),
            mic: root.querySelector('.jp-mic'),
            heard: root.querySelector('.jp-heard'),
            podiums: root.querySelector('.jp-podiums'),
            hint: root.querySelector('.jp-hint'),
        };
        watchClueSize();
        root.querySelector('.jp-pause-btn').onclick = function() { this.blur(); showPauseMenu(); };
        root.querySelector('.jp-settings-btn').onclick = function() { this.blur(); showPauseMenu(true); };
        setupFullScreen(root.querySelector('.jp-fs-btn'));

        // The mouse is a buzzer too. Mouse-down (not click) rings in, since it
        // fires the moment the button goes down; a click advances when the
        // game is waiting for you. Interactive controls are left alone.
        function clickable(target) {
            if (pauseEl || comingBack) return false;
            if (!target || !target.closest) return false;
            if (target.closest('a, button, input, select, textarea, label, option, .jp-top, .jp-foot, .jp-dialog, .jp-cell.jp-pickable')) return false;
            let panel = target.closest('.jp-panel');
            if (panel && !panel.classList.contains('jp-clickthrough')) return false;
            return true;
        }
        let downOn = null;
        root.addEventListener('mousedown', function(e) {
            downOn = e.target;
            if (e.button !== 0 || !clickable(e.target)) return;
            if (handlers.buzz) { e.preventDefault(); let who = mouseHuman(); if (who) handlers.buzz(who); }
        });
        root.addEventListener('click', function(e) {
            // A press that started somewhere else (selecting text, dragging out of a box) isn't a click here.
            if (e.button !== 0 || e.target !== downOn || !clickable(e.target)) return;
            if (!handlers.buzz && handlers.cont) { e.preventDefault(); handlers.cont(); }
        });
        U.input.addEventListener('keydown', function(e) {
            if (e.key == 'Enter') { e.preventDefault(); e.stopPropagation(); if (handlers.submit) handlers.submit(U.input.value); }
            else if (e.key == 'Escape') { e.preventDefault(); e.stopPropagation(); showPauseMenu(); }
            else if (handlers.inputBuzz && !U.input.value && isBuzz(e)) { e.preventDefault(); e.stopPropagation(); handlers.inputBuzz(humans()[buzzIndex(e)]); }   // Final Jeopardy!: the buzz key in an empty box rings in
            else e.stopPropagation();
        });
    }

    // Full screen: the button at the top right fills the whole screen with the
    // game (no tabs, address bar or bookmarks); press it again, F, or Esc, to go
    // back. F also turns it on. The whole page goes full screen, not just the overlay, so the
    // pause menu and anything else the game opens shows up there too.
    const FS_ENTER = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const FS_EXIT  = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 3v6H3M21 9h-6V3M15 21v-6h6M3 15h6v6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    function isFullScreen() { return !!document.fullscreenElement; }
    function exitFullScreen() {
        if (isFullScreen() && document.exitFullscreen) { try { let p = document.exitFullscreen(); if (p && p.catch) p.catch(function() { }); } catch (e) { } }
    }
    function canFullScreen() { return !!document.documentElement.requestFullscreen && document.fullscreenEnabled !== false; }
    function toggleFullScreen() {
        if (isFullScreen()) { exitFullScreen(); return; }
        if (!canFullScreen()) return;
        try { let p = document.documentElement.requestFullscreen({ navigationUI: 'hide' }); if (p && p.catch) p.catch(function() { }); } catch (err) { }
    }
    // F (no Ctrl, Cmd or Alt) does what the button does, unless F is someone's ring-in key.
    function isFullScreenKey(e) {
        return (e.key == 'f' || e.key == 'F') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !isBuzz(e);
    }
    function setupFullScreen(btn) {
        if (!btn) return;
        if (!canFullScreen()) { btn.style.display = 'none'; return; }
        function paint() {
            let on = isFullScreen();
            btn.innerHTML = on ? FS_EXIT : FS_ENTER;
            btn.title = on ? 'Exit full screen (F or Esc)' : 'Full screen (F)';
            btn.setAttribute('aria-label', btn.title);
            btn.classList.toggle('jp-on', on);
        }
        paint();
        document.addEventListener('fullscreenchange', paint);
        btn.addEventListener('click', function(e) {
            e.preventDefault();
            btn.blur();   // so Space (a buzzer key) can't press it again
            toggleFullScreen();
        });
    }

    function setHeader(round, cat, val) {
        U.round.textContent = String(round || '').replace(/ Round$/, '');
        U.cat.textContent = cat || '';
        U.val.textContent = val || '';
        // The day the game aired, quietly in the middle of the bar while nothing
        // else is there (a category or the game's title takes the space back).
        let when = cat ? '' : airDateLabel();
        U.date.textContent = when;
        U.date.hidden = !when;
    }
    // "Friday, November 8, 2024" from the archive page's title ("Show #9187, aired 2024-11-08"); '' if it has none.
    function airDateLabel() {
        let m = String(document.title || '').match(/aired\s+(\d{4})-(\d{2})-(\d{2})/i);
        if (!m) return '';
        try { return new Date(+m[1], +m[2] - 1, +m[3], 12).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); } catch (e) { return ''; }
    }

    function setHint(html) { U.root.classList.remove('jp-cued'); U.hint.innerHTML = html || ''; }

    // The timer bar is a CSS transition (scaled, not resized, so a slow computer has little to draw);
    // on pause we freeze it where it is and on resume restart the transition for the time that is left.
    let timerState = null; // { totalMs, startedAt (game clock) }
    // Three bars, one clock: across the top of the screen, along the answer box while it's open, and
    // along the foot of the clue while you may ring in.
    function fills(f) { U.timerFills.forEach(function(el) { f(el.style, el); }); let own = clueEl && clueEl.querySelector('.jp-timer-fill'); if (own) f(own.style, own); }
    function setTimer(seconds, color) {
        U.timer.className = 'jp-timer jp-on' + (color ? ' jp-' + color : '');
        fills(function(f, el) {
            f.transition = 'none';
            f.transform = 'scaleX(1)';
            void el.offsetWidth; // reflow
            f.transition = 'transform ' + seconds + 's linear';
            f.transform = 'scaleX(0)';
        });
        timerState = { totalMs: seconds * 1000, startedAt: JPClock.now() };
    }
    function clearTimer() {
        fills(function(f) { f.transition = 'none'; f.transform = 'scaleX(0)'; });
        U.timer.classList.remove('jp-on');
        timerState = null;
    }
    function freezeTimer() {
        if (!timerState || !U) return;
        let left = Math.max(0, 1 - (JPClock.now() - timerState.startedAt) / timerState.totalMs);
        fills(function(f) { f.transition = 'none'; f.transform = 'scaleX(' + left + ')'; });
    }
    function thawTimer() {
        if (!timerState || !U) return;
        let remaining = Math.max(0, timerState.totalMs - (JPClock.now() - timerState.startedAt));
        fills(function(f, el) { void el.offsetWidth; f.transition = 'transform ' + (remaining / 1000) + 's linear'; f.transform = 'scaleX(0)'; });
    }
    JPClock.onPause(freezeTimer);
    JPClock.onResume(thawTimer);

    function stage(node) {
        U.stage.innerHTML = '';
        U.stage.appendChild(node);
        U.root.classList.toggle('jp-on-board', node === boardEl);     // who picks next matters here, and nowhere else
        U.root.classList.remove('jp-cued');
        return node;
    }

    function showPanel(html) {
        let p = stage(h('div', 'jp-panel', html));
        fitPanel(p);
        return p;
    }
    // A panel with little in it is a card in the middle of the screen, not a big empty box. (Screens
    // with a layout of their own set their class right after, and are left alone.)
    function fitPanel(p) {
        requestAnimationFrame(function() {
            if (!p.isConnected || p.classList.length > 1) return;
            p.classList.add('jp-card');
            if (p.scrollHeight > p.clientHeight + 2 || p.offsetHeight > U.stage.clientHeight - 10) p.classList.remove('jp-card');
        });
    }

    // The clue screen. opts.category ({ name, comments }) puts the category
    // strip across the top of the clue, with opts.value (e.g. "$600") beside it.
    // The band across its foot says what matters now: wait, ring in, what was said and the ruling. The
    // answer box opens in the same place, so the clue itself never moves.
    let clueEl = null, clueTextEl = null, clueSubEl = null, clueMediaEl = null, clueFootEl = null;
    function showClue(html, opts) {
        opts = opts || { };
        clueEl = h('div', 'jp-clue');
        if (opts.category && opts.category.name) {
            let strip = h('div', 'jp-clue-cat',
                '<span class="jp-clue-cat-name">' + esc(opts.category.name) + '</span>' +
                (opts.value ? '<span class="jp-clue-cat-val">' + esc(opts.value) + '</span>' : '') +
                (opts.category.comments ? '<span class="jp-clue-cat-note">' + esc(opts.category.comments) + '</span>' : ''));
            clueEl.appendChild(strip);
        }
        clueTextEl = h('div', 'jp-clue-text' + (S.upper && !opts.noUpper ? ' jp-upper' : '') + (opts.noUpper ? ' jp-special' : ''), html);
        clueMediaEl = null;
        clueSubEl = h('div', 'jp-clue-sub', '');
        clueFootEl = h('div', 'jp-clue-foot');
        clueFootEl.appendChild(clueSubEl);
        clueFootEl.appendChild(h('div', 'jp-cue-time', '<div class="jp-timer-fill"></div>'));
        clueFootEl.setAttribute('role', 'status');
        clueEl.appendChild(clueTextEl);
        clueEl.appendChild(clueFootEl);
        stage(clueEl);
        clueEl.dataset.fit = opts.noUpper ? '0' : '1';
        // The clue's media (probed ahead by probeMedia): rendered in one go, below
        // the text -- what loaded, or a single note for what the archive lacks.
        if (opts.media) {
            let mine = clueEl;
            renderMedia(opts.media, opts);
            if (opts.media.late) opts.media.late.then(function(r) { if (clueEl === mine) renderMedia(r, opts, true); });
        }
        fitClueText();
        return clueEl;
    }
    function renderMedia(r, opts, late) {
        if (!clueEl || !r) return;
        if (late) {
            // Files that arrived after the clue was drawn: add what loaded; the note stays.
            if (!clueMediaEl) { clueMediaEl = h('div', 'jp-clue-media'); clueEl.insertBefore(clueMediaEl, clueFootEl); }
            let added = false;
            for (let it of r.items) if (it.ok && it.el && !it.el.isConnected) { placeMedia(it, opts); added = true; }
            if (added) fitClueText();
            return;
        }
        if (clueMediaEl) return;
        let box = h('div', 'jp-clue-media');
        clueMediaEl = box;
        let kinds = { };
        for (let it of r.items) { if (it.ok && it.el) placeMedia(it, opts); else kinds[it.kind] = true; }
        if (r.missing) {
            // A strip at the foot of the clue, where every clue keeps room for it: you should know before you ring in.
            let kind = kinds.image && !kinds.audio && !kinds.video ? 'picture' : kinds.audio && !kinds.image && !kinds.video ? 'audio' : kinds.video && !kinds.image && !kinds.audio ? 'video' : 'media';
            let what = r.missing < r.total ? 'some media missing' : r.missing > 1 && kind == 'picture' ? 'missing ' + r.missing + ' pictures' : r.missing > 1 ? 'missing ' + kind + ' (' + r.missing + ' files)' : 'missing ' + kind;
            // The credit rule is about the show's contestants (whose archived responses are
            // what's scored); with none of them playing there is nothing to say about it.
            let credit = !realNames().length ? '' : S.mediaCredit == 'none' ? 'the show\'s contestants get no credit' : S.mediaCredit == 'full' ? 'scored as on TV' : 'the show\'s contestants get half credit';
            let old = clueEl.querySelector('.jp-clue-nomedia'); if (old) old.remove();
            let band = h('div', 'jp-clue-nomedia', '<span class="jp-clue-nomedia-head">Media clue:</span> <span class="jp-clue-nomedia-what">' + esc(what) + (credit ? ' — ' + credit : '') + '</span>');
            let strip = clueEl.querySelector('.jp-clue-cat');
            if (strip) strip.appendChild(band); else clueEl.insertBefore(band, clueEl.firstChild);   // right under the category, before the clue is read
        }
        if (!box.childNodes.length) { clueMediaEl = null; return; }
        clueEl.insertBefore(box, clueFootEl);
        fitClueText();
    }
    function placeMedia(it, opts) {
        let box = clueMediaEl;
        if (it.kind == 'image') { it.el.alt = ''; if (!it.el.complete) it.el.addEventListener('load', fitClueText); box.appendChild(it.el); }
        else if (it.kind == 'audio') { it.el.controls = true; box.appendChild(it.el); if (opts.playAudio !== false) { try { it.el.currentTime = 0; it.el.play().catch(function() { }); } catch (e) { } } }
        else if (it.kind == 'video') { it.el.controls = true; it.el.muted = false; box.appendChild(it.el); }
    }
    // A clue's video plays after the reading (audio plays with it); wait it out, up to 20 s.
    function playClueVideo(tok) {
        let v = clueMediaEl && clueMediaEl.querySelector('video');
        if (!v) return Promise.resolve();
        return new Promise(function(resolve) {
            let done = false, finish = function() { if (done) return; done = true; try { v.pause(); } catch (e) { } handlers.cont = null; resolve(); };
            v.addEventListener('ended', finish);
            v.addEventListener('error', finish);
            let t = setTimeout(finish, 20000);
            handlers.cont = function() { clearTimeout(t); finish(); };
            try { v.currentTime = 0; v.play().catch(finish); } catch (e) { finish(); }
        });
    }

    // ---- media in clues --------------------------------------------------
    // J! Archive links a media file for "seen here"/"heard here" clues but
    // rarely hosts it. Each file is probed once per game (an image load, or
    // the metadata of an audio/video file), so the clue can be drawn once,
    // with the media or with one note, instead of flickering through broken
    // placeholders. The verdicts use the result: on a clue whose media is
    // missing the contestants' credit follows the Media clues setting.
    function mediaKind(url) {
        if (/\.(jpe?g|png|gif|webp|bmp)(\?|$)/i.test(url)) return 'image';
        if (/\.(mp3|wav|m4a|aac|ogg|oga)(\?|$)/i.test(url)) return 'audio';
        if (/\.(mp4|webm|mov|m4v|ogv)(\?|$)/i.test(url)) return 'video';
        return 'other';
    }
    let mediaProbes = { };                                       // num -> { items, done (promise) }
    function probeMedia(info) {
        if (!mediaClue(info)) return null;
        if (mediaProbes[info.num]) { info.mediaStatus = mediaProbes[info.num].snapshot(); return mediaProbes[info.num]; }
        let items = info.media.map(function(url) { return { url: url, kind: mediaKind(url), ok: null, el: null }; });
        let probe = { items: items };
        probe.snapshot = function() {
            let r = { items: items.slice(), total: items.length, missing: items.filter(function(i) { return i.ok !== true; }).length, pending: items.filter(function(i) { return i.ok === null; }).length };
            return r;
        };
        probe.done = Promise.all(items.map(function(it) {
            return new Promise(function(resolve) {
                let done = false;
                let t = setTimeout(function() { finish(false); }, 4000);
                function finish(ok, el) { if (done) return; done = true; clearTimeout(t); it.ok = !!ok; it.el = ok ? el : null; resolve(it); }
                try {
                    if (it.kind == 'image') { let img = new Image(); img.onload = function() { finish(true, img); }; img.onerror = function() { finish(false); }; img.src = it.url; }
                    else if (it.kind == 'audio' || it.kind == 'video') { let el = document.createElement(it.kind); el.preload = 'metadata'; el.onloadedmetadata = function() { finish(true, el); }; el.onerror = function() { finish(false); }; el.src = it.url; }
                    else fetch(it.url, { method: 'HEAD' }).then(function(r) { finish(r.ok, null); }, function() { finish(false); });   // (cross-origin: usually can't tell; counts as missing)
                } catch (e) { finish(false); }
            });
        })).then(function() { return probe.snapshot(); });
        mediaProbes[info.num] = probe;
        probe.done.then(function(r) { if (G.current && G.current.num == info.num) G.current.mediaStatus = r; info.mediaStatus = r; });
        return probe;
    }
    // What to draw with the clue: the probe's state after at most a moment (a
    // 404 answers fast). Anything still pending counts as missing for the
    // note and the money; a slow file that does arrive is added when it does.
    function mediaFor(info, tok) {
        if (!mediaClue(info)) return Promise.resolve(null);
        let probe = probeMedia(info);
        return Promise.race([ probe.done, sleep(1200, tok) ]).then(function() {
            let r = probe.snapshot();
            info.mediaStatus = r;
            if (r.pending) r.late = probe.done;                     // showClue adds late arrivals
            return r;
        });
    }

    // Size the clue text like the show does: as large as will fit the panel,
    // wrapped in a column narrower than the panel so it runs to several lines.
    function fitClueText() {
        if (!clueEl || !clueTextEl || !clueEl.isConnected || clueEl.dataset.fit != '1') return;
        let strip = clueEl.querySelector('.jp-clue-cat');
        let W = clueEl.clientWidth, H = clueEl.clientHeight;
        if (W < 160) return;
        // The show's proportions: a narrow column of short lines (about 45% of
        // the width) in a type size tied to the screen, not to the clue's
        // length. Long clues get a wider column first, then a smaller size;
        // pictures and other extras below the text take from the height.
        let target = Math.max(18, Math.min(H * 0.1, W * 0.055));   // measured off the broadcast (~9% of the height), plus a little for this face's smaller capitals
        // The category strip: nearly the clue's size (a touch smaller), never more than a third of the
        // clue (a long name with a long note), and the clue clears it (20px in, inside the lights).
        let setStrip = function(px) {
            if (!strip) return;
            strip.style.fontSize = px + 'px';
            while (strip.offsetHeight > H * 0.3 && px > 15) { px = Math.max(15, px * 0.88); strip.style.fontSize = px + 'px'; }
            // A long name a little too wide for one line: smaller, rather than the money on a line of its own.
            let name = strip.querySelector('.jp-clue-cat-name'), val = strip.querySelector('.jp-clue-cat-val'), low = Math.max(15, px * 0.7), was = px;
            while (val && val.offsetTop > name.offsetTop + name.offsetHeight / 2 && px > low) { px -= 1; strip.style.fontSize = px + 'px'; }
            if (px <= low && val && val.offsetTop > name.offsetTop + name.offsetHeight / 2) strip.style.fontSize = was + 'px';
            clueEl.style.paddingTop = (strip.offsetHeight + 32) + 'px';
        };
        setStrip(Math.round(target * 0.82));
        // A picture or a video stands beside the words when the window is wider than it is tall, under them when it isn't.
        let shows = clueMediaEl && clueMediaEl.isConnected ? [ ...clueMediaEl.querySelectorAll('img, video') ] : [ ], beside = shows.length > 0 && W > H * 1.15;
        clueEl.classList.toggle('jp-beside', beside);
        let avail;
        let measure = function() {
            let cs = getComputedStyle(clueEl), room = clueEl.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0) - 6;
            let each = (beside ? room : room * 0.55) / Math.max(1, shows.length) - (shows.length > 1 ? 8 : 0);
            // The archive's pictures are small: up to half as large again, as far as there's room.
            shows.forEach(function(el) { el.style.maxHeight = Math.max(60, Math.floor(each)) + 'px'; el.style.height = el.naturalHeight ? Math.round(el.naturalHeight * 1.5) + 'px' : ''; });
            avail = room - (clueMediaEl && clueMediaEl.isConnected && !beside ? clueMediaEl.offsetHeight + 14 : 0);
        };
        measure();
        avail = Math.max(avail, 40);
        let fit = function(width) {
            clueTextEl.style.maxWidth = width + 'px';
            clueTextEl.style.width = width + 'px';
            let lo = 12, hi = target;
            clueTextEl.style.fontSize = hi + 'px';
            if (clueTextEl.scrollHeight <= avail && clueTextEl.scrollWidth <= width + 1) return hi;
            while (hi - lo > 0.5) {
                let mid = (lo + hi) / 2;
                clueTextEl.style.fontSize = mid + 'px';
                let fits = clueTextEl.scrollHeight <= avail && clueTextEl.scrollWidth <= width + 1;
                if (fits) lo = mid; else hi = mid;
            }
            return lo;
        };
        let fitAll = function() {
            let size = fit(Math.round(W * (beside || W >= 2200 ? 0.45 : W >= 1000 ? 0.52 : 0.6)));     // short lines on a big screen; a small one has none to give away
            if (beside) return size;
            if (size < target * 0.8) size = fit(Math.round(W * 0.64));
            if (size < target * 0.65) size = fit(Math.round(W * 0.76));
            return size;
        };
        let size = fitAll();
        // A long clue came out smaller than the strip: the strip follows it down, and the text gets the room back.
        if (strip && size < target * 0.82) { setStrip(Math.max(16, Math.round(size * 0.92))); measure(); avail = Math.max(avail, 40); size = fitAll(); }
        clueTextEl.style.fontSize = Math.floor(size) + 'px';
        fitFoot();
    }
    // What the band says, in letters as large as it has room for.
    function fitFoot() {
        if (!clueSubEl || !clueSubEl.isConnected) return;
        clueSubEl.style.fontSize = '';
        let room = clueFootEl.clientHeight - 6, px = parseFloat(getComputedStyle(clueSubEl).fontSize);
        while (clueSubEl.offsetHeight > room && px > 13) { px -= 1; clueSubEl.style.fontSize = px + 'px'; }
    }
    // Every category name as large as its own card allows, whole words and all of its note.
    function fitCategories() {
        if (!boardEl || !boardEl.isConnected) return;
        boardEl.querySelectorAll('.jp-cathead').forEach(function(card) {
            let W = card.clientWidth, H = card.clientHeight, note = !!card.querySelector('small');
            if (W < 30 || H < 20) return;
            let fits = function(px) { card.style.fontSize = px + 'px'; return card.firstElementChild.scrollWidth <= W - 16 && [ ...card.children ].reduce(function(a, c) { return a + c.offsetHeight; }, 0) <= H - 6; };
            card.classList.remove('jp-tight');
            let lo = 11, hi = Math.min(H * (note ? 0.27 : 0.32), W * 0.135, 44);
            if (fits(hi)) return;
            if (!fits(lo)) card.classList.add('jp-tight');         // the note is cut to its first line; it's read out, and comes with every clue
            while (hi - lo > 0.4) { let mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
            card.style.fontSize = lo + 'px';
        });
    }
    function fitStage() { fitClueText(); fitCategories(); }
    let fitObserver = null;
    function watchClueSize() {
        if (typeof ResizeObserver === 'undefined' || fitObserver) return;
        fitObserver = new ResizeObserver(fitStage);
        fitObserver.observe(U.stage);
        window.addEventListener('resize', fitStage);
        if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', fitStage);   // the letters arrived after the first screen was drawn
    }

    // tone: 'right' or 'wrong' for a ruling on somebody at this keyboard (the whole band turns green or red), or nothing.
    function setSub(html, tone) {
        if (!clueSubEl) return;
        clueSubEl.innerHTML = html;
        clueFootEl.className = 'jp-clue-foot' + (tone ? ' jp-tone-' + tone : '');
        U.root.classList.remove('jp-cued');
        fitFoot();
    }
    // What to do now, in the band: 'wait' while the host reads, 'go' while a press counts. The bottom
    // line keeps the same words, unseen meanwhile. Nothing here measures the page, so
    // the lights are never held up by it.
    function setCue(tone, html) {
        setHint(html);
        if (!clueSubEl || !clueSubEl.isConnected) return;
        clueSubEl.style.fontSize = '';
        clueSubEl.innerHTML = html;
        clueFootEl.className = 'jp-clue-foot jp-tone-' + tone;
        U.root.classList.add('jp-cued');
        let mine = clueSubEl;
        requestAnimationFrame(function() { if (clueSubEl === mine && U.root.classList.contains('jp-cued')) fitFoot(); });
    }
    // "Mark: What is the Nile?  Yes."
    function saidLine(who, said, wrote) { return '<span class="jp-part"><span class="jp-who">' + esc(who) + (wrote ? ' wrote:' : ':') + '</span> ' + said + '</span> '; }
    function ruled(ok, words) { return '<span class="jp-part jp-ruling ' + (ok ? 'jp-correct' : 'jp-incorrect') + '">' + words + '</span> '; }
    function correctLine(html) { return '<span class="jp-part"><span class="jp-note">Correct response:</span> <em class="correct_response">' + html + '</em></span> '; }
    // Said just what the archive has? Then there's nothing to add to "Yes."
    function saidExactly(said, correct) {
        let bare = function(t) { return JPJudge.stripHtml(String(t || '')).toLowerCase().replace(/^\s*(what|who|where|when)('s|\s+(is|are|was|were))\s+/, '').replace(/^(the|an?)\s+/, '').replace(/[^a-z0-9\u00c0-\uffff]+/g, ' ').trim(); };
        return !!bare(said) && bare(said) == bare(correct);
    }
    // theirs: the lights are on for the others only (you've missed this one): a paler frame.
    function setLit(on, theirs) { if (clueEl) { clueEl.classList.toggle('jp-lit', !!on); clueEl.classList.toggle('jp-theirs', !!on && !!theirs); if (on && !(early && early.clue === clueEl && JPClock.now() < early.until)) clueEl.classList.remove('jp-locked'); if (!on) nowHint = ''; } }
    // Ringing in too early: the frame turns red and the clue says why, for as long as the lockout lasts
    // (before the lights, long enough to read). "Now!" comes back only once a press will count.
    let early = null;        // { el, until (game clock), note, clue }
    function flashLocked() {
        if (!clueEl) return;
        let lit = clueEl.classList.contains('jp-lit'), until = JPClock.now() + S.lockoutMs;
        if (!early || early.clue !== clueEl) { early = { clue: clueEl, note: h('div', 'jp-early', '') }; early.note.setAttribute('role', 'status'); clueFootEl.appendChild(early.note); }
        early.until = until; early.words = lit ? until : JPClock.now() + Math.max(S.lockoutMs, 1300);
        early.note.textContent = lit ? 'Locked out for a moment' : 'Too early. Wait for the lights.';
        clueEl.classList.add('jp-locked');
        earlyTick();
    }
    function earlyTick() {
        let x = early; if (!x) return;
        if (x.timer) JPClock.clearTimeout(x.timer);
        let now = JPClock.now(), lit = x.clue.classList.contains('jp-lit');
        if (now >= x.until) x.clue.classList.remove('jp-locked');
        if (now >= (lit ? x.until : x.words)) { x.note.remove(); early = null; if (lit && nowHint && x.clue === clueEl) setCue('go', nowHint); return; }
        x.timer = JPClock.setTimeout(earlyTick, Math.max(20, Math.min(now < x.until ? x.until - now : Infinity, (lit ? x.until : x.words) - now)));
    }
    // What the bottom line says while the lights are on; held back while a lone player is locked out.
    let nowHint = '';
    function hintNow(html) {
        nowHint = html;
        if (early && early.clue === clueEl && JPClock.now() < early.until && humans().length == 1) { early.note.textContent = 'Locked out for a moment'; setHint('You rang in too early.'); earlyTick(); }
        else { setCue('go', html); if (early) earlyTick(); }
    }

    function renderPodiums() {
        U.podiums.innerHTML = '';
        let names = allPlayers();
        U.podiums.classList.toggle('jp-many', names.length > 4);
        U.podiums.style.gridTemplateColumns = 'repeat(' + Math.max(1, names.length) + ', 1fr)';
        for (let n of names) {
            let p = h('div', 'jp-podium' + (isHuman(n) ? ' jp-you' : '') + (G.control == n ? ' jp-control' : '') + (online() && G.online.left && G.online.left[n] ? ' jp-left' : online() && G.online.gone[n] ? ' jp-gone' : ''));
            p.dataset.who = n;
            let sc = G.scores[n] || 0;
            p.innerHTML = '<div class="jp-pscore' + (sc < 0 ? ' jp-neg' : '') + '">' + money(sc) + '</div>' +
                          '<div class="jp-pname">' + esc(n) + '</div><div class="jp-pline"></div><div class="jp-pdelta"></div>';
            U.podiums.appendChild(p);
        }
    }
    function podium(who) { return U.podiums.querySelector('.jp-podium[data-who="' + CSS.escape(who) + '"]'); }
    function lightPodium(who, on) {
        U.podiums.querySelectorAll('.jp-podium').forEach(function(p) { p.classList.remove('jp-lit'); });
        if (who && on !== false) { let p = podium(who); if (p) p.classList.add('jp-lit'); }
    }
    function podiumLine(who, html) { let p = podium(who); if (p) p.querySelector('.jp-pline').innerHTML = html || ''; }
    function clearPodiumLines() { U.podiums.querySelectorAll('.jp-pline').forEach(function(e) { e.innerHTML = ''; }); U.podiums.querySelectorAll('.jp-pdelta').forEach(function(e) { e.className = 'jp-pdelta'; e.textContent = ''; }); }
    function markOut(who, out) { let p = podium(who); if (p) p.classList.toggle('jp-out', !!out); }
    function clearOuts() { U.podiums.querySelectorAll('.jp-podium').forEach(function(p) { p.classList.remove('jp-out'); }); }

    function adjustScore(who, delta, show) {
        if (show == null) show = delta;
        G.scores[who] = (G.scores[who] || 0) + delta;
        let p = podium(who);
        if (!p) return;
        let sc = p.querySelector('.jp-pscore');
        sc.textContent = money(G.scores[who]);
        sc.classList.toggle('jp-neg', G.scores[who] < 0);
        let d = p.querySelector('.jp-pdelta');
        if (delta) {
            d.className = 'jp-pdelta'; void d.offsetWidth;             // starts its fade afresh
            if (show) { d.className = 'jp-pdelta ' + (show > 0 ? 'jp-plus' : 'jp-minus'); d.textContent = (show > 0 ? '+' : '-') + money(Math.abs(show)); }
            else d.textContent = '';
        }
    }

    // Every response of yours is kept, so a misjudged one can be fixed
    // afterwards (y/n right after the clue, or "Edit results" in the pause
    // menu). Only the money changes: the buzz, the rebound, control of the
    // board and the contestants' results stay as they happened.
    // rec: { kind: 'clue'|'dd'|'fj', round, category, value, amount, said, correct, outcome: 'right'|'wrong'|'none' }
    function addResult(rec) {
        rec.id = G.results.length;
        rec.applied = 0;
        G.results.push(rec);
        applyResult(rec);
        return rec;
    }
    function applyResult(rec) {
        let want = rec.outcome == 'right' ? rec.amount : rec.outcome == 'wrong' ? -rec.amount : 0;
        if (want != rec.applied) { adjustScore(rec.who || YOU, want - rec.applied, want); rec.applied = want; }
    }
    // opts.noControl: the money only (an online vote never moves the board).
    function setOutcome(rec, outcome, opts) {
        if (rec.outcome == outcome) return;
        let before = Object.assign({ }, G.scores);
        if (rec.outcome == 'right') G.stats.correct--; else if (rec.outcome == 'wrong') G.stats.wrong--;
        if (outcome == 'right') G.stats.correct++; else if (outcome == 'wrong') G.stats.wrong++;
        rec.outcome = outcome;
        applyResult(rec);
        reconcileOthers(rec);
        if (!(opts && opts.noControl)) followControl(rec);
        refreshRecord();
        amendUnfinished(before, rec);
    }
    // Control of the board follows your result on the clue just played: right,
    // the board is yours; wrong, it goes to whoever answered right after you,
    // or stays with the player who picked the clue. Earlier clues are left
    // alone (the board has moved on since). If the change lands while the
    // next pick is being made, the pick starts over with the right player.
    function controlFor(rec) {
        if (rec.outcome == 'right') return rec.who || YOU;
        let winner = (rec.others || [ ]).find(function(o) { return o.right && (rec.othersDelta || { })[o.who]; });
        if (winner) return winner.who;
        let snap = (G.history || [ ]).slice().reverse().find(function(h) { return h.num == rec.num; });
        return snap ? snap.control : G.control;
    }
    function followControl(rec) {
        if (rec.kind == 'fj') return;
        let last = (G.results || [ ])[G.results.length - 1];
        if (rec !== last) return;                                  // only the most recent clue
        if (G.phase == 'clue') { if (G.current && G.current.num == rec.num) G.pendingControl = true; return; }   // settled when the clue ends
        if (G.phase != 'pick') return;
        let who = controlFor(rec);
        if (who == G.control) return;
        setControl(who);
        restartPick();
    }
    let pickListener = null;
    function restartPick() {
        runToken++;
        let tok = runToken;
        handlers = { buzz: null, override: null, cont: null, pick: null, submit: null, inputBuzz: null };
        if (pickListener) { try { pickListener.stop(); } catch (e) { } pickListener = null; }
        JPAudio.stopSpeaking();
        runGame(tok, G.round, true);
    }
    // The contestants who rang in after you (rec.others, in broadcast order, with
    // the money each one's archived response is worth). If you were right they
    // never got the chance, so their money comes off; if you were wrong (or
    // scratched), they play it out and it goes back on.
    function reconcileOthers(rec) {
        if (!rec.others || !rec.others.length) return;
        let applied = rec.othersDelta || (rec.othersDelta = { });
        for (let o of rec.others) {
            let want = rec.outcome != 'right' ? o.delta : 0, cur = applied[o.who] || 0;
            if (want != cur) { adjustScore(o.who, want - cur); applied[o.who] = want; }
        }
    }
    function setControl(who) {
        G.control = who;
        U.podiums.querySelectorAll('.jp-podium').forEach(function(p) { p.classList.toggle('jp-control', p.dataset.who == who); });
    }

    // Final Jeopardy! and the end: nobody picks a clue any more, so nobody is marked as picking.
    function noPicker() { U.podiums.querySelectorAll('.jp-control').forEach(function(p) { p.classList.remove('jp-control'); }); }

    function showAnswerStrip(on, listening, who) {
        U.answer.classList.toggle('jp-show', !!on);
        // Over the foot of a clue (which keeps that room free), so the clue's text doesn't
        // reflow the moment you ring in; under the stage everywhere else.
        U.answer.classList.toggle('jp-over', !!on && !!(clueEl && clueEl.isConnected && clueEl.dataset.fit == '1'));
        U.mic.className = 'jp-mic' + (listening ? ' jp-listening' : '');
        // Typing needs no label (the box says so itself), except whose turn it is when several share the keyboard.
        U.mic.textContent = listening ? 'Listening…' : S.answerMode == 'speech' ? 'Mic off' : who && who != YOU ? who : '';
        U.heard.textContent = '';
        U.input.value = '';
        U.input.placeholder = listening ? 'or type it' : 'Type your response';
        if (on) setTimeout(function() { U.input.focus(); }, 0);
        else U.input.blur();
    }

    // ------------------------------------------------------------- speech

    // The host: the studio voice when it's chosen and loaded, else the system voice.
    function usingNeural() { return S.voiceEngine == 'neural' && typeof JPNeural !== 'undefined' && JPNeural.ready; }
    function hostOpts(rateMul, kind) {
        return usingNeural()
            ? { engine: 'neural', neuralVoice: S.neuralVoice, rate: S.rate * (rateMul || 1), kind: kind || 'line' }
            : { voice: hostVoice, rate: S.rate * (rateMul || 1) };
    }
    function hostText(text, kind) { return usingNeural() ? JPReader.forNeural(text, kind || 'line') : text; }
    function hostSay(text, kind) {
        return JPAudio.speak(hostText(text, kind), hostOpts(1, kind));
    }
    function contestantUsesNeural() { return usingNeural() && S.contestantEngine != 'system'; }
    function contestantOpts(who) {
        return contestantUsesNeural()
            ? { engine: 'neural', neuralVoice: neuralVoiceMap[who] || S.neuralVoice, rate: S.rate, kind: 'line' }
            : { voice: voiceMap[who] || hostVoice, rate: S.rate, pitch: 1.0 };
    }
    function contestantSay(who, text) {
        if (!S.contestantVoices) return Promise.resolve(false);
        return JPAudio.speak(contestantUsesNeural() ? JPReader.forNeural(text, 'line') : text, contestantOpts(who));
    }

    // Studio voices for the contestants: distinct from the host's and from each
    // other, matched to a guess at the contestant's gender from the first name
    // (the archive records no pronouns; a wrong guess only means a voice that
    // fits less well). Each voice is a 0.5 MB file the engine fetches once and
    // caches alongside the model.
    const NEURAL_POOL = {
        m: [ 'am_fenrir', 'am_puck', 'bm_george', 'am_eric', 'am_liam', 'am_onyx', 'bm_lewis', 'am_michael', 'bm_daniel', 'am_echo', 'bm_fable' ],
        f: [ 'af_heart', 'af_bella', 'af_sarah', 'af_nicole', 'bf_emma', 'af_nova', 'bf_isabella' ],
    };
    const FEMALE_NAMES = 'mary patricia jennifer linda elizabeth barbara susan jessica sarah karen lisa nancy betty sandra margaret ashley kimberly emily donna michelle carol amanda melissa deborah stephanie dorothy rebecca sharon laura cynthia amy kathleen angela shirley brenda emma anna pamela nicole samantha katherine christine helen debra rachel carolyn janet maria catherine heather diane olivia julie joyce victoria ruth virginia lauren kelly christina joan evelyn judith andrea hannah megan cheryl jacqueline martha madison teresa gloria sara janice ann kathryn abigail sophia frances jean alice judy isabella julia grace amber denise danielle marilyn beverly charlotte natalie theresa diana brittany doris kayla alexis lori marie erin chloe zoe ella lily mia ava lucy claire nora leah audrey stella hazel eleanor violet aurora savannah brooklyn bella skylar paisley naomi elena caroline sadie eva aria scarlett penelope layla riley zoey ellie ivy aubrey kennedy autumn piper quinn maya faith molly josephine ruby jade alyssa jasmine hailey taylor sydney jordan morgan casey robin jamie leslie dana kim tracy stacy tina wendy tammy carla connie rita rosa paula peggy anita bonnie irene jill jenny kristen kristin krista kate katie kathy cathy cindy debbie liz beth becky jane joanne jo sue suzanne sally rose eileen ellen colleen holly heidi april amanda allison alison alexandra alexa erica erika monica veronica valerie vanessa vicki vickie wanda yolanda yvonne yvette adrienne alicia amelia angelica ariana bianca bridget brooke camille candace cassandra celeste cecilia claudia courtney crystal daisy dawn desiree elaine esther fiona gabriela gabrielle genevieve gina gwen harriet ingrid iris jackie jada janelle jeanette jenna joanna jocelyn jolene juliet kara karla kayleigh kelsey kendra kerry kirsten kristina kylie lacey lana latoya lena lillian lindsay lindsey lorraine louise lydia lynn mackenzie mandy marcia margo marissa marjorie meredith mindy miranda miriam nadia natasha nina norma octavia pauline phoebe priscilla regina renee rhonda roberta rochelle rosemary roxanne sabrina selena serena shannon shelley sheila sherry simone sonia sonya sophie stacey tabitha tamara tanya tara tasha tiffany toni tonya trisha ursula vera vivian whitney willow zara mallory meghan maggie annie carrie trina ellie lisa marcy'.split(' ');
    const MALE_NAMES = 'james john robert michael william david richard joseph thomas charles christopher daniel matthew anthony mark donald steven paul andrew joshua kenneth kevin brian george timothy ronald edward jason jeffrey ryan jacob gary nicholas eric jonathan stephen larry justin scott brandon benjamin samuel gregory alexander frank patrick raymond jack dennis jerry tyler aaron jose adam nathan henry douglas zachary peter kyle noah ethan jeremy walter christian keith roger terry austin sean gerald carl harold dylan arthur lawrence jordan jesse bryan billy bruce gabriel joe logan alan juan albert willie elijah wayne randy vincent mason roy ralph bobby russell bradley philip eugene louis harry howard fred fredrick frederick leo luke liam owen oliver isaac caleb connor hunter cameron evan levi lucas landon nolan wyatt eli miles max leon ivan felix hugo jasper simon oscar victor marcus martin clark chase cole colin dean derek drew glenn grant graham ian jake jared jay jeff jim jimmy joel johnny jon josh ken kent kirk lance lee lloyd lonnie lyle marc mike mitch mitchell neil nick norman pat phil rick ricky rob rod rodney ron ross rusty sam shane shawn stan stanley steve stuart ted todd tom tommy tony travis trevor troy vern vernon wade warren wes wesley will alec alex andre angelo antonio armando arturo barry bart ben bernard bill blake brad brent brett brody bryce byron cal calvin carlos carter cedric cesar chad chris clay clayton cliff clifford clint clinton clyde cody conrad corey craig curtis dale dallas damon dan dane darren darryl dave davis dax dominic don doug duane dustin dwayne dwight earl ed eddie edwin elliot elliott emmett ernest ernie floyd forrest ray luigi guy ari levi rudy cody jody elijah isaiah noah micah jonah judah josiah francis gene geoffrey gilbert gordon guy hank hans harvey heath herbert herman homer horace irving jamal javier jeremiah jerome jesus jorge julian julio kelvin kurt kurtis lamar leonard leroy lester lorenzo luis luther malcolm manuel mario marvin maurice maxwell melvin milton morris moses nathaniel nelson nigel noel omar orlando otis pablo pedro percy perry preston quentin quincy rafael ramon randall raul reginald rex ricardo roberto roland rudy rufus salvador sergio seth sheldon sidney spencer sterling stewart terrence theodore tim toby tyrone vance virgil wallace walt wendell wilbur wilson winston xavier zack'.split(' ');
    function guessGender(name) {
        if (typeof JPNames !== 'undefined') { let g = JPNames.gender(name); if (g) return g; }
        let first = String(name || '').trim().toLowerCase().split(/[\s.-]+/)[0];
        if (!first) return 'm';
        if (FEMALE_NAMES.indexOf(first) >= 0) return 'f';
        if (MALE_NAMES.indexOf(first) >= 0) return 'm';
        return /a$/.test(first) && !/^(joshua|ezra|luca|ira|asa|mustafa|dakota|nikita|akira|kota)$/.test(first) ? 'f' : 'm';   // unknown name: a final -a is the one reliable hint
    }
    let neuralVoiceMap = { };
    function setupNeuralVoices() {
        neuralVoiceMap = { };
        let used = { }; used[S.neuralVoice || 'am_michael'] = true;
        let names = realNames().concat(ghostNames());
        names.forEach(function(n) {
            let g = guessGender(n);
            let pick = NEURAL_POOL[g].find(function(v) { return !used[v]; }) || NEURAL_POOL[g == 'm' ? 'f' : 'm'].find(function(v) { return !used[v]; }) || S.neuralVoice;
            used[pick] = true;
            neuralVoiceMap[n] = pick;
        });
    }
    // Every line of dialogue except the clue itself can be clicked through:
    // say() and csay() are hostSay/contestantSay that a click, the buzz key or
    // Enter cut short (the clue reading stays as it is — clicking then is a buzz).
    function say(text, tok, kind) { return hostSaySkippable(text, tok, 1, kind); }
    function csay(who, text, tok) {
        if (!S.contestantVoices) return Promise.resolve({ alive: alive(tok), skipped: false });
        return new Promise(function(resolve) {
            let done = false;
            handlers.cont = function() { if (done) return; done = true; handlers.cont = null; JPAudio.stopSpeaking(); resolve({ alive: alive(tok), skipped: true }); };
            contestantSay(who, text).then(function() { if (done) return; done = true; handlers.cont = null; resolve({ alive: alive(tok), skipped: false }); });
        });
    }
    // Speak, but let a click / the buzz key / Enter cut it short.
    // Resolves { alive, skipped }. rateMul scales the reading speed.
    function hostSaySkippable(text, tok, rateMul, kind) {
        return new Promise(function(resolve) {
            let done = false;
            handlers.cont = function() { if (done) return; done = true; handlers.cont = null; JPAudio.stopSpeaking(); resolve({ alive: alive(tok), skipped: true }); };
            JPAudio.speak(hostText(text, kind), hostOpts(rateMul, kind)).then(function() {
                if (done) return; done = true; handlers.cont = null; resolve({ alive: alive(tok), skipped: false });
            });
        });
    }

    function setupVoices() {
        hostVoice = JPAudio.voiceByName(S.hostVoice) || JPAudio.defaultHostVoice();
        let names = realNames().concat(ghostNames());
        let vs = JPAudio.contestantVoices(hostVoice, names.length);
        voiceMap = { };
        names.forEach(function(n, i) { voiceMap[n] = vs[i]; });
        setupNeuralVoices();
    }

    // ---------------------------------------------------------- key input

    // The human whose ring-in key this is (index), or -1.
    function buzzIndex(e) {
        let hs = humans();
        for (let i = 0; i < hs.length; i++) {
            if (online() && hs[i] != G.online.me) continue;
            let k = online() ? humanKey(0) : humanKey(i);
            if (k == 'Shift' ? e.key == 'Shift' : (e.key == k || (k == ' ' && e.code == 'Space') || (k.length == 1 && e.key.length == 1 && e.key.toLowerCase() == k.toLowerCase()))) return i;
        }
        return -1;
    }
    function isBuzz(e) { return buzzIndex(e) >= 0; }
    function mouseHuman() { if (online()) return G.online.me; let hs = humans(); if (hs.length == 1) return hs[0]; let i = S.mousePlayer == null ? 0 : +S.mousePlayer; return (i >= 0 && i < hs.length) ? hs[i] : null; }

    function onKey(e) {
        if (!liveActive) return;
        if (keyCapture) { e.preventDefault(); e.stopPropagation(); keyCapture(e); return; }
        if (e.target === U.input) return; // handled on the input itself
        let tn = e.target && e.target.tagName;
        if (tn == 'INPUT' || tn == 'TEXTAREA' || tn == 'SELECT') {
            if (e.key == 'Escape') { e.preventDefault(); showPauseMenu(); }
            return; // let people type in wager / settings fields
        }
        if (isFullScreenKey(e)) { e.preventDefault(); toggleFullScreen(); return; }   // works in the pause menu too
        if (pauseEl && e.key != 'Escape') return;
        if (comingBack && e.key != 'Escape') { if (buzzIndex(e) >= 0 || e.key == 'Enter') e.preventDefault(); return; }
        // A button or link reached with Tab answers to Enter and Space, unless that key rings in right now.
        if ((e.key == 'Enter' || e.key == ' ') && !handlers.buzz && e.target.closest && (!handlers.cont || e.target.closest('.jp-wager-panel')) && e.target.closest('.jp-panel') && e.target.closest('button, a, summary')) return;
        if (handlers.pickKey && handlers.pickKey(e)) { e.preventDefault(); return; }
        if (e.repeat && isBuzz(e)) { e.preventDefault(); return; }
        let bi = buzzIndex(e);
        if (bi >= 0) {
            e.preventDefault();
            if (handlers.buzz) handlers.buzz(humans()[bi]);
            else if (handlers.cont) handlers.cont();
            return;
        }
        switch (e.key) {
          case 'Enter':
            e.preventDefault();
            if (handlers.cont) handlers.cont();
            break;
          case 'Escape':
            e.preventDefault();
            showPauseMenu();
            break;
          case 'y': case 'Y': case '+': case '=':
            if (handlers.override) { e.preventDefault(); handlers.override(true); }
            else if (online()) { e.preventDefault(); voteKey(true); }
            break;
          case 'n': case 'N': case '-':
            if (handlers.override) { e.preventDefault(); handlers.override(false); }
            else if (online()) { e.preventDefault(); voteKey(false); }
            break;
          case 'p': case 'P':
            if (online()) { e.preventDefault(); callPause(); }
            break;
        }
    }

    // ------------------------------------------------------------- screens

    function buzzKeyName(who) {
        if (online()) return keyName(humanKey(0));
        let i = who ? humans().indexOf(who) : 0;
        return keyName(humanKey(i < 0 ? 0 : i));
    }
    // "Space" for one player; "Space / A / L" for several (any of them moves the game on).
    function anyKeyHtml() {
        if (online()) return '<span class="jp-key">' + buzzKeyName() + '</span>';
        return humans().map(function(hm) { return '<span class="jp-key">' + buzzKeyName(hm) + '</span>'; }).join(' / ');
    }

    // Who's at the keyboard: one to three people, each with a ring-in key
    // (one of them may use the mouse too), and whether the broadcast's
    // contestants play as well.
    const RESERVED_KEYS = { 'Escape': 1, 'Enter': 1, 'Tab': 1, 'y': 1, 'n': 1, '+': 1, '-': 1, '=': 1, 'Meta': 1, 'Control': 1, 'Alt': 1, 'CapsLock': 1 };
    function playersSection(brief) {
        let count = online() ? 1 : clamp(+S.playerCount || 1, 1, 3), rows = '';
        for (let i = 0; i < count; i++) {
            let p = S.players[i] || { };
            rows += '<div class="jp-player-row" data-i="' + i + '">' +
                (count > 1 ? '<input class="jp-pname" maxlength="16" placeholder="' + (i == 0 ? 'You' : 'Player ' + (i + 1)) + '" value="' + esc(p.name || '') + '"> ' : '') +
                (count > 1 ? (brief ? '' : 'rings in with ') : 'Ring in with ') + '<button class="jp-btn jp-secondary jp-small jp-key-btn" title="Choose another key">' + esc(keyName(humanKey(i))) + '</button>' +
                (count > 1 ? ' <label><input type="radio" name="jp-mouse" value="' + i + '"' + (+S.mousePlayer == i ? ' checked' : '') + '>' + (brief ? 'mouse' : 'or the mouse') + '</label>' : ' <span class="jp-note">or the mouse</span>') +
                '</div>';
        }
        if (count > 1 && !brief) rows += '<div class="jp-player-row jp-note"><label><input type="radio" name="jp-mouse" value="-1"' + (!(+S.mousePlayer >= 0 && +S.mousePlayer < count) ? ' checked' : '') + '> nobody rings in with the mouse</label></div>';
        if (online()) return '<div class="jp-players">' + rows + '</div>';
        let show = '<div><label><input type="checkbox" data-s="contestantsOn"' + (S.contestantsOn !== false ? ' checked' : '') + '>The contestants play too</label>' + (G && G.round ? ' <span class="jp-note">(from the next game)</span>' : '') + '</div>';
        if (brief) return '<div class="jp-players">' + rows + '</div>' + show;
        return '<select data-s="playerCount" aria-label="Players at this keyboard">' + [[1, 'Just me'], [2, 'Two of us'], [3, 'Three of us']].map(function(o) { return '<option value="' + o[0] + '"' + (count == o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
            '<div class="jp-players">' + rows + '</div>' +
            show +
            (count > 1 ? '<div class="jp-note">You share the screen, the keyboard and the microphone. Whoever is right picks the next clue. Everyone gets a saved game under their own name.</div>' : '');
    }
    let keyCapture = null;    // while a ring-in key button waits for a key press
    let onlineSynced = false; // your saved games have gone up to the account once this page load
    function bindPlayers(panel) {
        let wrap = panel.querySelector('.jp-players-wrap');
        if (!wrap) return;
        let refresh = function() {
            wrap.innerHTML = playersSection(wrap.dataset.brief); bindPlayers(panel);
            let intro = panel.querySelector('.jp-intro'); if (intro) intro.innerHTML = setupIntro();
            // On the setup screen the podiums show who's playing; a running game keeps its players.
            if (G && !G.round && !G.recorded) { G.humans = humanNames(); G.scores = { }; for (let n of allPlayers()) G.scores[n] = 0; renderPodiums(); }
        };
        let pc = wrap.querySelector('[data-s="playerCount"]');
        if (pc) pc.addEventListener('change', function() { S.playerCount = clamp(+pc.value || 1, 1, 3); if (S.playerCount == 1) S.mousePlayer = 0; saveSettings(); refresh(); });
        let co = wrap.querySelector('[data-s="contestantsOn"]');
        if (co) co.addEventListener('change', function() { S.contestantsOn = co.checked; saveSettings(); refresh(); });
        wrap.querySelectorAll('input[name="jp-mouse"]').forEach(function(r) { r.addEventListener('change', function() { if (r.checked) { S.mousePlayer = +r.value; saveSettings(); } }); });
        wrap.querySelectorAll('.jp-pname').forEach(function(inp) {
            let i = +inp.closest('.jp-player-row').dataset.i;
            inp.addEventListener('input', function() {
                S.players[i] = S.players[i] || { key: humanKey(i) }; S.players[i].name = inp.value; saveSettings();
                let intro = panel.querySelector('.jp-intro'); if (intro) intro.innerHTML = setupIntro();
                if (G && !G.round && !G.recorded) { G.humans = humanNames(); G.scores = { }; for (let n of allPlayers()) G.scores[n] = 0; renderPodiums(); }
            });
        });
        wrap.querySelectorAll('.jp-key-btn').forEach(function(b) {
            b.onclick = function(ev) {
                ev.stopPropagation();
                let i = +b.closest('.jp-player-row').dataset.i;
                b.textContent = 'press a key…'; b.classList.add('jp-on'); b.blur();
                let cancel = function() { b.textContent = keyName(humanKey(i)); b.classList.remove('jp-on'); keyCapture = null; };
                keyCapture = function(e) {
                    let k = (e.key == ' ' || e.code == 'Space') ? ' ' : e.key.length == 1 ? e.key.toLowerCase() : e.key;
                    if (k == 'Escape') { cancel(); return; }
                    if (RESERVED_KEYS[k] || RESERVED_KEYS[e.key]) { b.textContent = 'not that one…'; return; }
                    for (let j = 0; j < clamp(+S.playerCount || 1, 1, 3); j++) if (j != i && humanKey(j) == k) { b.textContent = 'taken — another…'; return; }
                    S.players[i] = S.players[i] || { }; S.players[i].key = k;
                    if (i == 0) S.buzzKey = k;
                    saveSettings(); cancel();
                    let intro = panel.querySelector('.jp-intro'); if (intro) intro.innerHTML = setupIntro();
                };
                setTimeout(function() { if (keyCapture) { let off = function() { if (keyCapture) cancel(); document.removeEventListener('mousedown', off, true); }; document.addEventListener('mousedown', off, true); } }, 0);
            };
        });
    }
    // Who's playing, in a line.
    function setupIntro() {
        let names = realNames().concat(ghostNames()), hs = humanNames();
        let when = airDateLabel().replace(/^\w+, /, '');
        return '<h1>' + (names.length ? (hs.length == 1 ? 'You' : hs.length == 2 ? 'The two of you' : 'The three of you') + ' against ' + esc(joinNatural(names))
                                      : hs.length == 1 ? 'Just you and the board' : esc(joinNatural(hs))) + '</h1>' +
            '<p class="jp-sub">' + (realNames().length ? 'They played this game on TV' + (when ? ' on ' + esc(when) : '') + ', and answer as they did then.' : 'The clues' + (when ? ' from the ' + esc(when) + ' show' : ' from this show') + ', with nobody from TV playing.') + '</p>';
    }
    // Who's playing, each at a stand with a lamp on it: the words of the title, seen.
    function lineup() {
        return realNames().concat(ghostNames(), humanNames()).map(function(n) {
            return '<div class="jp-stand' + (isHuman(n) || humanNames().indexOf(n) >= 0 ? ' jp-you' : '') + '"><span class="jp-lamp">' + BUZZER + '</span><b>' + esc(n) + '</b></div>';
        }).join('');
    }
    // How to play, in three pictures; after a first finished game it folds away.
    function howToPlay() {
        let hs = humanNames();
        let key = function(i) { return '<span class="jp-key">' + keyName(humanKey(i)) + '</span>'; };
        let ring = hs.length == 1 ? 'Then press ' + key(0) + ' or click.'
                                  : 'Then ring in, each with your own key.';
        let step = function(art, name, text) { return '<li>' + HOW_ART[art] + '<div><b>' + name + '</b><span>' + text + '</span></div></li>'; };
        return '<ol class="jp-how">' + step('listen', 'Listen', 'The host reads the clue.') +
            step('ring', 'Wait for the lights', ring + ' Too early, and you\'re locked out for a moment.') +
            step('answer', S.micMode == 'off' ? 'Type your answer' : 'Say your answer', 'Get it right and you pick the next clue.') + '</ol>';
    }

    // The three choices most people make before a game, as buttons.
    const PACE = { easy: 'about 1.5 seconds after the lights', medium: 'about half a second after the lights', hard: 'about 0.3 seconds after the lights', champion: 'about 0.2 seconds after the lights: tournament speed', custom: 'at the speed you set in Settings' };
    const LENGTH_NOTE = { full: 'Two rounds and the final: about 20 minutes.', short: 'One round and the final: about 10 minutes.' };
    // How long this page's next game is. The daily game is a short one for everyone; a friend's challenge is as long as theirs was.
    function dailySetup() { return !challenge && !online() && humanNames().length == 1 && !!dailyHere(); }
    // Where the archive has only one of the two rounds, there's nothing to choose: without the second the game is a short one.
    function twoRounds() { return roundNums('J').length > 0 && roundNums('DJ').length > 0; }
    function shortNext() { return online() ? false : !twoRounds() ? roundNums('J').length > 0 : challenge ? !!challenge.short : dailySetup() || S.gameLength == 'short'; }
    function quickChoices() {
        let sr = JPAudio.recognitionSupported();
        let seg = function(key, label, opts) {
            return '<div class="jp-q"><div class="jp-q-label" id="jp-q-' + key + '">' + label + '</div><div class="jp-seg" role="group" aria-labelledby="jp-q-' + key + '" data-q="' + key + '">' +
                opts.map(function(o) { return '<button type="button" data-v="' + o[0] + '"' + (o[2] ? ' disabled title="' + esc(o[2]) + '"' : '') + '>' + o[1] + '</button>'; }).join('') + '</div></div>';
        };
        return '<div class="jp-quick">' +
            seg('difficulty', 'Difficulty', [ [ 'easy', 'Easy' ], [ 'medium', 'Medium' ], [ 'hard', 'Hard' ], [ 'champion', 'Champion' ] ]) +
            seg('micMode', 'You answer', [ [ 'speech', 'Out loud', sr ? '' : 'Speech recognition is not available in this browser' ], [ 'off', 'Typing' ] ]) +
            seg('gameLength', 'Length', [ [ 'full', 'Whole game' ], [ 'short', 'Short' ] ]) +
            '</div><p class="jp-note jp-pace"></p>';
    }
    // Someone playing alone gets one thing to do: Start. Playing with people, and the better voice, are a
    // button each below it, and open beside it. Once opened (or signed in, or with two players) they stay open.
    function peopleOpen() { return clamp(+S.playerCount || 1, 1, 3) > 1 || !!waiter || !!S.peopleOpen; }
    function refreshDoors(panel) {
        let grid = panel && panel.querySelector('.jp-setup-grid'); if (!grid) return;
        let people = grid.querySelector('.jp-people'), kit = grid.querySelector('.jp-kit'), open = peopleOpen();
        people.hidden = !open; grid.querySelector('.jp-door-people').hidden = open;
        grid.querySelector('.jp-people-close').hidden = clamp(+S.playerCount || 1, 1, 3) > 1 || !!waiter;
        // The voice is offered from the second visit on: the first is for playing.
        grid.querySelector('.jp-door-voice').hidden = !(kit.dataset.mode == 'offer' && !S.kitOpen && (loadScores().length || unfinished()));
        grid.classList.toggle('jp-alone', people.hidden && kit.hidden);
        grid.querySelector('.jp-doors').hidden = ![ ...grid.querySelectorAll('.jp-door, .jp-from-friend') ].some(function(b) { return !b.hidden; });
    }
    function bindDoors(panel) {
        let show = function(sel) { let el = panel.querySelector(sel); el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); };
        panel.querySelector('.jp-door-people').onclick = function() { S.peopleOpen = true; saveSettings(); refreshDoors(panel); show('.jp-people'); };
        panel.querySelector('.jp-people-close').onclick = function() { S.peopleOpen = false; saveSettings(); refreshDoors(panel); panel.querySelector('.jp-door-people').focus(); };
        panel.querySelector('.jp-door-voice').onclick = function() { S.kitOpen = true; saveSettings(); refreshKit(panel); show('.jp-kit'); };
    }
    // Two or three people at this one keyboard: with the other ways to play with people.
    function hereBox() {
        return '<div class="jp-here"><div class="jp-q-label" id="jp-q-playerCount">Players at this computer</div><div class="jp-seg" role="group" aria-labelledby="jp-q-playerCount" data-q="playerCount">' +
            [ 1, 2, 3 ].map(function(n) { return '<button type="button" data-v="' + n + '">' + n + '</button>'; }).join('') + '</div><div class="jp-players-wrap" data-brief="1" hidden></div></div>';
    }
    function refreshQuick(panel) {
        let u = unfinished(), day = panel.querySelector('.jp-daily'); if (day) day.hidden = humanNames().length != 1 || !!(u && !u.daily);     // a game begun here on another day comes first
        let now = { difficulty: S.difficulty, micMode: S.micMode == 'off' ? 'off' : 'speech', playerCount: String(clamp(+S.playerCount || 1, 1, 3)), gameLength: shortNext() ? 'short' : 'full' };
        panel.querySelectorAll('.jp-seg').forEach(function(g) {
            g.querySelectorAll('button').forEach(function(b) { b.setAttribute('aria-pressed', b.dataset.v == now[g.dataset.q] ? 'true' : 'false'); });
        });
        let pace = panel.querySelector('.jp-pace');
        if (pace) pace.textContent = (realNames().length ? 'They ring in ' + (PACE[S.difficulty] || PACE.easy) + '. ' : 'Nobody else rings in. ') + (u ? '' : LENGTH_NOTE[now.gameLength]);
        let len = panel.querySelector('[data-q="gameLength"]'); if (len) len.parentElement.hidden = !!challenge || dailySetup() || !twoRounds();
        let intro = panel.querySelector('.jp-intro'); if (intro) intro.innerHTML = setupIntro();
        let how = panel.querySelector('.jp-how-slot'); if (how) how.innerHTML = howToPlay();
        let line = panel.querySelector('.jp-lineup'); if (line) line.innerHTML = lineup();
    }
    function bindQuick(panel) {
        panel.querySelectorAll('.jp-seg button').forEach(function(b) {
            b.onclick = function() {
                let key = b.parentElement.dataset.q, v = b.dataset.v;
                if (key == 'micMode' && v == 'speech') v = S.micMode != 'off' ? S.micMode : 'always';
                if (key == 'playerCount') { v = +v; if (v == 1) S.mousePlayer = 0; }
                changeSetting(key, v, panel);
                refreshSetup(panel);
            };
        });
        refreshSetup(panel);
    }
    // The first screen after any setting changed, there or in the Settings window.
    function refreshSetup(panel) {
        refreshQuick(panel);
        let wrap = panel.querySelector('.jp-players-wrap');
        if (wrap) { wrap.hidden = clamp(+S.playerCount || 1, 1, 3) < 2; wrap.innerHTML = playersSection(true); bindPlayers(panel); }
        if (G && !G.round && !G.recorded) { G.humans = humanNames(); G.scores = { }; for (let n of allPlayers()) G.scores[n] = 0; renderPodiums(); }
        refreshKit(panel);
        micPromptNote(panel);
        offerUnfinished(panel);
    }
    // With a game of yours left unfinished here, going on with it is the yellow button.
    function offerUnfinished(panel) {
        let go = panel.querySelector('.jp-go-on'), start = panel.querySelector('.jp-start'), u = unfinished();
        if (!go || !start) return;
        go.hidden = !u;
        start.classList.toggle('jp-secondary', !!u); start.textContent = u ? 'Start over' : 'Start the game';
        if (u) go.textContent = humans().length == 1 && u.scores[YOU] != null ? 'Continue your game, at ' + money(u.scores[YOU]) : 'Continue your game';
    }
    // Chrome's own question about the microphone comes at Start: nobody should be surprised by it.
    function micPromptNote(panel) {
        let el = panel.querySelector('.jp-mic-first'); if (!el) return;
        el.hidden = false; el.textContent = '\u00a0';                    // the line keeps its room, so nothing moves
        if (S.micMode == 'off' || !navigator.permissions || !navigator.permissions.query) return;
        try { navigator.permissions.query({ name: 'microphone' }).then(function(p) { if (!el.isConnected || S.micMode == 'off') return; el.textContent = p.state == 'denied' ? 'The microphone is blocked for this site. Allow it from the icon left of the web address, or choose Typing.' : p.state == 'granted' ? '\u00a0' : 'Chrome will ask to use the microphone. Choose Allow, or pick Typing above.'; }, function() { }); } catch (e) { }
    }

    // ---- the studio kit: the voice and the ear in one download, offered on the setup screen ----
    // Which build of the voice the CPU runs. The full-size one makes a line in about 40% less time
    // than the small one where there are cores and memory for it (test/voice_real.js on a plain
    // four-core server: 0.89 s of work per second of speech against 1.54), for a bigger download. What is already on disk is never downloaded again.
    function cpuBuild(c) {
        let d = c && c.cached || { }, roomy = c && c.cores >= 4 && (c.deviceMemory == null || c.deviceMemory >= 8);
        if (d.fp32 && (roomy || !d.q8)) return 'fp32';
        if (d.q8) return 'q8';
        return roomy ? 'fp32' : 'q8';
    }
    function voiceMb(c) { return c.webgpu ? c.sizesMB.fp32 : c.sizesMB[cpuBuild(c)]; }
    let kitDownloading = false;   // a first download is under way: a game doesn't wait for it
    function kitState() {
        if (!neuralAvailableHere() || !neuralCaps) return null;
        let c = neuralCaps, has = !!(c.cached && (c.cached.fp32 || c.cached.q8 || c.cached.fp16)) || JPNeural.ready;
        let able = c.webgpu || ((c.cores || 4) >= 4 && (c.deviceMemory == null || c.deviceMemory >= 4));
        let e = earCaps, earHas = !!(e && e.cached && e.cached.base && (e.cached.base.webgpu || e.cached.base.wasm)) || (earAvailableHere() && JPEar.ready);
        let mb = (has ? 0 : voiceMb(c)) + (earHas || !e || !e.sizesMB ? 0 : (e.webgpu ? e.sizesMB.base.webgpu : e.sizesMB.base.wasm));
        return { has: has, earHas: earHas, able: able, mb: mb };
    }
    function refreshKit(panel) {
        let box = panel && panel.querySelector('.jp-kit');
        if (!box) return;
        let k = kitState();
        let want = !k ? '' : kitDownloading ? 'busy' : (k.has || !k.able || S.kitDismissed) ? '' : 'offer';
        if (box.dataset.mode != want) {
            box.dataset.mode = want;
            if (want == 'offer') box.innerHTML = '<h2>A better host voice</h2><p>It sounds natural, and hears your answers better. Free, and it stays on this computer.</p>' +
                '<p><button class="jp-btn jp-secondary jp-kit-go">Download <span class="jp-kit-mb"></span></button> <button class="jp-btn jp-secondary jp-kit-no">Not now</button></p>';
            else if (want == 'busy') box.innerHTML = '<h2>Getting the better voice</h2><p class="jp-kit-status"></p><div class="jp-neural-bar" style="max-width:none"><div class="jp-neural-fill jp-kit-fill"></div></div><p class="jp-note">You can start a game now. The new voice takes over when it\'s ready.</p>';
            else box.innerHTML = '';
            let go = box.querySelector('.jp-kit-go'); if (go) go.onclick = function() { kitDownload(panel); };
            let no = box.querySelector('.jp-kit-no'); if (no) no.onclick = function() { S.kitDismissed = true; saveSettings(); refreshKit(panel); };
        }
        box.hidden = !want || want == 'offer' && !S.kitOpen;
        refreshDoors(panel);
        if (want == 'offer') box.querySelector('.jp-kit-mb').textContent = k.mb ? '(' + k.mb + ' MB, once)' : '';
        if (want == 'busy') {
            let ear = !JPNeural.state.loading && earAvailableHere() && JPEar.state.loading, p = (ear ? JPEar : JPNeural).state.progress;
            let frac = p && p.total ? Math.min(1, p.loaded / p.total) : 0;
            box.querySelector('.jp-kit-status').textContent = (ear ? 'Your answers: ' : 'The voice: ') + (p && p.status == 'checking' ? 'checking how it sounds on this computer…' : p && p.total ? fmtMB(p.loaded) + ' of ' + fmtMB(p.total) : 'starting…');
            box.querySelector('.jp-kit-fill').style.width = (100 * frac) + '%';
        }
    }
    async function kitDownload(panel) {
        if (kitDownloading) return;
        kitDownloading = true; S.voiceEngine = 'neural'; saveSettings();
        refreshKit(panel);
        try {
            await neuralDownload(panel);
            if (JPNeural.ready && G && (G.round == 'J' || G.round == 'DJ')) { prefetchHostLines(); prefetchRound(G.round); }   // a game is already on: the rest of its clues
            if (earAvailableHere() && !JPEar.ready) await earDownload(panel);
        } finally { kitDownloading = false; }
        let box = panel.isConnected && panel.querySelector('.jp-kit');
        if (!box) return;
        box.hidden = false; box.dataset.mode = 'done'; refreshDoors(panel);
        let earFailed = JPNeural.ready && earAvailableHere() && !JPEar.ready;
        box.innerHTML = earFailed ? '<h2>The better voice is ready</h2><p>The part that hears your answers didn\'t finish. Chrome\'s own listening fills in. <button class="jp-btn jp-secondary jp-small jp-kit-retry">Try again</button></p>' : JPNeural.ready ? '<h2>The better voice is ready</h2><p>Your next clue comes in it. <button class="jp-btn jp-secondary jp-small jp-kit-hear">Hear it</button></p>'
                                       : '<h2>The download didn\'t finish</h2><p>' + (navigator.onLine === false ? 'You\'re offline.' : 'The connection may have dropped, or the disk may be full.') + ' You can play now with the built-in voice.</p><p><button class="jp-btn jp-secondary jp-kit-retry">Try again</button></p><p class="jp-note jp-kit-why"></p>';
        let why = box.querySelector('.jp-kit-why'); if (why) why.textContent = JPNeural.state.error ? 'What went wrong: ' + String(JPNeural.state.error).slice(0, 140) : '';
        let retry = box.querySelector('.jp-kit-retry'); if (retry) retry.onclick = function() { box.dataset.mode = ''; kitDownload(panel); };
        let hear = box.querySelector('.jp-kit-hear'); if (hear) hear.onclick = testNeuralVoice;
    }

    // Settings, in four short groups. The same window opens before a game, during one and in a lobby.
    // A row is a name, one line about it, and its control; what few people touch is under Advanced.
    const SETTING_TABS = [ [ 'game', 'Game' ], [ 'sound', 'Sound' ], [ 'answer', 'Answering' ], [ 'more', 'Advanced' ] ];
    let settingsTab = 'game';
    function settingsForm() {
        let voices = JPAudio.voices();
        let vopts = '<option value="">Automatic (' + esc(JPAudio.defaultHostVoice() ? JPAudio.defaultHostVoice().name : 'none') + ')</option>';
        for (let v of voices)
            vopts += '<option value="' + esc(v.name) + '"' + (S.hostVoice == v.name ? ' selected' : '') + '>' + esc(v.name) + ' (' + esc(v.lang) + (v.localService ? '' : ', network') + ')</option>';
        let sr = JPAudio.recognitionSupported();
        let room = online() && G.online.overlay;   // timing and contestants are the room's; only your own device settings show
        let row = function(name, note, control, cls) { return '<div class="jp-row' + (cls ? ' ' + cls : '') + '"><div class="jp-row-what"><b>' + name + '</b>' + (note ? '<span class="jp-note">' + note + '</span>' : '') + '</div><div class="jp-row-ctl">' + control + '</div></div>'; };
        let pick = function(key, name, opts, now) { return '<select data-s="' + key + '" aria-label="' + esc(name) + '">' + opts.map(function(o) { return '<option value="' + o[0] + '"' + (String(now) == String(o[0]) ? ' selected' : '') + (o[2] ? ' disabled' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>'; };
        let sw = function(key, name, on) { return '<input type="checkbox" class="jp-switch" role="switch" data-s="' + key + '" aria-label="' + esc(name) + '"' + (on ? ' checked' : '') + '>'; };
        // seconds on screen; `scale` when the setting itself is kept in milliseconds
        let secs = function(key, name, min, max, step, scale) { return '<input type="number" data-s="' + key + '"' + (scale ? ' data-scale="' + scale + '"' : '') + ' aria-label="' + esc(name) + ', in seconds" min="' + min + '" max="' + max + '" step="' + step + '" value="' + (+S[key] / (scale || 1)) + '"> seconds'; };
        let tab = { }, group = function(name) { return '<h2 class="jp-group">' + name + '</h2>'; };
        // Game, Sound and Answering hold what a player may want to change; the rest is under Advanced.
        tab.game = (room ? row('Ring in with', '', '<div class="jp-players-wrap">' + playersSection() + '</div>') :
            row('Difficulty', 'How soon after the lights the contestants ring in.', pick('difficulty', 'Difficulty', [ [ 'easy', 'Easy: 1.5 seconds' ], [ 'medium', 'Medium: half a second' ], [ 'hard', 'Hard: 0.3 seconds' ], [ 'champion', 'Champion: 0.2 seconds' ], [ 'custom', 'My own speed' ] ], S.difficulty) +
                '<div class="jp-custom-speed"' + (S.difficulty == 'custom' ? '' : ' hidden') + '>' + secs('customMedian', 'Your own contestant speed', 0.06, 4, 0.01, 1000) + ', ' + pick('customSpread', 'How much it varies', [ [ 0.4, 'nearly the same each time' ], [ 0.65, 'varying as people do' ], [ 0.9, 'varying a lot' ] ], S.customSpread) + '</div>') +
            row('Time to answer', 'If you\'re typing when it runs out, you get to finish.', secs('answerSeconds', 'Time to answer', 2, 15, 1)) +
            row('Players at this computer', '', '<div class="jp-players-wrap">' + playersSection() + '</div>')) +
            row('Before the first clue', 'A click always skips ahead.', '<select class="jp-opening" aria-label="Before the first clue">' + OPENINGS.map(function(o) { return '<option value="' + o[0] + '"' + (o[0] == openingNow() ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>');
        tab.sound = row('Host voice', '', voiceSection(vopts), 'jp-wide-row') +
            row('Reading speed', '', '<input type="range" class="jp-rate" aria-label="Reading speed" min="0.6" max="1.4" step="0.05" value="' + (S.rate / BASE_RATE).toFixed(2) + '"> <span class="jp-rate-val">' + rateName(S.rate / BASE_RATE) + '</span>') +
            row('Contestants answer out loud', '', sw('contestantVoices', 'Contestants answer out loud', S.contestantVoices)) +
            row('Sound effects', '', sw('sfx', 'Sound effects', S.sfx)) +
            row('Music in the final round', '', '<input type="checkbox" class="jp-switch jp-fj-music" role="switch" aria-label="Music in the final round"' + (S.fjMusic == 'off' ? '' : ' checked') + '>');
        tab.answer = row('How you answer', '', pick('micMode', 'How you answer', [ [ 'always', 'Out loud', !sr ], [ 'toggle', 'Out loud, microphone off between turns', !sr ], [ 'off', 'By typing' ] ], S.micMode == 'toggle' || S.micMode == 'off' ? S.micMode : 'always')) +
            '<div class="jp-if-mic"' + (S.micMode == 'off' ? ' hidden' : '') + '>' +
            row('Pick clues by voice', 'Say “Science for 600”. Clicking always works.', sw('voicePick', 'Pick clues by voice', S.voicePick)) +
            row('Microphone', '<span class="jp-mic-device-note"></span>', '<select class="jp-mic-device" aria-label="Microphone"><option value="auto">Automatic</option></select> <button class="jp-btn jp-secondary jp-small jp-mic-test">Test it</button><div class="jp-mic-result jp-note" role="status"></div>') +
            row('What listens to you', 'Only on your turn, and nothing is recorded.', earSection(), 'jp-wide-row') + '</div>';
        tab.more = (room ? '' : group('Rules') +
            row('Time to ring in', 'From when the lights come on.', secs('buzzWindowSeconds', 'Time to ring in', 2, 15, 1)) +
            row('Ringing in too early', 'How long it locks you out.', secs('lockoutMs', 'Ringing in too early', 0, 2, 0.05, 1000)) +
            row('Clues with a missing picture', 'What the contestants earn on them, since they saw it and you can\'t. Yours always count in full.', pick('mediaCredit', 'Clues with a missing picture', [ [ 'half', 'Half the money' ], [ 'none', 'No money' ], [ 'full', 'All of it, as on TV' ] ], S.mediaCredit == 'none' || S.mediaCredit == 'full' ? S.mediaCredit : 'half')) +
            row('Pause after a clue', 'A click or the ring-in key moves on sooner.', secs('autoAdvanceMs', 'Pause after a clue', 0, 10, 0.1, 1000))) +
            row('Clues in capitals', '', sw('upper', 'Clues in capitals', S.upper)) +
            group('Sound and listening') +
            row('Play sound through', '<span class="jp-out-device-note">A built-in voice always uses the computer\'s own choice.</span>', '<select class="jp-out-device" aria-label="Play sound through"><option value="default">The computer\'s choice</option></select>') +
            row('Contestant voices', '', pick('contestantEngine', 'Contestant voices', [ [ 'neural', 'Natural, when the host\'s is' ], [ 'system', 'The computer\'s own' ] ], S.contestantEngine == 'system' ? 'system' : 'neural')) +
            row('Listening download', 'The larger one is better with names, and slower.', pick('earSize', 'Listening download', [ [ 'base', 'Standard (about 210 MB)' ], [ 'small', 'Larger (about 590 MB)' ] ], S.earSize || 'base')) +
            group('If something is wrong') +
            row('The host sounds garbled', 'Choose Processor.', pick('neuralDevice', 'Natural voice runs on', [ [ 'auto', 'Automatic' ], [ 'webgpu', 'Graphics card' ], [ 'wasm', 'Processor' ] ], S.neuralDevice || 'auto') +
                ' <button class="jp-btn jp-secondary jp-small jp-neural-check">Check this computer</button><div class="jp-neural-checked jp-note" role="status" hidden></div>') +
            row('It mishears you', 'See what the game heard.', '<button class="jp-btn jp-secondary jp-small jp-ear-log">Show it</button><pre class="jp-mic-log jp-note" hidden></pre>') +
            row('Reset settings', 'Back to how they were when you installed J-Play Live. Your games and scores stay.', '<button class="jp-btn jp-secondary jp-small jp-reset">Reset all settings</button>');
        return '<div class="jp-form"><div class="jp-tabs" role="tablist" aria-label="Settings">' +
            SETTING_TABS.map(function(t) { let on = t[0] == settingsTab; return '<button type="button" role="tab" id="jp-tab-' + t[0] + '" aria-controls="jp-tabp-' + t[0] + '" aria-selected="' + on + '" tabindex="' + (on ? 0 : -1) + '" data-tab="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '</div>' +
            '<div class="jp-tab-pages">' + SETTING_TABS.map(function(t) { return '<div role="tabpanel" id="jp-tabp-' + t[0] + '" aria-labelledby="jp-tab-' + t[0] + '"' + (t[0] == settingsTab ? '' : ' hidden') + '>' + tab[t[0]] + '</div>'; }).join('') + '</div></div>';
    }
    // Two settings of the host's opening, as one choice.
    const OPENINGS = [ [ '11', 'Introductions, then the categories' ], [ '10', 'Introductions only' ], [ '01', 'The categories only' ], [ '00', 'Straight to the board' ] ];
    function openingNow() { return (S.intro !== false ? '1' : '0') + (S.readCategories ? '1' : '0'); }
    function rateName(x) { return Math.abs(x - 1) < 0.01 ? 'Normal' : x.toFixed(2) + ' times normal'; }
    const MIC_AUTO = 'On Automatic, a Bluetooth headset keeps its good sound: the game listens through the built-in microphone.';
    const KEYS_HELP = '<p class="jp-note jp-keys-help"><span class="jp-key">Esc</span> pauses, <span class="jp-key">F</span> fills the screen, <span class="jp-key">Enter</span> sends a typed answer. After a ruling, <span class="jp-key">y</span> says you were right and <span class="jp-key">n</span> says you were wrong.</p>';

    // ---- the studio voice (on-device neural model) -------------------------

    let neuralCaps = null;      // last capability report from the engine
    function neuralAvailableHere() { return typeof JPNeural !== 'undefined' && JPNeural.available(); }

    function voiceSection(vopts) {
        let nv = S.neuralVoice || 'am_michael';
        let neuralOpts = (neuralVoiceList || [ ]).map(function(v) { return '<option value="' + esc(v.id) + '"' + (nv == v.id ? ' selected' : '') + '>' + esc(v.label) + '</option>'; }).join('');
        if (!neuralOpts) neuralOpts = '<option value="' + esc(nv) + '" selected>' + esc(nv.replace(/^.._(.)/, function(m, c) { return c.toUpperCase(); })) + '</option>';
        return '<div class="jp-voice jp-choice"><label><input type="radio" name="jp-engine" value="neural"' + (S.voiceEngine == 'neural' ? ' checked' : '') + (neuralAvailableHere() ? '' : ' disabled') + '> <b>Natural</b> <span class="jp-note">Sounds like a person. Made on this computer.</span></label>' +
            '<div class="jp-choice-more jp-voice-neural">' +
              '<div class="jp-neural-status jp-note" role="status">…</div>' +
              '<div class="jp-neural-bar" style="display:none"><div class="jp-neural-fill"></div></div>' +
              '<button class="jp-btn jp-small jp-neural-download" style="display:none">Download</button> ' +
              '<select data-s="neuralVoice" aria-label="Natural voice">' + neuralOpts + '</select> ' +
              '<button class="jp-btn jp-secondary jp-small jp-neural-test">Hear it</button></div>' +
            '<label><input type="radio" name="jp-engine" value="system"' + (S.voiceEngine != 'neural' ? ' checked' : '') + '> <b>Built in</b> <span class="jp-note">The voices this computer came with.</span></label>' +
            '<div class="jp-choice-more"><select data-s="hostVoice" aria-label="Built-in voice">' + vopts + '</select> <button class="jp-btn jp-secondary jp-small jp-voice-test">Hear it</button>' +
              (JPAudio.hasEnhancedVoice() || !/Mac/.test(navigator.platform || '') ? '' : '<div class="jp-note">Better free ones are in System Settings, Accessibility, Spoken Content, System Voice, Manage Voices.</div>') +
            '</div></div>';
    }
    function fmtMB(bytes) { return (bytes / 1048576).toFixed(0) + ' MB'; }

    // ---- the studio ear (on-device speech recognition) -----------------------
    let earCaps = null;
    function earAvailableHere() { return typeof JPEar !== 'undefined' && JPEar.available(); }
    function earSection() {
        return '<div class="jp-voice jp-ear jp-choice"><label><input type="radio" name="jp-ear" value="studio"' + (S.earEngine != 'chrome' ? ' checked' : '') + (earAvailableHere() ? '' : ' disabled') + '> <b>This computer</b> <span class="jp-note">Private, and better with names.</span></label>' +
            '<div class="jp-choice-more jp-ear-studio">' +
              '<div class="jp-ear-status jp-note" role="status">…</div>' +
              '<div class="jp-neural-bar jp-ear-bar" style="display:none"><div class="jp-neural-fill jp-ear-fill"></div></div>' +
              '<button class="jp-btn jp-small jp-ear-download" style="display:none">Download</button></div>' +
            '<label><input type="radio" name="jp-ear" value="chrome"' + (S.earEngine == 'chrome' ? ' checked' : '') + '> <b>Chrome</b> <span class="jp-note">Google\'s service: your answers go to Google while the game listens.</span></label></div>';
    }
    function earStatusText() {
        if (!earAvailableHere()) return 'Not available in this browser.';
        let st = JPEar.state;
        if (st.loading) {
            let p = st.progress, c = earCaps, sz = S.earSize || 'base';
            let fromDisk = c && c.cached && c.cached[sz] && (c.cached[sz].webgpu || c.cached[sz].wasm);
            if (p && p.status == 'checking') return 'Checking how it sounds on this computer (once)…';
            if (p && p.total) return (fromDisk ? 'Loading… ' : 'Downloading… ') + fmtMB(p.loaded) + ' of ' + fmtMB(p.total);
            return 'Getting ready…';
        }
        if (st.loaded) return 'Ready.' + (st.micError ? ' Microphone: ' + st.micError + '.' : '');
        if (st.error) return 'Problem: ' + st.error;
        let c = earCaps;
        if (!c) return 'Not set up yet.';
        let sz = S.earSize || 'base';
        let has = c.cached && c.cached[sz] && (c.cached[sz].webgpu || c.cached[sz].wasm);
        if (has) return 'Downloaded. It loads when a game starts.';
        return c.webgpu ? 'This computer runs it well.' : 'It works here, a little slower than with a graphics card.';
    }
    function earPreferredDevice() {
        if (S.earDevice == 'webgpu' || S.earDevice == 'wasm') return S.earDevice;
        return earCaps && earCaps.webgpu ? 'webgpu' : 'wasm';
    }
    // The marked choice is the one at work now. What isn't downloaded can't be: it has its Download button instead.
    function showWhichRuns(sec, mine, other, here, unknown, wanted) {
        if (unknown) return;
        let a = sec.querySelector('input[type=radio][value="' + mine + '"]'), b = sec.querySelector('input[type=radio][value="' + other + '"]'); if (!a || !b) return;
        a.disabled = !here; a.checked = here && wanted; b.checked = !a.checked;
    }
    function refreshEarUI(panel) {
        refreshKit(panel);
        panel.querySelectorAll('.jp-ear').forEach(function(sec) {
            let status = sec.querySelector('.jp-ear-status');
            if (status) status.textContent = earStatusText();
            let st = JPEar.state;
            let bar = sec.querySelector('.jp-ear-bar'), fill = sec.querySelector('.jp-ear-fill');
            if (bar) { let p = st.progress; bar.style.display = st.loading && p && p.total ? 'block' : 'none'; if (fill && p && p.total) fill.style.width = Math.min(100, 100 * p.loaded / p.total) + '%'; }
            let ear = earCaps && earCaps.cached && earCaps.cached[S.earSize || 'base'];
            showWhichRuns(sec, 'studio', 'chrome', st.loaded || st.loading || !!(ear && (ear.webgpu || ear.wasm)), !earCaps, S.earEngine != 'chrome');
            let dl = sec.querySelector('.jp-ear-download');
            if (dl) {
                let c = earCaps, sz = S.earSize || 'base';
                let has = c && c.cached && c.cached[sz] && (c.cached[sz].webgpu || c.cached[sz].wasm);
                let wrongSize = st.loaded && st.size != sz;
                dl.style.display = (c && (!st.loaded || wrongSize) && !st.loading) ? 'inline-block' : 'none';
                dl.textContent = has ? 'Load it' : 'Free download (' + (c ? (c.webgpu ? c.sizesMB[sz].webgpu : c.sizesMB[sz].wasm) : '?') + ' MB)';
            }
        });
    }
    async function earCheck(panel) {
        try { earCaps = await JPEar.caps(); } catch (e) { earCaps = null; JPEar.state.error = e.message || String(e); }
        refreshEarUI(panel);
    }
    async function earDownload(panel) {
        try {
            if (!earCaps) earCaps = await JPEar.caps();
            await JPEar.load(S.earSize || 'base', earPreferredDevice());
            S.earEngine = 'studio'; saveSettings(); JPEar.enabled = true;
            let r = panel.querySelector('input[name="jp-ear"][value="studio"]'); if (r) r.checked = true;
        } catch (e) { }
        try { earCaps = await JPEar.caps(); } catch (e) { }
        refreshEarUI(panel);
    }
    let earAutoLoadStarted = false;
    async function earAutoLoad() {
        JPEar.enabled = S.earEngine != 'chrome';
        if (earAutoLoadStarted || !earAvailableHere() || S.earEngine == 'chrome') return;
        earAutoLoadStarted = true;
        try {
            earCaps = await JPEar.caps();
            let sz = S.earSize || 'base';
            let has = earCaps.cached && earCaps.cached[sz] && (earCaps.cached[sz].webgpu || earCaps.cached[sz].wasm);
            if (earCaps.loaded || has) {
                let dev = earPreferredDevice();
                if (has && !earCaps.cached[sz].webgpu && dev == 'webgpu') dev = 'wasm';
                await JPEar.load(sz, dev);
            }
        } catch (e) { }
        if (U && U.stage) refreshEarUI(U.stage);
    }
    function micLogText() {
        let lines = [ ];
        let chrome = JPAudio.micLog || [ ];
        for (let e of chrome.slice(-8)) lines.push('[Chrome ' + e.at + '] ' + e.events.join(' → '));
        let ear = (typeof JPEar !== 'undefined' && JPEar.log) || [ ];
        for (let e of ear.slice(-24)) lines.push('[ear +' + e.t + 'ms] ' + e.m);
        if (typeof JPEar !== 'undefined') lines.push('[mic] ' + (JPEar.micState ? JPEar.micState() : (JPEar.micLabel() || 'not open')) + ' · level ' + JPEar.level.toFixed(3) + ' · room floor ' + JPEar.noise.toFixed(3));
        return lines.length ? lines.join('\n') : 'Nothing yet — play a clue and answer, then look again.';
    }

    // Human-readable status of the studio voice, from the last caps report + live state.
    function neuralStatusText() {
        if (!neuralAvailableHere()) return 'Not available in this browser.';
        let st = JPNeural.state;
        if (st.loading) {
            let p = st.progress;
            let c = neuralCaps, fromDisk = c && c.cached && (c.cached.fp32 || c.cached.q8 || c.cached.fp16);
            if (p && p.status == 'checking') return 'Checking how it sounds on this computer (once)…';
            if (p && p.total) return (fromDisk ? 'Loading… ' : 'Downloading… ') + fmtMB(p.loaded) + ' of ' + fmtMB(p.total) + (p.file ? ' (' + p.file.replace(/^.*\//, '') + ')' : '');
            return 'Getting ready…';
        }
        if (st.loaded) return 'Ready.' + (st.note ? ' ' + st.note : '');
        if (st.error) return 'Problem: ' + st.error;
        let c = neuralCaps;
        if (!c) return 'Not set up yet.';
        if (c.cached && (c.cached.fp32 || c.cached.q8 || c.cached.fp16)) return 'Downloaded. It loads when a game starts.';
        if (c.webgpu) return 'This computer runs it well.';
        if ((c.cores || 4) >= 4 && (c.deviceMemory == null || c.deviceMemory >= 4)) return 'It should work here.';
        return 'This computer is likely too slow for it. The built-in voice will sound better.';
    }

    function refreshNeuralUI(panel) {
        refreshKit(panel);
        panel.querySelectorAll('.jp-voice:not(.jp-ear)').forEach(function(sec) {
            let status = sec.querySelector('.jp-neural-status');
            if (status) status.textContent = neuralStatusText();
            let st = JPNeural.state;
            let bar = sec.querySelector('.jp-neural-bar:not(.jp-ear-bar)'), fill = sec.querySelector('.jp-neural-fill:not(.jp-ear-fill)');
            if (bar) {
                let p = st.progress;
                bar.style.display = st.loading && p && p.total ? 'block' : 'none';
                if (fill && p && p.total) fill.style.width = Math.min(100, 100 * p.loaded / p.total) + '%';
            }
            let dl = sec.querySelector('.jp-neural-download');
            if (dl) {
                let c = neuralCaps;
                let has = c && c.cached && (c.cached.fp32 || c.cached.q8 || c.cached.fp16);
                dl.style.display = (c && !st.loaded && !st.loading) ? 'inline-block' : 'none';
                dl.textContent = has ? 'Load it' : 'Free download (' + (c ? voiceMb(c) : '?') + ' MB)';
            }
            let test = sec.querySelector('.jp-neural-test');
            if (test) test.hidden = !st.loaded;
            let here = st.loaded || st.loading || !!(neuralCaps && neuralCaps.cached && (neuralCaps.cached.fp32 || neuralCaps.cached.q8 || neuralCaps.cached.fp16));
            showWhichRuns(sec, 'neural', 'system', here, !neuralCaps, S.voiceEngine == 'neural');
            let whose = sec.querySelector('select[data-s="neuralVoice"]'); if (whose) whose.hidden = !here;
            // The voice list arrives from the engine after the form is built; fill it in.
            let sel = sec.querySelector('select[data-s="neuralVoice"]');
            if (sel && neuralVoiceList && sel.options.length < neuralVoiceList.length) {
                let cur = S.neuralVoice || 'am_michael';
                sel.innerHTML = neuralVoiceList.map(function(v) { return '<option value="' + esc(v.id) + '"' + (cur == v.id ? ' selected' : '') + '>' + esc(v.label) + '</option>'; }).join('');
            }
        });
    }

    // One line that says what the check found, so clicking the button visibly does something.
    function neuralCheckSummary() {
        let c = neuralCaps;
        if (!c) return 'Checked: the speech engine did not answer' + (JPNeural.state.error ? ' (' + JPNeural.state.error + ')' : '') + '.';
        let parts = [ c.webgpu ? 'It has a graphics card the voice can use' + (gpuName(c) ? ' (' + gpuName(c) + ')' : '') : 'No graphics card the voice can use, so it runs on the processor' ];
        let hw = [ c.cores ? c.cores + ' cores' : '', c.deviceMemory ? c.deviceMemory + (c.deviceMemory >= 8 ? ' GB or more' : ' GB') + ' of memory' : '' ].filter(Boolean).join(' and ');
        if (hw) parts.push('It has ' + hw);
        let cached = c.cached || { }, st = JPNeural.state;
        parts.push(cached.fp32 && cached.q8 ? 'Both sizes of the voice are downloaded' : cached.fp32 ? 'The full-size voice is downloaded (' + c.sizesMB.fp32 + ' MB)' : cached.q8 ? 'The small voice is downloaded (' + c.sizesMB.q8 + ' MB)' : 'The voice isn\'t downloaded yet');
        if (st.loaded) parts.push('It is running on the ' + (st.device == 'webgpu' ? 'graphics card' : 'processor'));
        return parts.join('. ') + '.';
    }

    async function neuralCheck(panel) {
        let btn = panel.querySelector('.jp-neural-check'), line = panel.querySelector('.jp-neural-checked');
        if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
        if (line) { line.hidden = true; line.textContent = ''; }
        let t0 = Date.now();
        try {
            neuralCaps = await JPNeural.caps();
            if (!neuralVoiceList) { neuralVoiceList = await JPNeural.voices(); }
        } catch (e) {
            neuralCaps = null;
            JPNeural.state.error = e.message || String(e);
        }
        // Long enough to be seen as a check even when the answer is instant.
        await new Promise(function(r) { setTimeout(r, Math.max(0, 500 - (Date.now() - t0))); });
        if (btn) { btn.disabled = false; btn.textContent = 'Check this computer'; }
        refreshNeuralUI(panel);
        if (line) { line.textContent = neuralCheckSummary(); line.hidden = false; }
    }

    function preferredDevice() {
        if (S.neuralDevice == 'webgpu' || S.neuralDevice == 'wasm') return S.neuralDevice;
        return neuralCaps && neuralCaps.webgpu ? 'webgpu' : 'wasm';
    }
    // On Automatic, the engine checks the graphics processor's voice against the CPU's once per GPU
    // and uses the CPU if they differ (some GPUs garble Kokoro on WebGPU with no error).
    function neuralLoad(dev, dtype) {
        return JPNeural.load(dev, dtype, { check: (S.neuralDevice || 'auto') == 'auto' });
    }
    function gpuName(c) {
        let g = c && c.gpu;
        if (!g || !g.vendor) return '';
        return (g.vendor.charAt(0).toUpperCase() + g.vendor.slice(1) + (g.architecture ? ' ' + g.architecture : '')).trim();
    }

    async function neuralDownload(panel) {
        try {
            if (!neuralCaps) neuralCaps = await JPNeural.caps();
            let dev = preferredDevice();
            await neuralLoad(dev, dev == 'wasm' ? cpuBuild(neuralCaps) : undefined);
            S.voiceEngine = 'neural'; saveSettings();
            let r = panel.querySelector('input[name="jp-engine"][value="neural"]'); if (r) r.checked = true;
        } catch (e) { /* state.error is set; the status line shows it */ }
        try { neuralCaps = await JPNeural.caps(); } catch (e) { }
        refreshNeuralUI(panel);
        await keepHostLines(); prefetchOpening(); prefetchHostLines();      // still on the setup screen: get the opening ready
    }

    // "Run on" changed while the voice is loaded: load it again on the chosen processor.
    async function neuralReload(panel) {
        try {
            neuralCaps = await JPNeural.caps();
            let dev = preferredDevice(), c = neuralCaps.cached || { };
            if (JPNeural.state.device != dev || dev == 'webgpu') await neuralLoad(dev, dev == 'wasm' ? cpuBuild(neuralCaps) : undefined);
        } catch (e) { }
        try { neuralCaps = await JPNeural.caps(); } catch (e) { }
        refreshNeuralUI(panel);
    }

    let neuralVoiceList = null;
    let neuralAutoLoadStarted = false;
    // At Play Live start: if the studio voice is chosen and already downloaded, load it quietly.
    async function neuralAutoLoad() {
        if (neuralAutoLoadStarted || !neuralAvailableHere() || S.voiceEngine != 'neural') return;
        neuralAutoLoadStarted = true;
        try {
            neuralCaps = await JPNeural.caps();
            neuralVoiceList = await JPNeural.voices();
            let has = neuralCaps.cached && (neuralCaps.cached.fp32 || neuralCaps.cached.q8 || neuralCaps.cached.fp16);
            if (neuralCaps.loaded || has) {
                let dev = preferredDevice();
                if (has && !neuralCaps.cached.fp32 && dev == 'webgpu') dev = 'wasm';   // only the q8 build is on disk
                await neuralLoad(dev, dev == 'wasm' ? cpuBuild(neuralCaps) : undefined);
                await keepHostLines();
                prefetchOpening();
                prefetchHostLines();
            }
        } catch (e) { }
        if (U && U.stage) refreshNeuralUI(U.stage);
    }

    // What the host says between Start and the first pick, made while the setup screen is up:
    // the introductions, the categories, who starts, and the clues at the top of the board.
    function prefetchOpening() {
        if (!usingNeural() || !G || G.round || online()) return;
        let v = S.neuralVoice, line = function(t) { return JPReader.forNeural(t, 'line'); };
        let was = { champ: G.champ, control: G.control };   // who starts, for the lines' sake; the game itself decides at Start
        G.champ = pickChampion();
        G.control = G.champ ? YOU : (realNames()[0] || humans()[0]);
        if (S.intro !== false) JPNeural.prefetch([ INTRO_FIRST ].concat(introLines().map(function(l) { return l.text; })).map(line), v, S.rate, 10);
        if (S.readCategories) {
            JPNeural.prefetch([ line('Let\'s take a look at the categories.') ], v, S.rate * 0.95, 20);
            for (let i = 0; i < 6; i++) {
                let c = categoryInfo(i);
                JPNeural.prefetch([ JPReader.forNeural(categorySpoken(c.name, i), 'category') ], v, S.rate * CATEGORY_RATE, 21 + i);
                if (c.comments) JPNeural.prefetch([ line(JPReader.commentToSpeech(c.comments)) ], v, S.rate, 21.5 + i);
            }
        }
        JPNeural.prefetch([ line(roundOpeningLine('J')) ], v, S.rate, 28);
        prefetchLikely('J', 30);
        G.champ = was.champ; G.control = was.control;
    }
    // The clues most likely to be picked next, moved to the front of the queue: the next one down
    // in the category just played, then the top of every other category.
    function prefetchLikely(round, priority) {
        if (!usingNeural()) return;
        let top = { }, last = G.current ? position(G.current.num) : null;
        for (let n of roundNums(round)) { if (G.played[n]) continue; let p = position(n); if (p && (!top[p.col] || p.row < position(top[p.col]).row)) top[p.col] = n; }
        let nums = Object.keys(top).map(function(k) { return top[k]; });
        if (last && top[last.col]) nums = [ top[last.col] ].concat(nums.filter(function(n) { return n != top[last.col]; }));
        nums.forEach(function(n, i) { prefetchClue(n, priority + i); });
    }
    // "Science for 600", in the voice of whoever is likely to say it: made while the clue before it
    // is on the screen (the contestants follow the broadcast's order, so the next clue is known).
    function prefetchPick(round, playing) {
        if (!contestantUsesNeural() || !S.contestantVoices || online()) return;
        let next = roundNums(round).find(function(n) { return n != playing && !G.played[n]; });
        if (next == null) return;
        let info, who = [ G.control ];
        try { info = clueInfo(next); if (playing != null) who = clueInfo(playing).right.concat(who); } catch (e) { return; }
        let text = JPReader.forNeural(JPReader.categoryToSpeech(info.category.name) + ' for ' + info.value, 'line');
        who.filter(function(w, i) { return !isHuman(w) && who.indexOf(w) == i; }).forEach(function(w) { JPNeural.prefetch([ text ], neuralVoiceMap[w] || S.neuralVoice, S.rate, playing == null ? 106 : 40); });
    }
    function prefetchClue(n, priority) {
        if (!usingNeural()) return;
        try { JPNeural.prefetch([ JPReader.forNeural(clueInfo(n).queryText, 'clue') ], S.neuralVoice, S.rate, priority); } catch (e) { }
    }

    // Short host lines used all game long: have them ready before the first clue.
    function hostLines() { return HOST_RIGHT.concat(HOST_WRONG, [ TIME_UP, 'Here are the categories.', 'The categories in Double Jeopardy.', 'It\'s a Daily Double.' ]); }
    // They're the same in every game: once made they stay on this computer, and come from there.
    function keepHostLines() {
        if (!usingNeural()) return Promise.resolve();
        let n = function(t) { return JPReader.forNeural(t, 'line'); };
        return Promise.all([ JPNeural.keep(hostLines().concat([ INTRO_FIRST, 'And joining them today... you!' ]).map(n), S.neuralVoice, S.rate),
                             JPNeural.keep([ 'Let\'s take a look at the categories.', 'Here are the categories in Double Jeopardy.' ].map(n), S.neuralVoice, S.rate * 0.95) ]);
    }
    function prefetchHostLines() {
        if (!usingNeural()) return;
        JPNeural.prefetch(hostLines().map(function(t) { return JPReader.forNeural(t, 'line'); }), S.neuralVoice, S.rate, 150);
    }

    // The Microphone and Playback lists. Labels appear once the mic has been allowed.
    function fillDeviceSelects(panel) {
        let ms = panel.querySelector('.jp-mic-device'), os = panel.querySelector('.jp-out-device');
        if (!ms && !os) return;
        JPAudio.devices().then(function(dv) {
            if (!panel.isConnected) return;
            let opt = function(v, label, cur) { return '<option value="' + esc(v) + '"' + (cur == v ? ' selected' : '') + '>' + esc(label) + '</option>'; };
            if (ms) {
                let cur = S.micDevice || 'auto';
                let html = opt('auto', 'Automatic', cur) + opt('default', 'The computer\'s choice', cur);
                for (let d of dv.inputs) if (!d.isDefault && d.label) html += opt(d.id, d.label, cur);
                if (!dv.labeled) html += '<option value="" disabled>(press Test it and allow the microphone to list them)</option>';
                if (cur != 'auto' && cur != 'default' && !dv.inputs.some(function(d) { return d.id == cur; })) html += opt(cur, '(chosen microphone, not connected)', cur);
                ms.innerHTML = html;
                describeMicChoice(panel);
            }
            if (os) {
                let cur = S.outDevice || 'default';
                let html = opt('default', 'The computer\'s choice', cur);
                if (JPAudio.outputRoutable()) for (let d of dv.outputs) if (!d.isDefault && d.label) html += opt(d.id, d.label, cur);
                if (cur != 'default' && !dv.outputs.some(function(d) { return d.id == cur; })) html += opt(cur, '(chosen output, not connected)', cur);
                os.innerHTML = html;
                os.disabled = !JPAudio.outputRoutable();
            }
        });
    }
    function describeMicChoice(panel) {
        let note = panel.querySelector('.jp-mic-device-note');
        if (!note || !JPAudio.micChoice) return;
        JPAudio.micChoice(S.micDevice || 'auto').then(function(c) {
            if (!panel.isConnected || !c) return;
            note.textContent = (c.label ? 'Now: ' + c.label + '. ' : '') + (/headset|bluetooth/i.test(c.why || '') ? MIC_AUTO : '');
        });
    }

    // One place that takes a changed setting, whichever control it came from.
    function changeSetting(key, value, panel) {
        S[key] = value;
        if (key == 'sfx') JPAudio.setEnabled(S.sfx);
        if (key == 'fjMusic' && S.fjMusic == 'off') JPAudio.stopLoop();
        if (key == 'hostVoice' || key == 'neuralVoice') setupVoices();
        if (key == 'neuralDevice' && neuralAvailableHere() && JPNeural.state.loaded) neuralReload(panel);
        if (key == 'earSize') refreshEarUI(panel);
        if (key == 'micMode') { S.answerMode = S.micMode == 'off' ? 'typed' : 'speech'; applyMicHold(); }
        saveSettings();
    }
    function testNeuralVoice() {
        if (!JPNeural.ready) return;
        JPAudio.speak(JPReader.forNeural('Here\'s the clue. This planet, the largest in our solar system, has a storm that has raged for centuries.', 'clue'),
                      { engine: 'neural', neuralVoice: S.neuralVoice, rate: S.rate });
    }
    // What this computer can do and what's downloaded: for the offer on the first screen, and the
    // status lines in Settings. Listens for as long as the panel is up.
    function watchEngines(panel) {
        if (earAvailableHere()) {
            if (!earCaps) earCheck(panel); else refreshEarUI(panel);
            let offE = JPEar.onStatus(function() { if (panel.isConnected) refreshEarUI(panel); else offE(); });
        }
        if (neuralAvailableHere()) {
            refreshNeuralUI(panel);
            if (!neuralCaps && S.voiceEngine == 'neural') neuralCheck(panel);
            let off = JPNeural.onStatus(function() { if (panel.isConnected) refreshNeuralUI(panel); else off(); });
        }
    }
    function bindTabs(panel) {
        let tabs = [ ...panel.querySelectorAll('.jp-tabs [role=tab]') ];
        let show = function(b, focus) {
            settingsTab = b.dataset.tab;
            tabs.forEach(function(t) { let on = t === b; t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; panel.querySelector('#jp-tabp-' + t.dataset.tab).hidden = !on; });
            let pages = panel.querySelector('.jp-tab-pages'); if (pages) pages.scrollTop = 0;
            if (focus) b.focus();
        };
        tabs.forEach(function(b, i) {
            b.onclick = function() { show(b); };
            b.addEventListener('keydown', function(e) {
                let to = e.key == 'ArrowRight' || e.key == 'ArrowDown' ? i + 1 : e.key == 'ArrowLeft' || e.key == 'ArrowUp' ? i - 1 : e.key == 'Home' ? 0 : e.key == 'End' ? tabs.length - 1 : null;
                if (to == null) return;
                e.preventDefault(); e.stopPropagation(); show(tabs[(to + tabs.length) % tabs.length], true);
            });
        });
    }

    function bindSettingsForm(panel) {
        bindTabs(panel);
        // Voice engine radios + studio voice controls
        panel.querySelectorAll('input[name="jp-engine"]').forEach(function(r) {
            r.addEventListener('change', function() {
                if (!r.checked) return;
                S.voiceEngine = r.value; saveSettings();
                if (r.value == 'neural' && !JPNeural.ready) neuralCheck(panel);
            });
        });
        panel.querySelectorAll('input[name="jp-ear"]').forEach(function(r) {
            r.addEventListener('change', function() {
                if (!r.checked) return;
                S.earEngine = r.value; saveSettings();
                if (typeof JPEar !== 'undefined') { JPEar.enabled = r.value == 'studio'; if (r.value == 'studio' && !JPEar.ready) earCheck(panel); }
            });
        });
        let edl = panel.querySelector('.jp-ear-download');
        if (edl) edl.onclick = function() { earDownload(panel); };
        let elog = panel.querySelector('.jp-ear-log');
        if (elog) elog.onclick = function() { let pre = panel.querySelector('.jp-mic-log'); pre.textContent = micLogText(); pre.hidden = !pre.hidden; elog.textContent = pre.hidden ? 'Show it' : 'Hide it'; };
        fillDeviceSelects(panel);
        let onDev = function() { if (panel.isConnected) fillDeviceSelects(panel); else if (navigator.mediaDevices) navigator.mediaDevices.removeEventListener('devicechange', onDev); };
        if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', onDev);
        let ms = panel.querySelector('.jp-mic-device');
        if (ms) ms.addEventListener('change', function() { S.micDevice = ms.value || 'auto'; saveSettings(); describeMicChoice(panel); });
        let os = panel.querySelector('.jp-out-device');
        if (os) os.addEventListener('change', function() { S.outDevice = os.value || 'default'; saveSettings(); });
        let chk = panel.querySelector('.jp-neural-check');
        if (chk) chk.onclick = function() { neuralCheck(panel); };
        let dl = panel.querySelector('.jp-neural-download');
        if (dl) dl.onclick = function() { neuralDownload(panel); };
        let nt = panel.querySelector('.jp-neural-test');
        if (nt) nt.onclick = testNeuralVoice;
        watchEngines(panel);
        let rs = panel.querySelector('.jp-reset');
        if (rs) rs.onclick = function() {
            if (!rs.dataset.sure) { rs.dataset.sure = '1'; rs.textContent = 'Press again to reset'; setTimeout(function() { if (rs.isConnected) { delete rs.dataset.sure; rs.textContent = 'Reset all settings'; } }, 4000); return; }
            resetSettings();
            let form = panel.querySelector('.jp-form');
            form.outerHTML = settingsForm(); bindSettingsForm(panel);
            let b = panel.querySelector('.jp-reset'); if (b) { b.textContent = 'Done'; b.disabled = true; }
        };

        bindPlayers(panel);
        let speed = panel.querySelector('select[data-s="difficulty"]'), own = panel.querySelector('.jp-custom-speed');
        if (speed && own) speed.addEventListener('change', function() { own.hidden = speed.value != 'custom'; });
        panel.querySelectorAll('[data-s]').forEach(function(inp) {
            let key = inp.dataset.s;
            if (inp.closest('.jp-players-wrap')) return;
            inp.addEventListener('change', function() {
                let v = inp.type == 'checkbox' ? inp.checked : inp.value;
                if (inp.type == 'number') {
                    v = parseFloat(v); if (!isFinite(v)) v = +S[key] / (+inp.dataset.scale || 1);
                    v = clamp(v, +inp.min, +inp.max); inp.value = v;
                    if (inp.dataset.scale) v = Math.round(v * inp.dataset.scale);
                }
                changeSetting(key, v, panel);
            });
        });
        let rateEl = panel.querySelector('.jp-rate');
        if (rateEl) {
            rateEl.addEventListener('input', function() { panel.querySelector('.jp-rate-val').textContent = rateName(+rateEl.value); });
            rateEl.addEventListener('change', function() { S.rate = Math.round(+rateEl.value * BASE_RATE * 1000) / 1000; setupVoices(); saveSettings(); });
        }
        let op = panel.querySelector('.jp-opening');
        if (op) op.addEventListener('change', function() { changeSetting('intro', op.value[0] == '1', panel); changeSetting('readCategories', op.value[1] == '1', panel); });
        let fm = panel.querySelector('.jp-fj-music');
        if (fm) fm.addEventListener('change', function() { changeSetting('fjMusic', fm.checked ? 'calm' : 'off', panel); });
        let how = panel.querySelector('select[data-s="micMode"]'), ifMic = panel.querySelector('.jp-if-mic');
        if (how && ifMic) how.addEventListener('change', function() { ifMic.hidden = how.value == 'off'; });
        let vt = panel.querySelector('.jp-voice-test');
        if (vt) vt.onclick = function() { setupVoices(); hostSay('This is Jeopardy! Let\'s play. For 800: this planet is the largest in our solar system.'); };
        let mt = panel.querySelector('.jp-mic-test');
        if (mt) mt.onclick = function() {
            let out = panel.querySelector('.jp-mic-result');
            if (!JPAudio.recognitionSupported()) { out.textContent = 'Speech recognition is not available in this browser.'; return; }
            out.textContent = 'Listening for 4 seconds. Say something.';
            let earOn = typeof JPEar !== 'undefined' && JPEar.active();
            // which mic, and how loud it comes in (the studio ear's choice; Chrome's recognizer always takes the system default)
            let level = (JPAudio.micChoice ? JPAudio.micChoice(earOn ? (S.micDevice || 'auto') : 'default') : Promise.resolve(null)).then(function(c) {
                return JPAudio.sampleInputLevel(4000, c && c.id && c.id != 'default' ? c.id : null).then(function(lv) { if (lv && c) lv.why = c.why; return lv; });
            });
            JPAudio.listen(4000, function(t) { out.textContent = 'Heard: "' + t + '"'; }).then(function(r) {
                let msg;
                if (r.error == 'not-allowed' || r.error == 'service-not-allowed') msg = 'Chrome is blocking the microphone here. Press the icon left of the web address and turn Microphone on.';
                else if (r.error == 'audio-capture') msg = 'No microphone found.';
                else if (!r.text) msg = 'Nothing heard. Check that the right microphone is chosen and isn\'t muted.';
                else msg = 'Heard: "' + r.text + '". It works.';
                out.textContent = msg;
                level.then(function(lv) {
                    if (!lv) return;
                    let pct = Math.round(lv.peak * 100);
                    let verdict = pct < 15 ? 'very quiet: turn up the input volume in your computer\'s sound settings, or move closer' : pct < 35 ? 'a little low: more input volume in your computer\'s sound settings would help' : 'good';
                    out.textContent = msg + ' Through ' + (lv.label || 'the default microphone') + ', and the level is ' + verdict + '.';
                });
            });
        };
    }

    let justInstalled = false;      // this page opened by itself, right after installing
    function showSetup() {
        if (G) { G.round = ''; G.ghost = online() ? null : ghostForGame(); for (let n of ghostNames()) G.scores[n] = 0; if (G.ghost) setupVoices(); }
        applyMicHold();                                   // no game running: the mic is let go
        atHome(true);
        setHeader('', gameTitle(), '');
        clearTimer();
        showAnswerStrip(false);
        let played = loadScores().length > 0;
        let panel = showPanel(
            '<div class="jp-setup-grid"><div class="jp-setup-main jp-marquee">' + backInBanner() + challengeBanner() + dailyBanner() + '<div class="jp-intro">' + setupIntro() + '</div>' +
            (played ? '<details class="jp-how-again"><summary>How to play</summary><div class="jp-how-slot">' + howToPlay() + '</div></details>' : '<div class="jp-how-slot">' + howToPlay() + '</div>') +
            '<div class="jp-ready"><div class="jp-ready-main">' + quickChoices() +
            '<div class="jp-setup-actions"><button class="jp-btn jp-go-on" hidden></button> <button class="jp-btn jp-start">Start the game</button> <button class="jp-btn jp-secondary jp-all-settings">Settings</button> <button class="jp-btn jp-secondary jp-scores"' + (played ? '' : ' hidden') + '>High scores</button> <button class="jp-btn jp-secondary jp-cancel" data-esc>Back to the page</button></div>' +
            '<p class="jp-note jp-mic-first" hidden></p></div><div class="jp-lineup" aria-hidden="true"></div></div></div>' +
            '<div class="jp-doors"><button class="jp-door jp-door-people">Play with people</button><button class="jp-door jp-door-voice" hidden>Get a better host voice</button>' + (justInstalled && !played ? '<p class="jp-note jp-from-friend">Here from a friend\'s link? Go back to that page and press Open the game.</p>' : '') + '</div>' +
            '<div class="jp-setup-side"><div class="jp-people" tabindex="-1" hidden><button class="jp-people-close" title="Close" aria-label="Close Play with people">&times;</button><h2>Play with people</h2>' + hereBox() + '<div class="jp-online-slot"></div></div><div class="jp-kit" tabindex="-1" hidden></div></div></div>'
        );
        panel.classList.add('jp-setup-panel');
        bindDoors(panel);
        bindQuick(panel);
        watchEngines(panel);
        let slot = panel.querySelector('.jp-online-slot');
        if (slot && onlineAvailable()) JPOnline.init().then(function() {
            if (!slot.isConnected) return;
            if (JPOnline.signedIn && S.peopleOpen == null) { S.peopleOpen = true; saveSettings(); }
            refreshDoors(panel);
            slot.innerHTML = accountBox();
            bindAccountBox(panel, showSetup);
            fillMatchHour(slot.querySelector('.jp-hour-slot'));
            watchQueue(slot);
            showSavedGames(panel, slot);
            if (JPOnline.signedIn && !onlineSynced) { onlineSynced = true; syncOnline(); }
            if (JPOnline.signedIn) JPOnline.warmup();                       // wake the realtime service before anyone needs it
        });
        if (typeof JPPlayed != 'undefined') JPPlayed.get(gameId(), function(rec) {
            if (!rec || !panel.isConnected || panel.querySelector('.jp-played-before')) return;
            let d = rec.d ? new Date(rec.d) : null, p = h('p', 'jp-note jp-played-before');
            p.innerHTML = '\u2713 ' + (d && !isNaN(d) ? 'You played this game on ' + esc(d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })) + (typeof rec.s == 'number' ? ', for ' + money(rec.s) + (rec.w ? ', and won' : '') : '') + (rec.n > 1 ? ' (' + rec.n + ' times in all)' : '') : 'You\'ve played this game before (so says your account)') + '. ' +
                          (nextGameLink() ? 'The <a href="' + esc(nextGameLink().href.replace(/#.*$/, '')) + '#jplive-next" class="jp-link">next game</a> is a click away.' : '');
            panel.querySelector('.jp-intro').insertAdjacentElement('afterend', p);
        });
        let back = panel.querySelector('.jp-get-back');
        if (back) back.onclick = getBackIn;
        panel.querySelector('.jp-start').onclick = function() { startGame(); };
        panel.querySelector('.jp-go-on').onclick = function() { continueGame(); };
        panel.querySelector('.jp-all-settings').onclick = function() { showPauseMenu(true); };
        panel.querySelector('.jp-scores').onclick = function() { showScores(showSetup); };
        panel.querySelector('.jp-cancel').onclick = function() { quitLive(); };
        prefetchOpening();
        setTimeout(function() { let b = panel.querySelector('.jp-go-on:not([hidden])') || panel.querySelector('.jp-start'); if (b && panel.isConnected) b.focus({ preventScroll: true }); }, 0);
        setHint('');
        renderPodiums();
    }

    // The pause menu freezes the game clock, so the buzzer race, answer clock,
    // host's voice, timer bar and music all stop where they are and pick up
    // again on Resume. Opening Settings pauses the same way.
    let pauseEl = null;
    function showPauseMenu(withSettings) {
        if (isHome() && !withSettings && !pauseEl) { let b = U.stage.querySelector('[data-esc]'); if (b) b.click(); return; }
        if (pauseEl) {
            if (withSettings && !pauseEl.querySelector('.jp-form')) { swapPauseContents('settings'); return; }
            resumeGame();
            return;
        }
        endComingBack();
        if (!online()) JPClock.pause();
        pauseEl = h('div', 'jp-dialog');
        U.root.appendChild(pauseEl);
        swapPauseContents(withSettings ? 'settings' : 'pause');
    }
    // mode: 'pause' | 'settings' | 'results' | 'rewind'
    function swapPauseContents(mode) {
        if (mode === true) mode = 'settings';
        let home = isHome();
        let inner = h('div', 'jp-panel jp-wide' + (mode == 'pause' ? ' jp-pause-plain' : mode == 'settings' ? ' jp-settings-win' : ' jp-list-win'));
        let title = mode == 'settings' ? 'Settings' : mode == 'results' ? 'Edit results' : mode == 'rewind' ? 'Rewind' : online() ? 'Menu' : 'Paused';
        let body = mode == 'settings' ? settingsForm()
                 : mode == 'results' ? resultsForm()
                 : mode == 'rewind' ? rewindForm()
                 : (online() ? '<p class="jp-note">An online game can\'t be paused. It goes on while this is open.</p>' : '') + KEYS_HELP;
        let btn = function(cls, text, main) { return '<button class="jp-btn' + (main ? '' : ' jp-secondary') + ' ' + cls + '">' + text + '</button>'; };
        let foot = home ? btn('jp-resume', 'Done', true)
                 : mode == 'settings' ? btn('jp-resume', 'Back to the game', true)
                 : btn('jp-resume', online() ? 'Back to the game' : 'Resume', true) + btn('jp-show-settings', 'Settings') +
                   (mode == 'results' || online() ? '' : btn('jp-show-results', 'Edit results')) +
                   (mode == 'rewind' || online() ? '' : btn('jp-show-rewind', 'Rewind')) +
                   btn('jp-quit', online() ? 'Leave the game' : G.recorded || G.ghost ? 'Quit' : 'Save and quit') + (online() ? '' : btn('jp-restart', 'Restart game'));
        inner.innerHTML = '<h1>' + title + '</h1>' + (mode == 'results' || mode == 'rewind' ? '<div class="jp-scrolls">' + body + '</div>' : body) + '<div class="jp-menu-row">' + foot +
            (mode == 'settings' ? '<span class="jp-note">' + (home ? 'Changes are saved as you make them.' : online() ? 'The game goes on meanwhile. Changes start with the next clue.' : 'Changes start with the next clue.') + '</span>' : '') + '</div>';
        pauseEl.innerHTML = '';
        pauseEl.appendChild(inner);
        pauseEl.scrollTop = 0;
        if (mode == 'settings') bindSettingsForm(inner);
        if (mode == 'results') bindResultsForm(inner);
        if (mode == 'rewind') bindRewindForm(inner);
        inner.querySelector('.jp-resume').onclick = resumeGame;
        let ss = inner.querySelector('.jp-show-settings');
        if (ss) ss.onclick = function() { swapPauseContents('settings'); };
        let sr = inner.querySelector('.jp-show-results');
        if (sr) sr.onclick = function() { swapPauseContents('results'); };
        let sw = inner.querySelector('.jp-show-rewind');
        if (sw) sw.onclick = function() { swapPauseContents('rewind'); };
        let rs = inner.querySelector('.jp-restart');
        if (rs) rs.onclick = function() { closePauseMenu(); runToken++; JPAudio.stopSpeaking(); JPAudio.stopLoop(); showSetup(); };
        let qt = inner.querySelector('.jp-quit');
        if (qt) qt.onclick = function() { closePauseMenu(); quitLive(); };
        // Focus Resume for the keyboard, without scrolling a tall panel (Settings) down to it.
        setTimeout(function() { let b = inner.querySelector(mode == 'settings' ? '.jp-tabs [aria-selected=true]' : '.jp-resume'); if (b) b.focus({ preventScroll: true }); if (pauseEl) pauseEl.scrollTop = 0; }, 0);
    }

    // Your responses so far, each with a three-way choice. Changing one
    // corrects the money (and the tally); the clue itself is not replayed.
    function resultsForm() {
        let recs = (G && G.results) || [ ];
        if (!recs.length) return '<p class="jp-note">You haven\'t responded to a clue yet. Once you have, each response is listed here and can be marked right, wrong, or scratched if the judge got it wrong.</p>';
        let rows = recs.map(function(r) {
            let where = r.kind == 'fj' ? 'Final Jeopardy!' : (roundTitle(r.round) + ' · ' + money(r.value) + (r.kind == 'dd' ? ' Daily Double' : ''));
            let stake = money(r.amount);
            function opt(v, label) {
                return '<label class="jp-result-opt"><input type="radio" name="jp-res-' + r.id + '" value="' + v + '"' + (r.outcome == v ? ' checked' : '') + '> ' + label + '</label>';
            }
            return '<tr data-id="' + r.id + '">' +
                '<td><div class="jp-result-where">' + esc(where) + '</div><div class="jp-result-cat">' + esc(r.category) + '</div></td>' +
                '<td class="jp-result-said">' + (humans().length > 1 ? '<b>' + esc(r.who || YOU) + ':</b> ' : '') + (r.said ? '“' + esc(r.said) + '”' : '<i>(no response)</i>') + '</td>' +
                '<td class="jp-result-correct">' + esc(r.correct) + '</td>' +
                '<td class="jp-result-choice">' + opt('right', 'Right <span class="jp-plus">+' + stake + '</span>') + opt('none', 'No response <span class="jp-zero">$0</span>') + opt('wrong', 'Wrong <span class="jp-minus">−' + stake + '</span>') +
                (r.others && r.others.length ? '<div class="jp-note jp-result-others">If you\'re not right, then: ' + r.others.map(function(o) { return esc(o.who) + ' ' + (o.delta ? (o.right ? '<span class="jp-plus">+' : '<span class="jp-minus">−') + money(Math.abs(o.delta)) + '</span>' : (o.right ? 'right' : 'wrong') + ', no credit (media missing)'); }).join(', ') + '</div>' : '') +
                '</td></tr>';
        }).join('');
        return '<p class="jp-note">If the judge got one of your answers wrong, fix it here. The money follows, yours and that of anyone who rang in after you.</p>' +
            '<table class="jp-results"><tr><th>Clue</th><th>' + (humans().length > 1 ? 'Response' : 'You said') + '</th><th>Correct response</th><th>Result</th></tr>' + rows + '</table>' +
            '<p class="jp-result-total">' + humanTotals() + '</p>';
    }
    function humanTotals() {
        return humans().map(function(hm) { return (hm == YOU ? 'Your score' : esc(hm)) + ': <b class="jp-result-score">' + money(G.scores[hm]) + '</b>'; }).join(' &nbsp;·&nbsp; ');
    }
    // Every clue played so far, in order, each a point to go back to.
    function rewindForm() {
        let hist = (G && G.history) || [ ];
        if (!hist.length) return '<p class="jp-note">Nothing to rewind yet. The list fills in as clues are played.</p>';
        let rows = hist.map(function(snap, i) {
            let where = snap.num == null ? 'Final Jeopardy!' : roundTitle(snap.round) + ' · ' + money(snap.value);
            let picker = snap.num == null ? '' : (snap.control == YOU ? 'You picked' : snap.control + ' picked');
            let recs = (G.results || [ ]).filter(function(r) { return snap.num != null ? (r.kind != 'fj' && r.num == snap.num) : r.kind == 'fj'; });
            let yours = recs.map(function(rec) { return esc(rec.who || YOU) + ': ' + (rec.said ? '“' + esc(rec.said) + '”' : '(no response)') + ' — ' + (rec.outcome == 'right' ? '<span class="jp-plus">right</span>' : rec.outcome == 'wrong' ? '<span class="jp-minus">wrong</span>' : 'no response'); }).join('<br>');
            let total = Object.keys(snap.scores).map(function(n) { return (n == YOU ? 'you' : n) + ' ' + money(snap.scores[n]); }).join(' · ');
            return '<tr data-i="' + i + '">' +
                '<td class="jp-rw-n">' + (i + 1) + '</td>' +
                '<td><div class="jp-result-where">' + esc(where) + '</div><div class="jp-result-cat">' + esc(snap.category) + '</div></td>' +
                '<td class="jp-rw-info"><div>' + esc(picker) + '</div><div class="jp-note">' + yours + '</div></td>' +
                '<td class="jp-rw-scores jp-note">' + esc(total) + '</td>' +
                '<td><button class="jp-btn jp-secondary jp-small jp-rw-go">Rewind to here</button></td></tr>';
        }).join('');
        return '<p class="jp-note">Go back to just before any clue and play on from there. Everything after it is cleared.</p>' +
            '<table class="jp-results jp-rewind"><tr><th>#</th><th>Clue</th><th>What happened</th><th>Scores before</th><th></th></tr>' + rows + '</table>';
    }
    function bindRewindForm(panel) {
        panel.querySelectorAll('.jp-rw-go').forEach(function(b) {
            b.addEventListener('click', function() { rewindTo(+b.closest('tr').dataset.i); });
        });
    }

    function bindResultsForm(panel) {
        panel.querySelectorAll('.jp-results input[type=radio]').forEach(function(r) {
            r.addEventListener('change', function() {
                if (!r.checked) return;
                let id = +r.closest('tr').dataset.id;
                let rec = G.results[id];
                if (!rec) return;
                setOutcome(rec, r.value);
                let tot = panel.querySelector('.jp-result-total');
                if (tot) tot.innerHTML = humanTotals();
            });
        });
    }
    // Back from a pause. With a clue on the screen it stays frozen, in full view, for a moment more:
    // nobody can ring in and no clock runs until you've found your place.
    const BACK_MS = 1500;
    let comingBack = null;
    function resumeGame() {
        let clue = JPClock.paused && !online() && !isHome() && G.phase == 'clue' && clueEl && clueEl.isConnected ? clueEl : null;
        if (!clue || comingBack) { closePauseMenu(); return; }
        if (pauseEl) { pauseEl.remove(); pauseEl = null; }
        let note = h('div', 'jp-early jp-resuming', 'Ready?'); clue.appendChild(note);
        comingBack = { note: note, timer: setTimeout(closePauseMenu, BACK_MS) };
    }
    function endComingBack() { if (comingBack) { clearTimeout(comingBack.timer); comingBack.note.remove(); comingBack = null; } }
    function closePauseMenu() {
        endComingBack();
        if (pauseEl) { pauseEl.remove(); pauseEl = null; }
        JPClock.resume();
        if (U && U.answer.classList.contains('jp-show')) setTimeout(function() { let i = U.input, n = i.value.length; i.focus(); try { i.setSelectionRange(n, n); } catch (e) { } }, 0);   // back to where you were typing
        if (isHome()) { let p = U.stage.querySelector('.jp-setup-panel'); if (p) { refreshSetup(p); let b = p.querySelector('.jp-all-settings'); if (b) b.focus({ preventScroll: true }); } }
        if (G.recorded && U && U.stage.querySelector('.jp-again')) showFinalStandings();   // the final screen follows edits
    }

    // --------------------------------------------------------- game flows

    startLiveGame = function() {
        loadSettings();
        buildOverlay();
        JPAudio.setEnabled(S.sfx);
        JPAudio.preload();
        setupVoices();
        liveActive = true;
        runToken++;
        JPClock.resume();
        atHome(true);
        G = { round: '', scores: { }, played: { }, control: null, results: [ ], cresults: [ ], trajectory: [ ], history: [ ], recorded: null, humans: humanNames(), hstats: { }, stats: { buzzWins: 0, buzzLost: 0, lockouts: 0, answered: 0, correct: 0, wrong: 0, clues: 0 } };
        for (let n of allPlayers()) G.scores[n] = 0;
        document.addEventListener('keydown', onKey, true);
        U.root.style.display = 'flex';
        document.documentElement.classList.add('jp-live-on');   // the archive page's own scroll bar steps aside
        showSetup();
        neuralAutoLoad();
        earAutoLoad();
    };

    function quitLive() {
        runToken++;
        if (waiter) stopWaiting();
        if (online()) {
            if (G.round && !G.online.dead) forgetRoom();
            if (!G.recorded && !G.online.dead) { try { if (G.round) JPOnline.send('left', { }); if (hostHere()) JPOnline.abandonRoom(G.online.room.id); } catch (e) { } }
            playerNote('');
            if (typeof JPOnline !== 'undefined') JPOnline.disconnect();
            G.online = null;
        }
        liveActive = false;
        document.documentElement.classList.remove('jp-live-on');
        handlers = { buzz: null, override: null, cont: null, pick: null };
        JPAudio.stopSpeaking();
        JPAudio.stopLoop();
        closePauseMenu();
        JPClock.resume();
        document.removeEventListener('keydown', onKey, true);
        if (typeof JPEar !== 'undefined') { if (JPEar.setHold) JPEar.setHold(false); JPEar.closeMic(); }
        exitFullScreen();
        if (U) U.root.style.display = 'none';
        labelPlayButton();
    }
    // The archive page's own button says so when a game of yours is waiting under it.
    function labelPlayButton() {
        let b = document.getElementById('live_btn'), t = b && b.lastChild; if (!t || t.nodeType != 3) return;
        t.textContent = unfinishedAll()[gameId()] ? 'Continue your game' : 'Play Live';
    }

    // ------------------------------------------------------ the host's script
    // Lines that make the host sound like a host: standings at the top of
    // Double Jeopardy!, who starts, the Daily Double exchange, Final Jeopardy!
    // Money is written "$8,000" — both voice engines read that naturally.

    function isChampion(name) {
        if (youChampion()) return name == YOU;            // you beat the champion's last opponents: the title is yours
        try { return /winnings total/i.test((contestants[name] || { }).info || ''); } catch (e) { return false; }
    }
    // Your win streak, from your finished games in the order you played them
    // (any games, hopping around the archive or not): { n: wins in a row,
    // total: the money won in them }. Games with nobody to beat neither count nor break it.
    function yourStreak() {
        let list = loadScores().filter(function(e) { return entryPlayer(e) == YOU; })
                               .sort(function(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
        let n = 0, total = 0;
        for (let i = list.length - 1; i >= 0; i--) {
            let e = list[i], opponents = (e.contestants || [ ]).length + (e.others || [ ]).length;
            if (!opponents && e.contestants) continue;
            if (!e.won) break;
            n++; total += Math.max(0, +e.score || 0);
        }
        return { n: n, total: total };
    }
    // The champion for a new game: you, when you won your last game and play
    // alone at this keyboard (several people at one keyboard, or online, keep the show's).
    function pickChampion() {
        if (online() || humans().length != 1) return null;
        let sk = yourStreak();
        return sk.n > 0 ? sk : null;
    }
    // A contestant's line from J! Archive: "Jane Doe, a librarian from Austin, Texas (whose 2-day cash winnings total $40,001)".
    function contestantBio(name) {
        let info = '';
        try { info = String((contestants[name] || { }).info || '').replace(/\s+/g, ' ').trim(); } catch (e) { }
        let m = info.match(/^([^,]+),\s*(.*)$/);
        let full = m ? m[1].trim() : name, rest = m ? m[2] : '';
        let win = rest.match(/\(\s*whose\s+([^)]*winnings total[^)]*)\)/i);
        let what = rest.replace(/\([^)]*\)/g, '').replace(/[\s.,;]+$/, '').trim();
        return { full: full || name, what: what, winnings: win ? win[1].trim() : '' };
    }
    function dayWord(n) { return [ 'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten' ][n] || String(n); }
    // "Today's contestants": the challengers in podium order, then the returning
    // champion, the way the show's announcer does it. Skippable as a whole.
    const INTRO_FIRST = 'This is Jeopardy! Let\'s meet today\'s contestants.';
    async function introduceContestants(tok) {
        let lines = introLines();
        if (!lines.length) return;
        setHeader('', '', '');
        setHint('Click or press ' + anyKeyHtml() + ' to skip.');
        let meet = meetStage();
        let r = await hostSaySkippable(INTRO_FIRST, tok);
        if (!alive(tok)) return;
        for (let ln of lines) {
            if (r.skipped) break;
            let now = ln.all || [ ln.who ];
            (ln.podiums || now.map(function(w) { return { who: w, show: ln.show }; })).forEach(function(p) { meet.say(p.who, p.show); });
            meet.light(now);
            r = await hostSaySkippable(ln.text, tok);
            if (!alive(tok)) return;
            if (!r.skipped) { await sleep(250, tok); if (!alive(tok)) return; }
        }
        U.root.classList.remove('jp-meeting');
        setHint('');
    }
    // One card a player, dark until the host gets to them: the lamp comes on and the card fills in.
    function meetStage() {
        let el = h('div', 'jp-meet'), cards = { };
        el.appendChild(h('h1', '', esc(airDateLabel() || gameTitle())));
        el.appendChild(h('p', 'jp-meet-sub', realNames().length ? 'The people who played this game on TV, and you.' : 'Your game.'));
        let row = h('div', 'jp-meet-row');
        for (let n of allPlayers()) {
            let full = isHuman(n) || isGhost(n) ? n : contestantBio(n).full;
            let c = cards[n] = h('div', 'jp-meet-card' + (isHuman(n) ? ' jp-you' : ''), '<span class="jp-lamp">' + BUZZER + '</span><b>' + esc(full) + '</b><span class="jp-meet-line"></span>');
            row.appendChild(c);
        }
        el.appendChild(row);
        U.root.classList.add('jp-meeting');
        stage(el);
        return {
            say: function(who, text) { let c = cards[who]; if (c) { c.classList.add('jp-met'); c.querySelector('.jp-meet-line').textContent = capital(text || ''); } },
            light: function(who) { for (let n in cards) cards[n].classList.toggle('jp-now', who.indexOf(n) >= 0); },
        };
    }
    let briefHost = null;
    function shortIntros() { if (briefHost == null && JPNeural.ready) briefHost = JPNeural.pace > 0.95; return briefHost != null ? briefHost : JPNeural.pace > 0.95; }
    function introLines() {
        let real = realNames(), hs = humans(), lines = [ ];
        let champ = youChampion() ? YOU : (real.find(function(n) { return isChampion(n); }) || null);
        let challengers = real.filter(function(n) { return n != champ; });
        // Where the studio voice takes longer to make a line than to say it, the host keeps it to the
        // names, in one breath; the podiums still show who everyone is.
        // Decided once a page: what the setup screen prepares is what gets said.
        if (usingNeural() && !online() && real.length && hs.length == 1 && champ != YOU && shortIntros()) {
            let full = function(n) { return contestantBio(n).full; }, all = challengers.map(function(n) { return { who: n, show: contestantBio(n).what }; });
            if (champ) all.push({ who: champ, show: 'returning champion' });
            return [ { who: champ || challengers[0], show: '', podiums: all, all: real, text: joinNatural(challengers.map(full).concat(champ ? [ 'our returning champion, ' + full(champ) ] : [ ])) + '.' }
                   ].concat(ghostNames().map(function(n) { return { who: n, show: 'a saved game', text: 'From a game played earlier... ' + n + '.' }; }), [ { who: YOU, show: 'challenger', text: 'And joining them today... you!' } ]);
        }
        for (let n of challengers) {
            let b = contestantBio(n);
            lines.push({ who: n, show: b.what, text: (b.what ? b.what.charAt(0).toUpperCase() + b.what.slice(1) + '... ' : '') + b.full + '.' });
        }
        for (let n of ghostNames()) lines.push({ who: n, show: 'a saved game', text: 'From a game played earlier... ' + n + '.' });
        if (!youChampion()) {
            if (hs.length == 1) lines.push({ who: YOU, show: 'challenger', text: (real.length ? 'And joining them today... you!' : 'Our contestant today... you!') });
            else lines.push({ who: hs[0], show: 'at the keyboard', text: (real.length ? 'And joining them at the keyboard: ' : 'Our players today: ') + joinNatural(hs) + '.', all: hs });
        }
        if (champ == YOU) {
            let c = G.champ;
            lines.push({ who: YOU, show: dayWord(c.n) + '-day champion, ' + money(c.total),
                         text: (lines.length ? 'And our returning champion, ' : 'Our returning champion, ') + 'whose ' + c.n + '-day cash winnings total ' + money(c.total) + '... you!' });
        } else if (champ) {
            let b = contestantBio(champ);
            lines.push({ who: champ, show: 'returning champion' + (b.what ? ', ' + b.what : ''),
                         text: 'And our returning champion, ' + (b.what ? b.what + (b.winnings ? ', whose ' + b.winnings : '') : (b.winnings ? 'whose ' + b.winnings : '')) + '... ' + b.full + '!' });
        }
        return lines;
    }
    function ordinalPlace(i) { return [ 'first', 'second', 'third', 'fourth' ][i] || (i + 1) + 'th'; }
    function joinNatural(items) {
        if (items.length <= 1) return items.join('');
        if (items.length == 2) return items[0] + ' and ' + items[1];
        return items.slice(0, -1).join(', ') + ', and ' + items[items.length - 1];
    }
    // Standings order: by money, and on a tie you rank above the contestants
    // (they keep podium order among themselves). ranked(scores) is high to low.
    function ranked(scores) {
        let base = allPlayers();
        let names = base.slice();
        names.sort(function(a, b) {
            if (scores[b] != scores[a]) return scores[b] - scores[a];
            let ha = isHuman(a), hb = isHuman(b);
            if (ha != hb) return ha ? -1 : 1;
            return base.indexOf(a) - base.indexOf(b);
        });
        return names;
    }
    // "Holly leads with $8,000. Mark has $5,000, you have $3,000, and Michael has $2,000."
    function standingsSentence() {
        let names = ranked(G.scores);
        let groups = [ ];
        for (let n of names) {
            let g = groups[groups.length - 1];
            if (g && g.score == G.scores[n]) g.who.push(n); else groups.push({ score: G.scores[n], who: [ n ] });
        }
        function has(g) { return g.who.length > 1 ? (joinNatural(g.who.map(nameOf)) + ' are tied at ' + money(g.score)) : (g.who[0] == YOU ? 'you have ' + money(g.score) : g.who[0] + ' has ' + money(g.score)); }
        let lead = groups[0], rest = groups.slice(1);
        let first = lead.who.length > 1 ? joinNatural(lead.who.map(nameOf)) + ' are tied for the lead at ' + money(lead.score) + '.'
                  : (lead.who[0] == YOU ? 'You lead with ' + money(lead.score) + '.' : lead.who[0] + ' leads with ' + money(lead.score) + '.');
        if (!rest.length) return first;
        let others = joinNatural(rest.map(has));
        return first + ' ' + others.charAt(0).toUpperCase() + others.slice(1) + '.';
    }
    function roundOpeningLine(round) {
        let who = G.control;
        if (round == 'J') {
            if (who == YOU) return youChampion() ? 'As our returning champion, you start us off. Pick a clue.' : 'You start us off. Pick a clue.';
            return isChampion(who) ? who + ', as our returning champion, you start us off.' : who + ', you start us off.';
        }
        // Double Jeopardy!: the standings, then the trailing player picks first.
        let names = allPlayers();
        let low = Math.min.apply(null, names.map(function(n) { return G.scores[n]; }));
        let tiedLow = names.filter(function(n) { return G.scores[n] == low; }).length > 1;
        let starter = who == YOU ? (tiedLow ? 'You\'ll start us off.' : 'You\'re in last place, so you\'ll start us off.')
                                 : (tiedLow ? who + ', you\'ll start us off.' : who + ', you\'re in last place, so you\'ll start us off.');
        return 'The scores as we begin Double Jeopardy: ' + standingsSentence() + ' ' + starter;
    }
    function roundEndLine(round) {
        let fj = fjInfo() ? ' Coming up: Final Jeopardy.' : '';
        return round != 'J' ? 'That\'s the end of Double Jeopardy.' + fj : G.short || !roundNums('DJ').length ? 'And that\'s the end of the round.' + fj : 'And that\'s the end of the Jeopardy round.';
    }
    // Online the same money is the same place, so a tie costs nobody rating points over who sits where.
    function placeOnline(who, names) { return online() ? 1 + names.filter(function(n) { return G.scores[n] > G.scores[who]; }).length : names.indexOf(who) + 1; }
    function placeOf(who, scores) { return ranked(scores).indexOf(who); }

    // Chrome's question about the microphone comes up here, with nothing running, and a no has a way on:
    // playing by typing. Resolves false when the player went back.
    async function micReady(tok) {
        if (S.micMode == 'off' || !JPAudio.recognitionSupported() || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !navigator.permissions || !navigator.permissions.query) return true;
        let state = async function() { try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch (e) { return ''; } };
        let now = await state();
        if (!alive(tok)) return false;
        while (now == 'prompt' || now == 'denied') {
            let err = now == 'denied' ? 'denied' : '';
            if (!err) {
                showPanel('<h1>Allow the microphone</h1><p>Chrome is asking at the top of the window. Choose <b>Allow while visiting the site</b>, so it asks only once, and you can answer out loud.</p><p class="jp-note">The game only listens when it\'s your turn, and records nothing.</p><p><button class="jp-btn jp-secondary jp-mic-type">I\'ll type instead</button></p>');
                let typed = new Promise(function(done) { U.stage.querySelector('.jp-mic-type').onclick = function() { done('typed'); }; });
                err = await Promise.race([ typed, navigator.mediaDevices.getUserMedia({ audio: true }).then(function(st) { st.getTracks().forEach(function(t) { t.stop(); }); return ''; }, function(e) { return e && e.name == 'NotFoundError' ? 'none' : 'denied'; }) ]);
                if (!alive(tok)) return false;
                if (err == 'typed') { changeSetting('micMode', 'off', U.stage); return true; }
                if (!err) return true;
            }
            let how = await new Promise(function(done) {
                let p = showPanel('<h1>' + (err == 'none' ? 'No microphone found' : 'The microphone is blocked') + '</h1><p>You can play the whole game by typing your answers.</p>' +
                    '<p class="jp-note">' + (err == 'none' ? 'To answer out loud, plug one in and press Try again.' : 'To answer out loud, press the icon left of the web address, turn Microphone on, and press Try again.') + '</p>' +
                    '<p><button class="jp-btn jp-mic-type">Play by typing</button> <button class="jp-btn jp-secondary jp-mic-again">Try again</button> <button class="jp-btn jp-secondary jp-mic-back" data-esc>Back</button></p>');
                p.querySelector('.jp-mic-type').onclick = function() { done('type'); };
                p.querySelector('.jp-mic-again').onclick = function() { done('again'); };
                p.querySelector('.jp-mic-back').onclick = function() { done('back'); };
                p.querySelector('.jp-mic-type').focus({ preventScroll: true });
            });
            if (!alive(tok)) return false;
            if (how == 'type') { changeSetting('micMode', 'off', U.stage); return true; }
            if (how == 'back') { showSetup(); return false; }
            now = await state();
            if (now == 'granted' && err == 'none') now = 'prompt';      // allowed, but nothing was plugged in: look again
        }
        return true;
    }

    async function voicesReady(tok) {
        // If the studio voice is chosen and still loading, give it a moment (it's usually seconds).
        let earLoading = function() { return !kitDownloading && earAvailableHere() && S.earEngine != 'chrome' && JPEar.state.loading; };
        if ((!kitDownloading && S.voiceEngine == 'neural' && neuralAvailableHere() && JPNeural.state.loading) || earLoading()) {
            showPanel('<h1>One moment</h1><p>Preparing the studio ' + (earLoading() ? 'ear' : 'voice') + '…</p><p class="jp-note">Click or press <span class="jp-key">' + buzzKeyName() + '</span> to start without it (Chrome\'s recognizer and the system voice fill in).</p>').classList.add('jp-clickthrough');
            let skip = false;
            handlers.cont = function() { skip = true; };
            for (let i = 0; i < 900 && ((neuralAvailableHere() && JPNeural.state.loading) || earLoading()) && !skip; i++) { await sleep(100, tok); if (!alive(tok)) return; }
            handlers.cont = null;
        }
    }

    // from: an unfinished game to go on with, or an online one this player comes back to (stateOf).
    async function startGame(from) {
        runToken++;
        let tok = runToken;
        if (!online() && !(await micReady(tok))) return;
        if (!alive(tok)) return;
        if (!online()) saveSettings();
        setupVoices();
        G.contestants = S.contestantsOn !== false;
        G.humans = online() ? G.online.names : humanNames();
        G.ghost = online() ? null : ghostForGame(); G.late = { }; G.savedDone = false; G.dailyAgain = false;
        // The daily game is for one person against the show; a game picked up later keeps the day it began.
        G.daily = online() || challenge || G.humans.length != 1 ? '' : from ? from.daily || '' : dailyHere();
        G.short = online() ? false : from ? !!from.short : shortNext();
        if (G.ghost) setupVoices();
        if (!(from && from.online)) { await voicesReady(tok); if (!alive(tok)) return; }
        G.scores = { };
        for (let n of allPlayers()) G.scores[n] = 0;
        G.played = { };
        G.results = [ ];
        G.cresults = [ ];
        G.trajectory = [ ];
        G.history = [ ];
        G.recorded = null; G.recordedAll = null;
        G.hstats = { };
        G.stats = { buzzWins: 0, buzzLost: 0, lockouts: 0, answered: 0, correct: 0, wrong: 0, clues: 0 };
        G.winCue = false;
        if (online()) Object.assign(G.online, { votes: { }, scoresSeq: 0, clueSeq: 0, interludeSeq: 0, calls: [ ], calledVids: { }, lastClueNum: null, pausePending: false, lastCall: false, interlude: null });
        // The returning champion picks first: you, on a win streak (first podium);
        // else the show's (leftmost podium on J! Archive); with no contestants, the first human.
        G.champ = pickChampion();
        G.control = G.champ ? YOU : (realNames()[0] || humans()[0]);
        G.scores = { };
        for (let n of allPlayers()) G.scores[n] = 0;
        if (from) {
            G.champ = from.champ; G.control = from.control;
            for (let k of [ 'scores', 'played', 'results', 'stats', 'cresults', 'trajectory', 'hstats' ]) if (from[k]) G[k] = clone(from[k]);
            if (from.online) Object.assign(G.online, from.online);
        }
        renderPodiums();
        G.round = from ? from.round : 'J';
        atHome(false);
        if (waiter && U.stage.querySelector('.jp-queue-ways')) U.stage.innerHTML = '';
        waitChip();                                       // still in line for a match, if you were
        applyMicHold();                                   // "on for the whole game": open now, close at the end
        noteRoom();
        if (from && from.wait) {                          // back too late to play the last round: see how it ends
            G.phase = 'other';
            setHeader('Final Jeopardy!', '', '');
            showPanel('<h1>The last round is on</h1><p>It started while you were away, so you\'ll see how it ends. A wager or an answer you had already sent still counts.</p>');
            await finishOnline(tok, 600000);
            if (alive(tok)) showFinalStandings();
            return;
        }
        if (from) { stage(h('div')); await runGame(tok, from.round, true); return; }
        if (S.intro !== false && !online()) { await introduceContestants(tok); if (!alive(tok)) return; }
        await runGame(tok, 'J', false);
    }

    // The game from a given round onward. resumed: picking up mid-round after a
    // rewind (no round opening, no recomputed control).
    async function runGame(tok, fromRound, resumed) {
        if (fromRound == 'J' && roundNums('J').length) {
            await playRound('J', tok, resumed);
            if (!alive(tok)) return;
            resumed = false;
        }
        if ((fromRound == 'DJ' || (fromRound == 'J' && !G.short)) && roundNums('DJ').length) {
            if (!resumed) {
                // Lowest score picks first in Double Jeopardy! (the last-ranked player; ties rank you higher)
                let names = ranked(G.scores);
                setControl(names[names.length - 1]);
            }
            await playRound('DJ', tok, resumed);
            if (!alive(tok)) return;
        }
        if (fjInfo()) {
            pushHistory('FJ', null);
            await playFinal(tok);
            if (!alive(tok)) return;
        }
        if (online()) { await finishOnline(tok); if (!alive(tok)) return; }
        showFinalStandings();
    }

    // ---- an unfinished game: kept after every clue, on this computer, and offered on the first screen ----
    const UNFINISHED = 'jpLiveUnfinished';
    function unfinishedAll() { try { return JSON.parse(localStorage.getItem(UNFINISHED) || '{}') || { }; } catch (e) { return { }; } }
    function putUnfinished(all) { try { localStorage.setItem(UNFINISHED, JSON.stringify(all)); } catch (e) { } }
    function keepUnfinished() {
        if (online() || G.ghost || !gameId() || !G.round) return;
        let all = unfinishedAll();
        all[gameId()] = { t: Date.now(), daily: G.daily || '', short: !!G.short, round: G.round, control: G.control, champ: G.champ, players: allPlayers(), humans: humans().slice(),
            scores: G.scores, played: G.played, results: G.results, stats: G.stats, cresults: G.cresults, trajectory: G.trajectory, hstats: G.hstats };
        Object.keys(all).sort(function(a, b) { return all[b].t - all[a].t; }).slice(5).forEach(function(k) { delete all[k]; });     // the five most recent
        putUnfinished(all);
    }
    // A call corrected later, maybe in the middle of the next clue: the kept copy (as of the last whole clue) follows.
    // A clue that isn't in that copy yet, or is still going, stays out of it: its own end saves everything.
    function amendUnfinished(before, rec) {
        if (online() || !G.round || G.recorded) return;
        let all = unfinishedAll(), u = all[gameId()]; if (!u || !u.scores || !u.played) return;
        if (!u.played[rec.num] || (G.phase == 'clue' && G.current && G.current.num == rec.num)) return;
        for (let n in u.scores) u.scores[n] += (G.scores[n] || 0) - (before[n] || 0);
        let whole = function(r) { return u.played[r.num]; };
        u.results = G.results.filter(whole); u.cresults = (G.cresults || [ ]).filter(whole);
        u.stats = Object.assign({ }, u.stats, { correct: u.results.filter(function(r) { return r.outcome == 'right'; }).length, wrong: u.results.filter(function(r) { return r.outcome == 'wrong'; }).length });
        if (G.phase == 'pick') u.control = G.control;
        putUnfinished(all);
    }
    function dropUnfinished() { let all = unfinishedAll(); if (all[gameId()]) { delete all[gameId()]; putUnfinished(all); } }
    // The one for this page, if the same people are playing now.
    function unfinished() {
        if (online() || (G && G.ghost)) return null;
        let u = unfinishedAll()[gameId()], same = function(a, b) { return JSON.stringify((a || [ ]).slice().sort()) == JSON.stringify(b.slice().sort()); };
        return u && u.scores && u.played && /^(J|DJ)$/.test(u.round) && Object.keys(u.played).length && same(u.humans, humanNames()) && same(u.players, realNames().concat(humanNames())) ? u : null;
    }
    async function continueGame() {
        let u = unfinished(); if (!u) return startGame();
        await startGame(u);
    }

    // ---- rewind: a snapshot of the game before every clue ----------------
    function clone(x) { return JSON.parse(JSON.stringify(x)); }
    function pushHistory(round, num) {
        if (!G.history) G.history = [ ];
        let info = num != null ? clueInfo(num) : null;
        G.history.push({
            round: round, num: num, category: info ? info.category.name : '', value: info ? info.value : 0,
            control: G.control, scores: clone(G.scores), played: clone(G.played), results: clone(G.results || [ ]), stats: clone(G.stats),
            cresults: clone(G.cresults || [ ]), trajectory: clone(G.trajectory || [ ]), hstats: clone(G.hstats || { }),
        });
    }
    // Back to the moment before history entry i: that clue and everything after
    // it are played again; the board, the money and control are as they were.
    function rewindTo(i) {
        let snap = G.history && G.history[i];
        if (!snap) return;
        closePauseMenu();
        runToken++;
        let tok = runToken;
        handlers = { buzz: null, override: null, cont: null, pick: null, submit: null, inputBuzz: null };
        JPAudio.stopSpeaking();
        JPAudio.stopLoop();
        if (typeof JPNeural !== 'undefined') JPNeural.clearPrefetch();
        if (G.recorded) G.dailyAgain = true;              // played again from here, after the end: no longer the first try
        G.round = snap.round;
        G.scores = clone(snap.scores);
        G.played = clone(snap.played);
        G.control = snap.control;
        G.results = clone(snap.results);
        G.stats = clone(snap.stats);
        G.cresults = clone(snap.cresults || [ ]);
        G.trajectory = clone(snap.trajectory || [ ]);
        G.hstats = clone(snap.hstats || { });
        G.winCue = false;
        if (G.late) for (let n in G.late) if (!G.played[n]) delete G.late[n];
        G.history = G.history.slice(0, i);
        G.current = null;
        renderPodiums();
        clearOuts();
        clearPodiumLines();
        showAnswerStrip(false);
        clearTimer();
        runGame(tok, snap.round, true);
    }

    function roundTitle(round) {
        return round == 'J' ? 'Jeopardy! Round' : round == 'DJ' ? 'Double Jeopardy! Round' : 'Final Jeopardy!';
    }

    // With the studio voice, have the round's lines synthesized ahead of play:
    // the categories first, then every clue in broadcast order, then the
    // "correct response" lines at a lower priority.
    function prefetchRound(round) {
        if (!usingNeural()) return;
        JPNeural.clearPrefetch();
        let v = S.neuralVoice, catIdx = round == 'J' ? 0 : 6;
        let cats = [ ], notes = [ ], clueTexts = [ ], reveals = [ ];
        for (let i = 0; i < 6; i++) {
            let c = categoryInfo(catIdx + i);
            cats.push(JPReader.forNeural(categorySpoken(c.name, i), 'category'));
            if (c.comments) notes[i] = JPReader.forNeural(JPReader.commentToSpeech(c.comments), 'line');
        }
        for (let n of roundNums(round)) {
            if (G.played[n]) continue;
            let info;
            try { info = clueInfo(n); } catch (e) { continue; }
            clueTexts.push(JPReader.forNeural(info.queryText, 'clue'));
            reveals.push(JPReader.forNeural('The correct response: ' + info.phrase.toLowerCase() + ' ' + JPReader.responseToSpeech(info.abbrev) + '?', 'line'));
        }
        JPNeural.prefetch([ JPReader.forNeural(round == 'J' ? 'Let\'s take a look at the categories.' : 'Here are the categories in Double Jeopardy.', 'line') ], v, S.rate * 0.95, 90);
        cats.forEach(function(t, i) {                      // each category, then its note, as they are read
            JPNeural.prefetch([ t ], v, S.rate * CATEGORY_RATE, 100 + i);
            if (notes[i]) JPNeural.prefetch([ notes[i] ], v, S.rate, 100.5 + i);
        });
        JPNeural.prefetch([ JPReader.forNeural(roundOpeningLine(round), 'line') ], v, S.rate * (round == 'DJ' ? 0.97 : 1), 106);
        JPNeural.prefetch([ JPReader.forNeural(roundEndLine(round), 'line') ], v, S.rate, 1200);
        JPNeural.prefetch(clueTexts, v, S.rate, 200);
        JPNeural.prefetch(reveals, v, S.rate, 1000);
        // The contestants' archived responses, in their own studio voices.
        if (S.contestantVoices && S.contestantEngine != 'system') {
            let byVoice = { };
            for (let n of roundNums(round)) {
                if (G.played[n]) continue;
                let info;
                try { info = clueInfo(n); } catch (e) { continue; }
                for (let ev of info.sequence) {
                    let text = ev.right ? (info.phrase + ' ' + JPJudge.stripHtml(info.abbrev) + '?') : (wrongResponseText(clues[n], ev.who) || '(an incorrect response)');
                    let voice = neuralVoiceMap[ev.who] || v;
                    (byVoice[voice] = byVoice[voice] || [ ]).push(JPReader.forNeural(JPReader.responseToSpeech(text.replace(/^\(|\)$/g, '')), 'line'));
                }
            }
            for (let voice in byVoice) JPNeural.prefetch(byVoice[voice], voice, S.rate, 600);
        }
    }

    async function playRound(round, tok, resumed) {
        G.round = round;
        prefetchRound(round);        // empties the queue first, so the short lines go in after it
        prefetchHostLines();
        prefetchPick(round, null);
        setHeader(roundTitle(round), '', '');
        clearTimer();
        showAnswerStrip(false);
        clearPodiumLines();
        clearOuts();
        setHint('');

        // Board reveal + category read-through.
        renderBoard(round, false);
        if (!resumed) boardEl.classList.add('jp-filling');
        let reading = S.readCategories && !resumed;
        if (reading) boardEl.querySelectorAll('.jp-cathead').forEach(function(x) { x.classList.add('jp-unread'); });
        JPAudio.play('boardfill');
        let r = { skipped: resumed ? true : false };
        if (resumed) { await pause(900, tok); if (!alive(tok)) return; }
        if (S.readCategories && !r.skipped) {
            r = await readCategories(round, tok);
            if (!alive(tok)) return;
            endReveal();
            if (!r.skipped) { await sleep(500, tok); if (!alive(tok)) return; }
        } else if (!r.skipped) {
            await pause(900, tok);
            if (!alive(tok)) return;
        }
        if (!r.skipped) {
            // Who starts: the champion in the first round; in Double Jeopardy! the
            // standings, ending with the trailing player, who then picks straight away.
            setHint('Click or press ' + anyKeyHtml() + ' to skip.');
            r = await hostSaySkippable(roundOpeningLine(round), tok, round == 'DJ' ? 0.97 : 1);
            if (!alive(tok)) return;
        }

        while (alive(tok)) {
            let remaining = roundNums(round).filter(function(n) { return !G.played[n]; });
            if (!remaining.length) break;
            G.phase = 'pick';
            let num;
            if (online()) {
                // The host says when a clue starts, after any vote or pause called since the last one.
                num = await betweenCluesOnline(tok, round, remaining);
                if (!alive(tok)) return;
                if (num == null) { onlineLost(); return; }
                if (remaining.length == 1) {
                    let info = clueInfo(num);
                    setHint('The last clue of the round.');
                    await say('And now, the last clue of the round: ' + JPReader.categoryToSpeech(info.category.name) + ' for ' + money(info.value) + '.', tok);
                    if (!alive(tok)) return;
                } else if (!isMe(G.control)) { await sleep(400, tok); if (!alive(tok)) return; }
            } else if (remaining.length == 1) {
                // The last clue picks itself; the host announces it, whoever has the board.
                num = remaining[0];
                renderBoard(round, false);
                let info = clueInfo(num);
                let cell = boardCell(num);
                if (cell) cell.classList.add('jp-picking');
                setHint('The last clue of the round.');
                await say('And now, the last clue of the round: ' + JPReader.categoryToSpeech(info.category.name) + ' for ' + money(info.value) + '.', tok);
                if (!alive(tok)) return;
                await sleep(250, tok);
                if (!alive(tok)) return;
            } else if (isHuman(G.control)) {
                                renderBoard(round, true);
                prefetchLikely(round, 100);
                num = await userPick(tok);
                if (!alive(tok)) return;
            } else {
                num = remaining[0]; // broadcast order
                renderBoard(round, false);
                let info = clueInfo(num);
                let cell = boardCell(num);
                if (cell) cell.classList.add('jp-picking');
                setHint('<b>' + esc(G.control) + '</b> picks <b>' + esc(info.category.name) + '</b> for <b>' + money(info.value) + '</b>.');
                lightPodium(G.control);
                await csay(G.control, JPReader.categoryToSpeech(info.category.name) + ' for ' + info.value, tok);
                if (!alive(tok)) return;
                await sleep(S.contestantVoices ? 150 : 700, tok);
                if (!alive(tok)) return;
            }
            pushHistory(round, num);
            prefetchPick(round, num);
            await playClue(num, tok);
            if (!alive(tok)) return;
            recordTrajectory(num);
            keepUnfinished();
            noteRoom(0, true);
            if (hostHere()) sendScores(num);
        }

        G.phase = 'other';
        JPAudio.play('roundend');
        roundEndPanel(round);
        setHint('');
        let e = await hostSaySkippable(roundEndLine(round), tok, 1);
        if (!alive(tok)) return;
        if (!e.skipped) await pause(2500, tok);
    }

    // The standings at the end of a round, big and centered.
    function roundEndPanel(round) {
        let names = ranked(G.scores), top = Math.max.apply(null, names.map(function(n) { return G.scores[n]; })), me = humans().length == 1 ? humans()[0] : null;
        let recs = me ? humanRecs(me).filter(function(r) { return r.outcome != 'none' && (r.num == null || roundOf(r.num) == round); }) : [ ], right = recs.filter(function(r) { return r.outcome == 'right'; }).length;
        // Whoever leads fills the line; everyone else's is as long as their money next to it.
        let bars = '<ol class="jp-bars">' + names.map(function(n, i) {
            let w = top > 0 ? clamp(G.scores[n] / top * 100, 0, 100) : 0;
            return '<li' + (isHuman(n) ? ' class="jp-you"' : '') + '><b>' + esc(n) + '</b><span class="jp-bar"><i style="width:' + w.toFixed(1) + '%;animation-delay:' + (i * 0.12).toFixed(2) + 's"></i></span><em>' + money(G.scores[n]) + '</em></li>';
        }).join('') + '</ol>';
        let last = round == 'DJ' || G.short || !roundNums('DJ').length, next = last ? (fjInfo() ? 'Next: one last clue. You see its category, then wager.' : '') : 'Next: the money doubles, and whoever is last picks first.';
        let rp = showPanel('<h1>' + (!last ? 'Halfway' : fjInfo() ? 'One clue to go' : 'The board is empty') + '</h1>' + bars +
            '<p class="jp-round-next">' + (recs.length ? 'You got <b>' + right + ' of ' + recs.length + '</b> right this round. ' : '') + next + '</p>' +
            '<p class="jp-note">Click or press ' + anyKeyHtml() + ' to continue.' + (last || online() || G.ghost || loadScores().length ? '' : ' Need a break? Pause, then Save and quit keeps your place.') + '</p>');
        rp.classList.add('jp-clickthrough'); rp.classList.add('jp-roundend', 'jp-marquee');
        return rp;
    }

    // The host reads the six categories the way the show does: one at a time,
    // a little slower than a clue, with a beat between them, while the board
    // lights up the one being read. A click or the buzz key skips the rest.
    // Categories are read slower than clues, with a beat between them — but not so slow that it drags.
    const CATEGORY_RATE = 0.93;
    // The sixth category gets the "and finally" the host gives it.
    function categorySpoken(name, i) {
        let t = JPReader.categoryToSpeech(name);
        return i == 5 ? 'And finally, ' + t : t;
    }
    // The one being read fills the board, name and note, large enough for across the room; then it takes
    // its place at the top. The clues' values come back when all six are up.
    function revealCategory(c, i) {
        if (!boardEl) return;
        let old = boardEl.querySelector('.jp-reveal'); if (old) old.remove();
        let lamps = ''; for (let k = 0; k < 6; k++) lamps += '<i' + (k <= i ? ' class="jp-on"' : '') + '></i>';
        let card = h('div', 'jp-reveal', '<div class="jp-reveal-name">' + esc(c.name) + '</div>' + (c.comments ? '<div class="jp-reveal-note">' + esc(c.comments) + '</div>' : '') + '<div class="jp-reveal-count" role="img" aria-label="Category ' + (i + 1) + ' of 6">' + lamps + '</div>');
        let first = boardEl.querySelector('.jp-value'); if (first) card.style.top = first.offsetTop + 'px';      // right under the names
        boardEl.appendChild(card); boardEl.classList.add('jp-revealing');
        let name = card.firstElementChild, px = parseFloat(getComputedStyle(name).fontSize) || 0;
        while (px > 20 && (name.scrollWidth > card.clientWidth - 40 || card.scrollHeight > card.clientHeight + 1)) { px *= 0.92; name.style.fontSize = px + 'px'; }
    }
    function endReveal() {
        if (!boardEl) return;
        let card = boardEl.querySelector('.jp-reveal'); if (card) card.remove();
        boardEl.classList.remove('jp-revealing');
        boardEl.querySelectorAll('.jp-unread, .jp-reading').forEach(function(x) { x.classList.remove('jp-unread', 'jp-reading'); });
    }
    async function readCategories(round, tok) {
        let catIdx = round == 'J' ? 0 : 6;
        setHint('The six categories. Click or press ' + anyKeyHtml() + ' to skip to the game.');
        let r = await hostSaySkippable(round == 'J' ? 'Let\'s take a look at the categories.' : 'Here are the categories in Double Jeopardy.', tok, 0.95);
        if (!alive(tok) || r.skipped) return r;
        for (let i = 0; i < 6; i++) {
            let c = categoryInfo(catIdx + i);
            let cell = boardEl ? boardEl.querySelectorAll('.jp-cathead')[i] : null;
            if (cell) { cell.classList.remove('jp-unread'); cell.classList.add('jp-reading'); }
            revealCategory(c, i);
            let text = categorySpoken(c.name, i);
            r = await hostSaySkippable(text, tok, CATEGORY_RATE, 'category');
            // The category's note (a host's aside) follows straight on, at the normal clue speed; the long pause is between categories.
            if (alive(tok) && !r.skipped && c.comments) r = await hostSaySkippable(JPReader.commentToSpeech(c.comments), tok, 1);
            if (cell) cell.classList.remove('jp-reading');
            if (!alive(tok) || r.skipped) return r;
            if (i < 5) { await sleep(700, tok); if (!alive(tok)) return r; }
        }
        return { alive: alive(tok), skipped: false };
    }

    // ----------------------------------------------------------- the board

    let boardEl = null;
    function renderBoard(round, pickable) {
        boardEl = h('div', 'jp-board');
        U.root.classList.remove('jp-picking-now');
        let catIdx = round == 'J' ? 0 : 6;
        for (let i = 0; i < 6; i++) {
            let c = categoryInfo(catIdx + i);
            boardEl.appendChild(h('div', 'jp-cell jp-cathead', '<span>' + esc(c.name) + '</span>' + (c.comments ? '<small>' + esc(c.comments) + '</small>' : '')));
            // Nothing left under it: the card steps back.
            if (roundNums(round).every(function(n) { let q = position(n); return !q || q.col != i + 1 || G.played[n]; })) boardEl.lastChild.classList.add('jp-done');
        }
        let lowest = roundLowest(round);
        let byPos = { };
        for (let n of roundNums(round)) { let p = position(n); if (p) byPos[p.col + '_' + p.row] = n; }
        for (let row = 1; row <= 5; row++) {
            for (let col = 1; col <= 6; col++) {
                let n = byPos[col + '_' + row];
                let cell = h('div', 'jp-cell jp-value');
                if (!n || G.played[n]) {
                    cell.classList.add('jp-empty');
                    cell.innerHTML = '&nbsp;';
                } else {
                    let v = clues[n].value || row * lowest;
                    cell.innerHTML = '<span class="jp-dollar">$</span>' + v;
                    cell.dataset.num = n;
                    if (pickable) {
                        cell.classList.add('jp-pickable');
                        cell.onclick = function() { if (handlers.pick) handlers.pick(n); };
                        cell.onmouseenter = function() { prefetchClue(n, 90); };      // about to be picked: its reading goes first
                    }
                }
                boardEl.appendChild(cell);
            }
        }
        stage(boardEl);
        fitCategories();
    }
    // A clue opens out of its place on the board. Only a look: the clue is there, whole and pressable,
    // from the first moment, and the host is already speaking.
    function tileSpot(num) {
        let cell = boardCell(num), box = cell && cell.isConnected && U.stage.getBoundingClientRect(), b = box && cell.getBoundingClientRect();
        return b && box.width ? ((b.left + b.width / 2 - box.left) / box.width * 100).toFixed(1) + '% ' + ((b.top + b.height / 2 - box.top) / box.height * 100).toFixed(1) + '%' : '';
    }
    function openFrom(spot) { if (spot && clueEl) { clueEl.style.transformOrigin = spot; clueEl.classList.add('jp-opening'); } }
    function boardCell(num) { return boardEl ? boardEl.querySelector('.jp-cell[data-num="' + num + '"]') : null; }

    // ---- picking a clue: click a cell, or say it ("Science for 600",
    // "Shakespeare, 400", "same category for 800").
    const NUMBER_WORDS = { 'two hundred': 200, '2 hundred': 200, 'four hundred': 400, '4 hundred': 400, 'six hundred': 600, '6 hundred': 600,
        'eight hundred': 800, '8 hundred': 800, 'a thousand': 1000, 'one thousand': 1000, '1 thousand': 1000, 'thousand': 1000,
        'twelve hundred': 1200, '12 hundred': 1200, 'sixteen hundred': 1600, '16 hundred': 1600, 'two thousand': 2000, '2 thousand': 2000 };
    const PICK_STOP = /^(the|a|an|for|and|let's|lets|let|us|go|to|with|please|i'll|ill|i|take|give|me|category|categories|dollars|dollar|bucks|um|uh|of|in|on|that|this|it|one|next|pick|choose|select|try|do|we'll|well|okay|ok|hundred|thousand|same|stay|again|there|back|up|down|at|now|then|how|about|and)$/;
    function normalizeSpeech(t) { return String(t || '').toLowerCase().replace(/[$,]/g, '').replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
    function amountIn(text, values) {
        let t = ' ' + normalizeSpeech(text) + ' ';
        let found = null;
        for (let k in NUMBER_WORDS) if (t.indexOf(' ' + k + ' ') >= 0 && values.indexOf(NUMBER_WORDS[k]) >= 0) found = NUMBER_WORDS[k];
        let m, re = /\b(\d{3,4})\b/g;
        while ((m = re.exec(t)) !== null) { let v = +m[1]; if (values.indexOf(v) >= 0) found = v; }
        m = /\b([12])k\b/.exec(t); if (m && values.indexOf(+m[1] * 1000) >= 0) found = +m[1] * 1000;
        return found;
    }
    function sameWord(a, b) {
        if (a == b) return true;
        if (a.length < 3 || b.length < 3) return false;
        if (a + 's' == b || b + 's' == a) return true;
        let sim = JPJudge.similarity(a, b);
        return Math.max(a.length, b.length) >= 5 ? sim >= 0.8 : false;
    }
    function categoryWords(name) {
        let raw = normalizeSpeech(name).split(' ');
        let spoken = normalizeSpeech(JPReader.categoryToSpeech(name)).split(' ');
        let out = [ ];
        raw.concat(spoken).forEach(function(w) { if (w && !PICK_STOP.test(w) && out.indexOf(w) < 0) out.push(w); });
        return out;
    }
    // A spoken wager: "twelve hundred", "two thousand five hundred", "$1,500",
    // "3k", "the maximum" (= max), "true Daily Double" / "all of it" (= all: the
    // whole score, which the Daily Double would double -- not the round's
    // maximum, which can be more; with nothing to double, the phrase is
    // ignored and the game keeps listening). Returns a number or null.
    const SMALL_NUMS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
        sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, a: 1, an: 1 };
    function wordsToNumber(words) {
        // "two thousand five hundred", "twelve hundred", "fifteen hundred and fifty"
        let total = 0, cur = 0, any = false;
        for (let w of words) {
            if (w == 'and') continue;
            if (SMALL_NUMS[w] != null) { cur += SMALL_NUMS[w]; any = true; }
            else if (/^\d+$/.test(w)) { cur += +w; any = true; }
            else if (w == 'hundred') { cur = (cur || 1) * 100; any = true; }
            else if (w == 'thousand' || w == 'grand' || w == 'k') { total += (cur || 1) * 1000; cur = 0; any = true; }
            else return any ? null : null;
        }
        return any ? total + cur : null;
    }
    function parseWager(text, min, max, all) {
        let t = normalizeSpeech(text);
        if (!t) return null;
        if (all == null) all = max;
        if (/\b(all of it|all in|everything|the whole thing|true daily double|make it a true|go all in|bet it all|double it|double my money)\b/.test(t)) return all > 0 ? clamp(all, min, max) : null;
        if (/\b(max|maximum|the most)\b/.test(t)) return max;
        if (/\b(nothing|zero|zip|nada)\b/.test(t) && !/\d/.test(t)) return min;
        // digits first ("1500", "1,500" -> commas already stripped, "3k", "3.5k")
        let m = /\b(\d+(?:\.\d+)?)\s*k\b/.exec(t);
        if (m) return Math.round(+m[1] * 1000);
        m = /\b(\d{1,5})\b/.exec(t);
        if (m) { let v = +m[1]; if (/\b\d{1,2} (hundred|thousand|grand)\b/.test(t)) { /* "15 hundred" */ } else return v; }
        // number words, in the run of words that are numbers
        let words = t.split(' '), best = null;
        for (let i = 0; i < words.length; i++) {
            if (!(SMALL_NUMS[words[i]] != null || /^\d+$/.test(words[i]))) continue;
            let j = i;
            while (j < words.length && (SMALL_NUMS[words[j]] != null || /^\d+$/.test(words[j]) || /^(hundred|thousand|grand|k|and)$/.test(words[j]))) j++;
            let v = wordsToNumber(words.slice(i, j));
            if (v != null && (words[i] != 'a' && words[i] != 'an' || j - i > 1)) { best = v; i = j; }
        }
        return best;
    }

    // Which unplayed clue the words name, or null. round: 'J' | 'DJ'.
    function parsePick(text, round) {
        let t = normalizeSpeech(text);
        if (!t) return null;
        let nums = roundNums(round).filter(function(n) { return !G.played[n]; });
        if (!nums.length) return null;
        let lowest = roundLowest(round);
        function valueOf(n) { let p = position(n); return clues[n].value || (p ? p.row * lowest : 0); }
        let values = [ ];
        nums.forEach(function(n) { let v = valueOf(n); if (v && values.indexOf(v) < 0) values.push(v); });
        let amount = amountIn(t, values);
        let said = t.split(' ').filter(function(w) { return w && !PICK_STOP.test(w) && !/^\d+$/.test(w) && w.length >= 3; });
        // Score the categories that still have clues.
        let catIdx = round == 'J' ? 0 : 6, scores = [ ];
        for (let i = 0; i < 6; i++) {
            let has = nums.some(function(n) { let p = position(n); return p && p.catIdx == catIdx + i; });
            if (!has) { scores.push(0); continue; }
            let name = categoryInfo(catIdx + i).name, words = categoryWords(name);
            let hits = 0;
            for (let w of words) if (said.some(function(x) { return sameWord(x, w); })) hits++;
            let phrase = normalizeSpeech(name), spoken = normalizeSpeech(JPReader.categoryToSpeech(name));
            let whole = (phrase && (' ' + t + ' ').indexOf(' ' + phrase + ' ') >= 0) || (spoken && (' ' + t + ' ').indexOf(' ' + spoken + ' ') >= 0);   // "this is it for 600": a name made of little words
            scores.push(whole ? 2 : words.length ? hits / Math.min(words.length, 3) + hits * 0.01 : 0);
        }
        let col = -1;
        if (/\b(same|stay|again)\b/.test(t) && G.current && G.current.category) {
            for (let i = 0; i < 6; i++) if (categoryInfo(catIdx + i).name == G.current.category.name && nums.some(function(n) { let p = position(n); return p && p.catIdx == catIdx + i; })) col = i;
        }
        if (col < 0) {
            let best = Math.max.apply(null, scores);
            if (best >= 0.33 && scores.filter(function(x) { return x == best; }).length == 1) col = scores.indexOf(best);
        }
        let candidates = nums.filter(function(n) {
            let p = position(n);
            if (col >= 0 && (!p || p.catIdx != catIdx + col)) return false;
            if (amount != null && valueOf(n) != amount) return false;
            return true;
        });
        if (col >= 0 && amount != null && candidates.length == 1) return candidates[0];
        if (col >= 0 && amount == null && candidates.length == 1) return candidates[0];   // last clue in that category
        if (col < 0 && amount != null && candidates.length == 1 && !said.length) return candidates[0];    // "600" alone, with one clue left at that value
        return null;
    }
    // Playing alone: a button to flip the last ruling (the same as y / n), shown after
    // the response and while the board is being picked, until the next clue starts.
    function soloOfferHtml() {
        let o = handlers.override, rec = o && o.rec;
        if (online() || !rec || rec.outcome == 'none') return '';
        let who = rec.who || YOU, me = who == YOU, right = rec.outcome == 'right';
        return ' <span class="jp-offers jp-solo-offer"><button class="jp-btn jp-secondary jp-small jp-call" data-call="override" data-right="' + (right ? '0' : '1') + '">' +
            (right ? (me ? 'Mark me wrong' : 'Mark ' + esc(who) + ' wrong') + ' <span class="jp-key">n</span>'
                   : (me ? 'I was right' : esc(who) + ' was right') + ' <span class="jp-key">y</span>') + '</button></span>';
    }
    function refreshSoloOffer() {
        let el = U.hint && U.hint.querySelector('.jp-solo-offer');
        if (!el) return;
        let html = soloOfferHtml();
        if (html) el.outerHTML = html.trim(); else el.remove();
        bindCallOffers();
    }
    // Said while picking: take back your own response that was ruled right.
    const CONCEDE_RE = /\b(i was wrong|i(?: a|')?m wrong|i got (?:it|that) wrong|that was wrong|mark me wrong|mark it wrong|i was not right|i wasn'?t right|i take (?:it|that) back|take (?:it|that) back|i (?:appeal|concede)|appeal (?:that|it|my answer|my response))\b/;
    function concedePhrase(text) { return CONCEDE_RE.test(String(text || '').toLowerCase().replace(/[’‘]/g, "'")); }
    function concedeOwn() {
        if (online()) {
            let x = voteCallable().find(function(o) { return o.self; });
            if (x) { callVote(x); return true; }
            return false;
        }
        let o = handlers.override, rec = o && o.rec;
        if (rec && rec.outcome == 'right') { o(false); return true; }
        return false;
    }
    // The board by keyboard: arrows move over the clues that are left, Enter (or the ring-in key) takes one.
    function boardKeys(pick) {
        const STEP = { ArrowLeft: [ -1, 0 ], ArrowRight: [ 1, 0 ], ArrowUp: [ 0, -1 ], ArrowDown: [ 0, 1 ] };
        let at = null;
        return function(e) {
            if (e.ctrlKey || e.metaKey || e.altKey) return false;
            if (STEP[e.key]) {
                let left = roundNums(G.round).filter(function(n) { return !G.played[n]; }).map(function(n) { let p = position(n); return p && { n: n, x: p.col, y: p.row }; }).filter(Boolean);
                if (!left.length) return false;
                let cur = left.find(function(c) { return c.n == at; }), dx = STEP[e.key][0], dy = STEP[e.key][1], to;
                if (!cur) to = left.slice().sort(function(a, b) { return a.y - b.y || a.x - b.x; })[0];
                else to = left.filter(function(c) { return dx ? (c.x - cur.x) * dx > 0 : (c.y - cur.y) * dy > 0; })
                    .sort(function(a, b) { let d = function(c) { return dx ? Math.abs(c.x - cur.x) * 10 + Math.abs(c.y - cur.y) : Math.abs(c.x - cur.x) * 10 + Math.abs(c.y - cur.y); }; return d(a) - d(b); })[0];
                if (to) {
                    at = to.n;
                    if (boardEl) boardEl.querySelectorAll('.jp-kbd').forEach(function(x) { x.classList.remove('jp-kbd'); });
                    let cell = boardCell(at); if (cell) cell.classList.add('jp-kbd');
                    prefetchClue(at, 90);
                }
                return true;
            }
            if (at != null && (e.key == 'Enter' || isBuzz(e)) && !G.played[at]) { pick(at); return true; }
            return false;
        };
    }
    function userPick(tok) {
        let useVoice = S.voicePick && S.answerMode == 'speech' && JPAudio.recognitionSupported();
        U.root.classList.add('jp-picking-now');
        setHint('<b class="jp-turn">' + (G.control == YOU || !isHuman(G.control) ? 'Your pick' : esc(G.control) + ' picks') + '</b> ' + (useVoice ? 'Say a category and an amount ("Science for 600"), or click a clue.' : 'Click a clue, or use the arrow keys and <span class="jp-key">Enter</span>.') + (useVoice ? ' <span class="jp-heard-pick jp-note"></span>' : '') + (online() ? callOffersHtml() : soloOfferHtml()));
        bindCallOffers();
        let cancelFn = null;
        let p = new Promise(function(resolve) {
            let done = false, current = null;
            cancelFn = function() { finish(null); };
            function finish(n) {
                if (done) return;
                done = true;
                U.root.classList.remove('jp-picking-now');
                let cell = n != null && boardCell(n); if (cell) cell.classList.add('jp-picking');      // yes, that one
                handlers.pick = null; handlers.pickKey = null;
                JPClock.off(onPausePick);
                if (current) { try { if (current.abort) current.abort(); else current.stop(); } catch (e) { } }   // the mic is released before the host speaks
                resolve(n);
            }
            handlers.pick = function(n) { finish(n); };
            handlers.pickKey = boardKeys(finish);
            function onPausePick() { if (current) current.stop(); }
            if (!useVoice) return;
            JPClock.onPause(onPausePick);
            (async function() {
                while (!done && alive(tok)) {
                    await JPClock.whenRunning();
                    if (done || !alive(tok)) break;
                    let heard = document.querySelector('.jp-heard-pick');
                    current = JPAudio.listen(20000, function(text) {
                        if (heard) heard.textContent = text ? '“' + text + '”' : '';
                        if (concedePhrase(text)) { if (heard) heard.textContent = ''; if (current) { try { current.stop(); } catch (e) { } } setTimeout(concedeOwn, 0); return; }
                        let n = parsePick(text, G.round);
                        if (n != null) { let cell = boardCell(n); if (cell) cell.classList.add('jp-picking'); finish(n); }
                    }, { endOnFinal: false, linger: 400 });     // the next 20 s session follows at once: keep the mic across the gap
                    pickListener = current;
                    let r = await current;
                    if (done) break;
                    if (r.text && !concedePhrase(r.text)) { let n = parsePick(r.text, G.round); if (n != null) { finish(n); break; } }
                    if (r.error == 'not-allowed' || r.error == 'service-not-allowed' || r.error == 'audio-capture' || r.error == 'unsupported') break;
                    await sleep(150, tok);
                }
            })();
        });
        p.cancel = function() { if (cancelFn) cancelFn(); };   // an online interlude (a vote, a pause) interrupts the pick; it starts over after
        return p;
    }

    // --------------------------------------------------------- one clue

    async function playClue(num, tok) {
        let info = clueInfo(num);
        G.current = info;
        G.phase = 'clue';
        G.pendingControl = false;
        G.played[num] = true;
        G.stats.clues++;
        if (online()) { G.online.attempt = 0; G.online.lastClueNum = num; }
        handlers.override = null;
        clearPodiumLines();
        clearOuts();
        lightPodium(null);
        setHeader(roundTitle(G.round), '', '');            // the clue's own strip carries the category and the value
        JPAudio.play('select');
        let from = tileSpot(num);
        await sleep(200, tok);
        if (!alive(tok)) return;

        if (info.dd) {
            await playDailyDouble(info, tok, from);
            return;
        }

        let media = await mediaFor(info, tok);
        if (!alive(tok)) return;
        showClue(clueHtml(info), { category: info.category, value: money(info.value), media: media });
        openFrom(from);
        clearTimer();

        // Early buzz = lockout (for that player). The handler is live while the host is reading.
        let armed = false, locked = { };
        handlers.buzz = function(who) {
            if (armed) return;
            locked[who] = JPClock.now() + S.lockoutMs;
            G.stats.lockouts++; hstat(who, 'lockouts');
            JPAudio.play('lockout');
            flashLocked();
        };
        setCue('wait', 'Wait for the lights, then ' + ringInHint() + ' to ring in.');
        await hostSay(info.queryText, 'clue');
        if (!alive(tok)) { handlers.buzz = null; return; }
        await playClueVideo(tok);                       // a clue's video plays after the reading (audio played with it)
        if (!alive(tok)) { handlers.buzz = null; return; }

        // Lights on (online, the race lights them, once everyone has heard the clue).
        armed = true;
        if (!online()) { setLit(true); JPAudio.play('lights'); hintNow('<b>Now!</b> ' + capital(ringInHint()) + ' to ring in.'); }
        let out = { };                                    // humans who've missed this clue
        let userOut = function() { return humans().every(function(hm) { return out[hm]; }); };
        let meOut = function() { return online() ? !!out[G.online.me] : userOut(); };     // nobody at this keyboard can still ring in
        let seqIdx = 0;
        let resolved = false;
        let responded = { };
        let events = [ ], userRec = null, userAt = -1;   // contestant responses in order; where the last human's response fell

        while (alive(tok) && !resolved) {
            let next = info.sequence[seqIdx] || null;
            while (next && responded[next.who]) next = info.sequence[++seqIdx] || null;
            let ghost = ghostRing(info, responded, out);
            setTimer(S.buzzWindowSeconds, 'green');
            let isRebound = Object.keys(responded).length > 0 || Object.keys(out).length > 0;
            // Playing alone and you've already missed this clue: the contestants still to
            // respond ring in within a second, so the rest of the clue doesn't drag (John, Nov 13).
            let hurry = !online() && humans().length == 1 && userOut() ? 1000 : 0;
            let ev = await race(tok, next, S.buzzWindowSeconds * 1000, function(who) { return !out[who]; }, function(who) { return locked[who] || 0; }, function(who, t) { locked[who] = t; }, ringInMult(info, isRebound), hurry, ghost);
            if (!alive(tok)) break;
            clearTimer();

            if (ev.type == 'user') {
                let who = ev.who;
                G.stats.buzzWins++; hstat(who, 'buzzWins');
                if (!(online() && G.online.localBuzz && isMe(who))) JPAudio.play('buzz');   // yours already sounded when you pressed
                if (online() && G.online.localBuzz && !isMe(who)) setHint('<b>' + esc(who) + '</b> beat you to it.' + raceTimesNote());
                lightPodium(who);
                setLit(false);
                let res = await userAnswers(info, S.answerSeconds, tok, info.value, who);
                if (!alive(tok)) break;
                if (res.rec && ev.t != null) { res.rec.t = Math.round(ev.t); res.rec.again = isRebound; }
                if (userRec) { userRec.others = [ ]; }         // an earlier human's miss: only their own money is theirs to edit
                userRec = res.rec || null; userAt = events.length;
                if (userRec) {
                    // What the rest of the broadcast holds for this clue, should the response turn out wrong.
                    userRec.others = info.sequence.filter(function(x) { return !responded[x.who]; }).map(function(x) { return { who: x.who, right: x.right, delta: (x.right ? 1 : -1) * othersCredit(info, info.value) }; });
                    userRec.othersDelta = { };
                }
                if (res.correct) {
                    setControl(who);
                    resolved = true;
                } else {
                    out[who] = true;
                    markOut(who, true);
                    if (!next && !ghostRing(info, responded, out) && userOut()) {
                        await revealCorrect(info, tok, true);
                        resolved = true;
                    } else {
                        if (!online()) { setLit(true, meOut()); JPAudio.play('lights'); }
                        lightPodium(null);
                        if (meOut()) setHint('The others can ring in now.'); else hintNow('<b>' + esc(who) + ' missed.</b> ' + capital(ringInHint(out)) + ' to ring in.');
                    }
                }
            } else if (ev.type == 'contestant') {
                (G.ringIns || (G.ringIns = [ ])).push({ t: ev.t, hurry: !!hurry });   // for the tests
                if (!userOut()) G.stats.buzzLost++;
                JPAudio.play('buzz');
                lightPodium(ev.who);
                setLit(false);
                setHint('');
                setSub('<b class="jp-who">' + esc(ev.who) + '</b> ' + (online() && G.online.localBuzz ? 'beat you to it.' : meOut() || Object.keys(responded).length ? 'rings in.' : 'rang in first.'));
                responded[ev.who] = true;
                events.push({ who: ev.who, right: ev.right });
                await sleep(clamp(gauss(650, 200), 300, 1200), tok);
                if (!alive(tok)) break;
                let text = ev.right ? (info.phrase + ' ' + JPJudge.stripHtml(info.abbrev) + '?') : (wrongResponseText(clues[num], ev.who) || '(an incorrect response)');
                podiumLine(ev.who, '<span class="jp-pending">' + esc(text) + '</span>');     // white until the host rules on it
                setSub(saidLine(ev.who, esc(text)));
                await csay(ev.who, JPReader.responseToSpeech(text.replace(/^\(|\)$/g, '')), tok);
                if (!alive(tok)) break;
                let credit = isGhost(ev.who) ? info.value : othersCredit(info, info.value);      // a saved game's player had no more to go on than you
                (G.cresults || (G.cresults = [ ])).push({ who: ev.who, num: num, right: ev.right, value: info.value, dd: false });
                if (ev.right) {
                    adjustScore(ev.who, credit);
                    if (userRec) userRec.othersDelta[ev.who] = credit;
                    setControl(ev.who);
                    podiumLine(ev.who, '<span class="jp-correct">' + esc(text) + '</span>');
                    setSub(saidLine(ev.who, esc(text)) + ruled(true, esc(pick(HOST_RIGHT))) + creditNote(credit, info.value));
                    await say(pick(HOST_RIGHT), tok);
                    resolved = true;
                } else {
                    adjustScore(ev.who, -credit);
                    if (userRec) userRec.othersDelta[ev.who] = -credit;
                    markOut(ev.who, true);
                    podiumLine(ev.who, '<span class="jp-incorrect">' + esc(text) + '</span>');
                    setSub(saidLine(ev.who, esc(text)) + ruled(false, esc(pick(HOST_WRONG))) + creditNote(credit, info.value));
                    await say(pick(HOST_WRONG), tok);
                    if (!alive(tok)) break;
                    if (next && ev.who == next.who) seqIdx++;
                    let more = info.sequence.slice(seqIdx).some(function(x) { return !responded[x.who]; }) || !!ghostRing(info, responded, { x: true });
                    if (!more && userOut()) {
                        await revealCorrect(info, tok, true);
                        resolved = true;
                    } else {
                        if (!online()) { setLit(true, meOut()); JPAudio.play('lights'); }
                        lightPodium(null);
                        if (meOut()) setHint(more || !userOut() ? 'The others can ring in now.' : ''); else hintNow('<b>' + esc(ev.who) + ' missed. Now!</b> ' + capital(ringInHint(out)) + ' to ring in.');
                    }
                }
            } else { // timeout
                setHint(online() && G.online.localBuzz ? 'Too late: the time to ring in had run out.' : '');
                await revealCorrect(info, tok, false);
                resolved = true;
            }
        }
        if (!alive(tok)) return;                          // quit, started over or rewound meanwhile
        handlers.buzz = null;
        if (userRec) {
            // Those who actually followed you are the ones whose money moves with your result
            // (they are the archived sequence, played out as far as it went).
            let followed = events.slice(userAt);
            if (followed.length) userRec.others = followed.map(function(e) { return { who: e.who, right: e.right, delta: (e.right ? 1 : -1) * (isGhost(e.who) ? info.value : othersCredit(info, info.value)) }; });
            reconcileOthers(userRec);   // a "y" pressed while they were still answering
            if (G.pendingControl) setControl(controlFor(userRec));   // ...and the board goes with it
        }
        G.phase = 'pick';
        setLit(false);
        clearTimer();
        lightPodium(null);
        clearOuts();                                      // the clue is over: nobody is out any more
        if (online()) { setHint(callOffersHtml()); bindCallOffers(); } else setHint('Click or press ' + anyKeyHtml() + ' to continue.');
        await pause(S.autoAdvanceMs, tok);
        showAnswerStrip(false);
    }

    // What the saved game's player does while these lights are on, or null.
    function ghostRing(info, responded, out) {
        if (!ghostNames().length || responded[G.ghost.name]) return null;
        let missed = Object.keys(responded).length > 0 || Object.keys(out).length > 0;
        let r = JPGhost.ring(G.ghost.run, info.num, missed, S.buzzWindowSeconds * 1000);
        return r && { who: G.ghost.name, right: r.right, t: r.t };
    }

    function clueHtml(info) {
        return info.queryHtml.replace(/<a [^>]*>(.*?)<\/a>/g, '$1');   // the media itself is rendered by showClue (opts.media)
    }

    // Wait for the first of: the user's buzz, the next archived contestant's
    // simulated buzz, or the ring-in window closing.
    // maxMs (optional): the latest the contestant rings in.
    // ghost (optional): a saved game's player, who rings in at a time of their own.
    function race(tok, contestant, windowMs, userAllowed, getLock, setLock, mult, maxMs, ghost) {
        if (online()) return raceOnline(tok, contestant, windowMs, userAllowed, getLock, setLock, mult);
        return new Promise(function(resolve) {
            let done = false, lit = JPClock.now();
            let timers = [ ];
            function finish(ev) {
                if (done) return;
                done = true;
                timers.forEach(JPClock.clearTimeout);
                handlers.buzz = null;
                if (ev.type == 'contestant') beatenPress(lit, userAllowed);
                resolve(ev);
            }
            if (contestant) {
                let t = clamp(reaction(mult), 60, Math.min(windowMs - 30, maxMs || Infinity));
                timers.push(JPClock.setTimeout(function() { finish({ type: 'contestant', who: contestant.who, right: contestant.right, t: t }); }, t));
            }
            if (ghost) timers.push(JPClock.setTimeout(function() { finish({ type: 'contestant', who: ghost.who, right: ghost.right, t: ghost.t }); }, Math.min(ghost.t, maxMs || Infinity)));
            timers.push(JPClock.setTimeout(function() { finish({ type: 'timeout' }); }, windowMs));
            handlers.buzz = function(who) {
                if (!who) who = humans()[0];
                let now = JPClock.now();
                if (now < getLock(who) && S.difficulty == 'easy') return;          // on Easy, pressing again doesn't start the lockout over
                if (now < getLock(who)) { setLock(who, now + S.lockoutMs); G.stats.lockouts++; hstat(who, 'lockouts'); JPAudio.play('lockout'); flashLocked(); return; }
                if (!userAllowed(who)) return;
                finish({ type: 'user', who: who, t: now - lit });
            };
        });
    }
    // Just beaten to it: a press in the second after is a ring-in that came too late, not a wish to
    // skip ahead. When it came is kept for your saved game.
    function beatenPress(lit, allowed) {
        let num = G.current && G.current.num, late = function(who) {
            if (!who) who = humans()[0];
            if (allowed(who) && who == humans()[0] && num != null) { let l = G.late || (G.late = { }); if (l[num] == null) l[num] = JPClock.now() - lit; }
        };
        handlers.buzz = late;
        JPClock.setTimeout(function() { if (handlers.buzz === late) handlers.buzz = null; }, 900);
    }
    // After a lost race online: each ring-in's time from that player's own lights, e.g. "(Kathy 0.21 s, you 0.24 s)".
    function raceTimesNote() {
        let t = G.online && G.online.lastTimes;
        if (!t || !t.length) return '';
        let me = G.online.me;
        return ' <span class="jp-note">(' + t.slice().sort(function(a, b) { return a.off - b.off; }).map(function(x) { return (x.who == me ? 'you' : esc(x.who)) + ' ' + (x.off / 1000).toFixed(2) + ' s'; }).join(', ') + ')</span>';
    }
    function capital(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
    // Per-human counters (buzzer races won, lockouts), for the records of a multiplayer game.
    function hstat(who, key) { if (!G.hstats) G.hstats = { }; let h = G.hstats[who] || (G.hstats[who] = { }); h[key] = (h[key] || 0) + 1; }
    // "click or press Space" (one player) / "Alice: A, Bob: L" (several); skip: humans who are out.
    function ringInHint(skip) {
        if (online()) return 'click or press <span class="jp-key">' + buzzKeyName() + '</span>';
        let hs = humans().filter(function(hm) { return !(skip && skip[hm]); });
        if (hs.length == 1 && humans().length == 1) return 'click or press <span class="jp-key">' + buzzKeyName(hs[0]) + '</span>';
        return hs.map(function(hm) { return esc(hm) + ' <span class="jp-key">' + buzzKeyName(hm) + '</span>' + (hm == mouseHuman() ? ' or click' : ''); }).join(', ');
    }

    // You rang in (or it's your Daily Double): listen / read the input, judge,
    // show the verdict with a short y/n override window, apply the money.
    // The microphone opens when you ring in and closes as soon as you've
    // responded: the first finished phrase is your response, judged right
    // away, right or wrong (no second tries -- a live game doesn't give those,
    // and an open mic changes how headphones sound).
    function micTrouble(err) { return (err == 'not-allowed' || err == 'service-not-allowed' ? 'Microphone blocked' : err == 'audio-capture' ? 'No microphone found' : err == 'network' ? 'Can\'t reach Google to listen' : 'Can\'t hear you') + ': type it'; }
    async function userAnswers(info, seconds, tok, amount, who) {
        who = who || humans()[0];
        G.stats.answered++;
        let useSpeech = S.answerMode == 'speech' && JPAudio.recognitionSupported();
        setSub(online() && !isMe(who) ? '<b class="jp-who">' + esc(who) + '</b> is responding…' : '');
        showAnswerStrip(true, useSpeech, who);
        setTimer(seconds, 'red');
        let lead = who == YOU ? '' : '<b>' + esc(who) + ':</b> ';
        setHint(lead + (useSpeech ? 'Say your response (or type it and press <span class="jp-key">Enter</span>).' : 'Type it and press <span class="jp-key">Enter</span>.' + (G.stats.answered <= 3 ? ' You don\'t have to add “What is”.' : '')));

        let collect = function() { return new Promise(function(resolve) {
            let done = false, listener = null, interim = '', phrases = [ ];   // phrases: the finished phrase heard, with its alternatives
            let stems = [ ];                                                  // "what is…", "um": heard, but no response yet
            let deadline = JPClock.now() + seconds * 1000;
            function finish(typed, abort) {
                if (done) return;
                done = true;
                JPClock.clearTimeout(t);
                JPClock.off(onPauseAnswer); JPClock.off(onResumeAnswer);
                U.input.removeEventListener('input', onType);
                handlers.submit = null;
                if (listener) { try { if (abort && listener.abort) listener.abort(); else listener.stop(); } catch (e) { } }
                resolve({ typed: (typed || '').trim(), phrases: phrases, interim: interim, late: timeUp });
            }
            // Caught typing when the time runs out: you get to finish (a second and a half after the
            // last letter, eight seconds at most). Not online, where the others are waiting.
            let typedAt = -1e9, onType = function() { typedAt = JPClock.now(); };
            U.input.addEventListener('input', onType);
            let stillTyping = function() { let now = JPClock.now(); return !online() && !!U.input.value.trim() && now - typedAt < 1500 && now < deadline + 8000; };
            let timeUp = false;
            let t = JPClock.setTimeout(function up() {
                if (stillTyping()) { U.mic.className = 'jp-mic'; U.mic.textContent = 'Finish typing'; t = JPClock.setTimeout(up, 150); return; }
                // Time's up. If a phrase is in flight (the studio ear may still be
                // transcribing what you just said), give it a moment; then judge.
                timeUp = true;
                if (listener && useSpeech) { try { listener.stop(); } catch (e) { } setTimeout(function() { finish(U.input.value); }, 4000); }
                else finish(U.input.value);
            }, seconds * 1000);
            handlers.submit = function(text) { finish(text, true); };   // typed: the mic is released at once

            // One finished phrase, with its alternatives. "What is…" on its own
            // isn't a response (you're still thinking): it's kept as a prefix and
            // the mic stays on. The first phrase with something in it is judged.
            function heardSegment(seg) {
                if (!seg || !seg.length || JPJudge.contentFree(seg[0])) { if (seg && seg[0]) stems.push(seg[0]); return false; }
                let stem = stems.join(' ').trim();
                phrases = [ stem ? seg.map(function(a) { return stem + ' ' + a; }).concat(seg) : seg.slice() ];
                return true;
            }
            function attach(l) {
                listener = l;
                let seen = 0, before = stems.join(' ').trim();                // segments are per recognizer session
                l.onInterim = function(text, gotFinal, segments) {
                    interim = (before + ' ' + text).trim();
                    U.heard.textContent = interim ? '“' + interim + '”' : '';
                    if (!gotFinal || !segments) return;
                    for (let seg of segments.slice(seen)) { seen++; if (heardSegment(seg)) { finish(U.input.value, true); return; } }
                };
                l.then(function(r) {
                    if (listener !== l || done) return;         // superseded after a pause, or finished
                    for (let seg of (r.segments || [ ]).slice(seen)) { seen++; if (heardSegment(seg)) { finish(U.input.value, true); return; } }
                    if (timeUp) { finish(U.input.value); return; }
                    if (JPClock.paused) return;
                    if (r.error && r.error != 'no-speech' && r.error != 'aborted') { U.mic.className = 'jp-mic'; U.mic.textContent = micTrouble(r.error); return; }
                    // The recognizer ended on silence with no response yet; keep listening while there is time.
                    let remaining = deadline - JPClock.now();
                    if (remaining > 600) startListening(remaining); else if (!stillTyping()) finish(U.input.value);
                });
            }
            function startListening(ms) { attach(JPAudio.listen(ms + 300, null, { endOnFinal: true, prompt: earPrompt(info) })); }
            // The recognizer can't be paused, so stop it on pause and start a
            // fresh one for the remaining time on resume.
            function onPauseAnswer() { if (listener) { let l = listener; listener = null; l.stop(); } }
            function onResumeAnswer() {
                if (done || !useSpeech) return;
                let remaining = deadline - JPClock.now();
                if (remaining > 300) startListening(remaining);
            }
            JPClock.onPause(onPauseAnswer);
            JPClock.onResume(onResumeAnswer);
            if (useSpeech) startListening(seconds * 1000);
        }); };
        let got;
        if (online() && !isMe(who)) {
            // Someone else's response: it arrives as what they typed or were heard to say, and every client judges it the same way.
            showAnswerStrip(false);
            setHint(G.online.localBuzz ? '<b>' + esc(who) + '</b> beat you to it.' + raceTimesNote() : '');
            let attempt = G.online.attempt;
            let ev = await fromPlayerOrForce('response', who, function(p) { return p.num == info.num && p.attempt == attempt; }, seconds * 1000 + 6000, { num: info.num, attempt: attempt, typed: '', phrases: [ ], interim: '' });
            if (!alive(tok)) return { correct: false };
            if (!ev) { onlineLost(); return { correct: false }; }
            got = { typed: String(ev.typed || ''), phrases: Array.isArray(ev.phrases) ? ev.phrases : [ ], interim: String(ev.interim || '') };
        } else {
            got = await collect();
            if (online() && alive(tok)) JPOnline.send('response', { num: info.num, attempt: G.online.attempt, typed: got.typed, phrases: got.phrases, interim: got.interim });
        }
        if (!alive(tok)) return { correct: false };
        clearTimer();
        U.mic.className = 'jp-mic';
        U.mic.textContent = '';

        // Judge: the typed text, then every phrase heard (each with its alternatives), newest first.
        let candidates = [ ];
        if (got.typed) candidates.push(got.typed);
        for (let i = got.phrases.length - 1; i >= 0; i--) for (let a of got.phrases[i]) candidates.push(a);
        if (!got.phrases.length && got.interim) candidates.push(got.interim);
        let heardLast = got.phrases.length ? got.phrases[got.phrases.length - 1][0] : got.interim;
        let verdict = JPJudge.judgeAny(candidates, info.correct);
        let said = got.typed || (verdict.correct && verdict.text ? verdict.text : heardLast) || '';
        let correct = !!verdict.correct, ruling = correct ? pick(HOST_RIGHT) : got.late ? TIME_UP : pick(HOST_WRONG);
        if (correct) G.stats.correct++; else G.stats.wrong++;
        let rec = addResult({ kind: info.dd ? 'dd' : 'clue', num: info.num, round: G.round, category: info.category.name, value: info.value, amount: amount, who: who,
                              said: said, correct: JPJudge.stripHtml(info.correct), outcome: correct ? 'right' : 'wrong' });

        function show() {
            let ok = rec.outcome == 'right', none = rec.outcome == 'none';
            // The correct response is shown with the verdict (check the judge, learn the exact
            // wording) -- except after a miss while other people can still ring in: online, or
            // with several of you at the keyboard, it comes out when the clue is settled.
            let hide = !ok && !info.dd && (online() || humans().length > 1);
            setSub(saidLine(who, said ? esc(said) : '<i>(no response)</i>') +
                ruled(ok, none ? 'No response.' : esc(ok == correct ? ruling : ok ? pick(HOST_RIGHT) : pick(HOST_WRONG))) +
                (hide || (ok && saidExactly(said, info.correct)) ? '' : correctLine(info.correct)), !isMe(who) ? '' : ok ? 'right' : 'wrong');
            podiumLine(who, '<span class="' + (ok ? 'jp-correct' : 'jp-incorrect') + '">' + (said ? esc(said) : '(no response)') + '</span>');
        }
        show();
        // The cue: a plain tone for a right response, the chime for a Daily
        // Double answered right or for running the category (all five clues).
        let swept = correct && ranCategory(info.num, who);
        if (swept) { rec.swept = true; hstat(who, 'sweeps'); sweepNote(who, info); }
        JPAudio.play(swept ? 'sweep' : correct ? (info.dd ? 'ddright' : 'right') : 'wrong');
        let speakP = say(ruling, tok);
        showAnswerStrip(false);
        if (online()) setHint('');
        else {
            // The y/n override (or its button, or "I was wrong" said while picking) stays
            // available until the next clue starts; it corrects the money.
            handlers.override = function(isRight) {
                let was = rec.outcome;
                setOutcome(rec, isRight ? 'right' : 'wrong');
                show();
                let ask = U.hint.querySelector('.jp-ask'); if (ask) ask.hidden = isRight;
                if (isRight && was != 'right' && !rec.swept && ranCategory(info.num, who)) { rec.swept = true; hstat(who, 'sweeps'); sweepNote(who, info); JPAudio.play('sweep'); }
                refreshSoloOffer();
            };
            handlers.override.rec = rec;
            setHint((correct ? '' : '<span class="jp-ask">Should that have counted?</span>') + soloOfferHtml());
            bindCallOffers();
        }
        await speakP;
        return { correct: rec.outcome == 'right', said: said, rec: rec };
    }
    // What the studio ear is told to expect on a clue (the category and the correct
    // response), so it spells a response the way the archive does. See offscreen/ear.js.
    function earPrompt(info) {
        try {
            let cat = info && info.category && info.category.name ? JPJudge.stripHtml(info.category.name) : '';
            let resp = JPJudge.stripHtml(info.abbrev || info.correct || '').replace(/\s+/g, ' ').trim();
            if (!resp) return '';
            return (cat ? 'Category: ' + cat + '. ' : '') + 'Response: ' + (info.phrase || 'What is') + ' ' + resp + '?';
        } catch (e) { return ''; }
    }
    // True when `who` has answered every clue of this clue's category right: a
    // run of the category (the Daily Double in it counts; a category the
    // archive is missing a clue from can't be run).
    function ranCategory(num, who) {
        let p = position(num);
        if (!p) return false;
        let nums = roundNums(roundOf(num)).filter(function(n) { let q = position(n); return q && q.catIdx == p.catIdx; });
        if (nums.length < 5) return false;
        return nums.every(function(n) { return (G.results || [ ]).some(function(r) { return r.num == n && (r.who || YOU) == who && r.outcome == 'right' && (r.kind == 'clue' || r.kind == 'dd'); }); });
    }
    function sweepNote(who, info) {
        podiumLine(who, '<span class="jp-correct">Ran the category!</span>');
        if (clueSubEl && clueSubEl.isConnected) clueSubEl.insertAdjacentHTML('beforeend', ' <span class="jp-sweep">' + (who == YOU ? 'You ran' : esc(who) + ' ran') + ' the category!</span>');
        fitFoot();
    }

    async function revealCorrect(info, tok, afterWrongs) {
        setLit(false);
        lightPodium(null);
        if (!afterWrongs) JPAudio.play('timeout');
        setSub((afterWrongs ? '' : '<span class="jp-part"><b>Time\'s up.</b></span> ') + correctLine(info.correct));
        await say('The correct response: ' + info.phrase.toLowerCase() + ' ' + JPReader.responseToSpeech(info.abbrev) + '?', tok);
    }

    // ------------------------------------------------------- Daily Double

    // opts.voice: a Daily Double wager can be spoken ("twelve hundred", "true
    // Daily Double"); a Final Jeopardy! wager is typed. opts.all: the score, for
    // a Daily Double -- a "true Daily Double" wagers all of it (the round's
    // maximum can be more). Only Enter, the buttons or a clear spoken amount
    // confirm it -- a click outside the box just puts the cursor back.
    // A wager gets the stage: the round's name, the category and lamps all round. (Everyone's money is on the cards below.)
    function wagerPanel(title, category, html) {
        let p = showPanel('<div class="jp-wager-title">' + title + '</div><div class="jp-wager-cat">' + esc(category) + '</div>' + html);
        p.classList.add('jp-wager-panel', 'jp-marquee');
        return p;
    }
    function promptWager(min, max, title, category, note, opts) {
        opts = opts || { };
        let useVoice = !!opts.voice && S.answerMode == 'speech' && JPAudio.recognitionSupported();
        let all = opts.all == null ? max : opts.all, dd = opts.all != null;
        let buttons = dd ? ((all <= 0 || all < max ? '<button class="jp-btn jp-secondary jp-max">Maximum (' + money(max) + ')</button> ' : '') +
                            (all > 0 ? '<button class="jp-btn jp-secondary jp-all" title="Wager everything you have: right, your money doubles">True Daily Double (' + money(all) + ')</button>' : ''))
                         : '<button class="jp-btn jp-secondary jp-max">All of it (' + money(max) + ')</button>';
        setHint('');                                      // the board's own advice is over
        return new Promise(function(resolve) {
            let panel = wagerPanel(title, category, '<p>' + note + '</p>' +
                '<p class="jp-wager-row"><input type="number" class="jp-wager" aria-label="Your wager" min="' + min + '" max="' + max + '" step="1" value="' + Math.min(max, Math.max(min, 1000)) + '"> ' +
                '<button class="jp-btn jp-ok">Wager</button> ' + buttons +
                (useVoice ? ' <span class="jp-mic jp-listening">Listening…</span> <span class="jp-heard-wager jp-note"></span>' : '') + '</p>' +
                '<p class="jp-note jp-wager-note">Between ' + money(min) + ' and ' + money(max) + '. ' + (useVoice ? 'Say it ("twelve hundred"' + (dd && all > 0 ? ', "true Daily Double"' : ', "all of it"') + ') or type it and press' : 'Press') + ' <span class="jp-key">Enter</span> to confirm.</p>');
            let inp = panel.querySelector('.jp-wager'), heard = panel.querySelector('.jp-heard-wager'), allBtn = panel.querySelector('.jp-all'), maxBtn = panel.querySelector('.jp-max');
            setTimeout(function() { inp.focus(); inp.select(); }, 0);
            let finished = false, current = null, settled = null, timed = null;
            function done(v) {
                if (finished) return;
                finished = true; clearTimeout(settled); clearInterval(timed);
                handlers.cont = null;
                JPClock.off(onPauseW);
                if (current) { try { if (current.abort) current.abort(); else current.stop(); } catch (e) { } }
                resolve(clamp(Math.round(+v || 0), min, max));
            }
            // More than you may: it says so and waits, instead of betting everything.
            function take() {
                let v = Math.round(+inp.value);
                if (inp.value !== '' && v >= min && v <= max) { done(v); return; }
                let note = panel.querySelector('.jp-wager-note'); note.className = 'jp-wager-note jp-minus'; note.textContent = inp.value === '' ? 'Type an amount.' : v > max ? 'The most you can wager is ' + money(max) + '.' : 'The least you can wager is ' + money(min) + '.';
                inp.focus(); inp.select();
            }
            panel.querySelector('.jp-ok').onclick = take;
            if (maxBtn) maxBtn.onclick = function() { done(max); };
            if (allBtn) allBtn.onclick = function() { done(all); };
            inp.addEventListener('keydown', function(e) { e.stopPropagation(); if (e.key == 'Enter') { e.preventDefault(); take(); } });
            handlers.cont = function() { try { inp.focus(); } catch (e) { } };   // a click or Space elsewhere is not a confirmation
            function onPauseW() { if (current) current.stop(); }
            // Online the others are waiting, so there's a limit; it's said when half of it is gone.
            if (opts.limit) {
                let t0 = Date.now();
                timed = setInterval(function() {
                    if (finished || !panel.isConnected) { clearInterval(timed); return; }
                    let left = Math.ceil((opts.limit - (Date.now() - t0)) / 1000), note = panel.querySelector('.jp-wager-left') || panel.querySelector('.jp-wager-row').insertAdjacentElement('afterend', h('p', 'jp-note jp-wager-left'));
                    if (left * 2000 <= opts.limit) note.textContent = 'The others are waiting: ' + Math.max(0, left) + (left == 1 ? ' second' : ' seconds') + ' left. After that it\'s ' + money(clamp(opts.otherwise, min, max)) + '.';
                    if (left <= 0) done(opts.otherwise);
                }, 500);
            }
            if (!useVoice) return;
            JPClock.onPause(onPauseW);
            (async function() {
                while (!finished && panel.isConnected) {
                    await JPClock.whenRunning();
                    if (finished || !panel.isConnected) break;
                    // What Chrome has heard so far can be half an amount ("fifteen" of "fifteen hundred"): it shows
                    // in the box at once, and counts when nothing more has come for a moment.
                    current = JPAudio.listen(15000, function(text, final) {
                        if (heard) heard.textContent = text ? '“' + text + '”' : '';
                        let v = parseWager(text, min, max, all);
                        clearTimeout(settled);
                        if (v != null) { inp.value = clamp(v, min, max); settled = setTimeout(function() { if (!JPClock.paused) done(inp.value); }, final ? 300 : 1000); }
                    }, { endOnFinal: false, linger: 400 });
                    let r = await current;
                    if (finished) break;
                    if (r.text) { let v = parseWager(r.text, min, max, all); if (v != null) { inp.value = clamp(v, min, max); done(inp.value); break; } }
                    if (r.error == 'not-allowed' || r.error == 'service-not-allowed' || r.error == 'audio-capture' || r.error == 'unsupported') break;
                    await sleep(150);
                }
            })();
        });
    }

    async function playDailyDouble(info, tok, from) {
        let who = G.control;
        let maxVal = roundMaxValue(G.round), most = Math.max(G.scores[who], maxVal);
        JPAudio.play('dd');
        setHint('');                                      // "Your pick" is over
        showClue('<div class="jp-clue-big">DAILY DOUBLE</div><div class="jp-clue-medium">' + (who == YOU || online() && isMe(who) ? 'You found it' : esc(who) + ' found it') + '</div>', { noUpper: true, category: info.category }).classList.add('jp-dd');
        openFrom(from);
        podiumLine(who, 'Daily Double!');
        await say(who == YOU ? 'You\'ve found the Daily Double! You have ' + money(G.scores[YOU]) + '. What will you wager?'
                             : who + ', you\'ve found the Daily Double. You have ' + money(G.scores[who]) + '. What will you wager?', tok);
        if (!alive(tok)) return;
        await pause(300, tok);
        if (!alive(tok)) return;

        let wager;
        if (isHuman(who) && online() && !isMe(who)) {
            let max = Math.max(G.scores[who], maxVal);
            wagerPanel('Daily Double!', info.category.name, '<p><b>' + esc(who) + '</b> is wagering…</p>');
            let ev = await fromPlayerOrForce('wager', who, function(p) { return p.num == info.num; }, 45000, { num: info.num, amount: Math.min(max, 1000) });
            if (!alive(tok)) return;
            if (!ev) { onlineLost(); return; }
            wager = clamp(Math.round(+ev.amount) || 0, 0, max);
        } else if (isHuman(who)) {
            let max = Math.max(G.scores[who], maxVal);
            wager = await promptWager(0, max, 'Daily Double!', info.category.name,
                (who == YOU ? 'You have ' : esc(who) + ', you have ') + '<b>' + money(G.scores[who]) + '</b>. How much will you wager?', Object.assign({ voice: true, all: G.scores[who] }, online() ? { limit: 40000, otherwise: Math.min(max, 1000) } : { }));
            if (!alive(tok)) return;
            if (online()) JPOnline.send('wager', { num: info.num, amount: wager });
        } else {
            let max = Math.max(G.scores[who], maxVal);
            let others = allPlayers().filter(function(n) { return n != who; }).map(function(n) { return G.scores[n]; });
            let cluesLeft = roundNums(G.round).filter(function(n) { return !G.played[n]; }).length;
            let d = JPWagers.dailyDoubleWager(G.scores[who], others, maxVal, cluesLeft), gd = isGhost(who) ? JPGhost.dailyDouble(G.ghost.run, info.num, max) : null;
            if (gd && gd.wager != null) d = { wager: gd.wager, why: 'the same share as in the game they played' };
            wager = clamp(Math.round(d.wager), 5, max);
            showClue('<div class="jp-clue-big">DAILY DOUBLE</div><div class="jp-clue-medium">' + esc(who) + ' wagers ' + money(wager) +
                     '</div><div class="jp-clue-why">' + esc(d.why) + '</div>', { noUpper: true, category: info.category }).classList.add('jp-dd');
            await csay(who, wager == G.scores[who] ? 'Let\'s make it a true Daily Double.' : 'I\'ll wager ' + wager, tok);
            if (!alive(tok)) return;
            await pause(500, tok);
            if (!alive(tok)) return;
        }
        setHeader(roundTitle(G.round), '', '');
        podiumLine(who, 'wagers ' + money(wager));
        let trueDD = wager == G.scores[who] && wager > 0;
        await say((trueDD ? 'A true Daily Double! ' : money(wager) + '. ') + 'All right, here\'s the clue.', tok);
        if (!alive(tok)) return;

        let media = await mediaFor(info, tok);
        if (!alive(tok)) return;
        showClue(clueHtml(info), { category: info.category, value: 'Daily Double · ' + money(wager), media: media });
        setSub(who == YOU || isMe(who) ? 'This one is only for <b class="jp-who">' + (who == YOU ? 'you' : esc(who)) + '</b>. Respond when the host has read it.' : 'This one is only for <b class="jp-who">' + esc(who) + '</b>.');
        await hostSay(info.queryText, 'clue');
        if (!alive(tok)) return;
        await playClueVideo(tok);
        if (!alive(tok)) return;

        if (isHuman(who)) {
            let res = await userAnswers(info, S.ddAnswerSeconds, tok, wager, who);
            if (!alive(tok)) return;
            if (res.rec) res.rec.max = most;
            if (!res.correct) { await say('The correct response: ' + info.phrase.toLowerCase() + ' ' + JPReader.responseToSpeech(info.abbrev) + '?', tok); if (!alive(tok)) return; }
            await say((res.correct ? 'That takes you to ' : 'That takes you down to ') + money(G.scores[who]) + '.', tok);
        } else {
            lightPodium(who);
            await sleep(clamp(gauss(1100, 300), 500, 1900), tok);
            if (!alive(tok)) return;
            // The archived outcome for this Daily Double (whoever found it in the
            // broadcast; the contestant in control here plays it out the same way).
            let ddWho = clues[info.num].dd_who;
            let right = ddWho ? ((clues[info.num].scores || { })[ddWho] > 0) : false;
            if (isGhost(who)) right = JPGhost.dailyDouble(G.ghost.run, info.num, 0).right;
            let text = right ? (info.phrase + ' ' + JPJudge.stripHtml(info.abbrev) + '?') : (!isGhost(who) && wrongResponseText(clues[info.num], ddWho || who) || '(an incorrect response)');
            podiumLine(who, '<span class="jp-pending">' + esc(text) + '</span>');          // white until the host rules on it
            setSub(saidLine(who, esc(text)));
            await csay(who, JPReader.responseToSpeech(text.replace(/^\(|\)$/g, '')), tok);
            if (!alive(tok)) return;
            let ddCredit = isGhost(who) ? wager : othersCredit(info, wager);
            (G.cresults || (G.cresults = [ ])).push({ who: who, num: info.num, right: right, value: info.value, dd: true });
            adjustScore(who, right ? ddCredit : -ddCredit);
            podiumLine(who, '<span class="' + (right ? 'jp-correct' : 'jp-incorrect') + '">' + esc(text) + '</span>');
            setSub(saidLine(who, esc(text)) + ruled(right, esc(right ? pick(HOST_RIGHT) : pick(HOST_WRONG))) + (right ? '' : correctLine(info.correct)) + creditNote(ddCredit, wager));
            let takes = ddCredit ? (right ? ' That takes you to ' : ' That takes you down to ') + money(G.scores[who]) + '.' : ' No change in score on this one.';
            await say((right ? pick(HOST_RIGHT) + takes
                             : pick(HOST_WRONG) + ' The correct response: ' + info.phrase.toLowerCase() + ' ' + JPReader.responseToSpeech(info.abbrev) + '?' + takes), tok);
        }
        lightPodium(null);
        G.phase = 'pick';
        if (online()) { setHint(callOffersHtml()); bindCallOffers(); } else setHint('Click or press ' + anyKeyHtml() + ' to continue.');
        await pause(S.autoAdvanceMs, tok);
        showAnswerStrip(false);
    }

    // ------------------------------------------------------ Final Jeopardy!

    function fjIntroLine(fj) {
        return 'And now, the category for Final Jeopardy: ' + JPReader.categoryToSpeech(fj.category.name) + '.' +
               (fj.category.comments ? ' ' + JPReader.commentToSpeech(fj.category.comments) + '.' : '') + ' Contestants, it\'s time to make your wagers.';
    }
    async function playFinal(tok) {
        let fj = fjInfo();
        G.round = 'FJ';
        G.phase = 'other';
        if (hostHere()) { G.online.between = true; answerRejoins(); noteRoom(); }
        noPicker();
        if (usingNeural()) {
            JPNeural.clearPrefetch();
            JPNeural.prefetch([ JPReader.forNeural(fjIntroLine(fj), 'line'),
                                JPReader.forNeural('Here\'s the clue.', 'line'),
                                JPReader.forNeural(fj.queryText, 'clue'),
                                JPReader.forNeural('You have ' + S.fjSeconds + ' seconds. Good luck.', 'line'),
                                JPReader.forNeural('The correct response: ' + fj.phrase.toLowerCase() + ' ' + JPReader.responseToSpeech(fj.correct) + '?', 'line') ], S.neuralVoice, S.rate, 100);
        }
        setHeader('Final Jeopardy!', fj.category.name, '');
        clearTimer();
        clearPodiumLines();
        clearOuts();
        lightPodium(null);
        JPAudio.play('fj');
        showClue('<div class="jp-clue-big">FINAL JEOPARDY!</div><div class="jp-clue-medium">The category:</div><div class="jp-clue-big" style="font-size:clamp(1.6em,4vw,3.4em)">' + esc(fj.category.name) + '</div>' +
                 (fj.category.comments ? '<div class="jp-clue-medium">' + esc(fj.category.comments) + '</div>' : ''), { noUpper: true });
        await say(fjIntroLine(fj), tok);
        if (!alive(tok)) return;
        await pause(700, tok);
        if (!alive(tok)) return;

        // Contestants wager on the live standings, you included (JPWagers).
        let names = realNames();
        let players = { };
        for (let n of names) {
            let sc = G.scores[n];
            let p = fj.players[n];
            if (sc > 0 && p) {
                let d = JPWagers.finalWager(n, G.scores);
                players[n] = { wager: clamp(Math.round(d.wager), 0, sc), why: d.why, right: p.right, response: p.response };
            } else
                markOut(n, true);
        }
        for (let n of ghostNames()) {
            if (!(G.scores[n] > 0)) { markOut(n, true); continue; }
            let f = JPGhost.final(G.ghost.run, G.scores[n]), d = f.wager == null ? JPWagers.finalWager(n, G.scores) : { wager: f.wager, why: 'the same share as in the game they played' };
            players[n] = { wager: clamp(Math.round(d.wager), 0, G.scores[n]), why: d.why, right: f.right, response: f.right ? JPJudge.stripHtml(fj.correct) : '(an incorrect response)' };
        }
        // The humans wager in turn (a table-mate looks away while the others type); online, everyone at once.
        let hIn = humans().filter(function(hm) { return G.scores[hm] > 0; });
        let hWager = { }, hAnswer = { };
        if (online()) {
            let me = G.online.me;
            G.online.between = false;                      // whoever comes back from here on sees how it ends
            if (hostHere()) forgetRoom();                  // and the last round isn't played twice
            if (hIn.indexOf(me) >= 0) {
                hWager[me] = await promptWager(0, G.scores[me], 'Final Jeopardy!', fj.category.name, 'You have <b>' + money(G.scores[me]) + '</b>. How much will you wager?', { limit: G.online.lateToFinal ? 50000 : 65000, otherwise: 0 });
                if (!alive(tok)) return;
                JPOnline.send('fjwager', { amount: hWager[me] });
                podiumLine(me, 'wager locked in');
            }
            for (let hm of hIn) if (hm != me) {
                wagerPanel('Final Jeopardy!', fj.category.name, '<p>Waiting for <b>' + esc(hm) + '</b> to wager…</p>');
                let ev = await fromPlayerOrForce('fjwager', hm, null, 75000, { amount: 0 });
                if (!alive(tok)) return;
                if (!ev) { onlineLost(); return; }
                hWager[hm] = clamp(Math.round(+ev.amount) || 0, 0, G.scores[hm]);
                podiumLine(hm, 'wager locked in');
            }
        } else for (let hm of hIn) {
            hWager[hm] = await promptWager(0, G.scores[hm], 'Final Jeopardy!', fj.category.name,
                (hm == YOU ? 'You have ' : '<b>' + esc(hm) + '</b>, you have ') + '<b>' + money(G.scores[hm]) + '</b>. How much will you wager?' + (humans().length > 1 ? ' <span class="jp-note">(the others look away)</span>' : ''));
            if (!alive(tok)) return;
            podiumLine(hm, 'wager locked in');
        }
        for (let hm of humans()) if (hIn.indexOf(hm) < 0) markOut(hm, true);
        let youIn = hIn.length > 0;
        if (!youIn) {
            showPanel('<h1>Final Jeopardy! ' + esc(fj.category.name) + '</h1><p>' + (humans().length == 1 ? 'With ' + money(G.scores[YOU]) + ' you can\'t play' : 'With no money, nobody at the keyboard can play') + ' Final Jeopardy!, but you can still play along. Click or press ' + anyKeyHtml() + '.</p>').classList.add('jp-clickthrough');
            await pause(2500, tok);
            if (!alive(tok)) return;
        }
        for (let n in players) podiumLine(n, 'wager locked in');

        setHeader('Final Jeopardy!', fj.category.name, hIn.length == 1 ? 'wager ' + money(hWager[hIn[0]]) : '');
        let fjOpts = { category: fj.category, value: 'Final Jeopardy!' };
        showClue(fj.queryHtml.replace(/<a [^>]*>(.*?)<\/a>/g, '$1'), fjOpts);
        await say('Here\'s the clue.', tok);
        if (!alive(tok)) return;
        await hostSay(fj.queryText, 'clue');
        if (!alive(tok)) return;
        let preScores = Object.assign({ }, G.scores);   // places at the reveal are the pre-Final standings
        await say('You have ' + S.fjSeconds + ' seconds. Good luck.', tok);   // before the music, so the mic doesn't hear it
        if (!alive(tok)) return;

        if (S.fjMusic != 'off') JPAudio.startLoop('think', { seconds: S.fjSeconds });
        if (online()) {
            // Everyone responds at once, on their own machine; the responses come over the channel and are judged alike everywhere.
            let me = G.online.me;
            if (hIn.indexOf(me) >= 0) {
                let a = await finalAnswer(fj, S.fjSeconds, tok, me);
                if (!alive(tok)) return;
                JPOnline.send('fjanswer', { got: a.got });
                hAnswer[me] = a;
            } else { setTimer(S.fjSeconds, 'green'); setHint('The others are writing their responses.'); await sleep(S.fjSeconds * 1000, tok); if (!alive(tok)) return; }
            JPAudio.stopLoop();
            for (let hm of hIn) if (hm != me) {
                setHint('Waiting for <b>' + esc(hm) + '</b>…');
                let ev = await fromPlayerOrForce('fjanswer', hm, null, 25000, { got: { typed: '', phrases: [ ], interim: '' } });
                if (!alive(tok)) return;
                if (!ev) { onlineLost(); return; }
                hAnswer[hm] = judgeFinal(fj, ev.got || { });
                podiumLine(hm, 'response locked in');
            }
        } else if (hIn.length == 1) {
            hAnswer[hIn[0]] = await finalAnswer(fj, S.fjSeconds, tok, hIn[0]);
            if (!alive(tok)) return;
        } else if (hIn.length > 1) {
            // Several humans: the music is thinking time; then each responds in turn.
            setTimer(S.fjSeconds, 'green');
            setHint('Think it over. When the music ends, ' + joinNatural(hIn.map(esc)) + ' respond in turn.');
            await pause(S.fjSeconds * 1000, tok);
            if (!alive(tok)) return;
            JPAudio.stopLoop();
            for (let hm of hIn) {
                hAnswer[hm] = await finalAnswer(fj, 15, tok, hm, { immediate: true });
                if (!alive(tok)) return;
            }
        } else {
            setTimer(S.fjSeconds, 'green');
            await pause(S.fjSeconds * 1000, tok);
            if (!alive(tok)) return;
        }
        JPAudio.stopLoop();
        clearTimer();

        // Reveal, lowest score first, you included.
        let inFinal = Object.keys(players).concat(hIn);
        let order = ranked(G.scores).filter(function(n) { return inFinal.indexOf(n) >= 0; }).reverse();
        showClue(fj.queryHtml.replace(/<a [^>]*>(.*?)<\/a>/g, '$1'), fjOpts);
        setHint('');
        setSub(correctLine(fj.correct));
        await say('The correct response: ' + fj.phrase.toLowerCase() + ' ' + JPReader.responseToSpeech(fj.correct) + '?', tok);
        if (!alive(tok)) return;
        await pause(800, tok);
        if (!alive(tok)) return;
        for (let i = 0; i < order.length; i++) {
            let who = order[i];
            let isYou = isHuman(who);
            let ans = isYou ? (hAnswer[who] || { said: '', correct: false }) : null;
            let resp = isYou ? ans.said : players[who].response;
            let right = isYou ? ans.correct : players[who].right;
            let wager = isYou ? (hWager[who] || 0) : players[who].wager;
            let why = isYou ? '' : players[who].why;
            lightPodium(who);
            let place = ordinalPlace(placeOf(who, preScores));
            let lead = i == 0 ? 'Let\'s start with ' : i == order.length - 1 ? 'And finally, ' : 'Next, ';
            let intro = who == YOU ? lead + 'you, in ' + place + ' place with ' + money(preScores[who]) + '.'
                                   : lead + who + ', in ' + place + ' place with ' + money(preScores[who]) + '.';
            setSub('<span class="jp-who">' + esc(who) + '</span> <span class="jp-note">— ' + place + ' place, ' + money(preScores[who]) + '</span>');
            await say(intro, tok);
            if (!alive(tok)) return;
            setSub(saidLine(who, resp ? esc(resp) : '<i>(nothing)</i>', true));
            podiumLine(who, '<span class="jp-pending">' + (resp ? esc(resp) : '(nothing)') + '</span>');     // white until "Correct!" / "Sorry, no."
            await say((who == YOU ? 'You wrote: ' : 'The response: ') + (resp ? JPReader.responseToSpeech(resp) : 'nothing.'), tok);
            if (!alive(tok)) return;
            await pause(600, tok);
            if (!alive(tok)) return;
            podiumLine(who, '<span class="' + (right ? 'jp-correct' : 'jp-incorrect') + '">' + (resp ? esc(resp) : '(nothing)') + '</span>');
            setSub(saidLine(who, resp ? esc(resp) : '<i>(nothing)</i>', true) + ruled(right, right ? 'Correct!' : 'Sorry, no.') + '<span class="jp-part">Wagered ' + money(wager) + '</span>' +
                   (why ? '<div class="jp-clue-why">' + esc(why) + '</div>' : ''), isYou && isMe(who) ? (right ? 'right' : 'wrong') : '');
            if (isYou && right && (!online() || isMe(who))) JPAudio.play('fjright');   // the chime, for someone at this keyboard
            await say(right ? 'That is correct!' : 'That is incorrect.', tok);
            if (!alive(tok)) return;
            if (isYou) {
                let fjRec = addResult({ kind: 'fj', round: 'FJ', max: preScores[who], category: fj.category.name, value: 0, amount: wager, who: who, said: resp, correct: JPJudge.stripHtml(fj.correct), outcome: right ? 'right' : 'wrong' });
                // The judge can be overruled here too (y/n), now or from the final screen; the standings and the saved game follow.
                if (!online()) setHint('Misjudged? <span class="jp-key">y</span> = ' + (who == YOU ? 'I was' : esc(who) + ' was') + ' right, <span class="jp-key">n</span> = wrong (also later: Edit results).');
                if (!online()) handlers.override = function(isRight) {
                    setOutcome(fjRec, isRight ? 'right' : 'wrong');
                    let ok = fjRec.outcome == 'right';
                    podiumLine(who, '<span class="' + (ok ? 'jp-correct' : 'jp-incorrect') + '">' + (resp ? esc(resp) : '(nothing)') + '</span>');
                    if (clueSubEl && clueSubEl.isConnected) setSub(saidLine(who, resp ? esc(resp) : '<i>(nothing)</i>', true) + ruled(ok, ok ? 'Correct!' : 'Sorry, no.') + '<span class="jp-part">Wagered ' + money(wager) + '</span> <span class="jp-note">(overruled)</span>', ok ? 'right' : 'wrong');
                    if (U.stage.querySelector('.jp-again')) showFinalStandings();
                };
            }
            else adjustScore(who, right ? wager : -wager);
            let takes = (who == YOU ? 'That takes you ' : 'That takes ' + who + ' ') + (right ? 'to ' : 'down to ') + money(G.scores[who]) + '.';
            await say((wager ? 'And the wager: ' + money(wager) + '. ' : 'No wager. ') + takes, tok);
            if (!alive(tok)) return;
            await pause(why ? 1600 : 900, tok);
            if (!alive(tok)) return;
        }
        lightPodium(null);
        (G.trajectory || (G.trajectory = [ ])).push({ num: null, round: 'FJ', label: 'Final Jeopardy!', scores: clone(G.scores) });
        // The verdict.
        let all = ranked(G.scores);
        let top = all.filter(function(n) { return G.scores[n] == G.scores[all[0]]; });
        let line = top.length > 1 ? 'And we have a tie at ' + money(G.scores[all[0]]) + ' between ' + joinNatural(top.map(function(n) { return n == YOU ? 'you' : n; })) + '!'
                 : all[0] == YOU ? 'And that makes you our champion, with ' + money(G.scores[YOU]) + '! Congratulations.'
                 : isHuman(all[0]) ? 'And that makes ' + all[0] + ' our champion, with ' + money(G.scores[all[0]]) + '! Congratulations, ' + all[0] + '.'
                 : 'And that makes ' + all[0] + ' our champion, with ' + money(G.scores[all[0]]) + '. Congratulations, ' + all[0] + '.';
        await say(line, tok);
    }

    // Final Jeopardy! answer. The music plays for the full time, but the
    // microphone isn't left open through it (people think out loud): you ring
    // in when you're ready to respond, say it, and the first real phrase is
    // locked in. Typing works throughout; Enter locks it in.
    // who: the human responding; opts.immediate skips the ring-in phase (the
    // thinking music has already played) and listens from the first moment.
    async function finalAnswer(fj, seconds, tok, who, opts) {
        who = who || YOU; opts = opts || { };
        let useSpeech = S.answerMode == 'speech' && JPAudio.recognitionSupported();
        let me = who == YOU ? '' : '<span class="jp-who">' + esc(who) + ':</span> ';
        let your = who == YOU ? 'your' : who + '\'s';
        showAnswerStrip(true, false, who);
        U.input.value = '';
        setTimer(seconds, 'green');
        let key = '<span class="jp-key">' + buzzKeyName(who) + '</span>';
        if (opts.immediate) setHint(me + (useSpeech ? 'Say ' + your + ' response now (or type it and press <span class="jp-key">Enter</span>).' : 'Type ' + your + ' response. <span class="jp-key">Enter</span> locks it in.'));
        else setHint(me + (useSpeech ? 'Think it over. When you\'re ready to respond, press ' + key + (mouseHuman() == who ? ' (or click)' : '') + ' and say it — or type it and press <span class="jp-key">Enter</span>.'
                                     : 'Type your response. <span class="jp-key">Enter</span> locks it in early.'));

        let got = await new Promise(function(resolve) {
            let done = false, listener = null, interim = '', phrases = [ ], stems = [ ], buzzed = false, timeUp = false;
            let deadline = JPClock.now() + seconds * 1000;
            function finish(typed, abort) {
                if (done) return;
                done = true;
                JPClock.clearTimeout(t);
                JPClock.off(onPauseFJ); JPClock.off(onResumeFJ);
                handlers.submit = null; handlers.buzz = null; handlers.inputBuzz = null;
                if (listener) { try { if (abort && listener.abort) listener.abort(); else listener.stop(); } catch (e) { } }
                resolve({ typed: (typed || '').trim(), phrases: phrases, interim: interim });
            }
            let t = JPClock.setTimeout(function() {
                timeUp = true;
                if (listener && useSpeech) { try { listener.stop(); } catch (e) { } setTimeout(function() { finish(U.input.value); }, 4000); }
                else finish(U.input.value);
            }, seconds * 1000);
            handlers.submit = function(text) { finish(text, true); };

            function heardSegment(seg) {
                if (!seg || !seg.length || JPJudge.contentFree(seg[0])) { if (seg && seg[0]) stems.push(seg[0]); return false; }
                let stem = stems.join(' ').trim();
                phrases = [ stem ? seg.map(function(a) { return stem + ' ' + a; }).concat(seg) : seg.slice() ];
                return true;
            }
            function attach(l) {
                listener = l;
                let seen = 0, before = stems.join(' ').trim();
                l.onInterim = function(text, gotFinal, segments) {
                    interim = (before + ' ' + text).trim();
                    U.heard.textContent = interim ? '“' + interim + '”' : '';
                    if (!gotFinal || !segments) return;
                    for (let seg of segments.slice(seen)) { seen++; if (heardSegment(seg)) { finish(U.input.value, true); return; } }
                };
                l.then(function(r) {
                    if (listener !== l || done) return;
                    for (let seg of (r.segments || [ ]).slice(seen)) { seen++; if (heardSegment(seg)) { finish(U.input.value, true); return; } }
                    if (timeUp) { finish(U.input.value); return; }
                    if (JPClock.paused) return;
                    if (r.error && r.error != 'no-speech' && r.error != 'aborted') { U.mic.className = 'jp-mic'; U.mic.textContent = micTrouble(r.error); return; }
                    let remaining = deadline - JPClock.now();
                    if (remaining > 600) startListening(remaining); else finish(U.input.value);
                });
            }
            function startListening(ms) { attach(JPAudio.listen(ms + 300, null, { endOnFinal: true, prompt: earPrompt(fj) })); }
            // Ringing in opens the mic; the music ducks underneath. Other
            // players' keys do nothing during one player's response.
            function ringIn(name) {
                if (buzzed || done || !useSpeech) return;
                if (name && name != who) return;
                buzzed = true;
                handlers.buzz = null; handlers.inputBuzz = null;
                if (!opts.immediate) { JPAudio.play('buzz'); JPAudio.duckLoop(true); }
                lightPodium(who);
                U.mic.className = 'jp-mic jp-listening'; U.mic.textContent = 'Listening…';
                setHint(me + 'Say ' + your + ' response (or type it and press <span class="jp-key">Enter</span>).');
                let remaining = deadline - JPClock.now();
                if (remaining > 300) startListening(remaining); else finish(U.input.value);
            }
            if (useSpeech && opts.immediate) ringIn(who);
            else if (useSpeech) { handlers.buzz = ringIn; handlers.inputBuzz = ringIn; }
            else lightPodium(who);
            function onPauseFJ() { if (listener) { let l = listener; listener = null; l.stop(); } }
            function onResumeFJ() {
                if (done || !buzzed) return;
                let remaining = deadline - JPClock.now();
                if (remaining > 300) startListening(remaining);
            }
            JPClock.onPause(onPauseFJ);
            JPClock.onResume(onResumeFJ);
        });
        if (!alive(tok)) return { said: '', correct: false, got: got };
        JPAudio.duckLoop(false);
        showAnswerStrip(false);
        let res = judgeFinal(fj, got);
        G.stats.answered++;
        if (res.correct) G.stats.correct++; else G.stats.wrong++;
        podiumLine(who, 'response locked in');
        return res;
    }
    // Judge a Final Jeopardy! response: the typed text, then the phrase heard (with its alternatives).
    function judgeFinal(fj, got) {
        got = { typed: String(got.typed || ''), phrases: Array.isArray(got.phrases) ? got.phrases : [ ], interim: String(got.interim || '') };
        let candidates = [ ];
        if (got.typed) candidates.push(got.typed);
        for (let i = got.phrases.length - 1; i >= 0; i--) for (let a of got.phrases[i]) candidates.push(a);
        if (!got.phrases.length && got.interim) candidates.push(got.interim);
        let heardLast = got.phrases.length ? got.phrases[got.phrases.length - 1][0] : got.interim;
        let verdict = JPJudge.judgeAny(candidates, fj.correct);
        let said = got.typed || (verdict.correct && verdict.text ? verdict.text : heardLast) || '';
        return { said: said, correct: !!verdict.correct, got: got };
    }

    // ================================================================ online play
    // Two or three people in different places play the same archive game.
    // Every client runs the same game script; only the inputs that decide the
    // game travel over the room's channel (who rang in first, what they said,
    // the pick, the wagers), and the room's host arbitrates the buzzer race and
    // speaks for anyone who has gone quiet. The service writes results and
    // ratings when the host reports the finished game. Nothing from the archive
    // page itself is sent anywhere: each player's browser has the page.
    const ONLINE_MATCH_SETTINGS = { contestantsOn: false, answerSeconds: 8, buzzWindowSeconds: 6, lockoutMs: 250, ddAnswerSeconds: 10, fjSeconds: 30, autoAdvanceMs: 1500, mediaCredit: 'half' };
    const ROOM_SETTING_KEYS = [ 'contestantsOn', 'difficulty', 'customMedian', 'customSpread', 'answerSeconds', 'buzzWindowSeconds', 'lockoutMs', 'ddAnswerSeconds', 'fjSeconds', 'mediaCredit', 'autoAdvanceMs' ];
    function online() { return !!(G && G.online); }
    function hostHere() { return online() && G.online.host; }
    function isMe(who) { return online() ? who == G.online.me : isHuman(who); }
    function onlineIdOf(who) { return online() ? (G.online.byName[who] || null) : null; }
    function onlineNameOf(uid) { return online() ? (G.online.byId[uid] || null) : null; }
    function onlineAvailable() { return typeof JPOnline !== 'undefined' && JPOnline.available() && !!(window.chrome && chrome.storage); }
    // A lobby's settings come from the host's computer: only values this game knows are taken.
    function roomSetting(k, v) {
        if (v == null) return undefined;
        if (k == 'contestantsOn') return v !== false;
        if (k == 'difficulty') return Object.prototype.hasOwnProperty.call(DIFFICULTY, v) ? v : undefined;
        if (k == 'mediaCredit') return [ 'none', 'half', 'full', 'broadcast' ].indexOf(v) >= 0 ? v : undefined;
        return isFinite(+v) ? +v : undefined;
    }
    function roomSettingsFromS() { let o = { }; for (let k of ROOM_SETTING_KEYS) o[k] = S[k]; return o; }
    // To the room's game page; already on it, straight into the room (a hash change alone reloads nothing).
    function goToRoom(game, roomId) {
        if (+game == +gameId() && document.getElementById('live_btn')) { JPOnline.disconnect(); onlineLanding(roomId); }
        else location.href = 'showgame.php?game_id=' + (+game || 1) + '#jplive-room=' + roomId;
    }
    // How long a host who has dropped off gets to come back before the game is called off
    // (a Wi-Fi blip or a laptop lid; their game carries on from where it was).
    const HOST_GRACE_MS = 40000;
    function modeLabel(mode) { return mode == 'ranked' ? 'Ranked match' : mode == 'unrated' ? 'Unrated match' : 'Custom lobby'; }

    // A message of `type` from `who` about this moment, or the host's word for
    // a player who has gone quiet. Followers wait longer than the host does,
    // since the host's forced message is what ends their wait; null means the
    // host is gone too.
    async function fromPlayerOrForce(type, who, pred, timeoutMs, forcedData) {
        let id = onlineIdOf(who), hostId = G.online.hostId;
        let match = function(p) { return (p.from == id || (p.forced && p.from == hostId && p.who == who)) && (!pred || pred(p)); };
        // A player who has dropped off gets up to 30 seconds from when they went away to come
        // back (their channel rejoins and the catch-up brings their answer) before the host
        // decides for them; it used to be a second and a half, which cost a player on a
        // brief Wi-Fi blip their Final Jeopardy! wager.
        let goneFor = G.online.goneAt && G.online.goneAt[who] ? Date.now() - G.online.goneAt[who] : 0;
        if (G.online.left && G.online.left[who]) goneFor = 30000;   // left for good: nothing to wait for
        let wait = hostHere() ? (JPOnline.isPresent(id) ? timeoutMs : Math.min(timeoutMs, Math.max(1500, 30000 - goneFor))) : 1800000;     // a host who has gone is noticed by itself (onlinePresence)
        if (hostHere() && !JPOnline.isPresent(id) && wait > 1500) setHint('Waiting for <b>' + esc(who) + '</b> to reconnect…');
        // Someone whose page is new (they're asking to come back) won't answer from the old one: no waiting for that.
        if (hostHere() && G.online.back && G.online.back[id]) wait = Math.min(wait, 200);
        let waiting = JPOnline.waitFor(type, match, wait);
        if (hostHere()) G.online.waitingOn = { id: id, skip: waiting.cancel };
        let ev = await waiting;
        if (online()) G.online.waitingOn = null;
        if (ev) return ev;
        if (hostHere()) { let p = Object.assign({ forced: true, who: who }, forcedData || { }); JPOnline.send(type, p); return Object.assign({ from: hostId }, p); }
        return null;
    }
    // Your own connection. The others see at once that you dropped off; your page only knows its own line is dead,
    // so it says that, and gives the line some minutes: whoever comes back catches up with the game.
    const OWN_GRACE_MS = 240000;
    function ownLine(down) {
        if (!online() || G.online.dead) return;
        let o = G.online, el = U.root.querySelector('.jp-line-note');
        if (!down) { o.lineDown = 0; if (el) el.remove(); return; }
        if (o.lineDown) return;
        let since = o.lineDown = Date.now();
        let tick = function() {
            if (!online() || G.online !== o || o.lineDown != since || o.dead) return;
            if (G.recorded) { ownLine(false); return; }
            if (Date.now() - since > (o.ownGrace || OWN_GRACE_MS)) { onlineLost('Your connection dropped and didn\'t come back. The others can play on without you.'); return; }
            if (Date.now() - since > 1500 && !U.root.querySelector('.jp-line-note')) {
                hostAwayNote(0); playerNote('');
                let n = h('div', 'jp-away-note jp-line-note'); n.setAttribute('role', 'status'); n.innerHTML = '<b>Your connection dropped.</b> Trying to get back… ' + (hostHere() ? 'The others wait for you for a moment.' : 'You\'ll catch up with the game.'); U.root.appendChild(n);
            }
            setTimeout(tick, 500);
        };
        tick();
    }
    // The host's connection is gone (or ours): the game can't go on.
    function onlineLost(why, title) {
        if (!online() || G.online.dead) return;
        G.online.dead = true;
        hostAwayNote(0);
        let line = U.root.querySelector('.jp-line-note'), own = !!G.online.lineDown; if (line) line.remove(); G.online.lineDown = 0;
        runToken++;
        JPAudio.stopSpeaking(); JPAudio.stopLoop();
        // A guest whose own line went doesn't end the room: the others may still be playing in it.
        if (!G.recorded && (!own || hostHere())) { try { JPOnline.abandonRoom(G.online.room.id).catch(function() { }); } catch (e) { } }
        clearTimer(); showAnswerStrip(false);
        let wayBack = own && !hostHere() && !G.recorded && keptRoom();
        if (!wayBack) forgetRoom();
        let panel = showPanel('<h1>' + esc(title || 'Connection lost') + '</h1><p>' + esc(why || 'The host of this game dropped off (or the connection did), so the game is over. Nothing is scored.') + '</p>' +
            '<p>' + (wayBack ? '<button class="jp-btn jp-get-back">Get back in</button> ' : '') + '<button class="jp-btn' + (wayBack ? ' jp-secondary' : '') + ' jp-online-again">Play online again</button> <button class="jp-btn jp-secondary jp-cancel">Back to the page</button></p>');
        if (wayBack) panel.querySelector('.jp-get-back').onclick = getBackIn;
        panel.querySelector('.jp-online-again').onclick = function() {
            leaveOnline(); showSetup(); };
        panel.querySelector('.jp-cancel').onclick = function() { quitLive(); };
        setHint('');
    }
    // A strip across the top while the host is away: the game waits, and everyone can see why.
    function hostAwayNote(since) {
        let el = U && U.root.querySelector('.jp-away-note:not(.jp-brief-note):not(.jp-line-note)');
        if (!since) { if (el) el.remove(); return; }
        if (!el) { el = h('div', 'jp-away-note'); U.root.appendChild(el); }
        playerNote('');
        let tick = function() {
            if (!el.isConnected || !online() || G.online.hostGoneAt != since) { el.remove(); return; }
            let left = Math.max(0, Math.ceil((since + HOST_GRACE_MS - Date.now()) / 1000));
            el.innerHTML = '<b>' + esc(onlineNameOf(G.online.hostId) || 'The host') + '</b> dropped off. Waiting for them to come back… ' + left + ' s';
            if (left) setTimeout(tick, 500);
        };
        tick();
    }
    // The same strip, for a few seconds: another player dropped off, came back or left. The game goes on without them.
    let noteTimer = null;
    function playerNote(html) {
        let el = U && U.root.querySelector('.jp-brief-note');
        clearTimeout(noteTimer);
        if (el) el.remove();
        if (!html || !U || U.root.querySelector('.jp-away-note')) return;
        el = h('div', 'jp-away-note jp-brief-note'); el.setAttribute('role', 'status'); el.innerHTML = html; U.root.appendChild(el);
        noteTimer = setTimeout(function() { el.remove(); }, 7000);
    }
    // Someone else in the game, not the host, is there or isn't. A blip of a second or two goes unmentioned.
    function playerAway(nm, gone) {
        let o = G.online, uid = o.byName[nm];
        if (!G.round || G.recorded || uid == o.myId || uid == o.hostId || (o.left && o.left[nm])) return;
        let told = o.awayTold || (o.awayTold = { });
        if (!gone) { if (told[nm]) { told[nm] = false; playerNote('<b>' + esc(nm) + '</b> is back.'); } return; }
        let since = o.goneAt[nm];
        setTimeout(function() {
            if (!online() || G.online !== o || o.goneAt[nm] != since || G.recorded || (o.left && o.left[nm]) || !JPOnline.isPresent(o.myId)) return;
            told[nm] = true;
            playerNote('<b>' + esc(nm) + '</b> dropped off. The game goes on, and they can still come back.');
        }, 2500);
    }
    // Word from a player who pressed Leave, so nobody waits for them.
    function onlineLeaving() {
        return JPOnline.on('left', function(p) {
            let nm = online() && G.online.byId[p.from];
            if (!nm || G.recorded) return;
            if (p.from == G.online.hostId) { if (G.round) onlineLost('The game was running on their computer, so it\'s over. Nothing is scored.', nm + ' left the game'); return; }
            (G.online.left || (G.online.left = { }))[nm] = true;
            let el = podium(nm); if (el) el.classList.add('jp-left');
            let vote = G.online.interlude && G.online.interlude.vote; if (vote && hostHere()) decideVote(vote, false);    // not waiting for theirs
            let others = G.online.players.some(function(q) { return q.user_id != G.online.myId && !G.online.left[G.online.byId[q.user_id]]; });
            if (G.round) playerNote('<b>' + esc(nm) + '</b> left the game. ' + (others ? 'The rest of you play on.' : 'You can play on, or leave from the Pause menu.'));
        });
    }
    // Closing or reloading the tab in the middle of an online game ends it for you, so the browser asks first.
    window.addEventListener('beforeunload', function(e) { if (online() && G.round && !G.recorded && !G.online.dead) { e.preventDefault(); e.returnValue = ''; } });
    function onlinePresence(present) {
        if (!online() || G.online.dead) return;
        let hostId = G.online.hostId;
        if (!hostHere() && !present[hostId] && G.round && !G.recorded) {
            if (!G.online.hostGoneAt) {
                let since = G.online.hostGoneAt = Date.now(), room = G.online.room.id;
                hostAwayNote(since);
                setTimeout(function() { if (online() && G.online.room.id == room && G.online.hostGoneAt == since && !JPOnline.isPresent(hostId)) onlineLost(); }, HOST_GRACE_MS);
            }
        } else { G.online.hostGoneAt = null; hostAwayNote(0); }
        for (let p of G.online.players) {
            let nm = G.online.byId[p.user_id];
            let gone = !present[p.user_id];
            if (gone != !!G.online.gone[nm]) {
                G.online.gone[nm] = gone; let el = podium(nm); if (el) el.classList.toggle('jp-gone', gone);
                (G.online.goneAt || (G.online.goneAt = { }))[nm] = gone ? Date.now() : 0;
                playerAway(nm, gone);
            }
        }
    }

    // ---- the buzzer race, online: lights for everyone at one moment ----------------
    // Everyone reads the clue with their own voice, so the lights wait until every
    // client is done (ready), then the host names the moment (in its clock; the
    // clients synced theirs to it when they joined). Buzzes carry the offset from
    // that moment; the host takes the smallest one that arrives within a short
    // grace, against the archived contestants' reaction times when they play too.
    // Worth waiting for: there, or gone for no more than a moment. A page that closed while the others wait is let go.
    function notGone(id) { let at = (G.online.goneAt || { })[onlineNameOf(id)]; return JPOnline.isPresent(id) || (!!at && Date.now() - at < 2000); }
    async function onlineLights(num, attempt, tok) {
        JPOnline.send('ready', { num: num, attempt: attempt, rtt: JPOnline.rtt });
        let at;
        if (hostHere()) {
            let need = G.online.players.map(function(p) { return p.user_id; }).filter(function(id) { return id != G.online.myId && JPOnline.isPresent(id); });
            let deadline = Date.now() + 20000;
            while (need.length && Date.now() < deadline && alive(tok)) {
                setCue('wait', 'Waiting for ' + joinNatural(need.map(function(id) { return '<b>' + esc(onlineNameOf(id) || '?') + '</b>'; })) + ' to finish hearing the clue…');
                let ev = await JPOnline.waitFor('ready', function(p) { return p.num == num && p.attempt == attempt && need.indexOf(p.from) >= 0; }, Math.min(500, deadline - Date.now()));
                if (!ev) { need = need.filter(notGone); continue; }
                need.splice(need.indexOf(ev.from), 1);
                if (+ev.rtt > 0) (G.online.rtts || (G.online.rtts = { }))[ev.from] = +ev.rtt;
                need = need.filter(function(id) { return JPOnline.isPresent(id); });
            }
            if (!alive(tok)) return null;
            at = JPOnline.hostNow() + 500;
            JPOnline.send('lights', { num: num, attempt: attempt, at: at });
        } else {
            setCue('wait', 'Waiting for the others to finish hearing the clue…');
            let ev = await JPOnline.waitFor('lights', function(p) { return p.num == num && p.attempt == attempt; }, 75000);
            if (!alive(tok)) return null;
            if (!ev) { onlineLost(); return null; }
            at = ev.at;
        }
        let wait = at - JPOnline.hostNow();
        if (wait > 0) await new Promise(function(r) { setTimeout(r, wait); });
        return alive(tok) ? at : null;
    }
    async function raceOnline(tok, contestant, windowMs, userAllowed, getLock, setLock, mult) {
        let num = G.current.num, attempt = ++G.online.attempt;
        G.online.localBuzz = false;
        let at = await onlineLights(num, attempt, tok);
        if (at == null) return { type: 'timeout', lost: true };
        setLit(true); JPAudio.play('lights');
        // Reaction times count from the moment the lights were on this screen, not from the
        // moment named: a timer that fired late or a slow frame no longer counts against
        // the player whose screen lit late (two frames: the lights have been drawn by then).
        let litAt = JPOnline.hostNow();
        try { requestAnimationFrame(function() { requestAnimationFrame(function() { litAt = Math.max(litAt, JPOnline.hostNow()); }); }); } catch (e) { }
        (G.online.lights || (G.online.lights = [ ])).push({ num: num, attempt: attempt, at: at, lit: litAt });   // for the tests: the same moment on every screen
        setTimer(S.buzzWindowSeconds, 'green');
        let me = G.online.me;
        if (userAllowed(me)) setCue('go', '<b>Now!</b> ' + capital(ringInHint()) + ' to ring in.'); else { setLit(true, true); setHint('The others can ring in now.'); }
        return new Promise(function(resolve) {
            let done = false, timers = [ ], offs = [ ], cands = [ ], scheduled = false;
            function finish(ev) { if (done) return; done = true; timers.forEach(clearTimeout); offs.forEach(function(f) { f(); }); handlers.buzz = null; resolve(ev); }
            // The host waits a moment after the first ring-in for slower ones to arrive: long enough
            // for the slowest player's messages (from the round trips they reported), at least
            // 300 ms and at most a second. A fixed 250 ms favored the host, whose own ring-in
            // arrives at once, over a player whose message takes longer than that to come in.
            function grace() {
                let r = 0, rt = G.online.rtts || { };
                for (let id in rt) if (JPOnline.isPresent(id)) r = Math.max(r, rt[id]);
                return clamp(Math.round(r * 0.75) + 100, 300, 1000);
            }
            function candidate(c) { cands.push(c); if (!scheduled) { scheduled = true; timers.push(setTimeout(resolveNow, grace())); } }
            function resolveNow() {
                if (done) return;
                cands.sort(function(a, b) { return a.off - b.off; });
                let c = cands[0];
                if (!c) { JPOnline.send('buzzwin', { num: num, attempt: attempt, type: 'timeout' }); finish({ type: 'timeout' }); return; }
                let times = cands.filter(function(x) { return x.type == 'user'; }).map(function(x) { return { who: x.who, off: Math.round(x.off) }; });
                JPOnline.send('buzzwin', { num: num, attempt: attempt, type: c.type, who: c.who, right: c.right, off: c.off, times: times });
                G.online.lastTimes = times;
                finish(c.type == 'user' ? { type: 'user', who: c.who } : { type: 'contestant', who: c.who, right: c.right, t: c.off });
            }
            handlers.buzz = function(who) {
                who = me;
                let now = JPClock.now();
                if (now < getLock(who)) { setLock(who, now + S.lockoutMs); G.stats.lockouts++; hstat(who, 'lockouts'); JPAudio.play('lockout'); flashLocked(); return; }
                if (!userAllowed(who)) return;
                let off = Math.max(0, JPOnline.hostNow() - litAt);
                if (!G.online.localBuzz) {
                    // Right away, on this screen: the podium lights and the buzzer sounds. The host's
                    // word on who was first follows in a moment; if it wasn't you, the light moves.
                    G.online.localBuzz = true;
                    JPAudio.play('buzz'); lightPodium(who); setHint(''); setSub('Ringing in…');
                }
                if (hostHere()) candidate({ type: 'user', who: who, off: off });
                else JPOnline.send('buzz', { num: num, attempt: attempt, off: off });
            };
            if (hostHere()) {
                if (contestant) { let t = clamp(reaction(mult), 60, windowMs - 30); timers.push(setTimeout(function() { candidate({ type: 'contestant', who: contestant.who, right: contestant.right, off: t }); }, t)); }
                timers.push(setTimeout(resolveNow, windowMs));
                let take = function(p) { if (p.num != num || p.attempt != attempt) return; let who = onlineNameOf(p.from); if (!who || !userAllowed(who)) return; candidate({ type: 'user', who: who, off: Math.max(0, +p.off || 0) }); };
                for (let p of JPOnline.drain('buzz', function(p) { return p.num == num && p.attempt == attempt; })) take(p);
                offs.push(JPOnline.on('buzz', take));
            } else {
                JPOnline.waitFor('buzzwin', function(p) { return p.num == num && p.attempt == attempt; }, windowMs + 8000).then(function(p) {
                    if (!p) { finish({ type: 'timeout', lost: true }); return; }
                    G.online.lastTimes = Array.isArray(p.times) ? p.times : null;
                    if (p.type != 'timeout' && allPlayers().indexOf(p.who) < 0) p = { type: 'timeout' };
                    finish(p.type == 'user' ? { type: 'user', who: p.who } : p.type == 'contestant' ? { type: 'contestant', who: p.who, right: p.right, t: p.off } : { type: 'timeout' });
                });
            }
        });
    }
    // After each clue (and after a vote) the host's standings are the standings.
    function sendScores(num) { G.online.scoresSeq = (G.online.scoresSeq || 0) + 1; JPOnline.send('scores', { num: num, seq: G.online.scoresSeq, scores: G.scores }); }
    function takeScores(scores) {
        let changed = false;
        for (let n in scores) if (Object.prototype.hasOwnProperty.call(G.scores, n) && isFinite(scores[n]) && G.scores[n] !== +scores[n]) { G.scores[n] = +scores[n]; changed = true; }
        if (changed) { for (let n in G.scores) { let el = podium(n); if (el) { let sc = el.querySelector('.jp-pscore'); if (sc) { sc.textContent = money(G.scores[n]); sc.classList.toggle('jp-neg', G.scores[n] < 0); } } } }
        return changed;
    }
    function onlineScoresSync() {
        return JPOnline.on('scores', function(p) {
            if (!online() || hostHere()) return;
            let seq = p.seq != null ? p.seq : p.num;
            if (G.online.lastScoresSeq != null && seq < G.online.lastScoresSeq) return;
            G.online.lastScoresSeq = seq;
            takeScores(p.scores);
        });
    }
    // The finished game: the host reports it; everyone learns the ratings. A
    // vote still open settles first (and there's a moment to call one on Final
    // Jeopardy!); the final word carries the host's standings and verdicts, so
    // nobody's record is missing a reversal.
    async function finishOnline(tok, waitMs) {
        JPOnline.send('fjdone', { });
        if (hostHere()) {
            // The reveal runs at each player's own voice's pace: wait until everyone is through it,
            // then a last call for a vote on the Final Jeopardy! rulings (an interlude for all).
            let need = G.online.players.map(function(p) { return p.user_id; }).filter(function(id) { return id != G.online.myId && JPOnline.isPresent(id); });
            let deadline = Date.now() + 90000;
            if (need.length) setHint('Waiting for the others to finish…');
            while (need.length && Date.now() < deadline && alive(tok)) {
                let ev = await JPOnline.waitFor('fjdone', function(p) { return need.indexOf(p.from) >= 0; }, Math.min(500, deadline - Date.now()));
                if (!ev) { need = need.filter(notGone); continue; }
                need.splice(need.indexOf(ev.from), 1);
                need = need.filter(function(id) { return JPOnline.isPresent(id); });
            }
            if (!alive(tok)) return;
            if (voteCallable(true).length) { await hostInterlude({ kind: 'lastcall', seconds: 8 }, tok); if (!alive(tok)) return; }
        } else {
            // Interludes the host runs now (the last call, votes) play out here too, until the final word.
            let r = null, deadline = Date.now() + (waitMs || 240000);
            while (!r && alive(tok)) {
                r = await followInterludes(tok, [ 'finished' ], Math.max(1000, deadline - Date.now()));
                if (r && r.t == 'interlude_done') { r = null; setHint('Waiting for the final word…'); }
                if (!r && Date.now() > deadline) break;
            }
            if (!alive(tok)) return;
            if (!r) { onlineLost(); return; }
            G.online.finishedMsg = r;
        }
        let results = humans().map(function(hm) {
            let e = gameEntry({ }, hm);
            return { user_id: onlineIdOf(hm), score: e.score, coryat: e.coryat, place: e.place, won: e.won, answered: e.answered, correct: e.correct, dd: e.dd, fj: e.fj,
                     opponents: humans().filter(function(x) { return x != hm; }).map(function(x) { return { name: x, score: G.scores[x] }; }).concat(e.contestants) };
        });
        let deltas = null;
        if (hostHere()) {
            setHint('Reporting the game…');
            try { deltas = await JPOnline.finishRoom(G.online.room.id, results); } catch (e) { deltas = { error: e.message }; }
            G.online.reported = true;
            JPOnline.send('finished', { deltas: deltas, scores: G.scores, verdicts: Object.values(votes()).filter(function(v) { return v.verdict; }).map(function(v) { return { vid: v.vid, outcome: v.verdict, yes: v.yes, no: v.no, of: v.of, want: v.want }; }) });
        } else {
            let ev = G.online.finishedMsg;
            deltas = ev ? ev.deltas : null;
            if (ev) { for (let vd of (ev.verdicts || [ ])) applyVerdict(vd); if (ev.scores) takeScores(ev.scores); }
        }
        if (!alive(tok)) return;
        G.online.deltas = deltas;
        try { await JPOnline.loadProfile(); } catch (e) { }
    }
    function ratingLine() {
        if (!online() || !G.online.deltas) return '';
        let d = G.online.deltas[G.online.myId]; if (d && typeof d == 'object') d = { before: +d.before || 0, after: +d.after || 0, delta: +d.delta || 0 };
        if (G.online.deltas.error) return '<p class="jp-note">The service could not record this game: ' + esc(G.online.deltas.error) + '</p>';
        if (!d) return G.online.mode == 'ranked' ? '' : '<p class="jp-note">' + modeLabel(G.online.mode) + ' — no rating change.</p>';
        return '<p><b>Your rating: ' + d.before + ' → ' + d.after + ' (' + (d.delta >= 0 ? '+' : '') + d.delta + ')</b>' + (JPOnline.profile ? ' <span class="jp-note">· average Coryat in ranked play ' + money(JPOnline.profile.ranked_games ? Math.round(JPOnline.profile.ranked_coryat_sum / JPOnline.profile.ranked_games) : 0) + ' over ' + JPOnline.profile.ranked_games + ' game' + (JPOnline.profile.ranked_games == 1 ? '' : 's') + '</span>' : '') + '</p>';
    }

    // ---- between clues, online: the pick, and the interludes that interrupt it -------
    // Nobody is the referee online, so between clues the players can interrupt the game:
    // a vote on the clue just played (the responder ruled wrong asks for a reversal: a
    // majority of the players, their own vote included; anyone challenges a response
    // ruled right: every other player must agree, never with only two players), or a vote
    // for a pause (a majority). Only the clue just played can be voted on, and only until
    // the next clue starts: the host serializes everything here. A pick (the controller's,
    // or forced) becomes a clue only when the host says so ('startclue'), after every
    // interlude called since the last clue ended has run on every screen. A reversal takes
    // back the money of whoever answered after the reinstated player -- the show's
    // contestants and the other humans alike -- and gives them control, so the pick starts
    // over with them. A vote nobody settles in 45 seconds stands. Final Jeopardy! rulings
    // get a last call before the game is reported.
    const VOTE_SECONDS = 45, HOST_PICK_MS = 60000;
    function votes() { return G.online.votes || (G.online.votes = { }); }
    function voteId(rec) { return (rec.kind == 'fj' ? 'fj' : rec.num) + ':' + (rec.who || YOU); }
    function voteRec(vid) { return (G.results || [ ]).find(function(r) { return voteId(r) == vid; }) || null; }
    function voteLabel(rec) { return rec.kind == 'fj' ? 'Final Jeopardy!' : rec.category + (rec.kind == 'dd' ? ' (Daily Double, ' + money(rec.amount) + ')' : ' for ' + money(rec.value)); }
    // What can be put to a vote now: the responses on the clue just played (yours if ruled
    // wrong; someone else's if ruled right), each once, between clues only (and at the last
    // call). anyone: what anyone at all could still call.
    function voteCallable(anyone) {
        if (!online() || G.online.dead || G.recorded) return [ ];
        if (!(G.phase == 'pick' || G.online.lastCall)) return [ ];
        let recs = G.results || [ ], last = recs[recs.length - 1];
        if (!last) return [ ];
        if (G.online.lastCall ? last.kind != 'fj' : (last.kind == 'fj' || last.num != G.online.lastClueNum)) return [ ];
        let out = [ ];
        for (let r of recs) {
            if (r.kind != last.kind || r.num != last.num || votes()[voteId(r)] || r.outcome == 'none') continue;
            if (r.outcome == 'wrong' && (anyone || isMe(r.who))) out.push({ rec: r, want: 'right' });
            else if (r.outcome == 'right') {
                // Your own response ruled right: you can take it back (no vote). Someone
                // else's: a challenge, with three players or more.
                if (isMe(r.who)) out.push({ rec: r, want: 'wrong', self: true });
                else if (stillHere().length > 2) out.push({ rec: r, want: 'wrong' });
                else if (anyone) out.push({ rec: r, want: 'wrong', self: true });
            }
        }
        return out;
    }
    function offerLabel(x, short) {
        if (x.self) return 'Mark me wrong' + (short ? '' : ' on the last clue') + ' <span class="jp-key">n</span>';
        if (x.want == 'right') return 'I was right' + (short ? '' : ' on the last clue') + ' <span class="jp-key">y</span>';
        return 'Challenge ' + esc(x.rec.who) + '\'s "right" <span class="jp-key">n</span>';
    }
    // The hint's offers between clues: a vote on the last clue, a pause.
    function callOffersHtml() {
        if (!online() || G.online.dead || G.recorded) return '';
        let o = voteCallable(), html = '';
        for (let x of o) html += ' <button class="jp-btn jp-secondary jp-small jp-call" data-call="vote" data-vid="' + esc(voteId(x.rec)) + '">' + offerLabel(x, false) + '</button>';
        if (!G.online.pausePending) html += ' <button class="jp-btn jp-secondary jp-small jp-call" data-call="pause">Ask for a pause <span class="jp-key">p</span></button>';
        return html ? '<span class="jp-offers">' + html + '</span>' : '';
    }
    function bindCallOffers() {
        U.hint.querySelectorAll('button[data-call]').forEach(function(b) {
            b.onclick = function(e) {
                e.preventDefault(); e.stopPropagation();
                if (b.dataset.call == 'pause') callPause();
                else if (b.dataset.call == 'override') { if (handlers.override) handlers.override(b.dataset.right == '1'); }
                else { let o = voteCallable().find(function(x) { return voteId(x.rec) == b.dataset.vid; }); if (o) callVote(o); }
            };
        });
    }
    // y / n: a ballot on the vote on screen waiting for yours; otherwise a call (y = I was right, n = mark me wrong, or challenge).
    function voteKey(yes) {
        let v = G.online && G.online.interlude && G.online.interlude.vote;
        if (v && !v.verdict && voteVoters(v).indexOf(G.online.myId) >= 0 && v.ballots[G.online.myId] == null) { castBallot(v, yes); return; }
        let os = voteCallable().filter(function(x) { return x.want == (yes ? 'right' : 'wrong'); });
        let o = os.find(function(x) { return x.self; }) || os[0];
        if (o) callVote(o);
    }
    // A call goes to the host (the host's own go straight into its queue); the host runs it at the next safe point.
    function sendCall(p) {
        if (hostHere()) { (G.online.calls || (G.online.calls = [ ])).push(Object.assign({ from: G.online.myId }, p)); if (G.online.wakeHost) G.online.wakeHost(); }
        else JPOnline.send('call', p);
    }
    function callVote(o) {
        let rec = o.rec, vid = voteId(rec);
        if (votes()[vid] || G.online.calledVids && G.online.calledVids[vid]) return;
        (G.online.calledVids || (G.online.calledVids = { }))[vid] = true;
        sendCall({ kind: 'vote', vid: vid, num: rec.num == null ? null : rec.num, rkind: rec.kind, who: rec.who || YOU, want: o.want, said: rec.said || '', correct: rec.correct || '', label: voteLabel(rec) });
        setHint('Vote called — one moment…');
    }
    function callPause() {
        if (!online() || G.online.dead || G.recorded || G.online.pausePending) return;
        G.online.pausePending = true;
        sendCall({ kind: 'pause' });
        setHint('Asked for a pause — it comes up ' + (G.phase == 'pick' ? 'now' : 'after this clue') + '.');
    }

    // ---- the host's side -------------------------------------------------------------
    // Waits for a call to arrive (a message, or the host's own), or for the pick, whichever first.
    function hostCallsPending() { return (G.online.calls || [ ]).length > 0; }
    function nextHostCall() {
        let q = G.online.calls || [ ];
        if (!q.length) return null;
        // Votes first, the earliest response's first (a reversal makes the later responses on the clue moot), then pauses.
        let best = 0;
        for (let i = 1; i < q.length; i++) {
            let a = q[best], b = q[i];
            let ra = a.kind == 'vote' ? voteRec(a.vid) : null, rb = b.kind == 'vote' ? voteRec(b.vid) : null;
            if ((b.kind == 'vote') != (a.kind == 'vote')) { if (b.kind == 'vote') best = i; }
            else if (ra && rb && rb.id < ra.id) best = i;
        }
        return q.splice(best, 1)[0];
    }
    function hostCallListener() {
        return JPOnline.on('call', function(p) {
            if (!online() || !hostHere()) return;
            p.used = true;
            (G.online.calls || (G.online.calls = [ ])).push(p);
            if (G.online.wakeHost) G.online.wakeHost();
        });
    }
    // The host runs one interlude for everyone: 'vote' (a reversal or a challenge),
    // 'pause' (a vote, then the pause itself until someone resumes), 'lastcall' (the
    // Final Jeopardy! window; votes called during it run inside it). Returns when done.
    async function hostInterlude(call, tok) {
        let id = ++G.online.interludeSeq;
        G.online.between = false;
        if (call.kind == 'vote') {
            if (votes()[call.vid]) return;
            let rec = voteRec(call.vid);
            if (!rec || rec.outcome == 'none' || (call.want == 'right' ? rec.outcome != 'wrong' : rec.outcome != 'right')) return;   // stale or already settled
            if (!(G.online.lastCall ? rec.kind == 'fj' : rec.num == G.online.lastClueNum)) return;                    // too late: the game has moved on
            let p = { id: id, kind: 'vote', vid: call.vid, who: call.who, want: call.want, said: String(call.said || ''), correct: String(call.correct || ''), label: String(call.label || ''), caller: call.from };
            JPOnline.send('interlude', p);
            let v = registerVote(Object.assign({ from: call.from }, p));
            await runVotePanel(v, tok);
            if (!alive(tok)) return;
            JPOnline.send('interlude_end', { id: id, control: G.control, scores: G.scores, seq: ++G.online.scoresSeq });
        } else if (call.kind == 'pause') {
            G.online.pausePending = false;
            let p = { id: id, kind: 'pause', caller: call.from };
            JPOnline.send('interlude', p);
            let v = registerVote({ vid: 'pause:' + id, want: 'pause', who: onlineNameOf(call.from) || '?', from: call.from, caller: call.from, label: '', said: '', correct: '' });
            await runVotePanel(v, tok);
            if (!alive(tok)) return;
            if (v.verdict == 'pause') {
                JPOnline.send('paused', { id: id, by: call.from });
                await runPausedPanel(onlineNameOf(call.from) || 'someone', tok, true, id);
                if (!alive(tok)) return;
                JPOnline.send('resumed', { id: id });
            }
            JPOnline.send('interlude_end', { id: id, control: G.control, scores: G.scores, seq: ++G.online.scoresSeq });
        } else if (call.kind == 'lastcall') {
            G.online.lastCall = true;
            JPOnline.send('interlude', { id: id, kind: 'lastcall', seconds: call.seconds });
            let until = Date.now() + call.seconds * 1000;
            while (alive(tok)) {
                showLastCallPanel(until);
                let c = await waitHostCall(tok, Math.max(0, until - Date.now()));
                if (!alive(tok)) return;
                if (!c) break;
                if (c.kind == 'vote') { await hostInterlude(c, tok); if (!alive(tok)) return; until = Math.max(until, Date.now() + 4000); }   // a moment more after a vote, for another
            }
            G.online.lastCall = false;
            JPOnline.send('interlude_end', { id: id, control: G.control, scores: G.scores, seq: ++G.online.scoresSeq });
        }
    }
    // A wait for the next call, with a cancel() for when the pick came first (a waiter left
    // behind would swallow the next call).
    function waitHostCall(tok, timeoutMs) {
        let done = false, t = null, res = null;
        let pr = new Promise(function(resolve) {
            res = resolve;
            let fire = function() { if (done) return; let c = nextHostCall(); if (!c) return; done = true; if (t) clearTimeout(t); G.online.wakeHost = null; resolve(c); };
            G.online.wakeHost = fire;
            fire();
            if (!done) t = setTimeout(function() { if (done) return; done = true; G.online.wakeHost = null; resolve(null); }, timeoutMs);
        });
        pr.cancel = function() { if (done) return; done = true; if (t) clearTimeout(t); G.online.wakeHost = null; res(null); };
        return pr;
    }
    // The host between clues: interludes first, then the pick, then the word that starts the clue.
    async function hostBetweenClues(tok, round, remaining) {
        while (alive(tok)) {
            while (hostCallsPending() && alive(tok)) { let c = nextHostCall(); await hostInterlude(c, tok); }
            if (!alive(tok)) return null;
            G.online.between = true;
            answerRejoins();
            noteRoom();
            let controller = G.control, num = null;
            if (remaining.length == 1) num = remaining[0];
            if (num == null && isHuman(controller) && !isMe(controller)) {
                renderBoard(round, false);
                setHint('<b>' + esc(controller) + '</b> has control and is picking…' + callOffersHtml()); bindCallOffers();
                let id = onlineIdOf(controller), wait = JPOnline.isPresent(id) ? 30000 : 1500;
                let pickW = JPOnline.waitFor('pick', function(p) { return p.from == id && p.round == round && remaining.indexOf(p.num) >= 0; }, wait);
                let callW = waitHostCall(tok, wait + 100);
                let ev = await Promise.race([ pickW, callW.then(function(c) { return c ? { call: c } : null; }) ]);
                pickW.cancel(); callW.cancel();
                if (!alive(tok)) return null;
                if (ev && ev.call) { await hostInterlude(ev.call, tok); continue; }
                num = ev ? ev.num : remaining[0];                    // gone quiet: the host picks for them (the first unplayed)
            } else if (num == null && isHuman(controller)) {
                renderBoard(round, true);
                let pick = userPick(tok), callW = waitHostCall(tok, 3600000);
                // The same patience as for anyone else: after a minute the first clue left is played.
                let late = null, others = G.online.players.some(function(p) { return p.user_id != G.online.myId && JPOnline.isPresent(p.user_id); });
                let tooLong = new Promise(function(r) { if (others) late = setTimeout(function() { r({ num: remaining[0] }); }, HOST_PICK_MS); });
                let ev = await Promise.race([ pick.then(function(n) { return { num: n }; }), callW.then(function(c) { return c ? { call: c } : null; }), tooLong ]);
                clearTimeout(late); callW.cancel(); if (ev && ev.num != null) pick.cancel();
                if (!alive(tok)) { pick.cancel(); return null; }
                if (ev && ev.call) { pick.cancel(); await hostInterlude(ev.call, tok); continue; }
                num = ev && ev.num != null ? ev.num : null;
                if (num == null) continue;
            } else if (num == null) {
                renderBoard(round, false);
                num = remaining[0];                                  // a contestant in control: broadcast order
                let info = clueInfo(num), cell = boardCell(num);
                if (cell) cell.classList.add('jp-picking');
                setHint(esc(controller) + ' has control.' + callOffersHtml()); bindCallOffers();
                podiumLine(controller, '&ldquo;' + esc(info.category.name) + ' for ' + money(info.value) + '&rdquo;');
                await csay(controller, JPReader.categoryToSpeech(info.category.name) + ' for ' + info.value, tok);
                if (!alive(tok)) return null;
                await sleep(S.contestantVoices ? 150 : 700, tok);
                if (!alive(tok)) return null;
            } else { renderBoard(round, false); let cell = boardCell(num); if (cell) cell.classList.add('jp-picking'); }
            // A call that landed while the pick was being made runs first; if control moved, the pick starts over.
            if (hostCallsPending()) { let before = G.control; while (hostCallsPending() && alive(tok)) { let c = nextHostCall(); await hostInterlude(c, tok); } if (!alive(tok)) return null; if (G.control != before && remaining.length > 1) continue; }
            noteRoom(num);
            G.online.between = false;
            JPOnline.send('startclue', { num: num, round: round, control: G.control, seq: ++G.online.clueSeq });
            let cell = boardCell(num); if (cell) cell.classList.add('jp-picking');
            return num;
        }
        return null;
    }
    // ---- the followers' side ----------------------------------------------------------
    // Waits for the host's word (one of `ends`), or runs the first interlude that comes
    // instead and returns { t: 'interlude_done' } (the caller redraws its screen and waits
    // again). Returns null on timeout.
    async function followInterludes(tok, ends, timeoutMs) {
        let deadline = Date.now() + timeoutMs;
        while (alive(tok)) {
            let ev = await JPOnline.waitForAny([ 'interlude' ].concat(ends), function(p) {
                if (p.from != G.online.hostId) return false;
                if (p.t == 'interlude') return p.id > (G.online.interludeSeq || 0);
                if (p.t == 'startclue') return p.seq > (G.online.clueSeq || 0);
                return true;
            }, Math.max(0, Math.min(5000, deadline - Date.now())));
            if (!alive(tok)) return null;
            if (ev && ev.t == 'interlude') { await followInterlude(ev, tok); return alive(tok) ? { t: 'interlude_done' } : null; }
            if (ev) return ev;
            if (Date.now() > deadline) return null;
        }
        return null;
    }
    async function followInterlude(p, tok) {
        G.online.interludeSeq = p.id;
        if (p.kind == 'vote') {
            let v = registerVote(Object.assign({ }, p, { from: p.caller }));
            await runVotePanel(v, tok);
        } else if (p.kind == 'pause') {
            let v = registerVote({ vid: 'pause:' + p.id, want: 'pause', who: onlineNameOf(p.caller) || '?', from: p.caller, caller: p.caller, label: '', said: '', correct: '' });
            await runVotePanel(v, tok);
            if (!alive(tok)) return;
            if (v.verdict == 'pause') { await runPausedPanel(onlineNameOf(p.caller) || 'someone', tok, false, p.id); if (!alive(tok)) return; }
        } else if (p.kind == 'lastcall') {
            G.online.lastCall = true;
            let until = Date.now() + (+p.seconds || 8) * 1000;
            showLastCallPanel(until);
        }
        // The host closes every interlude; nested ones (votes during the last call) arrive as their own.
        let end = null;
        while (!end && alive(tok)) {
            let ev = await JPOnline.waitForAny([ 'interlude_end', 'interlude' ], function(q) { return q.from == G.online.hostId && (q.t == 'interlude_end' ? q.id == p.id : q.id > (G.online.interludeSeq || 0)); }, 5000);
            if (!alive(tok)) return;
            if (ev && ev.t == 'interlude') { await followInterlude(ev, tok); if (!alive(tok)) return; if (p.kind == 'lastcall') showLastCallPanel(Date.now() + 4000); }
            else if (ev) end = ev;
            else if (!JPOnline.isPresent(G.online.hostId) && Date.now() - (G.online.hostGoneAt || Date.now()) > HOST_GRACE_MS) { onlineLost(); return; }
        }
        if (!alive(tok)) return;
        if (p.kind == 'lastcall') G.online.lastCall = false;
        if (end) { if (allPlayers().indexOf(end.control) >= 0 && end.control != G.control) setControl(end.control); if (end.scores) { G.online.lastScoresSeq = end.seq; takeScores(end.scores); } }
    }
    async function followBetweenClues(tok, round, remaining) {
        while (alive(tok)) {
            let controller = G.control, pick = null;
            if (remaining.length > 1 && isHuman(controller) && isMe(controller)) { renderBoard(round, true); pick = userPick(tok); pick.then(function(n) { if (n != null) { JPOnline.send('pick', { num: n, round: round }); setHint('Picked — waiting for the host…'); } }); }
            else { renderBoard(round, false); if (remaining.length == 1) { let cell = boardCell(remaining[0]); if (cell) cell.classList.add('jp-picking'); setHint('The last clue of the round.' + callOffersHtml()); } else { setHint('<b>' + esc(controller) + '</b> has control and is picking…' + callOffersHtml()); } bindCallOffers(); }
            let ev = await followInterludes(tok, [ 'startclue' ], 1800000);
            if (pick) pick.cancel();
            if (!alive(tok)) return null;
            if (!ev) return null;
            if (ev.t == 'interlude_done') continue;                 // the board comes back, and the pick starts over
            G.online.clueSeq = ev.seq;
            if (allPlayers().indexOf(ev.control) >= 0 && ev.control != G.control) setControl(ev.control);
            let cell = boardCell(ev.num); if (cell) cell.classList.add('jp-picking');
            if (remaining.length > 1 && !isHuman(G.control)) {
                let info = clueInfo(ev.num);
                setHint('<b>' + esc(G.control) + '</b> picks <b>' + esc(info.category.name) + '</b> for <b>' + money(info.value) + '</b>.');
                lightPodium(G.control);
                await csay(G.control, JPReader.categoryToSpeech(info.category.name) + ' for ' + info.value, tok);
                if (!alive(tok)) return null;
            }
            return ev.num;
        }
        return null;
    }
    async function betweenCluesOnline(tok, round, remaining) {
        // Clocks drift a little over a game; a re-sync between clues now and then keeps the lights honest.
        if (!hostHere() && Object.keys(G.played).length % 10 == 5) JPOnline.syncClock().catch(function() { });
        return hostHere() ? hostBetweenClues(tok, round, remaining) : followBetweenClues(tok, round, remaining);
    }

    // ---- votes --------------------------------------------------------------------------
    function registerVote(p) {
        if (!online() || !p.vid) return votes()[p.vid] || null;
        if (votes()[p.vid]) return votes()[p.vid];
        let v = { vid: p.vid, who: p.who, want: p.want == 'wrong' ? 'wrong' : p.want == 'pause' ? 'pause' : 'right', callerId: p.from, caller: onlineNameOf(p.from) || p.who, said: String(p.said || ''), correct: String(p.correct || ''), label: String(p.label || ''),
                  ballots: { }, verdict: null, yes: 0, no: 0, of: G.online.players.length, at: Date.now(), timer: null };
        votes()[p.vid] = v;
        v.ballots[v.callerId] = true;                 // the caller's own vote
        for (let b of JPOnline.drain('ballot', function(x) { return x.vid == v.vid; })) if (voteVoters(v).indexOf(b.from) >= 0) v.ballots[b.from] = !!b.yes;   // ballots that got here first
        return v;
    }
    // Who votes: everyone but the caller and (for a ruling) the one whose response it is.
    function voteVoters(v) {
        if (isSelfConcede(v)) return [ ];
        let target = v.want == 'pause' ? null : onlineIdOf(v.who);
        return stillHere().filter(function(id) { return id != target && id != v.callerId; });
    }
    // "Yes" ballots needed from them: a majority of all the players for a reversal or a
    // pause (the caller's own counts), every one of them for a challenge.
    function stillHere() { let left = G.online.left || { }; return G.online.players.map(function(p) { return p.user_id; }).filter(function(id) { return !(G.online.byId && left[G.online.byId[id]]); }); }
    function voteNeeds(v) { let n = stillHere().length; return isSelfConcede(v) ? 0 : v.want == 'wrong' ? Math.max(1, n - 2) : Math.floor(n / 2); }
    // A player ruling their own response wrong: granted at once, nobody votes.
    function isSelfConcede(v) { return !!v && v.want == 'wrong' && v.callerId != null && onlineIdOf(v.who) == v.callerId; }
    function castBallot(v, yes) {
        if (v.verdict || v.ballots[G.online.myId] != null) return;
        v.ballots[G.online.myId] = !!yes;
        JPOnline.send('ballot', { vid: v.vid, yes: !!yes });
        if (hostHere()) decideVote(v, false);
        renderVotePanel(v);
    }
    function decideVote(v, timedOut) {
        if (!hostHere() || v.verdict) return;
        let voters = voteVoters(v), need = voteNeeds(v);
        let yes = voters.filter(function(id) { return v.ballots[id] === true; }).length;
        let no = voters.filter(function(id) { return v.ballots[id] === false; }).length;
        let pending = voters.filter(function(id) { return v.ballots[id] == null && !(v.away && v.away[id]); }).length;
        let outcome = yes >= need ? v.want : (yes + pending < need || timedOut) ? 'stands' : null;
        if (!outcome) return;
        let p = { vid: v.vid, outcome: outcome, yes: yes + 1, no: no, of: stillHere().length, want: v.want };
        JPOnline.send('verdict', p);
        applyVerdict(Object.assign({ from: G.online.myId }, p));
    }
    // The verdict, everywhere: the ruling changes (and, for a reversal to right, those who
    // answered after lose what they made on the clue, and the board goes back), the host
    // moves the money, the others take the host's standings.
    function applyVerdict(p) {
        if (!online() || !p || !p.vid) return;
        let rec = voteRec(p.vid), v = votes()[p.vid];
        if (!v) { if (!rec) return; v = votes()[p.vid] = { vid: p.vid, who: rec.who || YOU, want: p.want || p.outcome, callerId: null, caller: '', said: rec.said || '', correct: rec.correct || '', label: voteLabel(rec), ballots: { }, verdict: null, of: p.of, at: Date.now(), timer: null }; }
        if (v.verdict) return;
        if (v.timer) { clearTimeout(v.timer); v.timer = null; }
        v.verdict = p.outcome == 'right' || p.outcome == 'wrong' || p.outcome == 'pause' ? p.outcome : 'stands'; v.yes = +p.yes || 0; v.no = +p.no || 0; if (+p.of) v.of = +p.of; v.closedAt = Date.now();
        if (rec && (v.verdict == 'right' || v.verdict == 'wrong') && rec.outcome != v.verdict) {
            let change = hostHere() ? function(r, o) { setOutcome(r, o, { noControl: true }); } : markOutcome;
            change(rec, v.verdict);
            rec.byVote = v.verdict;
            if (v.verdict == 'right' && rec.kind != 'fj') {
                // Those who answered after never got the chance: their responses on this clue are void.
                for (let r of G.results) if (r.num == rec.num && r.kind == rec.kind && r.id > rec.id && r.outcome != 'none') { change(r, 'none'); r.voided = p.vid; }
                if (hostHere() && G.phase == 'pick') setControl(rec.who);
                else if (G.phase == 'pick') G.control = rec.who;
            }
            if (hostHere()) sendScores(rec.num);
            let ok = v.verdict == 'right';
            podiumLine(rec.who, '<span class="' + (ok ? 'jp-correct' : 'jp-incorrect') + '">' + (rec.said ? esc(rec.said) : '(no response)') + '</span> <span class="jp-note">(by vote)</span>');
            if (G.recorded) { refreshRecord(); if (U.stage.querySelector('.jp-again')) showFinalStandings(); }
        }
        let shown = U.stage.querySelector('.jp-vote-panel'); if (shown && shown.dataset.vid == v.vid) renderVotePanel(v);     // how it came out, on every screen
        if (v.resolve) v.resolve();
    }
    // A change on a client that isn't the host: the record changes; the money comes with the host's standings.
    function markOutcome(rec, outcome) {
        if (rec.outcome == outcome) return;
        if (rec.outcome == 'right') G.stats.correct--; else if (rec.outcome == 'wrong') G.stats.wrong--;
        if (outcome == 'right') G.stats.correct++; else if (outcome == 'wrong') G.stats.wrong++;
        rec.outcome = outcome;
        rec.applied = outcome == 'right' ? rec.amount : outcome == 'wrong' ? -rec.amount : 0;
        if (rec.others) { let d = rec.othersDelta || (rec.othersDelta = { }); for (let o of rec.others) d[o.who] = outcome != 'right' ? o.delta : 0; }
    }
    function onlineVoteSync() {
        let offs = [
            JPOnline.on('ballot', function(p) { let v = votes()[p.vid]; if (!v) return; p.used = true; if (v.verdict || voteVoters(v).indexOf(p.from) < 0) return; v.ballots[p.from] = !!p.yes; if (hostHere()) decideVote(v, false); renderVotePanel(v); }),
            JPOnline.on('verdict', function(p) { if (p.from != G.online.hostId) return; p.used = true; applyVerdict(p); }),
            JPOnline.on('resumed', function(p) { if (p.from == G.online.hostId && G.online.resumeWaiter) G.online.resumeWaiter(p.id); }),
            JPOnline.on('resume', function(p) { if (hostHere() && G.online.resumeWaiter) G.online.resumeWaiter(p.id); }),
        ];
        if (hostHere()) offs.push(hostCallListener(), rejoinListener());
        return function() { offs.forEach(function(f) { f(); }); };
    }
    // The vote, on everyone's screen, until the host's verdict (shown for a moment).
    function runVotePanel(v, tok) {
        G.online.interlude = { vote: v };
        return new Promise(function(resolve) {
            let finished = false;
            let done = function() { if (finished) return; finished = true; G.online.interlude = null; setTimeout(resolve, v.verdict == 'stands' ? 2600 : 3200); };
            v.resolve = done;
            if (hostHere() && !v.verdict) v.timer = setTimeout(function() { decideVote(v, true); }, VOTE_SECONDS * 1000);
            renderVotePanel(v);
            if (hostHere()) decideVote(v, false);
            if (v.verdict) done();
            else { let guard = setInterval(function() { if (finished || !alive(tok)) { clearInterval(guard); if (!finished) { finished = true; G.online.interlude = null; resolve(); } } else if (!v.verdict && Date.now() - v.at > (VOTE_SECONDS + 20) * 1000) { clearInterval(guard); v.verdict = 'stands'; done(); } }, 500); }
        });
    }
    function renderVotePanel(v) {
        let me = G.online.myId, who = v.who, isTarget = v.want != 'pause' && isMe(who), selfCon = isSelfConcede(v);
        let head = selfCon ? '<b>' + (isTarget ? 'You take back' : esc(v.caller) + ' takes back') + '</b> ' + (isTarget ? 'your' : 'their') + ' response'
                 : v.want == 'pause' ? '<b>' + (v.callerId == me ? 'You ask' : esc(v.caller) + ' asks') + '</b> for a pause'
                 : v.want == 'right' ? '<b>' + (isTarget ? 'You ask' : esc(v.caller) + ' asks') + '</b> for a reversal'
                                     : '<b>' + (v.callerId == me ? 'You challenge' : esc(v.caller) + ' challenges') + '</b> ' + (isTarget ? 'your' : esc(who) + '\'s') + ' response';
        let detail = v.want == 'pause' ? '<p>The game pauses for everyone until someone resumes it.</p>'
                   : '<p>' + esc(v.label) + ' — <b>' + (isTarget ? 'you' : esc(who)) + '</b> said: ' + (v.said ? '<i>' + esc(v.said) + '</i>' : '<i>(nothing)</i>') + '<br>Correct response: <em class="correct_response">' + esc(v.correct) + '</em> · ruled <b>' + (v.want == 'right' ? 'wrong' : 'right') + '</b></p>';
        let rule = selfCon ? '<p class="jp-note">No vote needed: anyone can rule their own response wrong. It counts as a wrong response.</p>' : '<p class="jp-note">' + (v.want == 'wrong' ? 'Every other player must agree.' : 'A majority of the players decides (the caller\'s own vote counts).') + (v.want == 'right' ? ' A reversal takes back what anyone made on this clue afterwards, and the board goes to ' + (isTarget ? 'you' : esc(who)) + '.' : '') + '</p>';
        let body;
        if (v.verdict) {
            let tally = selfCon ? '' : ' <span class="jp-note">(' + v.yes + ' of ' + v.of + ' for)</span>';
            body = '<p class="jp-vote-result ' + (v.verdict == 'stands' ? 'jp-note' : v.verdict == 'right' || v.verdict == 'pause' ? 'jp-correct' : 'jp-incorrect') + '">' +
                (v.verdict == 'stands' ? (v.want == 'pause' ? 'No pause.' : 'The ruling stands.') : v.verdict == 'pause' ? 'Pause granted.' : v.verdict == 'right' ? 'Reversed — ruled right.' : selfCon ? 'Ruled wrong, at ' + (isTarget ? 'your' : 'their') + ' own word.' : 'Reversed — ruled wrong.') + tally + '</p>';
        } else {
            let voters = voteVoters(v), mine = voters.indexOf(me) >= 0;
            let yes = voters.filter(function(id) { return v.ballots[id] === true; }).length, no = voters.filter(function(id) { return v.ballots[id] === false; }).length;
            let waiting = voters.filter(function(id) { return v.ballots[id] == null; }).map(function(id) { return esc(onlineNameOf(id) || '?'); });
            if (mine && v.ballots[me] == null)
                body = '<p class="jp-vote-q">' + (v.want == 'pause' ? 'Pause the game?' : v.want == 'right' ? 'Was ' + esc(who) + ' right?' : 'Should it be ruled wrong?') + '</p>' +
                       '<p><button class="jp-btn jp-vote-yes">Yes <span class="jp-key">y</span></button> <button class="jp-btn jp-secondary jp-vote-no">No <span class="jp-key">n</span></button></p>';
            else
                body = '<p class="jp-note">' + (mine ? 'Your vote is in. ' : '') + (waiting.length ? 'Waiting for ' + joinNatural(waiting) + '…' : 'Counting…') + (yes + no ? ' (so far: ' + yes + ' yes, ' + no + ' no)' : '') + '</p>';
        }
        let panel = showPanel('<h1>' + head + '</h1>' + detail + body + (v.verdict ? '' : rule));
        panel.classList.add('jp-vote-panel');
        panel.dataset.vid = v.vid;
        let y = panel.querySelector('.jp-vote-yes'), n = panel.querySelector('.jp-vote-no');
        if (y) y.onclick = function() { castBallot(v, true); };
        if (n) n.onclick = function() { castBallot(v, false); };
        setHint('');
    }
    // Paused for everyone: the host waits for anyone's Resume; the others for the host's word.
    function runPausedPanel(by, tok, host, id) {
        return new Promise(function(resolve) {
            let panel = showPanel('<h1>Paused</h1><p>' + esc(by) + ' asked for a pause. The game goes on when anyone resumes it.</p><p><button class="jp-btn jp-resume-online">Resume</button></p>');
            panel.classList.add('jp-vote-panel');
            panel.querySelector('.jp-resume-online').onclick = function() { if (host) { if (G.online.resumeWaiter) G.online.resumeWaiter(id); } else JPOnline.send('resume', { id: id }); panel.querySelector('.jp-resume-online').disabled = true; };
            let finished = false;
            G.online.resumeWaiter = function(rid) { if (finished || (rid != null && rid != id)) return; finished = true; G.online.resumeWaiter = null; resolve(); };
            if (!host) { let pending = JPOnline.drain('resumed', function(q) { return q.id == id; }); if (pending.length) G.online.resumeWaiter(id); }
            else { let pending = JPOnline.drain('resume', function(q) { return q.id == id; }); if (pending.length) G.online.resumeWaiter(id); }
            let guard = setInterval(function() { if (finished || !alive(tok)) { clearInterval(guard); if (!finished) { finished = true; G.online.resumeWaiter = null; resolve(); } } }, 500);
            setHint('');
        });
    }
    function showLastCallPanel(until) {
        let offers = voteCallable();
        let panel = showPanel('<h1>Last call</h1><p>A vote on the Final Jeopardy! rulings? Then it\'s over.</p>' +
            (offers.length ? '<p>' + offers.map(function(x) { return '<button class="jp-btn jp-secondary jp-call" data-call="vote" data-vid="' + esc(voteId(x.rec)) + '">' + offerLabel(x, true) + '</button>'; }).join(' ') + '</p>' : '<p class="jp-note">Nothing of yours to contest.</p>') +
            '<p class="jp-note jp-lastcall-count"></p>');
        panel.classList.add('jp-vote-panel');
        panel.querySelectorAll('button[data-call]').forEach(function(b) { b.onclick = function() { let o = voteCallable().find(function(x) { return voteId(x.rec) == b.dataset.vid; }); if (o) callVote(o); }; });
        let tick = function() { let el = panel.querySelector('.jp-lastcall-count'); if (!el || !el.isConnected) return; let left = Math.max(0, Math.ceil((until - Date.now()) / 1000)); el.textContent = left + '…'; if (left > 0) setTimeout(tick, 250); };
        tick();
        setHint('');
    }

    // ---- coming back to a game after closing or reloading the tab ----------------------
    // The game goes on without a player whose page is gone, and nothing of it is left on their new page.
    // So they ask the host (`rejoin`), who answers between two clues with the whole game as it stands
    // (`state`), and they play from the next clue. Until then their page isn't shown as present, so nobody
    // waits for it. A host with a version that can't do this doesn't say `rejoin` in its presence, and
    // is left alone.
    // The host's tab runs the game, so when the host's page goes, the others wait (HOST_GRACE_MS, as after a lost
    // connection). The host's page keeps the game as it stood before the clue being played; if the host is back in
    // time and everyone's version knows how, all of them go on from there. The interrupted clue counts for nobody.
    // Once the wagers of the last round are on, a host who goes ends the game, as before.
    const ROOM_KEY = 'jpLiveRoom', ROOM_KEEP_MS = 1800000;
    // clue (host): the clue that starts now. If the host's page goes away in the middle of it, it counts for nobody.
    function noteRoom(clue, whole) {
        if (!online() || !G.round || G.recorded || G.online.dead) return;
        let mine = hostHere() ? { host: 1, clue: clue || 0, state: gameState('all', 'play') } : { };
        if (hostHere() && !(G.online.between || clue || whole)) return;   // the host's game is kept as it stands between clues
        try { localStorage.setItem(ROOM_KEY, JSON.stringify(Object.assign(mine, { room: G.online.room.id, game: +gameId(), t: Date.now(), names: G.online.names.filter(function(n) { return n != G.online.me; }), lockouts: G.stats.lockouts }))); } catch (e) { }
    }
    function forgetRoom() { try { localStorage.removeItem(ROOM_KEY); } catch (e) { } }
    function keptRoom() {
        let k = null;
        try { k = JSON.parse(localStorage.getItem(ROOM_KEY) || 'null'); } catch (e) { }
        return k && /^[0-9a-f-]{36}$/.test(k.room) && +k.game > 0 && Date.now() - k.t < ROOM_KEEP_MS ? k : null;
    }
    function keptHere() { let k = keptRoom(); return !!k && k.game == +gameId() && onlineAvailable(); }
    function keptNames(k) { return joinNatural((Array.isArray(k.names) ? k.names : [ ]).slice(0, 2).map(function(n) { return '<b>' + esc(String(n).slice(0, 40)) + '</b>'; })) || 'someone'; }
    function backInBanner() {
        let k = keptRoom();
        return k && onlineAvailable() ? '<div class="jp-challenge">You were in an online game with ' + keptNames(k) + '. <button class="jp-btn jp-small jp-get-back">Get back in</button></div>' : '';
    }
    function getBackIn() {
        let k = keptRoom();
        if (!k) { leaveOnline(); showSetup(); return; }
        if (k.game == +gameId()) comeBack(k); else goToRoom(k.game, k.room);
    }
    // Out of the room, back to the settings and players of this computer.
    function leaveOnline() {
        if (online() && G.online.unsub) G.online.unsub();
        JPOnline.disconnect(); G.online = null; loadSettings(); G.humans = humanNames(); G.scores = { };
        for (let n of allPlayers()) G.scores[n] = 0;
        renderPodiums();
    }
    // The page opened again. One click first: Chrome lets a new page make sound only after one.
    function showBackIn(k) {
        runToken++;
        setHeader('', gameTitle(), '');
        let panel = showPanel('<h1>Your online game</h1><p>You were playing with ' + keptNames(k) + '. ' + (k.host ? 'The game runs on your computer, so they\'re waiting for you, but not for long.' : 'If they\'re still at it, you come in at the next clue, with your money.') + '</p>' +
            '<p><button class="jp-btn jp-get-back">Get back in</button> <button class="jp-btn jp-secondary jp-cancel">Not now</button></p>');
        panel.querySelector('.jp-get-back').onclick = function() { comeBack(k); };
        panel.querySelector('.jp-cancel').onclick = function() { showSetup(); };
        panel.querySelector('.jp-get-back').focus({ preventScroll: true });
        setHint('');
    }
    async function comeBack(k) {
        let tok = ++runToken;
        JPOnline.disconnect(); G.online = null; G.round = ''; G.recorded = null;
        setHeader('', gameTitle(), '');
        let panel = showPanel('<h1>Getting back in</h1><p class="jp-online-status" role="status">Looking for your game…</p><p><button class="jp-btn jp-secondary jp-cancel">Not now</button></p>');
        let say = function(t) { panel.querySelector('.jp-online-status').innerHTML = t; };
        let out = function() { runToken++; leaveOnline(); showSetup(); };
        panel.querySelector('.jp-cancel').onclick = out;
        setHint('');
        // It can't be done: say why. again: it may work in a moment; otherwise the game is over for this player.
        let stop = function(why, again) {
            runToken++; leaveOnline(); if (!again) forgetRoom();
            let p = showPanel('<h1>' + (again ? 'Not in yet' : 'That game is over for you') + '</h1><p>' + why + '</p><p>' + (again ? '<button class="jp-btn jp-get-back">Try again</button> ' : '') + '<button class="jp-btn jp-secondary jp-cancel">Back</button></p>');
            if (again) p.querySelector('.jp-get-back').onclick = function() { comeBack(k); };
            p.querySelector('.jp-cancel').onclick = function() { showSetup(); };
        };
        await JPOnline.init();
        if (!alive(tok)) return;
        if (!JPOnline.signedIn) { showOnlineSignIn(function() { comeBack(k); }, 'Sign in to get back into your game.'); return; }
        let st = null, failed = false;
        try { st = await JPOnline.roomState(k.room); } catch (e) { failed = true; }
        if (!alive(tok)) return;
        if (failed) { stop('The online service didn\'t answer.', true); return; }
        if (!st || !st.room || st.room.status != 'playing') { stop('It has finished, or it was called off.'); return; }
        if (st.room.host == JPOnline.user.id && !(k.host && k.state)) { stop('It ran in the tab you closed, so it ended there. Nothing is scored.'); return; }
        setUpRoom(st);
        let o = G.online, host = '<b>' + esc(onlineNameOf(o.hostId) || 'The host') + '</b>';
        let until = async function(ok, ms) { let end = Date.now() + ms; while (alive(tok) && !ok() && Date.now() < end) await new Promise(function(r) { setTimeout(r, 250); }); return alive(tok) && ok(); };
        try { await JPOnline.connect(o.room.id, o.hostId, onlinePresence, { quiet: true, deadlineMs: 60000 }); }
        catch (e) { if (alive(tok)) stop('The online service didn\'t answer.', true); return; }
        if (!alive(tok)) return;
        if (hostHere()) { await hostComesBack(k, tok, stop, until, say); return; }
        if (!(await until(function() { return JPOnline.isPresent(o.hostId); }, 20000))) { if (alive(tok)) stop(host + ' isn\'t there, and the game runs on their computer.', true); return; }
        if (!(JPOnline.presence()[o.hostId] || { }).rejoin) { stop(host + ' has an older version of J-Play Live, which can\'t bring players back in.'); return; }
        // This player is still there: the old tab is open, or the service hasn't noticed yet that it's gone.
        if (JPOnline.isPresent(o.myId)) {
            say('Your game may still be open in another tab. Close it there, and you\'re let in here.');
            if (!(await until(function() { return !JPOnline.isPresent(o.myId); }, 120000))) { if (alive(tok)) stop('Your game is still open in another tab. Play on there, or close it and try again.', true); return; }
        }
        say('Getting ready…');
        await JPOnline.syncClock();
        if (!alive(tok)) return;
        await voicesReady(tok);
        if (!alive(tok)) return;
        if (!panel.isConnected) { panel = showPanel('<h1>Getting back in</h1><p class="jp-online-status" role="status"></p><p><button class="jp-btn jp-secondary jp-cancel">Not now</button></p>'); panel.querySelector('.jp-cancel').onclick = out; }
        say('You\'re in from the next clue. The others are finishing this one.');
        let s = null, awaySince = 0;
        while (!s) {
            JPOnline.send('rejoin', { });
            s = await JPOnline.waitFor('state', function(p) { return p.to == o.myId || p.to == 'all'; }, 8000);
            if (!alive(tok)) return;
            awaySince = s || JPOnline.isPresent(o.hostId) ? 0 : awaySince || Date.now();
            if (awaySince && Date.now() - awaySince > HOST_GRACE_MS) { stop(host + ' dropped off, and the game runs on their computer.', true); return; }
        }
        if (s.stage == 'over') { stop('It finished while you were away.'); return; }
        if (s.stage == 'left') { stop('You left it.'); return; }
        // Nothing may come between the next lines: they take the game over at one moment.
        JPOnline.dealtWith(o.hostId, s.n);
        followRoom();
        if (s.stage == 'play') JPOnline.arrive();        // from now on the others count on this player
        await startGame(stateOf(s, k));
    }

    // The host's own way back: the others are waiting where the game stopped, and go on from what this page kept.
    async function hostComesBack(k, tok, stop, until, say) {
        let o = G.online, others = function() { return o.players.filter(function(p) { return p.user_id != o.myId && JPOnline.isPresent(p.user_id); }); };
        if (!(await until(function() { return others().length > 0; }, 15000))) { if (alive(tok)) stop('Nobody else is there any more. Nothing is scored.'); return; }
        await new Promise(function(r) { setTimeout(r, 300); });
        if (!alive(tok)) return;
        let old = others().find(function(p) { return !(JPOnline.presence()[p.user_id] || { }).rejoin; });
        if (old) { stop('<b>' + esc(onlineNameOf(old.user_id)) + '</b> has an older version of J-Play Live, which can\'t wait for a host who comes back. Nothing is scored.'); return; }
        if (JPOnline.isPresent(o.myId)) {
            say('Your game may still be open in another tab. Close it there, and it goes on here.');
            if (!(await until(function() { return !JPOnline.isPresent(o.myId); }, 120000))) { if (alive(tok)) stop('Your game is still open in another tab. Play on there.', true); return; }
        }
        say('Getting ready…');
        await voicesReady(tok);
        if (!alive(tok)) return;
        let st = null;
        try { st = await JPOnline.roomState(k.room); } catch (e) { }
        if (!alive(tok)) return;
        if (!st || !st.room || st.room.status != 'playing' || !others().length) { stop('The others waited, and then the game was called off. Nothing is scored.'); return; }
        let s = JPOnline.cleanMessage(Object.assign({ }, k.state, { t: 'state', from: o.myId, to: 'all' })), now = { };
        if (!s) { stop('It couldn\'t be picked up again. Nothing is scored.'); return; }
        if (k.clue >= 1 && k.clue <= 60 && s.played.indexOf(k.clue) < 0) { s.played.push(k.clue); s.last = k.clue; }
        s.cseq = (s.cseq || 0) + 1; s.iseq = (s.iseq || 0) + 1; s.sseq = (s.sseq || 0) + 1;       // past anything sent since it was kept
        for (let f in s) if (f != 't' && f != 'from' && f != 'n' && f != 'ts') now[f] = s[f];
        followRoom();
        JPOnline.send('state', now);
        JPOnline.arrive();
        await startGame(stateOf(s, k));
    }
    // The others, when the host is back: everything on the screen is dropped, and the game goes on from the host's word.
    function hostBackSync() {
        return JPOnline.on('state', function(s) {
            if (s.to != 'all' || s.from != G.online.hostId || hostHere() || !G.round || G.recorded || G.online.dead) return;
            s.used = true;
            runToken++;
            JPOnline.dropWaits();
            JPOnline.dealtWith(s.from, s.n);
            handlers = { buzz: null, override: null, cont: null, pick: null, submit: null, inputBuzz: null };
            JPAudio.stopSpeaking(); JPAudio.stopLoop();
            Object.assign(G.online, { interlude: null, resumeWaiter: null, localBuzz: false });
            G.current = null;
            clearOuts(); clearPodiumLines(); showAnswerStrip(false); clearTimer();
            let from = stateOf(s, { lockouts: G.stats.lockouts });
            setTimeout(function() { if (online() && !G.online.dead) { startGame(from); playerNote('<b>' + esc(onlineNameOf(G.online.hostId) || 'The host') + '</b> is back. The game goes on; the clue that was on counts for nobody.'); } }, 0);
        });
    }

    // ---- the host's side ----
    function rejoinListener() {
        return JPOnline.on('rejoin', function(p) {
            p.used = true;
            if (!online() || !hostHere() || !G.round || !onlineNameOf(p.from) || p.from == G.online.myId) return;
            (G.online.back || (G.online.back = { }))[p.from] = true;
            answerRejoins();
            let w = G.online.waitingOn;
            if (w && w.id == p.from) w.skip();
            let vote = G.online.interlude && G.online.interlude.vote;      // nor for their vote
            if (vote && !vote.verdict && vote.ballots[p.from] == null) { (vote.away || (vote.away = { }))[p.from] = true; decideVote(vote, false); }
        });
    }
    // Answers whoever asked, if this is a moment when the game can be handed over: between clues with no vote or
    // pause going on, or before the last wagers. (G.online.between; otherwise the next such moment does it.)
    function answerRejoins() {
        let o = G.online, stage = o.reported ? 'over' : o.between ? 'play' : G.round == 'FJ' ? 'wait' : '';
        for (let id in o.back || { }) {
            let now = o.left && o.left[onlineNameOf(id)] ? 'left' : stage;
            if (!now) continue;
            delete o.back[id];
            sendState(id, now);
        }
    }
    function sendState(id, stage) { JPOnline.send('state', gameState(id, stage)); }
    function gameState(id, stage) {
        let names = allPlayers(), o = G.online, hs = { };
        for (let n of humans()) hs[n] = { b: ((G.hstats || { })[n] || { }).buzzWins || 0, s: ((G.hstats || { })[n] || { }).sweeps || 0 };
        return { to: id, stage: stage, round: G.round, control: G.control, scores: G.scores, played: Object.keys(G.played).map(Number), last: o.lastClueNum,
            sseq: o.scoresSeq, cseq: o.clueSeq, iseq: o.interludeSeq, names: names, hs: hs, voted: Object.keys(votes()),
            recs: (G.results || [ ]).filter(function(r) { return r.kind != 'fj'; }).map(function(r) { return { id: r.id, k: r.kind, n: r.num, w: r.who, a: r.amount, o: r.outcome, s: String(r.said || '').slice(0, 80) }; }),
            crecs: (G.cresults || [ ]).map(function(r) { return { w: r.who, n: r.num, y: !!r.right, d: !!r.dd }; }),
            traj: (G.trajectory || [ ]).filter(function(t) { return t.num; }).map(function(t) { return [ t.num ].concat(names.map(function(n) { return t.scores[n] || 0; })); }) };
    }
    // The game out of the host's `state`, as startGame() takes it. The clues' own texts come from this page.
    function stateOf(s, k) {
        let names = allPlayers(), known = function(w) { return names.indexOf(w) >= 0; }, real = function(n) { return n >= 1 && n <= 60 && !!clues[n] && !!clues[n].id; };
        let info = { }, of = function(n) { return info[n] || (info[n] = clueInfo(n)); }, played = { }, scores = { }, hstats = { }, votesHeld = { };
        for (let n of s.played || [ ]) if (real(n)) played[n] = true;
        for (let n of names) { let v = (s.scores || { })[n]; scores[n] = Math.round(v) || 0; let x = (s.hs || { })[n] || { }; if (isHuman(n)) hstats[n] = { buzzWins: x.b || 0, sweeps: x.s || 0, lockouts: isMe(n) ? +k.lockouts || 0 : 0 }; }
        let results = (s.recs || [ ]).filter(function(r) { return real(r.n) && known(r.w) && (r.k == 'clue' || r.k == 'dd') && /^(right|wrong|none)$/.test(r.o); }).map(function(r) {
            let c = of(r.n), a = Math.round(r.a) || 0;
            return { id: r.id, kind: r.k, num: r.n, round: roundOf(r.n), category: c.category.name, value: c.value, amount: a, who: r.w, said: r.s || '', correct: JPJudge.stripHtml(c.correct), outcome: r.o, applied: r.o == 'right' ? a : r.o == 'wrong' ? -a : 0 };
        });
        let count = function(o) { return results.filter(function(r) { return r.outcome == o; }).length; };
        for (let v of s.voted || [ ]) votesHeld[v] = { vid: v, verdict: 'stands', ballots: { }, yes: 0, no: 0 };      // held already: not again
        let cols = s.names || [ ], round = /^(J|DJ|FJ)$/.test(s.round) ? s.round : 'J';
        return { wait: s.stage == 'wait', champ: null, round: round, control: known(s.control) ? s.control : names[0], scores: scores, played: played, results: results, hstats: hstats,
            cresults: (s.crecs || [ ]).filter(function(r) { return real(r.n) && known(r.w); }).map(function(r) { return { who: r.w, num: r.n, right: !!r.y, value: of(r.n).value, dd: !!r.d }; }),
            trajectory: (s.traj || [ ]).filter(function(t) { return real(t[0]); }).map(function(t) { let c = of(t[0]), sc = { }; for (let n of names) sc[n] = +t[cols.indexOf(n) + 1] || 0; return { num: t[0], round: roundOf(t[0]), label: c.category.name + ' ' + money(c.value) + (c.dd ? ' (DD)' : ''), scores: sc }; }),
            stats: { buzzWins: humans().reduce(function(a, n) { return a + hstats[n].buzzWins; }, 0), buzzLost: 0, lockouts: +k.lockouts || 0, answered: results.length, correct: count('right'), wrong: count('wrong'), clues: Object.keys(played).length },
            online: { votes: votesHeld, lastClueNum: s.last == null ? null : s.last, lastScoresSeq: s.sseq, scoresSeq: s.sseq || 0, clueSeq: s.cseq || 0, interludeSeq: s.iseq || 0, lateToFinal: round == 'FJ' } };
    }

    // ---- getting into a game -------------------------------------------------------
    // The room is known (a match from the queue, or a lobby the host started):
    // everyone lands on the game's page with #jplive-room=<id>, joins the
    // channel, and the host starts the game once everyone is there.
    async function onlineLanding(roomId) {
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
        await JPOnline.init();
        let st = null;
        if (JPOnline.signedIn) { try { st = await JPOnline.roomState(roomId); } catch (e) { } }
        if (!document.getElementById('live_btn') && st && st.room && st.room.archive_game_id == +gameId()) {
            // Not a playable page (the archive has no such game, or no board): the host picks another game.
            if (st.room.host == JPOnline.user.id && st.room.mode != 'custom') {
                try { let g = await JPOnline.reroll(roomId); location.href = 'showgame.php?game_id=' + g + '#jplive-room=' + roomId; } catch (e) { }
            } else {
                for (let i = 0; i < 40; i++) { await new Promise(function(r) { setTimeout(r, 3000); }); try { let s2 = await JPOnline.roomState(roomId); if (s2 && s2.room.archive_game_id != st.room.archive_game_id) { location.href = 'showgame.php?game_id=' + s2.room.archive_game_id + '#jplive-room=' + roomId; return; } } catch (e) { } }
            }
            return;
        }
        if (!document.getElementById('live_btn')) return;
        startLiveGame();
        if (!JPOnline.signedIn) { showOnlineSignIn(function() { onlineLanding(roomId); }, 'This is an online game. Sign in to join it.'); return; }
        if (!st || !st.room) { showPanel('<h1>No such game</h1><p>This game\'s room is gone (or you are not one of its players).</p><p><button class="jp-btn jp-cancel">Back</button></p>').querySelector('.jp-cancel').onclick = function() { showSetup(); }; return; }
        if (st.room.archive_game_id != +gameId()) { location.href = 'showgame.php?game_id=' + st.room.archive_game_id + '#jplive-room=' + roomId; return; }
        if (st.room.status == 'abandoned' && st.room.mode != 'custom') { showQueue(st.room.mode, SAID_NO); return; }   // someone said no while this page loaded
        if (st.room.status == 'done' || st.room.status == 'abandoned') { showPanel('<h1>That game is over</h1><p>This room has already finished.</p><p><button class="jp-btn jp-cancel">Back</button></p>').querySelector('.jp-cancel').onclick = function() { showSetup(); }; return; }
        let kept = keptRoom();
        if (st.room.status == 'playing' && kept && kept.room == roomId) { showBackIn(kept, st); return; }
        await showOnlineWaiting(st);
    }
    // A match that never got going (someone said no, or never arrived): straight back in line.
    const SAID_NO = 'One of the players couldn\'t make it, so that match is off. You\'re back in line.';
    const NEVER_CAME = 'A player never arrived, so that match is off. You\'re back in line.';
    function matchOff(room, why) {
        if (!online() || G.online.room.id != room.id || G.round) return;
        if (G.online.unsub) G.online.unsub();
        JPOnline.disconnect(); G.online = null; loadSettings();
        G.humans = humanNames(); G.scores = { }; for (let n of allPlayers()) G.scores[n] = 0; renderPodiums();
        showQueue(room.mode, why);
    }
    async function watchMatchOff(room, tok) {
        let t0 = Date.now(), hostSeen = false;
        while (alive(tok) && online() && !G.round) {
            await new Promise(function(r) { setTimeout(r, 4000); });
            if (!alive(tok) || !online() || G.round) return;
            hostSeen = hostSeen || hostHere() || JPOnline.isPresent(room.host);
            let st = null; try { st = await JPOnline.roomState(room.id); } catch (e) { }
            if (!alive(tok) || !online() || G.round) return;
            if (st && st.room && st.room.status == 'abandoned') { matchOff(room, SAID_NO); return; }
            if (!hostSeen && Date.now() - t0 > 60000) { try { await JPOnline.abandonRoom(room.id); } catch (e) { } matchOff(room, NEVER_CAME); return; }
        }
    }
    // Sets the game up (players, settings) so the podiums show who's coming.
    function setUpRoom(st) {
        let room = st.room;
        loadSettings();
        let overlay = room.mode == 'custom' ? Object.assign({ }, room.settings || { }) : Object.assign({ }, ONLINE_MATCH_SETTINGS);
        for (let k of ROOM_SETTING_KEYS) { let v = roomSetting(k, overlay[k]); if (v !== undefined) S[k] = v; }
        S.answerMode = S.micMode == 'off' ? 'typed' : 'speech';
        let taken = archiveNames(), byId = { }, byName = { }, names = [ ];
        for (let p of st.players) { let nm = p.name; while (taken.indexOf(nm) >= 0 || names.indexOf(nm) >= 0) nm += ' 2'; names.push(nm); byId[p.user_id] = nm; byName[nm] = p.user_id; }
        G.online = { room: room, players: st.players, mode: room.mode, hostId: room.host, host: room.host == JPOnline.user.id, me: byId[JPOnline.user.id], myId: JPOnline.user.id, byId: byId, byName: byName, names: names, attempt: 0, gone: { }, overlay: overlay };
        G.humans = names; G.scores = { }; for (let n of allPlayers()) G.scores[n] = 0; renderPodiums();
    }
    // Listens to what the others send between the moments the game itself waits for something.
    function followRoom() {
        let offs = [ onlineScoresSync(), onlineVoteSync(), onlineLeaving(), hostBackSync() ];
        JPOnline.onLine(ownLine);
        G.online.unsub = function() { offs.forEach(function(f) { f(); }); };
    }
    async function showOnlineWaiting(st) {
        let room = st.room, tok = ++runToken;
        setHeader(modeLabel(room.mode), gameTitle(), '');
        let panel = showPanel('<h1>' + esc(modeLabel(room.mode)) + '</h1><p class="jp-online-status">Joining the game…</p><div class="jp-online-players"></div><p><button class="jp-btn jp-secondary jp-cancel">Leave</button></p>');
        panel.querySelector('.jp-cancel').onclick = function() { JPOnline.disconnect(); try { if (room.host == JPOnline.user.id && room.mode != 'custom') JPOnline.abandonRoom(room.id); else JPOnline.leaveRoom(room.id); } catch (e) { } G.online = null; loadSettings(); showSetup(); };
        setUpRoom(st);
        let byId = G.online.byId;
        let players = function(present) {
            return '<table class="jp-standings jp-inline">' + st.players.map(function(p) { let here = present && present[p.user_id]; return '<tr><td>' + esc(byId[p.user_id]) + (p.user_id == room.host ? ' <span class="jp-note">(host)</span>' : '') + (p.user_id == JPOnline.user.id ? ' <span class="jp-note">(you)</span>' : '') + '</td><td>' + (here ? '<span class="jp-plus">here</span>' : '<span class="jp-note">not yet…</span>') + '</td></tr>'; }).join('') + '</table>';
        };
        // The realtime service can take a minute or more to come up when nobody has used it for
        // days; connect() keeps trying for a while rather than sending everyone back to the lobby.
        try {
            await JPOnline.connect(room.id, room.host, function(present) { onlinePresence(present); let pl = panel.querySelector('.jp-online-players'); if (pl && pl.isConnected) pl.innerHTML = players(present); },
                { onRetry: function(n) { let s = panel.querySelector('.jp-online-status'); if (s) s.textContent = 'The game service is waking up — trying again (' + n + ')…'; } });
        } catch (e) {
            if (!alive(tok)) return;
            panel.querySelector('.jp-online-status').innerHTML = 'Could not join the game: ' + esc(e.message) + '. <button class="jp-btn jp-secondary jp-try-again">Try again</button>';
            panel.querySelector('.jp-try-again').onclick = function() { showOnlineWaiting(st); };
            return;
        }
        if (!alive(tok)) return;
        if (document.hidden) callAttention('Your match is starting');
        if (room.mode != 'custom') watchMatchOff(room, tok);
        panel.querySelector('.jp-online-status').innerHTML = hostHere() ? 'Waiting for everyone to arrive. The game starts on its own when they have.' : 'Waiting for the host to start the game…';
        panel.querySelector('.jp-online-players').innerHTML = players(JPOnline.presence());
        followRoom();
        // Listening before the clocks are compared: the host starts counting as soon as everyone is here.
        let offC = JPOnline.on('countdown', function(p) { let s = panel.querySelector('.jp-online-status'); if (s && s.isConnected) s.innerHTML = 'Everyone\'s here. Starting' + (+p.left > 0 ? ' in ' + (+p.left) : '') + '…'; });
        await JPOnline.syncClock();
        let all = st.players.map(function(p) { return p.user_id; });
        if (hostHere()) {
            let deadline = Date.now() + (room.mode == 'custom' ? 120000 : 75000);
            while (alive(tok) && Date.now() < deadline && !all.every(function(id) { return JPOnline.isPresent(id); })) await new Promise(function(r) { setTimeout(r, 500); });
            if (!alive(tok)) return;
            let missing = all.filter(function(id) { return !JPOnline.isPresent(id); });
            // A ranked match needs everyone; an unrated one, somebody besides the host.
            if (room.mode != 'custom' && missing.length && (room.mode == 'ranked' || missing.length >= all.length - 1)) {
                try { await JPOnline.abandonRoom(room.id); } catch (e) { }
                JPOnline.send('abort', { reason: NEVER_CAME });
                matchOff(room, NEVER_CAME);
                return;
            }
            for (let i = 3; i > 0; i--) { panel.querySelector('.jp-online-status').innerHTML = 'Everyone\'s here. Starting in ' + i + '…'; JPOnline.send('countdown', { left: i }); await new Promise(function(r) { setTimeout(r, 1000); }); if (!alive(tok)) return; }
            JPOnline.send('start', { at: JPOnline.hostNow() });
            startGame();
        } else {
            let ev = await Promise.race([ JPOnline.waitFor('start', null, 600000), JPOnline.waitFor('abort', null, 600000) ]);
            offC();
            if (!alive(tok)) return;
            if (!ev) { onlineLost('The host never started the game.'); return; }
            if (ev.t == 'abort') { if (room.mode != 'custom') matchOff(room, NEVER_CAME); else onlineLost(ev.reason); return; }
            startGame();
        }
    }

    // ---- the account box and the online menu on the setup screen ------------------
    function accountBox() {
        if (!onlineAvailable()) return '';
        if (!JPOnline.signedIn) {
            return '<div class="jp-online-box"><div class="jp-q-label">Online, on this same board</div>' +
                '<div class="jp-online-row"><button class="jp-btn jp-secondary jp-invite-new">Invite a friend</button> <button class="jp-btn jp-secondary jp-match-new">Find a match</button></div>' +
                '<p class="jp-note">You each need a free account. <a href="#" class="jp-link jp-signin">Sign in</a></p><div class="jp-hour-slot jp-brief"></div></div>';
        }
        let p = JPOnline.profile || { name: '?' };
        let rated = p.ranked_games ? ', rating <b>' + (+p.elo || 0) + '</b> after ' + (+p.ranked_games || 0) + ' ranked game' + (p.ranked_games == 1 ? '' : 's') : '';
        return '<div class="jp-online-box"><div class="jp-q-label">Online, on this same board</div>' +
            '<div class="jp-online-row"><button class="jp-btn jp-secondary jp-lobby">Invite a friend</button> <span class="jp-join-wrap"><input type="text" class="jp-join-code" placeholder="or a code" aria-label="Lobby code" maxlength="6"> <button class="jp-btn jp-secondary jp-join">Join</button></span></div>' +
            '<div class="jp-q-label">Find a match</div><div class="jp-online-row"><button class="jp-btn jp-secondary jp-unrated" title="Nothing counts but bragging rights">Unrated</button> <button class="jp-btn jp-secondary jp-ranked" title="Three players; your rating moves">Ranked</button></div>' +
            '<p class="jp-queue-now" hidden></p><div class="jp-saved" hidden></div><div class="jp-hour-slot jp-brief"></div>' +
            '<div class="jp-note jp-acct-line"><b>' + esc(p.name) + '</b>' + rated + '<br><a href="#" class="jp-link jp-leaderboard">Leaderboard</a> <a href="#" class="jp-link jp-signout">Sign out</a> <a href="#" class="jp-link jp-delete-acct" title="Remove the account and everything kept with it">Delete account</a></div></div>';
    }
    function bindAccountBox(panel, back) {
        let q = function(sel) { return panel.querySelector(sel); };
        let b;
        panel.querySelectorAll('.jp-online-box a[href="#"]').forEach(function(a) { a.addEventListener('click', function(e) { e.preventDefault(); }); });
        if ((b = q('.jp-signin'))) b.onclick = function() { showOnlineSignIn(back, null, 'in'); };
        // Someone new says what they want first; the account comes on the way there, not before.
        if ((b = q('.jp-invite-new'))) b.onclick = function() { showOnlineSignIn(back, 'Then you get a link to send your friend.', 'up', openLobby); };
        if ((b = q('.jp-match-new'))) b.onclick = function() { showOnlineSignIn(back, 'Then we look for other players.', 'up', function() { showQueue('unrated'); }); };
        if ((b = q('.jp-signout'))) b.onclick = async function() { await JPOnline.signOut(); back(); };
        if ((b = q('.jp-delete-acct'))) b.onclick = async function() { if (!confirm('Delete your account? Your name, results and ratings on the service are removed for good. (The games saved on this computer stay.)')) return; try { await JPOnline.deleteAccount(); } catch (e) { alert(e.message); } back(); };
        if ((b = q('.jp-ranked'))) b.onclick = function() { showQueue('ranked'); };
        if ((b = q('.jp-unrated'))) b.onclick = function() { showQueue('unrated'); };
        if ((b = q('.jp-lobby'))) b.onclick = openLobby;
        if ((b = q('.jp-join'))) b.onclick = async function() { let code = (q('.jp-join-code').value || '').trim().toUpperCase(); if (code.length < 4) { q('.jp-join-code').focus(); return; } try { let st = await JPOnline.joinRoom(code); showLobby(st); } catch (e) { alert(e.message); } };
        let jc = q('.jp-join-code');
        if (jc) jc.addEventListener('keydown', function(e) { if (e.key == 'Enter') { e.preventDefault(); q('.jp-join').click(); } e.stopPropagation(); });
        if ((b = q('.jp-leaderboard'))) b.onclick = function() { showLeaderboard(back); };
    }
    async function openLobby() {
        try { showLobby(await JPOnline.createRoom(+gameId(), roomSettingsFromS())); } catch (e) { alert('Could not create the lobby: ' + e.message); showSetup(); }
    }
    // mode: 'in' | 'up'. back: the Back button; then: where to go once signed in, if that's elsewhere.
    function showOnlineSignIn(back, note, mode, then) {
        mode = mode || 'in';
        let panel = showPanel('<h1>' + (mode == 'up' ? 'Create a free account' : 'Sign in') + '</h1>' + (note ? '<p>' + esc(note) + '</p>' : '') +
            '<div class="jp-form-col">' +
            (mode == 'up' ? '<label>Display name <input class="jp-acct-name" maxlength="20" placeholder="what the others see"></label>' : '') +
            '<label>Email <input class="jp-acct-email" type="email" autocomplete="email"></label>' +
            '<label>Password <input class="jp-acct-pw" type="password" autocomplete="' + (mode == 'up' ? 'new-password' : 'current-password') + '"></label>' +
            '<div class="jp-acct-err jp-minus"></div>' +
            '<p><button class="jp-btn jp-acct-go">' + (mode == 'up' ? 'Create the account' : 'Sign in') + '</button> <button class="jp-btn jp-secondary jp-acct-swap">' + (mode == 'up' ? 'I have one: sign in' : 'I\'m new: create one') + '</button> <button class="jp-btn jp-secondary jp-cancel" data-esc>Back</button></p>' +
            '<p class="jp-note">' + (mode == 'up' ? 'Your name shows to other players and on the leaderboard. Your email is only for signing in; nothing is sent to it.' : '') + ' Your scores and the games you\'ve played are kept with the account, so a match never gives you a game you know.</p></div>');
        let q = function(sel) { return panel.querySelector(sel); };
        let go = async function() {
            let err = q('.jp-acct-err'); err.textContent = '';
            let email = q('.jp-acct-email').value.trim(), pw = q('.jp-acct-pw').value;
            let miss = mode == 'up' && !q('.jp-acct-name').value.trim() ? [ '.jp-acct-name', 'Choose a display name.' ] : !/^\S+@\S+\.\S+$/.test(email) ? [ '.jp-acct-email', 'Enter your email address.' ] : !pw ? [ '.jp-acct-pw', 'Enter a password.' ] : null;
            if (miss) { err.textContent = miss[1]; q(miss[0]).focus(); return; }
            q('.jp-acct-go').disabled = true;
            try {
                if (mode == 'up') await JPOnline.signUp(email, pw, q('.jp-acct-name').value.trim());
                else await JPOnline.signIn(email, pw);
                await syncOnline();
                (then || back)();
            } catch (e) { err.textContent = /failed to fetch|networkerror|load failed/i.test(e.message) ? 'Can\'t reach the online service. Check your connection and try again.' : e.message; q('.jp-acct-go').disabled = false; }
        };
        q('.jp-acct-go').onclick = go;
        panel.querySelectorAll('input').forEach(function(inp) { inp.addEventListener('keydown', function(e) { if (e.key == 'Enter') { e.preventDefault(); go(); } e.stopPropagation(); }); });
        q('.jp-acct-swap').onclick = function() { showOnlineSignIn(back, note, mode == 'up' ? 'in' : 'up', then); };
        q('.jp-cancel').onclick = back;
        setTimeout(function() { let f = q(mode == 'up' ? '.jp-acct-name' : '.jp-acct-email'); if (f && !panel.contains(document.activeElement)) f.focus(); }, 0);      // unless you're already typing
        setHint('');
    }
    // Your saved games go up to the account; the games you've played anywhere come down.
    async function syncOnline() {
        if (!onlineAvailable() || !JPOnline.signedIn) return;
        try { chrome.storage.local.get([ 'jpLiveMaxGame' ], function(o) { let m = Math.max(+(o && o.jpLiveMaxGame) || 0, +gameId() || 0); if (m) JPOnline.noteMaxGame(m); }); } catch (e) { }
        try {
            let mine = loadScores().filter(function(e) { return entryPlayer(e) == YOU && !e.online; });
            let ids = await JPOnline.syncUp(mine);
            if (typeof JPPlayed !== 'undefined' && ids && ids.length) JPPlayed.importIds(ids);
        } catch (e) { }
    }
    // ---- looking for a match ---------------------------------------------------------
    // The search outlives the panel that started it: you can play this page's game against the
    // archive's contestants meanwhile, and are asked when a match turns up.
    let waiter = null;       // { mode, t0, others, pairAfter, error, stopped, show(), found(st) }
    function startWaiting(mode) {
        if (waiter && waiter.mode == mode && !waiter.error) return waiter;
        stopWaiting(false);
        let w = waiter = { mode: mode, t0: Date.now(), last: 0, asked: 0, others: null, pairAfter: 0, stopped: false, show: null, found: null };
        let busy = false;
        let tick = async function() {
            if (w.stopped || busy || Date.now() - w.last < 2000) return;
            busy = true;
            try {
                // Out of touch for longer than the service waits (a laptop asleep): back in the queue.
                if (!w.last || Date.now() - w.last > 25000) {
                    try { await JPOnline.enqueue(mode); w.error = null; } catch (e) { w.error = e.message; if (w.show) w.show(); if (!w.last) { stopWaiting(false); return; } }
                }
                w.last = Date.now();
                if (w.stopped) { JPOnline.dequeue().catch(function() { }); return; }
                let room = null; try { room = await JPOnline.matchMe(); } catch (e) { }
                if (room && !w.stopped) {
                    let st = null;
                    for (let i = 0; i < 4 && !st; i++) { if (i) await new Promise(function(r) { setTimeout(r, 1500); }); try { st = await JPOnline.roomState(room); } catch (e) { } }      // found is found: a dropped request doesn't lose the match
                    if (w.stopped) return;
                    let found = w.found;
                    stopWaiting();
                    if (st && st.room && found) { callAttention('Match found!'); found(st); }
                    return;
                }
                if (Date.now() - w.asked > 9000) { w.asked = Date.now(); takeOnlineNow(await JPOnline.onlineNow(), w); }
            } finally { busy = false; }
        };
        w.timer = setInterval(function() { if (w.show) w.show(); tick(); }, 1000);
        try { w.port = chrome.runtime.connect({ name: 'queue-beat' }); w.port.onMessage.addListener(tick); } catch (e) { }
        tick();
        return w;
    }
    // The tab is going away. (pagehide alone is too late when Chrome swaps pages between processes.)
    // If it stays after all, the next tick gets back in line.
    for (let ev of [ 'beforeunload', 'pagehide' ]) window.addEventListener(ev, function() { if (waiter && waiter.last > 1) { waiter.last = 1; JPOnline.dequeueNow(); } });
    function stopWaiting(leave) {
        let w = waiter; waiter = null;
        if (w) { w.stopped = true; clearInterval(w.timer); try { if (w.port) w.port.disconnect(); } catch (e) { } }
        waitChip();
        return w && leave !== false ? JPOnline.dequeue().catch(function() { }) : Promise.resolve();
    }
    function takeOnlineNow(now, w) {
        if (!now) return;
        JPOnline.setMatchHour(now.match_hour);
        if (w) { w.others = now.waiting ? +now.waiting[w.mode] || 0 : null; w.pairAfter = w.mode == 'unrated' ? +now.pair_after || 0 : 0; }
    }
    function waited(w) { let s = Math.round((Date.now() - w.t0) / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
    function othersWaiting(n) { return n == null ? '' : n == 0 ? 'Nobody else is waiting yet' : n == 1 ? '1 other person is waiting' : n + ' other people are waiting'; }
    // Someone who has gone to another tab hears it and sees it in the tab's name.
    function callAttention(text) {
        try { JPAudio.play('lights'); } catch (e) { }
        if (!document.hidden) return;
        let was = document.title, on = false, t = setInterval(function() {
            if (!document.hidden) { clearInterval(t); document.title = was; return; }
            on = !on; document.title = on ? '▶ ' + text : was;
        }, 900);
    }
    function showQueue(mode, note) {
        let tok = ++runToken;
        let panel = showPanel('<h1>' + esc(modeLabel(mode)) + '</h1>' + (note ? '<p class="jp-queue-note">' + esc(note) + '</p>' : '') + '<p class="jp-online-status">Looking for other players…</p><p class="jp-note jp-queue-time"></p>' +
            '<div class="jp-queue-ways"><p><button class="jp-btn jp-queue-play">Play this game while you wait</button> <button class="jp-btn jp-secondary jp-queue-lobby">Invite a friend instead</button></p>' +
            '<p class="jp-note">You keep your place in line while you stay on this page. When a match is found, it asks before it interrupts, and this game waits for you in its tab.</p></div>' +
            '<div class="jp-saved" hidden></div><div class="jp-hour-slot"></div>' +
            '<p class="jp-note">' + (mode == 'ranked' ? 'Ranked, three players: your rating moves with your finishing place, and your average Coryat counts.' : 'Unrated: nothing counts but bragging rights.') + '</p>' +
            '<p><button class="jp-btn jp-secondary jp-cancel">Cancel</button></p>');
        let q = function(sel) { return panel.querySelector(sel); };
        let w = startWaiting(mode);
        fillMatchHour(q('.jp-hour-slot'));
        showSavedGames(null, panel);
        w.show = function() {
            waitChip();
            if (!panel.isConnected) return;
            if (w.error) q('.jp-online-status').textContent = 'Could not join the queue: ' + w.error;
            else q('.jp-queue-time').textContent = 'Waiting ' + waited(w) + (w.others == null ? '' : ' · ' + othersWaiting(w.others) + (w.others == 1 && w.pairAfter ? '; the two of you start after ' + w.pairAfter + ' seconds' : ''));
        };
        w.found = function(st) {
            if (!liveActive) return;
            if (panel.isConnected && alive(tok)) { q('.jp-online-status').textContent = 'Match found! Off to the game…'; goToRoom(st.room.archive_game_id, st.room.id); }
            else offerMatch(st);
        };
        w.show();
        q('.jp-cancel').onclick = async function() { await stopWaiting(); showSetup(); };
        q('.jp-queue-play').onclick = function() { startGame(); };
        q('.jp-queue-lobby').onclick = async function() {
            await stopWaiting(); openLobby();
        };
        setHint('');
    }
    // While you play something else: a small sign that you're still in line, in the bottom bar.
    function waitChip() {
        if (!U) return;
        let el = U.root.querySelector('.jp-wait-chip');
        if (!waiter || U.stage.querySelector('.jp-queue-ways')) { if (el) el.remove(); return; }
        if (!el) { el = h('button', 'jp-wait-chip'); el.type = 'button'; U.root.querySelector('.jp-foot').appendChild(el); el.title = 'Still looking for a match. Click to stop looking.'; el.onclick = function() { stopWaiting(); el.blur(); }; }
        el.innerHTML = 'Looking for a match · ' + waited(waiter) + (waiter.others ? ' · ' + waiter.others + ' waiting' : '') + ' <span aria-hidden="true">✕</span>';
    }
    // A match turned up in the middle of another game: that game stops where it is, and the match
    // opens in a tab of its own. The others are waiting, so no answer in 30 seconds means no.
    const OFFER_MS = 30000;
    function offerMatch(st) {
        let paused = !!pauseEl || !!comingBack;                  // paused before this came up: paused after it
        if (pauseEl) closePauseMenu();
        JPClock.pause();
        let el = pauseEl = h('div', 'jp-dialog jp-match-offer'), until = Date.now() + OFFER_MS, answered = false;
        let me = JPOnline.user && JPOnline.user.id, names = st.players.filter(function(p) { return p.user_id != me; }).map(function(p) { return esc(p.name); });
        el.innerHTML = '<div class="jp-panel jp-pause-plain"><h1>Match found!</h1><p><b>' + names.join('</b> and <b>') + '</b> ' + (names.length == 1 ? 'is' : 'are') + ' ready to play. The match opens in a new tab; this game stays paused here.</p>' +
            '<div class="jp-menu-row"><button class="jp-btn jp-offer-join">Join the match</button><button class="jp-btn jp-secondary jp-offer-no">Not now</button></div><p class="jp-note jp-offer-left"></p></div>';
        U.root.appendChild(el);
        let url = new URL('showgame.php?game_id=' + st.room.archive_game_id + '#jplive-room=' + st.room.id, location.href).href;
        let decline = function(close) {
            if (answered) return; answered = true;
            JPOnline.abandonRoom(st.room.id).catch(function() { });     // the others go back in line at once
            if (close && pauseEl === el) { closePauseMenu(); if (paused && G.round && !G.recorded) showPauseMenu(); }
        };
        el.querySelector('.jp-offer-join').onclick = function() {
            answered = true;
            if (!window.open(url, '_blank')) { location.href = url; return; }
            closePauseMenu();
            if (G.round && !G.recorded) showPauseMenu();                 // this game: on hold, with the usual menu
        };
        el.querySelector('.jp-offer-no').onclick = function() { decline(true); };
        (function tick() {
            if (answered) return;
            if (!el.isConnected) { decline(); return; }                 // closed with Esc
            let left = Math.ceil((until - Date.now()) / 1000);
            if (left <= 0) { decline(true); return; }
            el.querySelector('.jp-offer-left').textContent = 'They wait ' + left + ' more second' + (left == 1 ? '' : 's') + '.';
            setTimeout(tick, 250);
        })();
        // Neither button has the focus: Space is on its way down in the middle of a clue, and would press it.
        el.firstChild.tabIndex = -1; setTimeout(function() { el.firstChild.focus({ preventScroll: true }); }, 0);
    }
    // ---- saved games: someone to play at any hour ---------------------------------------
    // panel: the setup screen, for the news (or null); box: where the offer to play one goes.
    async function showSavedGames(panel, box) {
        if (!onlineAvailable() || !JPOnline.signedIn) return;
        let home = await JPOnline.savedHome(); if (!home || !box.isConnected) return;
        let el = box.querySelector('.jp-saved'), open = +home.open || 0, mine = +home.mine || 0;
        if (el && (open || mine)) {
            el.hidden = false;
            el.innerHTML = (open ? '<button class="jp-btn jp-secondary jp-saved-go">Play a saved game</button> <span class="jp-note">' + (open == 1 ? 'One game by another player' : open + ' games by other players') + ' to play against now, nobody has to be online.</span>' : '') +
                (mine && panel ? '<div class="jp-note">' + (mine == 1 ? 'One game of yours is' : mine + ' games of yours are') + ' open to others. <a href="#" class="jp-link jp-saved-stop">Take ' + (mine == 1 ? 'it' : 'them') + ' back</a></div>' : '');
            let go = el.querySelector('.jp-saved-go'), stop = el.querySelector('.jp-saved-stop');
            if (go) go.onclick = async function() {
                go.disabled = true;
                let g = await JPOnline.findSaved();
                if (!g) { go.disabled = false; el.querySelector('.jp-note').textContent = 'None left that you haven\'t played. New ones come in as others finish games.'; return; }
                if (waiter) await stopWaiting();
                saveSettings();
                location.href = 'showgame.php?game_id=' + (+g.game || 1) + '#jplive-saved=' + String(g.id).replace(/[^0-9a-f-]/g, '');
                if (+g.game == +gameId()) location.reload();
            };
            if (stop) stop.onclick = async function(e) { e.preventDefault(); await JPOnline.withdrawGames(); S.offerGames = false; saveSettings(); stop.parentNode.textContent = 'Taken back. Your games are yours alone again.'; };
        }
        if (panel && (home.news || [ ]).length) {
            let n = h('div', 'jp-challenge jp-news');
            n.innerHTML = home.news.slice(0, 3).map(function(x) { let d = x.yours - x.score, them = '<b>' + esc(x.name) + '</b>'; return '<div>' + them + ' played against your game: ' + (d > 0 ? 'you won' : d < 0 ? 'they won' : 'a tie') + ', ' + money(Math.max(x.score, x.yours)) + (d ? ' to ' + money(Math.min(x.score, x.yours)) : '') + '. <a class="jp-link" href="showgame.php?game_id=' + (+x.game) + '">The game</a></div>'; }).join('') + (home.news.length > 3 ? '<div>And ' + (home.news.length - 3) + ' more.</div>' : '');
            panel.querySelector('.jp-setup-main').insertAdjacentElement('afterbegin', n);
        }
    }
    // A game just ended: the player of the saved game hears how it went, and yours can be offered to others.
    async function afterSavedGame() {
        if (G.savedDone || online() || !onlineAvailable()) return;
        G.savedDone = true;
        await JPOnline.init(); if (!JPOnline.signedIn || !G.recorded) return;
        if (challenge && challenge.id && G.ghost) JPOnline.finishSaved(challenge.id, G.scores[YOU], G.scores[G.ghost.name]);
        let run = G.short ? null : myRun(); if (!run || S.offerGames === false) return;      // the service keeps whole games
        if (S.offerGames) { JPOnline.offerGame(+gameId(), run, G.scores[YOU]); return; }
        if (!(await JPOnline.savedHome())) return;
        let row = U.stage.querySelector('.jp-chal-row'); if (!row) return;
        let ask = h('div', 'jp-offer');
        ask.innerHTML = 'Let other players play against this game, and the ones you finish from now on? They see your name, your score and which clues you got. <button class="jp-btn jp-offer-yes">Yes</button> <button class="jp-btn jp-secondary jp-offer-not">No</button>';
        row.insertAdjacentElement('afterend', ask);
        ask.querySelector('.jp-offer-yes').onclick = async function() { S.offerGames = true; saveSettings(); await JPOnline.offerGame(+gameId(), myRun() || run, G.scores[YOU]); ask.textContent = 'Done. You\'ll hear on the first screen when someone takes it on.'; };
        ask.querySelector('.jp-offer-not').onclick = function() { S.offerGames = false; saveSettings(); ask.remove(); };
    }
    // ---- the weekly match hour, in the player's own time ------------------------------
    function fillMatchHour(slot) {
        if (!slot) return;
        let m = JPOnline.matchHour(); if (!m) return;
        let at = function(t) { return new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }, d = new Date(m.start), hrs = (m.start - Date.now()) / 3600000;
        let when = d.toDateString() == new Date().toDateString() ? 'today' : d.toLocaleDateString(undefined, { weekday: 'long' }) + (hrs > 144 ? ', ' + d.toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : '');
        if (slot.classList.contains('jp-brief')) { slot.innerHTML = '<p class="jp-note">' + (m.on ? '<b>Match hour is on now</b>, until ' + esc(at(m.end)) + '.' : 'Best time for a match: ' + esc(when) + ' at ' + esc(at(m.start)) + ', your time.') + '</p>'; return; }
        slot.innerHTML = m.on
            ? '<div class="jp-hour jp-on"><b>Match hour is on</b> until ' + esc(at(m.end)) + '. This is the best time of the week to find a match.</div>'
            : '<div class="jp-hour"><b>Match hour:</b> ' + esc(when) + ' at ' + esc(at(m.start)) + ', every week. It\'s when players look for each other. <span class="jp-hour-add">Add it to <a class="jp-link jp-hour-google" target="_blank" rel="noopener">Google Calendar</a> or <a class="jp-link jp-hour-ics" download="j-play-live-match-hour.ics">another calendar</a>.</span></div>';
        if (m.on) return;
        slot.querySelector('.jp-hour-google').href = JPOnline.matchHourGoogle();
        slot.querySelector('.jp-hour-ics').href = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(JPOnline.matchHourIcs());
    }
    // The setup screen's box: who is waiting right now, kept fresh while the screen is up.
    async function watchQueue(box) {
        let el = box.querySelector('.jp-queue-now'); if (!el) return;
        while (el.isConnected && liveActive) {
            if (!document.hidden) {
                let now = await JPOnline.onlineNow(); if (!now) return;
                takeOnlineNow(now); fillMatchHour(box.querySelector('.jp-hour-slot'));
                let u = +(now.waiting || { }).unrated || 0, r = +(now.waiting || { }).ranked || 0, n = function(k, what) { return k ? (k == 1 ? '1 person is' : k + ' people are') + ' waiting for ' + what + ' match' : ''; };
                el.textContent = [ n(u, 'an unrated'), n(r, 'a ranked') ].filter(Boolean).join(', and ') + (u || r ? ' right now.' : '');
                el.hidden = !(u || r);
                for (let x of [ [ '.jp-unrated', u ], [ '.jp-ranked', r ] ]) { let b = box.querySelector(x[0]); if (b) b.classList.toggle('jp-secondary', !x[1]); }
            }
            await new Promise(function(r) { setTimeout(r, 15000); });
        }
    }
    // Says how a player's microphone check went, for the lobby table.
    function micLabel(m) { return m == 'ok' ? '<span class="jp-plus">mic ok</span>' : m == 'quiet' ? '<span class="jp-note" title="The microphone opened but heard almost nothing: check the input level">mic quiet</span>' : m == 'none' ? '<span class="jp-minus" title="No microphone could be opened">no mic</span>' : m == 'typing' ? '<span class="jp-note">typing</span>' : '<span class="jp-note">mic untested</span>'; }
    function copyText(text, btn, done) {
        let ok = function() { if (btn) { let was = btn.textContent; btn.textContent = done || 'Copied'; setTimeout(function() { btn.textContent = was; }, 1600); } };
        try { navigator.clipboard.writeText(text).then(ok, function() { fallback(); }); } catch (e) { fallback(); }
        function fallback() { try { let ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); ok(); } catch (e) { } }
    }
    function showLobby(st) {
        stopWaiting();
        let tok = ++runToken, room = st.room, host = room.host == JPOnline.user.id, stopped = false, me = JPOnline.user.id;
        let link = inviteLink(room.code, room.archive_game_id);
        JPOnline.warmup();
        let render = function(st) {
            let mine = st.players.find(function(p) { return p.user_id == me; }) || { };
            let others = st.players.filter(function(p) { return p.user_id != st.room.host; });
            let allReady = others.length && others.every(function(p) { return p.ready; });
            let players = st.players.map(function(p) {
                let isMe = p.user_id == me;
                return '<tr' + (isMe ? ' class="jp-you"' : '') + '><td>' + esc(p.name) + (p.user_id == st.room.host ? ' <span class="jp-note">(host)</span>' : '') + (isMe ? ' <span class="jp-note">(you)</span>' : '') + '</td>' +
                    '<td class="jp-note">' + (p.ranked_games ? 'rating ' + (+p.elo || 0) : 'unrated') + '</td>' +
                    '<td>' + micLabel(p.mic) + (isMe ? ' <button class="jp-btn jp-secondary jp-small jp-mic-test">Test my mic</button>' : '') + '</td>' +
                    '<td>' + (p.user_id == st.room.host ? '<span class="jp-note">starts the game</span>' : p.ready ? '<span class="jp-plus">ready</span>' : '<span class="jp-note">not ready</span>') +
                    '</td></tr>';
            }).join('');
            let s = st.room.settings || { };
            let summary = (s.contestantsOn === false ? 'Just the players here' : 'With the show\'s contestants (' + (DIFFICULTY[s.difficulty] ? DIFFICULTY[s.difficulty].label.replace(/ \(.*$/, '').toLowerCase() : s.difficulty) + ')') + '. ' + s.buzzWindowSeconds + ' seconds to ring in, ' + s.answerSeconds + ' to answer.';
            let status = host ? (st.players.length < 2 ? 'Waiting for at least one more player…' : allReady ? 'Everyone\'s ready.' : 'Waiting for ' + joinNatural(others.filter(function(p) { return !p.ready; }).map(function(p) { return esc(p.name); })) + ' to be ready…')
                              : (mine.ready ? 'You\'re ready. Waiting for ' + esc((st.players.find(function(p) { return p.user_id == st.room.host; }) || { }).name || 'the host') + ' to start the game…' : 'Press I\'m ready when you are. You can test your microphone first.');
            let open = 3 - st.players.length;
            let hostName = (st.players.find(function(p) { return p.user_id == st.room.host; }) || { }).name || 'the host';
            return '<h1>' + (host ? 'Your lobby' : esc(hostName) + '\'s lobby') + '</h1>' +
                '<p><b>' + esc(st.room.archive_game_id == +gameId() ? gameTitle() : 'Archive game ' + st.room.archive_game_id) + '</b><br><span class="jp-note">' + esc(summary) + '</span></p>' +
                '<div class="jp-invite' + (host ? '' : ' jp-brief') + '"><div><div class="jp-note">Lobby code</div><div class="jp-code jp-invite-code" title="Click to copy">' + esc(st.room.code) + '</div></div>' +
                '<div><button class="jp-btn' + (host && st.players.length < 2 ? '' : ' jp-secondary') + ' jp-copy-link">Copy invite link</button> <button class="jp-btn jp-secondary jp-copy-code">Copy code</button>' +
                (host ? '<div class="jp-note">Send the link to a friend. It works even if they don\'t have J-Play Live yet. Or they type the code under Play with people.</div>' : '') + '</div></div>' +
                '<table class="jp-standings jp-inline jp-lobby-table">' + players + '</table>' + (open > 0 ? '<p class="jp-note jp-open-seats">' + (open == 1 ? '1 open seat' : open + ' open seats') + '</p>' : '') +
                '<p class="jp-online-status">' + status + '</p>' +
                '<p>' + (host ? '<button class="jp-btn jp-start-room"' + (st.players.length >= 2 && allReady ? '' : ' disabled') + '>Start the game</button> <button class="jp-btn jp-secondary jp-room-settings">Settings</button> ' : '<button class="jp-btn' + (mine.ready ? ' jp-secondary' : '') + ' jp-ready">' + (mine.ready ? 'Not ready yet' : 'I\'m ready') + '</button> ') + '<button class="jp-btn jp-secondary jp-cancel">Leave</button></p>' +
                (host ? '<p class="jp-note">Everyone plays this page\'s game with your contestants and timing. Sound and microphone are each player\'s own.</p>'
                      : '<p class="jp-note">You play with the host\'s contestants and timing. Sound and microphone are your own.</p>');
        };
        let panel = showPanel(render(st));
        let bind = function() {
            let q = function(sel) { return panel.querySelector(sel); };
            q('.jp-cancel').onclick = async function() { stopped = true; try { await JPOnline.leaveRoom(room.id); } catch (e) { } showSetup(); };
            let sr = q('.jp-start-room');
            if (sr) sr.onclick = async function() { try { let s2 = await JPOnline.startRoom(room.id); stopped = true; goToRoom(s2.room.archive_game_id, room.id); } catch (e) { alert(e.message); } };
            let rs = q('.jp-room-settings');
            if (rs) rs.onclick = function() {
                let form = panel = showPanel('<h1>Lobby settings</h1>' + settingsForm() + '<p><button class="jp-btn jp-back">Back to the lobby</button></p>');
                bindSettingsForm(form);
                form.querySelector('.jp-back').onclick = async function() { try { let s3 = await JPOnline.setRoom(room.id, +gameId(), roomSettingsFromS()); st = s3; panel = showPanel(render(s3)); bind(); } catch (e) { alert(e.message); } };
            };
            panel.querySelectorAll('.jp-code').forEach(function(el) { el.style.cursor = 'pointer'; el.onclick = function() { copyText(room.code, null); let note = q('.jp-online-status'); if (note) note.textContent = 'Code copied.'; }; });
            let cc = q('.jp-copy-code'); if (cc) cc.onclick = function() { copyText(room.code, cc); };
            let cl = q('.jp-copy-link'); if (cl) cl.onclick = function() { copyText(link, cl); };
            let rb = q('.jp-ready');
            if (rb) rb.onclick = async function() {
                let mine = st.players.find(function(p) { return p.user_id == me; }) || { };
                try { let s2 = await JPOnline.setPlayerStatus(room.id, !mine.ready, null); if (s2 && s2.room) { st = s2; panel = showPanel(render(st)); bind(); } } catch (e) { alert(e.message); }
            };
            let mt = q('.jp-mic-test');
            if (mt) mt.onclick = async function() {
                mt.disabled = true; mt.textContent = 'Listening… say something';
                let result = 'none';
                if (S.micMode == 'off') result = 'typing';
                else {
                    try {
                        let c = JPAudio.micChoice ? await JPAudio.micChoice(S.micDevice || 'auto') : null;
                        let r = await JPAudio.sampleInputLevel(2500, c && c.id && c.id != 'default' ? c.id : null);
                        result = !r ? 'none' : r.peak >= 0.08 ? 'ok' : 'quiet';
                        mt.textContent = !r ? 'No microphone' : (r.label ? r.label + ': ' : '') + (result == 'ok' ? 'heard you' : 'very quiet');
                    } catch (e) { result = 'none'; mt.textContent = 'No microphone'; }
                }
                try { let s2 = await JPOnline.setPlayerStatus(room.id, null, result); if (s2 && s2.room) { st = s2; setTimeout(function() { if (!stopped && panel.isConnected) { panel = showPanel(render(st)); bind(); } }, 1800); } } catch (e) { }
            };
        };
        bind();
        (async function() {
            let missed = 0;
            while (!stopped && alive(tok)) {
                await new Promise(function(r) { setTimeout(r, 2500); });
                if (stopped || !alive(tok)) return;
                // No answer is not the same as no lobby: a dropped connection is waited out.
                let s2; try { s2 = await JPOnline.roomState(room.id); } catch (e) { if (stopped || !alive(tok)) return; if (++missed == 2) setHint('Can\'t reach the online service. Trying again…'); continue; }
                if (missed) { missed = 0; if (!stopped && alive(tok)) setHint(''); }
                if (!s2 || !s2.room) { if (!stopped) { showPanel('<h1>The lobby closed</h1><p>The host left.</p><p><button class="jp-btn jp-cancel">Back</button></p>').querySelector('.jp-cancel').onclick = function() { showSetup(); }; } return; }
                if (s2.room.status == 'playing') { stopped = true; goToRoom(s2.room.archive_game_id, room.id); return; }
                if (s2.room.status == 'abandoned') { stopped = true; showPanel('<h1>The lobby closed</h1><p>The host left.</p><p><button class="jp-btn jp-cancel">Back</button></p>').querySelector('.jp-cancel').onclick = function() { showSetup(); }; return; }
                if (JSON.stringify(s2.players) != JSON.stringify(st.players) || JSON.stringify(s2.room.settings) != JSON.stringify(st.room.settings)) { st = s2; if (!panel.querySelector('.jp-form') && !panel.querySelector('.jp-mic-test:disabled')) { panel = showPanel(render(st)); bind(); } }
            }
        })();
        setHint('');
    }
    async function showLeaderboard(back) {
        let panel = showPanel('<div class="jp-head-row"><h1>Leaderboard</h1><button class="jp-btn jp-back" data-esc>Back</button></div><p class="jp-note">Loading…</p>');
        panel.querySelector('.jp-back').onclick = back;
        let rows = [ ];
        try { rows = await JPOnline.leaderboard(); } catch (e) { }
        if (!panel.isConnected) return;
        let me = JPOnline.user ? JPOnline.user.id : '';
        let html = rows.length ? '<table class="jp-results jp-scores"><tr><th>#</th><th>Player</th><th>Rating</th><th>Ranked games</th><th>First, second, third</th><th>Average Coryat</th><th>Best Coryat</th></tr>' +
            rows.map(function(r, i) { return '<tr' + (r.id == me ? ' class="jp-you"' : '') + '><td class="jp-num">' + (i + 1) + '</td><td>' + esc(r.name) + '</td><td class="jp-num">' + r.elo + '</td><td class="jp-num">' + r.ranked_games + '</td><td class="jp-num">' + r.ranked_firsts + ', ' + r.ranked_seconds + ', ' + r.ranked_thirds + '</td><td class="jp-num">' + (r.avg_coryat == null ? '—' : money(r.avg_coryat)) + '</td><td class="jp-num">' + (r.best_coryat == null ? '—' : money(r.best_coryat)) + '</td></tr>'; }).join('') + '</table>'
            : '<p class="jp-note">Nobody has finished a ranked match yet.</p>';
        panel.innerHTML = '<div class="jp-head-row"><h1>Leaderboard</h1><button class="jp-btn jp-back" data-esc>Back</button></div>' + html + '<p class="jp-note">Everyone starts at 1200. Finishing ahead of someone in a ranked match raises your rating, more so when theirs is higher. ' + CORYAT + '</p>';
        panel.querySelector('.jp-back').onclick = back;
    }

    // ------------------------------------------------------------ results

    // inline: a compact version with a heading, for the wager screens.
    function standingsTable(inline) {
        let names = ranked(G.scores);
        let rows = names.map(function(n) {
            return '<tr' + (isHuman(n) ? ' class="jp-you"' : '') + '><td>' + esc(n) + '</td><td class="jp-num">' + money(G.scores[n]) + '</td></tr>';
        }).join('');
        return inline ? '<div class="jp-standings-now"><div class="jp-note" style="margin-top:0.8em">Standings</div><table class="jp-standings jp-inline">' + rows + '</table></div>' : '<table class="jp-standings">' + rows + '</table>';
    }

    // Read-only view of the game state, for debugging in the console
    // (e.g. jpLiveDebug.state.scores) and for automated tests.
    window.jpLiveDebug = { promptWager: promptWager, offerMatch: offerMatch, setOutcome: setOutcome, get state() { return G; }, get settings() { return S; }, parsePick: parsePick, parseWager: parseWager, coryatScore: coryatScore, standingsSentence: standingsSentence, roundOpeningLine: roundOpeningLine, showFinalStandings: showFinalStandings, showRoundEnd: function(r) { roundEndPanel(r); return 'ok'; }, rewindTo: rewindTo, pushHistory: pushHistory, clueInfo: clueInfo, mediaClue: mediaClue, voteCallable: function() { return voteCallable(); }, callVote: callVote, concedePhrase: concedePhrase, isSelfConcede: isSelfConcede, voteNeeds: voteNeeds, voteVoters: voteVoters, callPause: callPause, votePanel: renderVotePanel, lastCallPanel: showLastCallPanel, pausedPanel: function(by) { return runPausedPanel(by, runToken, false, 1); }, lobby: function(st) { showLobby(st); }, setup: function() { showSetup(); }, waiting: function(st) { showOnlineWaiting(st); }, lost: function() { G.online = { room: { id: 'r' } }; onlineLost(); }, readChallenge: readChallenge, myRun: myRun, get challenge() { return challenge; }, set challenge(c) { challenge = c; }, challengeLink: challengeLink, offers: function() { setHint('<b>Bob</b> has control and is picking…' + callOffersHtml()); bindCallOffers(); } };

    // ---- high scores (this browser; kept in localStorage for j-archive.com) ----
    function loadScores() { try { return JSON.parse(localStorage.getItem('jpLiveScores') || '[]'); } catch (e) { return [ ]; } }
    function saveScores(list) { try { localStorage.setItem('jpLiveScores', JSON.stringify(list.slice(-300))); } catch (e) { } }
    function gameTitle() { return document.title.replace(/^J! Archive - /, ''); }
    function gameId() { let m = location.search.match(/game_id=(\d+)/); return m ? m[1] : ''; }
    // The Coryat score: your regular-clue money -- right responses add the
    // clue's value, wrong ones take it away; a Daily Double counts at the clue's
    // face value when right and costs nothing when wrong; Final Jeopardy! is
    // left out. The standard yardstick for playing along at home.
    // A human's responses so far (records without a name are yours: single-player games).
    function humanRecs(who) { who = who || YOU; return (G.results || [ ]).filter(function(r) { return (r.who || YOU) == who; }); }
    function coryatScore(who) {
        let c = 0;
        who = who || YOU;
        if (isHuman(who)) {
            for (let r of humanRecs(who)) {
                if (r.kind == 'clue') c += r.outcome == 'right' ? r.value : r.outcome == 'wrong' ? -r.value : 0;
                else if (r.kind == 'dd' && r.outcome == 'right') c += r.value;
            }
        } else {
            for (let r of (G.cresults || [ ])) if (r.who == who) c += r.dd ? (r.right ? r.value : 0) : (r.right ? r.value : -r.value);
        }
        return c;
    }
    // The score of every player after each clue, for the game-dynamics chart.
    function recordTrajectory(num) {
        if (!G.trajectory) G.trajectory = [ ];
        let info = null; try { info = clueInfo(num); } catch (e) { }
        G.trajectory.push({ num: num, round: G.round, label: info ? info.category.name + ' ' + money(info.value) + (info.dd ? ' (DD)' : '') : String(num), scores: clone(G.scores) });
    }
    // One saved game per human at the keyboard; `player` names them (an
    // entry without one is from before multiplayer, and is yours).
    function gameEntry(base, who) {
        who = who || YOU;
        let st = G.stats, names = ranked(G.scores), recs = humanRecs(who), h = (G.hstats || { })[who] || { };
        let dds = recs.filter(function(r) { return r.kind == 'dd'; }), fj = recs.find(function(r) { return r.kind == 'fj'; });
        let others = humans().filter(function(hm) { return hm != who; });
        return Object.assign(base || { }, {
            player: who, score: G.scores[who], place: placeOnline(who, names), won: names.length > 1 && (online() ? placeOnline(who, names) == 1 : names[0] == who) && G.scores[who] > 0, coryat: coryatScore(who),
            dd: { n: dds.length, right: dds.filter(function(r) { return r.outcome == 'right'; }).length, wagers: dds.reduce(function(a, r) { return a + (r.amount || 0); }, 0) },
            fj: fj ? { played: 1, right: fj.outcome == 'right' ? 1 : 0, wager: fj.amount || 0 } : { played: 0, right: 0, wager: 0 },
            answered: recs.length, correct: recs.filter(function(r) { return r.outcome == 'right'; }).length, clues: st.clues, buzzWins: h.buzzWins || 0,
            difficulty: S.difficulty, contestants: realNames().map(function(n) { return { name: n, score: G.scores[n] }; }),
            others: others.map(function(n) { return { name: n, score: G.scores[n] }; }).concat(ghostNames().map(function(n) { return { name: n, score: G.scores[n], saved: true }; })),
        });
    }
    function entryPlayer(e) { return e.player || YOU; }
    function recordScore() {
        if (G.recorded) return G.recorded;
        let stamp = Date.now().toString(36), date = new Date().toISOString(), list = loadScores();
        let who = online() ? [ G.online.me ] : humans();
        G.recordedAll = who.map(function(hm, i) {
            let e = gameEntry({ id: stamp + (i ? '-' + i : ''), date: date, game: gameTitle(), gameId: gameId() }, hm);
            if (online()) { e.human = hm; e.player = YOU; e.online = G.online.mode; }   // an online game is yours, under your own name at the podium
            if (G.daily) e.daily = G.daily;
            if (G.short) e.short = true;
            return e;
        });
        for (let e of G.recordedAll) list.push(e);
        saveScores(list);
        if (!online()) dropUnfinished(); else forgetRoom();
        G.recorded = G.recordedAll[0];
        notePlayed();
        return G.recorded;
    }
    // Results edited after the game ended (a Final Jeopardy! call overruled,
    // say) change the saved game too, so the record is what you can see.
    function refreshRecord() {
        if (!G.recorded) return;
        let list = loadScores();
        for (let e of (G.recordedAll || [ G.recorded ])) {
            let extra = { human: e.human, player: e.player, online: e.online };
            gameEntry(e, e.human || entryPlayer(e));
            if (extra.online) Object.assign(e, extra);
            let i = list.findIndex(function(x) { return x.id == e.id; });
            if (i >= 0) list[i] = e;
        }
        saveScores(list);
        notePlayed();
    }
    // The archive's pages mark the games you've finished (played.js keeps the
    // list, in the extension's storage); a finished game is noted there.
    function notePlayed() {
        if (!G.recorded || typeof JPPlayed == 'undefined') return;
        let a = nextGameLink(), m = a ? a.href.match(/game_id=(\d+)/) : null;
        let b = prevGameLink(), pm = b ? b.href.match(/game_id=(\d+)/) : null;
        JPPlayed.note(gameId(), { t: gameTitle(), d: G.recorded.date, s: G.recorded.score, w: !!G.recorded.won, p: humans().length, next: m ? m[1] : '', prev: pm ? pm[1] : '', newest: !a, o: online() ? G.online.mode : '', daily: G.daily || '' });
    }
    // Streaks: games won in a row (games with nobody to beat neither count nor
    // break it), and days played in a row (today or yesterday keeps it alive).
    function dayKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    function dayDiff(a, b) { let pa = a.split('-').map(Number), pb = b.split('-').map(Number); return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 864e5); }
    function streaks(list) {
        let byDate = list.slice().sort(function(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
        let win = { current: 0, best: 0 }, run = 0;
        for (let e of byDate) {
            let opponents = (e.contestants || [ ]).length + (e.others || [ ]).length;
            if (!opponents && e.contestants) continue;
            if (e.won) { run++; if (run > win.best) win.best = run; } else run = 0;
        }
        win.current = run;
        let days = Array.from(new Set(byDate.map(function(e) { return dayKey(new Date(e.date)); }))).sort();
        let day = { current: 0, best: 0 }; run = 0;
        for (let i = 0; i < days.length; i++) { run = (i && dayDiff(days[i - 1], days[i]) == 1) ? run + 1 : 1; if (run > day.best) day.best = run; }
        day.current = days.length && dayDiff(days[days.length - 1], dayKey(new Date())) <= 1 ? run : 0;
        return { win: win, day: day };
    }
    function statsSummary(list) {
        let games = list.length, wins = list.filter(function(e) { return e.won; }).length;
        let avg = function(f) { let xs = list.map(f).filter(function(x) { return typeof x == 'number' && !isNaN(x); }); return xs.length ? Math.round(xs.reduce(function(a, b) { return a + b; }, 0) / xs.length) : null; };
        let withCoryat = list.filter(function(e) { return typeof e.coryat == 'number'; });
        let dd = { n: 0, right: 0, wagers: 0 }, fj = { played: 0, right: 0, wager: 0 };
        for (let e of list) { if (e.dd) { dd.n += e.dd.n; dd.right += e.dd.right; dd.wagers += e.dd.wagers; } if (e.fj) { fj.played += e.fj.played; fj.right += e.fj.right; fj.wager += e.fj.wager; } }
        let sk = streaks(list);
        return { games: games, wins: wins, winRate: games ? Math.round(100 * wins / games) : 0, avgScore: avg(function(e) { return e.score; }), avgCoryat: avg(function(e) { return e.coryat; }),
                 winStreak: sk.win.current, bestWinStreak: sk.win.best, dayStreak: sk.day.current, bestDayStreak: sk.day.best,
                 bestCoryat: withCoryat.length ? Math.max.apply(null, withCoryat.map(function(e) { return e.coryat; })) : null, coryatGames: withCoryat.length,
                 ddRate: dd.n ? Math.round(100 * dd.right / dd.n) : null, ddAvg: dd.n ? Math.round(dd.wagers / dd.n) : null, ddN: dd.n,
                 fjRate: fj.played ? Math.round(100 * fj.right / fj.played) : null, fjAvg: fj.played ? Math.round(fj.wager / fj.played) : null, fjN: fj.played };
    }
    // ---- game dynamics: every player's score after each clue, and Coryat for all ----
    const PLAYER_COLORS = [ '#2E8FC4', '#C75E9A', '#4FA347' ];   // contestants, in podium order (validated for CVD on the panel's blue)
    const HUMAN_COLORS = [ '#D9A520', '#F4F4F4', '#E8632B' ];   // the people at the keyboard: gold, white, orange
    function playerColor(who) {
        if (isHuman(who)) return HUMAN_COLORS[Math.max(0, humans().indexOf(who)) % HUMAN_COLORS.length];
        if (isGhost(who)) return '#9C86F0';
        let i = realNames().indexOf(who); return PLAYER_COLORS[Math.max(0, i) % PLAYER_COLORS.length];
    }
    function dynamicsHtml() { return '<h2>Game dynamics</h2>' + dynamicsTable() + dynamicsChart(); }
    // The table: final score, Coryat, right/wrong on regular clues, Daily Doubles.
    function dynamicsTable() {
        let rows = ranked(G.scores).map(function(who) {
            let right = 0, wrong = 0, ddN = 0, ddRight = 0;
            if (isHuman(who)) { for (let r of humanRecs(who)) { if (r.kind == 'clue') { if (r.outcome == 'right') right++; else if (r.outcome == 'wrong') wrong++; } else if (r.kind == 'dd') { ddN++; if (r.outcome == 'right') ddRight++; } } }
            else for (let r of (G.cresults || [ ])) if (r.who == who) { if (r.dd) { ddN++; if (r.right) ddRight++; } else if (r.right) right++; else wrong++; }
            return '<tr' + (isHuman(who) ? ' class="jp-you"' : '') + '><td><span class="jp-swatch" style="background:' + playerColor(who) + '"></span>' + esc(who) + '</td><td class="jp-num">' + money(G.scores[who]) + '</td><td class="jp-num">' + money(coryatScore(who)) + '</td>' +
                   '<td class="jp-num">' + right + ' / ' + wrong + '</td><td class="jp-num">' + (ddN ? ddRight + ' of ' + ddN : '—') + '</td></tr>';
        }).join('');
        return '<table class="jp-results jp-dyn"><tr><th>Player</th><th>Final</th><th>Coryat</th><th>Right / wrong</th><th>Daily Doubles</th></tr>' + rows + '</table>';
    }
    // The chart: every player's money after each clue. W/H set its shape (it fills its box).
    function dynamicsChart(W, H) {
        let names = allPlayers();
        let traj = (G.trajectory || [ ]).slice();
        if (traj.length < 2) return '';
        W = W || 900; H = H || 300;
        let L = 62, R = 118, T = 14, B = 34;
        let pts = [ { label: 'Start', round: traj[0].round, scores: { } } ].concat(traj);
        names.forEach(function(nm) { pts[0].scores[nm] = 0; });
        pts[pts.length - 1] = Object.assign({ }, pts[pts.length - 1], { scores: clone(G.scores) });   // the end of the line is the standings as they are now (edits included)
        let lo = 0, hi = 1000;
        for (let p of pts) for (let nm of names) { let v = p.scores[nm] || 0; if (v < lo) lo = v; if (v > hi) hi = v; }
        let span = hi - lo, step = span > 40000 ? 10000 : span > 16000 ? 5000 : span > 6000 ? 2000 : 1000;
        lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step; if (hi == lo) hi = lo + step;
        let X = function(i) { return L + (W - L - R) * i / (pts.length - 1); };
        let Y = function(v) { return T + (H - T - B) * (hi - v) / (hi - lo); };
        let svg = '<svg class="jp-dyn-chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" style="aspect-ratio:' + W + '/' + H + '" role="img" aria-label="Scores after each clue">';
        // grid + y labels
        for (let v = lo; v <= hi; v += step) {
            svg += '<line x1="' + L + '" y1="' + Y(v) + '" x2="' + (W - R) + '" y2="' + Y(v) + '" stroke="' + (v == 0 ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.12)') + '" stroke-width="1"/>';
            svg += '<text x="' + (L - 8) + '" y="' + (Y(v) + 4) + '" text-anchor="end" class="jp-dyn-tick">' + (v ? money(v) : '$0') + '</text>';
        }
        // round boundaries
        let bounds = [ ];
        for (let i = 1; i < pts.length; i++) if (pts[i].round != pts[i - 1].round) bounds.push(i);
        let starts = [ 1 ].concat(bounds);
        for (let k = 0; k < starts.length; k++) {
            let i0 = starts[k], i1 = k + 1 < starts.length ? starts[k + 1] : pts.length;
            let r = pts[i0] ? pts[i0].round : '';
            let mid = (X(i0 - 1) + X(i1 - 1)) / 2;
            svg += '<text x="' + mid + '" y="' + (H - 10) + '" text-anchor="middle" class="jp-dyn-round">' + esc(r == 'J' ? 'Jeopardy!' : r == 'DJ' ? 'Double Jeopardy!' : r == 'FJ' ? 'Final' : r) + '</text>';
            if (k) svg += '<line x1="' + X(i0 - 1) + '" y1="' + T + '" x2="' + X(i0 - 1) + '" y2="' + (H - B) + '" stroke="rgba(255,255,255,0.35)" stroke-dasharray="4 4"/>';
        }
        // lines
        for (let nm of names) {
            let d = pts.map(function(p, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p.scores[nm] || 0).toFixed(1); }).join(' ');
            svg += '<path d="' + d + '" fill="none" stroke="' + playerColor(nm) + '" stroke-width="' + (isHuman(nm) ? 3 : 2) + '" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>';
        }
        // direct labels at the line ends, nudged apart
        let ends = names.map(function(nm) { return { nm: nm, y: Y(pts[pts.length - 1].scores[nm] || 0) }; }).sort(function(a, b) { return a.y - b.y; });
        for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 15) ends[i].y = ends[i - 1].y + 15;
        for (let e of ends) svg += '<text x="' + (W - R + 10) + '" y="' + (e.y + 4) + '" class="jp-dyn-label" fill="' + playerColor(e.nm) + '">' + esc(e.nm) + ' ' + money(pts[pts.length - 1].scores[e.nm] || 0) + '</text>';
        svg += '<line class="jp-dyn-cursor" x1="0" y1="' + T + '" x2="0" y2="' + (H - B) + '" stroke="#fff" stroke-width="1" style="display:none"/>';
        svg += '<rect class="jp-dyn-hit" x="' + L + '" y="' + T + '" width="' + (W - L - R) + '" height="' + (H - T - B) + '" fill="transparent"/>';
        svg += '</svg>';
        let json = esc(JSON.stringify({ names: names, pts: pts.map(function(p) { return { label: p.label, scores: p.scores }; }), L: L, R: R, W: W }));
        return '<div class="jp-dyn-wrap" data-dyn="' + json + '">' + svg + '<div class="jp-dyn-tip" style="display:none"></div></div>' +
               '<p class="jp-note">Everyone\'s money, clue by clue. Point at the chart for the numbers.</p>';
    }
    function bindDynamics(panel) {
        let wrap = panel.querySelector('.jp-dyn-wrap');
        if (!wrap) return;
        let data = JSON.parse(wrap.dataset.dyn), svg = wrap.querySelector('svg'), tip = wrap.querySelector('.jp-dyn-tip'), cur = wrap.querySelector('.jp-dyn-cursor'), hit = wrap.querySelector('.jp-dyn-hit');
        let n = data.pts.length;
        function at(ev) {
            let box = svg.getBoundingClientRect();
            let x = (ev.clientX - box.left) / box.width * data.W;
            let i = Math.round((x - data.L) / (data.W - data.L - data.R) * (n - 1));
            i = Math.max(0, Math.min(n - 1, i));
            let p = data.pts[i];
            cur.setAttribute('x1', data.L + (data.W - data.L - data.R) * i / (n - 1)); cur.setAttribute('x2', cur.getAttribute('x1')); cur.style.display = '';
            tip.innerHTML = '<b>' + esc(i ? (i + '. ' + p.label) : 'Start') + '</b>' + data.names.map(function(nm) { return '<div><span class="jp-swatch" style="background:' + playerColor(nm) + '"></span>' + esc(nm) + ' <span class="jp-num">' + money(p.scores[nm] || 0) + '</span></div>'; }).join('');
            tip.style.display = '';
            let px = (ev.clientX - box.left), flip = px > box.width * 0.6;
            tip.style.left = flip ? '' : (px + 14) + 'px'; tip.style.right = flip ? (box.width - px + 14) + 'px' : '';
            tip.style.top = Math.max(0, ev.clientY - box.top - 10) + 'px';
        }
        hit.addEventListener('mousemove', at);
        hit.addEventListener('mouseleave', function() { tip.style.display = 'none'; cur.style.display = 'none'; });
    }

    // Everyone who has a saved game on this computer, you first.
    function savedPlayers() {
        let seen = [ YOU ];
        for (let e of loadScores()) if (seen.indexOf(entryPlayer(e)) < 0) seen.push(entryPlayer(e));
        return seen;
    }
    function statsTiles(t, best) {
        let tile = function(big, small) { return '<div class="jp-tile"><b>' + big + '</b><span>' + small + '</span></div>'; }, dash = '&ndash;';
        return '<div class="jp-tiles">' + tile(t.games, 'game' + (t.games == 1 ? '' : 's') + ' finished') + tile(t.wins + '<i> (' + t.winRate + '%)</i>', 'won') + tile(money(best.score), 'best score') + tile(money(t.avgScore || 0), 'average score') +
                tile(t.winStreak + '<i> (best ' + t.bestWinStreak + ')</i>', 'win' + (t.winStreak == 1 ? '' : 's') + ' in a row') + tile(t.dayStreak + '<i> (best ' + t.bestDayStreak + ')</i>', 'day' + (t.dayStreak == 1 ? '' : 's') + ' in a row') + '</div>' +
            '<details class="jp-numbers"><summary>More numbers</summary><div class="jp-tiles">' + tile(t.ddRate == null ? dash : t.ddRate + '%', 'of ' + t.ddN + ' Daily Double' + (t.ddN == 1 ? '' : 's') + ' right') + tile(t.ddAvg == null ? dash : money(t.ddAvg), 'average Daily Double wager') +
                tile(t.fjRate == null ? dash : t.fjRate + '%', 'of ' + t.fjN + ' Final Jeopardy! answers right') + tile(t.fjAvg == null ? dash : money(t.fjAvg), 'average Final Jeopardy! wager') +
                tile(t.avgCoryat == null ? dash : money(t.avgCoryat), 'average Coryat') + tile(t.bestCoryat == null ? dash : money(t.bestCoryat), 'best Coryat') + '</div><p class="jp-note">' + CORYAT + '</p></details>';
    }
    // Whole games and short ones are ranked apart: there's three times the money in a whole one.
    function scoresPanelHtml(currentId, player, short) {
        player = player || YOU;
        let everyone = savedPlayers();
        let pick = everyone.length > 1 ? '<p class="jp-player-pick">' + everyone.map(function(p) { return '<button class="jp-btn jp-secondary jp-small' + (p == player ? ' jp-on' : '') + '" data-player="' + esc(p) + '">' + esc(p) + '</button>'; }).join(' ') + '</p>' : '';
        let list = loadScores().filter(function(e) { return entryPlayer(e) == player; }).sort(function(a, b) { return b.score - a.score || (a.date < b.date ? 1 : -1); }), every = list;
        let shorts = list.filter(function(e) { return e.short; }).length; short = shorts == list.length || (!!short && shorts > 0);
        if (shorts && shorts < list.length) pick += '<p class="jp-length-pick">' + [ [ '', 'Whole games' ], [ '1', 'Short games' ] ].map(function(o) { return '<button class="jp-btn jp-secondary jp-small' + (!!o[0] == short ? ' jp-on' : '') + '" data-short="' + o[0] + '">' + o[1] + '</button>'; }).join(' ') + '</p>';
        list = list.filter(function(e) { return !e.short == !short; });
        if (!list.length) return pick + '<p class="jp-note">No games finished yet. Finish one and it lands here.</p>';
        let best = list[0], games = list.length, sk = statsSummary(every), t = Object.assign(statsSummary(list), { winStreak: sk.winStreak, bestWinStreak: sk.bestWinStreak, dayStreak: sk.dayStreak, bestDayStreak: sk.bestDayStreak });
        let rows = list.slice(0, 25).map(function(e, i) {
            let d = new Date(e.date), acc = e.answered ? Math.round(100 * e.correct / e.answered) : 0;
            let vs = (e.others || [ ]).length ? '<div class="jp-note">with ' + esc(e.others.map(function(o) { return o.name; }).join(', ')) + (e.contestants && e.contestants.length ? '' : ', no archive contestants') + '</div>' : '';
            return '<tr' + (e.id == currentId ? ' class="jp-you"' : '') + '><td class="jp-num">' + (i + 1) + '</td><td>' + esc(e.game) + vs + '</td><td class="jp-note">' + d.toLocaleDateString() + '</td>' +
                '<td class="jp-num">' + money(e.score) + '</td><td class="jp-num">' + (typeof e.coryat == 'number' ? money(e.coryat) : '<span class="jp-note">—</span>') + '</td><td>' + (e.won ? 'won' : ordinalPlace(e.place - 1) + ' place') + '</td><td class="jp-note">' + e.correct + ' of ' + e.answered + ' (' + acc + '%)</td></tr>';
        }).join('');
        return pick + statsTiles(t, best) +
            '<table class="jp-results jp-scores"><tr><th>#</th><th>Game</th><th>Date</th><th>' + (player == YOU ? 'Your score' : 'Score') + '</th><th>Coryat</th><th>Result</th><th>Answers right</th></tr>' + rows + '</table>' +
            (games > 25 ? '<p class="jp-note">Top 25 of ' + games + '.</p>' : '');
    }
    function showScores(backTo, player, short) {
        if (short == null) short = G.recorded ? !!G.recorded.short : S.gameLength == 'short';
        let panel = showPanel('<div class="jp-head-row"><h1>High scores</h1><button class="jp-btn jp-back" data-esc>Back</button></div>' + scoresPanelHtml(G.recorded && G.recorded.id, player, short) +
            (loadScores().length ? '<p><button class="jp-btn jp-secondary jp-small jp-clear-scores">Clear all high scores</button></p>' : ''));
        panel.querySelector('.jp-back').onclick = backTo;
        let clear = panel.querySelector('.jp-clear-scores');
        if (clear) clear.onclick = function() { if (confirm('Clear all high scores?')) { saveScores([ ]); showScores(backTo); } };
        panel.querySelectorAll('.jp-player-pick button').forEach(function(b) { b.onclick = function() { showScores(backTo, b.dataset.player, short); }; });
        panel.querySelectorAll('.jp-length-pick button').forEach(function(b) { b.onclick = function() { showScores(backTo, player, !!b.dataset.short); }; });
        setHint('');
    }

    const CORYAT = 'Coryat is the money from the regular clues alone: wrong answers count against you, a Daily Double counts at its face value when right and costs nothing when wrong, and Final Jeopardy! is left out. It\'s the usual way to compare games played at home.';
    // How it came out, in one sentence: for the one person at this keyboard, or about the winner.
    function finalLine(names) {
        let one = online() ? G.online.me : humans().length == 1 ? humans()[0] : null, you = one && (one == YOU || online()), at = one ? names.indexOf(one) : 0, who = one || names[0];
        let say = you ? 'You' : esc(who), gap = function(o) { return Math.abs(G.scores[who] - G.scores[o]); }, has = '<b>' + money(G.scores[who]) + '</b>';
        if (names.length == 1) return say + ' finished with ' + has + '.';
        if (at <= 0) return say + ' finished with ' + has + ', ' + (gap(names[1]) ? money(gap(names[1])) + ' ahead of ' : 'level with ') + esc(names[1]) + '.';
        return say + (gap(names[0]) ? ' came ' + ordinalPlace(at) + ' with ' + has + ', ' + money(gap(names[0])) + ' behind ' : ' finished with ' + has + ', level with ') + esc(names[0]) + '.';
    }
    // What the tiles leave out, for whoever wants it.
    function moreNumbers() {
        return (G.recordedAll || [ G.recorded ]).map(function(entry) {
            let hm = entry.human || entryPlayer(entry), all = loadScores().filter(function(e) { return entryPlayer(e) == entryPlayer(entry) && !e.short == !entry.short; }), t = statsSummary(all);
            let bits = [ ]; if (!online() && humans().length == 1) bits.push('races lost to the others: ' + G.stats.buzzLost);
            if (all.length > 1) { bits.push((entry.short ? 'short games' : 'games') + ' won on this computer: ' + t.winRate + '%'); if (t.avgCoryat != null) bits.push('average Coryat: ' + money(t.avgCoryat)); }
            return bits.length ? '<p class="jp-note">' + (humans().length > 1 ? '<b>' + esc(hm) + '</b>: ' : '') + capital(bits.join('; ')) + '.</p>' : '';
        }).join('');
    }
    // Bits of paper, once, over a win. (Someone who asked their computer for less motion doesn't see them.)
    function confetti() {
        let el = h('div', 'jp-confetti'), colors = [ '#fc3', '#fff', '#e2231a', '#6f86ff', '#7df0a0' ];
        el.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 90; i++) {
            let bit = document.createElement('i'), size = 7 + Math.random() * 8;
            bit.style.cssText = 'left:' + (Math.random() * 100).toFixed(1) + '%;width:' + size.toFixed(0) + 'px;height:' + (size * 0.55).toFixed(0) + 'px;background:' + colors[i % colors.length] +
                ';--drift:' + (Math.random() * 180 - 90).toFixed(0) + 'px;--turn:' + (Math.random() * 1400 - 700).toFixed(0) + 'deg;animation-duration:' + (2.4 + Math.random() * 2).toFixed(2) + 's;animation-delay:' + (Math.random() * 0.9).toFixed(2) + 's';
            el.appendChild(bit);
        }
        U.root.appendChild(el);
        setTimeout(function() { el.remove(); }, 5600);
    }
    // After any other game: today's short one, until it's played. Something to come back for.
    function offerDaily(panel) {
        let box = panel.querySelector('.jp-daily-offer');
        if (!box || typeof JPDaily == 'undefined' || humans().length != 1) return;
        let today = JPDaily.dayKey();
        JPDaily.read(function(v) {
            if (!box.isConnected || v.done[today] || JPDaily.attemptOf(today, gameId()) == 0) return;
            let href = 'showgame.php?game_id=' + (v.game[today] || JPDaily.gameFor(today, 0)) + '#jplive-daily';
            box.innerHTML = '<div><b>Today\'s game</b><span>A new short one every day, the same for everyone. About 10 minutes.</span></div><button class="jp-btn jp-secondary jp-play-daily">Play today\'s game</button>';
            box.hidden = false;
            box.querySelector('button').onclick = function() { saveSettings(); quitLive(); location.href = href; if (new RegExp('game_id=' + gameId() + '#').test(href)) location.reload(); };     // a new hash alone loads nothing
        });
    }
    function showFinalStandings() {
        let st = G.stats;
        let names = ranked(G.scores);
        let winner = names[0];
        setHeader('Final results', '', '');
        clearTimer();
        showAnswerStrip(false);
        lightPodium(winner); noPicker();
        // The fanfare, once, for a win by someone at this keyboard (online: by you).
        let cheer = !G.winCue && names.length > 1 && G.scores[winner] > 0 && (online() ? isMe(winner) : isHuman(winner));
        if (cheer) { G.winCue = true; JPAudio.play('win'); }
        recordScore();
        refreshRecord();                                  // results may have been edited since the game ended
        applyMicHold();                                   // the game is over: let the mic go
        let saved = loadScores(), multi = humans().length > 1;
        let sections = (G.recordedAll || [ G.recorded ]).map(function(entry) {
            let hm = entry.human || entryPlayer(entry), h = (G.hstats || { })[hm] || { };
            let mineAll = saved.filter(function(e) { return entryPlayer(e) == entryPlayer(entry); }), all = mineAll.filter(function(e) { return !e.short == !entry.short; }).sort(function(a, b) { return b.score - a.score; });
            let rank = all.findIndex(function(e) { return e.id == entry.id; }) + 1;
            let t = statsSummary(mineAll);
            let yours = hm == YOU || (online() && isMe(hm)), dds = humanRecs(hm).filter(function(r) { return r.kind == 'dd'; }), nDD = dds.length;
            let tile = function(big, small, lit) { return '<div class="jp-tile' + (lit ? ' jp-on' : '') + '"><b>' + big + '</b><span>' + small + '</span></div>'; };
            let high = rank == 1 && all.length > 1, sweeps = h.sweeps ? (yours ? 'You' : esc(hm)) + ' ran ' + (h.sweeps == 1 ? 'a whole category.' : h.sweeps + ' whole categories.') : '';
            let streak = (t.winStreak >= 2 ? t.winStreak + ' wins in a row' + (t.winStreak >= t.bestWinStreak ? ', the best yet' : '') + '. ' : '') +
                         (t.dayStreak >= 2 ? t.dayStreak + ' days in a row' + (t.dayStreak >= t.bestDayStreak ? ', the best yet' : '') + '.' : '');
            return (multi && !online() ? '<h2>' + esc(hm) + '</h2>' : '') + (online() ? ratingLine() : '') +
                '<div class="jp-tiles">' + tile(entry.correct + ' of ' + entry.answered, 'answers right') + (nDD ? tile(dds.filter(function(r) { return r.outcome == 'right'; }).length + ' of ' + nDD, nDD == 1 ? 'Daily Double' : 'Daily Doubles') : '') +
                    tile(h.buzzWins || 0, 'rang in first') + tile(h.lockouts || 0, 'too early') +
                    tile('#' + rank + '<i> of ' + all.length + '</i>', high ? 'new high score!' : 'of ' + (yours ? 'your' : 'their') + (entry.short ? ' short' : '') + ' games', high) + '</div>' +
                (sweeps || streak ? '<p>' + [ sweeps, streak ].filter(Boolean).join(' ') + '</p>' : '') +
                '<p class="jp-tile-links"><button class="jp-btn jp-secondary jp-small jp-scores" data-player="' + esc(entryPlayer(entry)) + '">High scores</button> ' +
                (hm == entryPlayer(G.recorded) && !online() ? '<button class="jp-btn jp-secondary jp-small jp-edit-results" title="A call the judge got wrong, Final Jeopardy! included: changes the standings and the saved game">Edit results</button>' : '') + '</p>';
        }).join('');
        let title = online() && names.length > 1 && G.scores[names[1]] == G.scores[winner] && isHuman(names[1]) ? 'It\'s a tie!' : winner == YOU || (online() && isMe(winner)) ? 'You win!' : esc(winner) + ' wins' + (isHuman(winner) ? '!' : '');
        let chal = '<button class="jp-btn jp-secondary jp-chal">Challenge a friend</button>', small = function(cls, text) { return '<button class="jp-btn jp-secondary jp-small ' + cls + '">' + text + '</button> '; };
        let actions = G.daily ? '<div><button class="jp-btn jp-daily-copy">Copy my result</button></div><div class="jp-less">' + small('jp-chal', 'Challenge a friend') + small('jp-again', 'Play again') + small('jp-close', 'Back to the page') + '</div>' : online()
            ? '<div><button class="jp-btn jp-again">Play online again</button> ' + chal + '</div><div class="jp-less"><button class="jp-btn jp-secondary jp-small jp-close">Back to the page</button></div>'
            : '<div>' + (nextGameLink() ? '<button class="jp-btn jp-next" title="The next game in the archive opens ready to start, with these settings">Play the next game &rarr;</button> ' : '<button class="jp-btn jp-again">Play again</button> ') + chal + '</div>' +
              '<div class="jp-less">' + (nextGameLink() ? '<button class="jp-btn jp-secondary jp-small jp-again">Play again</button> ' : '') +
              (prevGameLink() ? '<button class="jp-btn jp-secondary jp-small jp-prev" title="The game before this one opens ready to start">Previous game</button> ' : '') +
              '<button class="jp-btn jp-secondary jp-small jp-close">Back to the page</button></div>';
        let sub = online() ? esc(modeLabel(G.online.mode)) + ' · ' + esc(gameTitle()) : (G.short ? 'Short game · ' : '') + esc(gameTitle()) + (nextGameLink() ? '' : ' · the newest game in the archive, so there is no next game yet');
        let chart = dynamicsChart(720, 440);
        let mine = online() ? G.recorded : (G.recordedAll || [ ]).slice().sort(function(a, b) { return b.score - a.score; })[0];
        // After a few finished games, one quiet line asking for a rating; either answer ends it for good.
        let askRating = !S.ratingAsked && saved.length >= 3;
        showPanel('<div class="jp-final-head"><div><h1>' + title + '</h1><p class="jp-final-line">' + finalLine(names) + '</p><div class="jp-note">' + sub + '</div></div><div class="jp-final-actions">' + actions + '</div></div>' + challengeResult(mine) + (G.daily ? '<div class="jp-challenge jp-daily-result" role="status"></div>' : '') +
            '<div class="jp-chal-row">' + (askRating ? '<span class="jp-rate-ask">Enjoying it? <a class="jp-link" href="' + STORE + '/reviews" target="_blank" rel="noopener">Rate it in the Chrome Web Store</a> so more people find it. <button class="jp-rate-no" title="Don\'t ask again" aria-label="Don\'t ask again">×</button></span>' : '') + '</div>' +
            '<div class="jp-final-grid' + (chart ? '' : ' jp-one') + '"><div class="jp-final-left">' + sections +
                '' + (G.daily || online() ? '' : '<div class="jp-daily-offer" hidden></div>') + '<details class="jp-numbers"><summary>All the numbers</summary>' + dynamicsTable() + moreNumbers() + '<p class="jp-note">' + CORYAT + '</p></details></div>' +
            (chart ? '<div class="jp-final-right">' + chart + '</div>' : '') + '</div>').classList.add('jp-final-panel');
        if (names.length > 1 && G.scores[winner] > 0 && (online() ? isMe(winner) : isHuman(winner))) { U.stage.querySelector('.jp-final-panel').classList.add('jp-marquee'); if (cheer) confetti(); }
        U.stage.querySelector('.jp-chal').onclick = function() { openChallenge(U.stage.querySelector('.jp-chal-row'), mine); };
        U.stage.querySelectorAll('.jp-rate-ask a, .jp-rate-no').forEach(function(b) { b.addEventListener('click', function() { S.ratingAsked = true; saveSettings(); let r = U.stage.querySelector('.jp-rate-ask'); if (r) r.remove(); }); });
        let pv = U.stage.querySelector('.jp-prev');
        if (pv) pv.onclick = function() { goToGame(prevGameLink()); };
        let nx = U.stage.querySelector('.jp-next');
        if (nx) nx.onclick = function() { goToGame(nextGameLink()); };
        U.stage.querySelectorAll('.jp-scores').forEach(function(b) { b.onclick = function() { showScores(showFinalStandings, b.dataset.player); }; });
        let er = U.stage.querySelector('.jp-edit-results');
        if (er) er.onclick = function() { showPauseMenu(); swapPauseContents('results'); };
        bindDynamics(U.stage);
        showDaily(U.stage);
        offerDaily(U.stage);
        afterSavedGame();
        U.stage.querySelector('.jp-again').onclick = function() { if (online()) { JPOnline.disconnect(); G.online = null; loadSettings(); G.humans = humanNames(); G.scores = { }; for (let n of allPlayers()) G.scores[n] = 0; G.recorded = null; G.recordedAll = null; renderPodiums(); } showSetup(); };
        U.stage.querySelector('.jp-close').onclick = function() { quitLive(); };
        setHint('');
    }

    // ---- challenges: "I scored this on that game; beat me" ------------------------
    // A link to the J-Play Live page with the game, a name and the score in it. The page says who
    // sent it, offers the extension to someone who doesn't have it, and opens the game with
    // #jplive-challenge=name~score~coryat~run (ghost.js), which this file reads. Nothing goes through a server.
    const SITE = 'https://jmckee1727.github.io/j-play-live/';
    const STORE = 'https://chromewebstore.google.com/detail/knmdbebngmkekoeoaoekogeaipinklnp';
    let challenge = null;   // { name, score, coryat } for this page's game
    function readChallenge(raw) {
        let t; try { t = decodeURIComponent(raw); } catch (e) { return null; }
        let p = t.split('~'), score = parseInt(p[1], 10), cor = parseInt(p[2], 10);
        let name = String(p[0] || '').replace(/[^\p{L}\p{N} .'\-]/gu, '').trim().slice(0, 20);
        if (!name || !isFinite(score) || Math.abs(score) > 1000000) return null;
        return { name: name, score: score, coryat: isFinite(cor) && Math.abs(cor) <= 1000000 ? cor : null, run: typeof JPGhost !== 'undefined' ? JPGhost.decode(p[3]) : null, short: p[4] == 's' };
    }
    function challengeLink(name, entry) { return SITE + '#challenge=' + encodeURIComponent([ gameId(), name.replace(/~/g, ''), entry.score, entry.coryat == null ? '' : entry.coryat ].concat(entry.short ? [ myRun() || '', 's' ] : myRun() || [ ]).join('~')).replace(/%20/g, '+'); }
    function inviteLink(code, game) { return SITE + '#join=' + encodeURIComponent(code + '~' + game); }
    function challengeBanner() {
        if (!challenge) return '';
        if (!challenge.run || humanNames().length != 1) return '<div class="jp-challenge"><b>' + esc(challenge.name) + '</b> scored <b>' + money(challenge.score) + '</b> on ' + (challenge.short ? 'a short version of ' : '') + 'this game. Beat that.</div>';
        return '<div class="jp-challenge"><b>Play against ' + esc(challenge.name) + '</b>, who scored <b>' + money(challenge.score) + '</b> on ' + (challenge.short ? 'a short version of ' : '') + 'this game. They ring in when they did that day and know what they knew.</div>';
    }
    function challengeResult(entry) {
        if (!challenge || !entry) return '';
        let gh = G.ghost && ghostNames()[0], theirs = gh ? G.scores[gh] : challenge.score, d = entry.score - theirs, who = esc(challenge.name);
        return '<div class="jp-challenge">' + (d > 0 ? '<b>You beat ' + who + '</b> by ' + money(d) + ' (' + money(entry.score) + ' to ' + money(theirs) + ').' : d < 0 ? '<b>' + who + ' still has you</b> by ' + money(-d) + ' (' + money(theirs) + ' to ' + money(entry.score) + ').' : '<b>A tie with ' + who + '</b> at ' + money(entry.score) + '.') + '</div>';
    }
    // The saved game that plays along: one opponent, for one person at the keyboard.
    function ghostForGame() {
        if (!challenge || !challenge.run || humanNames().length != 1) return null;
        let name = challenge.name, taken = archiveNames().concat([ YOU ]);
        while (taken.some(function(n) { return n.toLowerCase() == name.toLowerCase(); })) name += ' 2';
        return { name: name, run: challenge.run };
    }
    // Your game as someone else can play against it (ghost.js), once it's finished.
    function myRun() {
        if (typeof JPGhost === 'undefined' || online() || humans().length != 1 || !G.recorded) return null;
        let run = { clues: { }, fj: null }, share = function(r) { return r.max > 0 ? clamp(r.amount / r.max, 0, 1) : 0; };
        for (let n in G.late || { }) run.clues[n] = { late: true, t: G.late[n] };
        for (let r of G.results) {
            if (r.outcome == 'none') { if (r.kind != 'fj') delete run.clues[r.num]; continue; }
            let right = r.outcome == 'right';
            if (r.kind == 'fj') run.fj = { bet: share(r), right: right };
            else if (r.kind == 'dd') run.clues[r.num] = { bet: share(r), right: right };
            else run.clues[r.num] = { right: right, t: r.t == null ? 1000 : r.t, again: !!r.again };
        }
        let text = JPGhost.encode(run);
        return JPGhost.decode(text) ? text : null;
    }
    // The button on the final screen: a name (once), then the message is on the clipboard.
    function openChallenge(row, entry) {
        let known = S.challengeName || (typeof JPOnline !== 'undefined' && JPOnline.profile ? JPOnline.profile.name : '') || (S.players[0].name && S.players[0].name != YOU ? S.players[0].name : '');
        row.innerHTML = '<label>Your name <input type="text" class="jp-chal-name" maxlength="20" placeholder="what your friend calls you"></label> <button class="jp-btn jp-chal-copy">Copy the challenge</button> <span class="jp-note jp-chal-note"></span>';
        let inp = row.querySelector('input'), btn = row.querySelector('.jp-chal-copy');
        inp.value = known;
        let go = function() {
            let name = inp.value.trim();
            if (!name) { inp.focus(); return; }
            S.challengeName = name; saveSettings();
            copyText('I scored ' + money(entry.score) + ' on ' + gameTitle() + ' in J-Play Live. Think you can beat me? You play against my actual game: ' + challengeLink(name, entry), btn, 'Copied');
            row.querySelector('.jp-chal-note').textContent = 'Paste it in a text or a chat. It opens this same game and you play along at a podium, ringing in when you did.';
        };
        btn.onclick = go;
        inp.addEventListener('keydown', function(e) { if (e.key == 'Enter') { e.preventDefault(); go(); } e.stopPropagation(); });
        (known ? btn : inp).focus();
    }

    // The archive's "[next game >>]" and "[<< previous game]" links on this page, if there are any.
    function nextGameLink() {
        let links = document.querySelectorAll('a[href*="showgame.php?game_id="]');
        for (let a of links) if (/next game/i.test(a.textContent)) return a;
        return null;
    }
    function prevGameLink() {
        let links = document.querySelectorAll('a[href*="showgame.php?game_id="]');
        for (let a of links) if (/previous game/i.test(a.textContent)) return a;
        return null;
    }
    // Go to another game's page; the hash tells the extension there to open
    // the live overlay straight away (one click starts it — the browser needs
    // a click on the new page before it will play audio).
    function goToGame(a) {
        if (!a) return;
        saveSettings();
        quitLive();
        location.href = a.href.replace(/#.*$/, '') + '#jplive-next';
    }
    function goToNextGame() { goToGame(nextGameLink()); }
    // ---- today's game (daily.js): the date picks it, the page here checks that the archive has enough of it ----
    let dailyKey = null;                                  // the day this page's game belongs to; '' for any other game
    function dailyParts() { return { clues: roundNums('J').length, people: archiveNames().length, final: !!fjInfo() }; }
    function dailyHere() {
        if (dailyKey != null) return dailyKey;
        if (typeof JPDaily == 'undefined') return '';
        let today = JPDaily.dayKey();                     // reached some other way: only the day's first choice is certain to be it
        return JPDaily.attemptOf(today, gameId()) == 0 && JPDaily.complete(dailyParts()) ? today : '';
    }
    // From a link to today's game. One the archive has only in part is passed over, the same way for everyone.
    function openDaily() {
        let today = JPDaily.dayKey(), at = JPDaily.attemptOf(today, gameId()), go = function(id, hash) { location.replace('showgame.php?game_id=' + id + hash); };
        if (at < 0) { go(JPDaily.gameFor(today, 0), '#jplive-daily'); return; }      // a link kept from another day
        if (!document.getElementById('live_btn') || !JPDaily.complete(dailyParts())) {
            if (at + 1 < JPDaily.TRIES) go(JPDaily.gameFor(today, at + 1), '#jplive-daily'); else go(JPPlayed.FIRST_GAME, '#jplive-play');
            return;
        }
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
        dailyKey = JPDaily.here = today; JPDaily.settle(today, gameId());
        startLiveGame();
    }
    function dailyBanner() {
        let day = challenge || online() ? '' : dailyHere();
        return day ? '<div class="jp-challenge jp-daily"><b>' + esc(JPDaily.name(day)) + '.</b> One round and the final, the same for everyone today. Your first try counts.</div>' : '';
    }
    function dailyResult() {
        let recs = humanRecs().map(function(r) { return { round: r.kind == 'fj' ? 'FJ' : r.round, outcome: r.outcome }; }), d = DIFFICULTY[S.difficulty];
        return { run: G.recorded.id + (G.dailyAgain ? '-again' : ''), score: G.scores[YOU], place: G.recorded.place, of: allPlayers().length, level: realNames().length && d && S.difficulty != 'custom' ? d.label.replace(/ \(.*$/, '') : '',
            one: JPDaily.marks(recs, 'J'), two: JPDaily.marks(recs, 'DJ'), fin: JPDaily.marks(recs, 'FJ') };
    }
    // The end of a daily game: what goes to your friends, as they will see it, and the button that copies it.
    function showDaily(panel) {
        let box = panel.querySelector('.jp-daily-result'), btn = panel.querySelector('.jp-daily-copy'); if (!box || !btn) return;
        let day = G.daily;
        JPDaily.finish(day, dailyResult(), function(v, counts) {
            if (!box.isConnected) return;
            let res = v.done[day], n = JPDaily.streak(v.done, day);
            box.innerHTML = '<div><b>' + esc(JPDaily.name(day)) + (counts ? '' : ': your first try counts, ' + money(res.score)) + '.</b> ' + (n > 1 ? n + ' days in a row. ' : '') + 'There\'s a new one tomorrow.</div>'
                + '<div class="jp-daily-marks">' + JPDaily.rows(res).map(function(r) { return '<span>' + esc(r) + '</span>'; }).join(' ') + '</div>';
            btn.onclick = function() { copyText(JPDaily.shareText(day, res, SITE + '#daily'), btn, 'Copied: paste it to a friend'); };
        });
    }

    // On a page opened by "Play the next game", or from the welcome page: open the overlay ready to start.
    function autoOpenIfRequested() {
        if (location.hash == '#jplive-daily') { openDaily(); return; }
        if (!/^#jplive-(next|play|first)$/.test(location.hash)) return;
        justInstalled = location.hash == '#jplive-first';
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
        if (!document.getElementById('live_btn')) return;
        startLiveGame();
    }
    // "Play the game after it" from the archive's pages, for a game that had
    // no next game when it was played: forward to the next game if the archive
    // has one now, otherwise say so. #jplive-prev does the same for the game before.
    function continueIfRequested() {
        if (location.hash == '#jplive-prev') {
            let b = prevGameLink();
            if (b) { location.replace(b.href.replace(/#.*$/, '') + '#jplive-next'); return; }
            try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
            if (!document.getElementById('live_btn')) return;
            startLiveGame();
            let p0 = showPanel('<h1>No earlier game</h1><p>' + esc(gameTitle()) + ' is the first game in the archive\'s list, so there is nothing before it.</p><p style="margin-top:1em"><button class="jp-btn jp-again">Play this game</button> <button class="jp-btn jp-secondary jp-cancel">Back to the page</button></p>');
            p0.querySelector('.jp-again').onclick = function() { showSetup(); };
            p0.querySelector('.jp-cancel').onclick = function() { quitLive(); };
            return;
        }
        if (location.hash != '#jplive-continue') return;
        let a = nextGameLink();
        if (a) { location.replace(a.href.replace(/#.*$/, '') + '#jplive-next'); return; }
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
        if (!document.getElementById('live_btn')) return;
        startLiveGame();
        let panel = showPanel('<h1>No next game yet</h1><p>' + esc(gameTitle()) + ' is still the newest game in the archive, so the one after it isn\'t there yet. Check back after the next episode is added — or play this one again.</p>' +
            '<p style="margin-top:1em"><button class="jp-btn jp-again">Play this game again</button> <button class="jp-btn jp-secondary jp-cancel">Back to the page</button></p>');
        panel.querySelector('.jp-again').onclick = function() { showSetup(); };
        panel.querySelector('.jp-cancel').onclick = function() { quitLive(); };
        setHint('');
    }
    // Online: a game's room (everyone lands here), a lobby invite, or just the online menu.
    function onlineIfRequested() {
        let mch = location.hash.match(/^#jplive-challenge=(.+)$/);
        if (mch) {
            try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
            if (!document.getElementById('live_btn')) return;
            challenge = readChallenge(mch[1]);
            startLiveGame();
            return;
        }
        let msaved = location.hash.match(/^#jplive-saved=([0-9a-f-]{36})$/);
        if (msaved) {
            try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
            if (!document.getElementById('live_btn') || !onlineAvailable()) return;
            JPOnline.init().then(function() { return JPOnline.getSaved(msaved[1]); }).then(function(g) {
                let run = g && JPGhost.decode(g.run);
                if (run && +g.game == +gameId()) challenge = { name: String(g.name).slice(0, 20), score: +g.score || 0, coryat: null, run: run, id: g.id };
                startLiveGame();
            });
            return;
        }
        let mroom = location.hash.match(/^#jplive-room=([0-9a-f-]{36})$/), mjoin = location.hash.match(/^#jplive-join=([A-Za-z]{4,8})$/);
        if (mroom) { onlineLanding(mroom[1]); return; }
        if (!document.getElementById('live_btn') || !onlineAvailable()) return;
        if (mjoin) {
            try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
            startLiveGame();
            let code = mjoin[1].toUpperCase();
            let join = function() { JPOnline.joinRoom(code).then(showLobby).catch(function(e) { let p = showPanel('<h1>Could not join</h1><p>' + esc(e.message) + '</p><p><button class="jp-btn jp-cancel">Back</button></p>'); p.querySelector('.jp-cancel').onclick = function() { showSetup(); }; }); };
            JPOnline.init().then(function() { if (JPOnline.signedIn) join(); else showOnlineSignIn(showSetup, 'A friend is waiting for you in lobby ' + code + '. Pick a name and you\'re in.', 'up', join); });
        } else if (location.hash == '#jplive-online') {
            S.peopleOpen = true; saveSettings();
            try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
            startLiveGame();
        }
    }
    // archive.js builds the page (and the Play Live button) at load; look after it.
    if (/^#jplive-(next|play|first|daily|continue|prev|online|room=|join=|challenge=|saved=)/.test(location.hash) || keptHere()) {
        let tries = 0;
        let t = setInterval(function() {
            let noBoard = location.hash == '#jplive-daily' && document.readyState == 'complete' && !document.getElementById('jeopardy_round');     // nothing to wait for
            if (document.getElementById('live_btn') || noBoard || ++tries > 50) {
                clearInterval(t); autoOpenIfRequested(); continueIfRequested(); onlineIfRequested();
                if (!location.hash && !liveActive && keptHere() && document.getElementById('live_btn')) { startLiveGame(); showBackIn(keptRoom()); }
            }
        }, 100);
    }
    // Games finished before the archive's pages kept the list: fill it in.
    if (typeof JPPlayed != 'undefined') JPPlayed.importScores(loadScores());
    labelPlayButton();

})();
