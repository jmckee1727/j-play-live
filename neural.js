// neural.js -- the game page's client for the studio voice (offscreen/tts.js).
//
// JPNeural.speak(text) plays a synthesized line through the page's audio
// graph (so Pause freezes it with everything else). Audio is fetched from the
// engine over extension messaging and cached by text, and a background
// prefetch queue keeps the next clues ready so there is nothing to wait for
// during play. If the engine is unavailable or fails, callers fall back to the
// system voice (JPAudio handles that).

var JPNeural = (function() {
    'use strict';

    let tabId = null;
    let engineOk = null;          // null unknown, true/false after the first ensure
    let state = { loaded: false, loading: false, device: null, dtype: null, error: null, progress: null };
    let listeners = [ ];          // status listeners
    let cache = new Map();        // key -> { rate, pcm: Int16Array, ms }
    let inflight = new Map();     // key -> Promise
    let queue = [ ];              // [{ key, text, voice, speed, priority, resolve, reject }]
    let pumping = false;
    let playing = null;           // { source, resolve }
    let voicesCache = null;
    let speaking = 0;             // counts speak() calls and stops: a line still being made when it's no longer wanted never plays
    let rtf = null;               // seconds of work per second of speech, lately (the engine reports both)
    let kept = new Set();         // keys of lines worth keeping on this computer (the host's stock lines)

    function key(text, voice, speed) { return voice + '|' + speed.toFixed(2) + '|' + text; }

    function emit(ev) { listeners.slice().forEach(function(f) { try { f(ev, state); } catch (e) { } }); }
    function onStatus(f) { listeners.push(f); return function() { listeners = listeners.filter(function(x) { return x !== f; }); }; }

    // Messages from the engine (progress, loaded, error) arrive via background.js.
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener(function(msg) {
            if (!msg || msg.type != 'tts-event') return;
            if (msg.event == 'progress') { state.progress = { loaded: msg.loaded, total: msg.total, file: msg.file, status: msg.status }; emit('progress'); }
            else if (msg.event == 'loaded') { state.loaded = true; state.loading = false; state.device = msg.device; state.dtype = msg.dtype; state.error = null; emit('loaded'); }
            else if (msg.event == 'error') { state.loading = false; state.error = msg.error; emit('error'); }
        });
    }

    function available() { return typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.sendMessage && chrome.runtime.id); }

    async function ensure() {
        if (!available()) { engineOk = false; throw new Error('extension messaging unavailable'); }
        let r = await chrome.runtime.sendMessage({ type: 'tts-ensure' });
        if (!r || !r.ok) { engineOk = false; throw new Error(r && r.error ? r.error : 'voice engine unavailable'); }
        tabId = r.tabId;
        engineOk = true;
        return r;
    }

    async function rpc(op, data) {
        if (engineOk === null || tabId == null) await ensure();
        let r = await chrome.runtime.sendMessage(Object.assign({ type: 'tts', op: op, tabId: tabId }, data || { }));
        if (!r) throw new Error('no reply from the voice engine');
        if (r.ok === false) throw new Error(r.error || 'voice engine error');
        return r;
    }

    async function caps() {
        let c = await rpc('caps');
        state.loaded = !!c.loaded; state.device = c.device; state.dtype = c.dtype;
        return c;
    }

    async function voices() {
        if (voicesCache) return voicesCache;
        let r = await rpc('voices');
        voicesCache = r.voices || [ ];
        return voicesCache;
    }

    // Download (first time) and load the model. device: 'webgpu' | 'wasm'; dtype optional (the engine
    // picks); opts.check: on WebGPU, compare its voice with the CPU's once and fall back if it is garbled.
    async function load(device, dtype, opts) {
        state.loading = true; state.error = null; state.progress = null; state.note = null; emit('loading');
        try {
            let req = { device: device };
            if (dtype) req.dtype = dtype;
            if (opts && opts.check) req.check = true;
            let r = await rpc('load', req);
            if (!r.ok && device == 'webgpu') {
                // Drivers vary, and some GPUs garble the voice; fall back to the CPU build
                // (the build already on disk when there is one, so nothing new downloads).
                if (r.badVoice) state.note = 'The graphics processor garbled the voice on this computer, so it runs on the CPU.';
                emit('fallback');
                r = await rpc('load', r.fallbackDtype ? { device: 'wasm', dtype: r.fallbackDtype } : { device: 'wasm' });
            }
            if (!r.ok) throw new Error(r.error || 'could not load the voice');
            state.loaded = true; state.loading = false; state.device = r.device; state.dtype = r.dtype;
            cache.clear(); rtf = null;
            emit('loaded');
            return r;
        } catch (e) {
            state.loading = false; state.loaded = false; state.error = e.message || String(e);
            emit('error');
            throw e;
        }
    }

    async function unload() { try { await rpc('unload'); } catch (e) { } state.loaded = false; state.device = null; cache.clear(); emit('unloaded'); }

    // ---- slow computers ------------------------------------------------------
    // Without a graphics chip a line can take longer to make than to say. There, a line is made
    // and played in its natural parts (a clause at a time): the first words come much sooner, and
    // something urgent never waits behind a long line. Fast computers make every line whole.
    function pace() { return rtf != null ? rtf : state.device != 'wasm' ? 0.3 : lastPace() || 1.2; }
    function slow() { return pace() > 0.55; }
    // How fast this computer was the last time, for the choices made before the first line is.
    function lastPace() { try { let o = JSON.parse(localStorage.getItem('jpVoicePace')); return o && o.d == state.dtype ? +o.f || null : null; } catch (e) { return null; } }
    function savePace() { if (state.device == 'wasm' && rtf != null) try { localStorage.setItem('jpVoicePace', JSON.stringify({ d: state.dtype, f: +rtf.toFixed(2) })); } catch (e) { } }
    const PART_MIN = 18, PART_LONG = 72;
    function splitLine(text) {
        let out = [ ], cur = '';
        // Breaks: after a sentence, a pause ("...") or a comma/colon/dash. Not after an initial or an abbreviation.
        let words = String(text).split(' ');
        for (let i = 0; i < words.length; i++) {
            let w = words[i], next = words[i + 1] || '';
            cur += (cur ? ' ' : '') + w;
            let end = /[.!?…]["')\]]*$/.test(w) ? (w.length > 4 || /^\.{3}$/.test(w) || /[!?]/.test(w)) && !/^[A-Z]\.|\.[A-Za-z]\./.test(w) : /[,:;]["')\]]*$/.test(w) || /^(--|\u2014|\u2013)$/.test(w);
            if (/,$/.test(w) && /^["'(]?[A-Z]/.test(w) && /^[A-Z]/.test(next)) end = false;     // "Duluth, Minnesota" stays together
            if (end && cur.length >= PART_MIN) { out.push(cur); cur = ''; }
        }
        if (cur) { if (out.length && cur.length < 9) out[out.length - 1] += ' ' + cur; else out.push(cur); }
        // A long stretch with no punctuation breaks before a joining word near its middle.
        let done = [ ];
        for (let p of out) {
            while (p.length > PART_LONG) {
                let best = -1, re = / (?=(?:and|or|but|that|who|whose|which|when|where|while|because|before|after|until|from|with|into|for|in|on|by|as) )/gi, m;
                while ((m = re.exec(p))) if (m.index >= 26 && p.length - m.index >= 26 && (best < 0 || Math.abs(m.index - p.length / 2) < Math.abs(best - p.length / 2))) best = m.index;
                if (best < 0) break;
                done.push(p.slice(0, best)); p = p.slice(best + 1);
                if (p.length <= PART_LONG) break;
            }
            done.push(p);
        }
        return done;
    }
    function partsOf(text) { text = String(text || '').trim(); let p = slow() ? splitLine(text) : [ text ]; return p.length > 1 ? p : [ text ]; }
    // Roughly how long a line lasts, silence at its ends included.
    function guessSeconds(text, speed) { return 0.8 + 0.072 * text.length / speed; }
    // The model puts about 0.4 s of silence before every line and 0.6 s after. The lead goes, so
    // the host starts when he's asked to; the tail goes too where another part follows.
    function trimmed(clip, tail) {
        let a = clip.pcm, lim = 260, i = 0, j = a.length;
        if (!a.length) return a;
        while (i < a.length && Math.abs(a[i]) < lim) i++;
        if (i == a.length) return a;
        i = Math.max(0, i - Math.round(clip.rate * 0.06));
        if (tail != null) { while (j > i && Math.abs(a[j - 1]) < lim) j--; j = Math.min(a.length, j + Math.round(clip.rate * tail)); }
        return a.subarray(i, j);
    }

    function b64ToInt16(b64) {
        let bin = atob(b64);
        let bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Int16Array(bytes.buffer);
    }

    // ---- the synthesis queue --------------------------------------------
    // The engine generates one utterance at a time, so the page hands it one
    // request at a time in priority order: what's needed now (priority 0)
    // before prefetch (1, 2, 3... in broadcast order).

    function synth(text, voice, speed, priority) {
        text = String(text || '').trim();
        if (!text) return Promise.resolve({ rate: 24000, pcm: new Int16Array(0), ms: 0 });
        let k = key(text, voice, speed);
        if (cache.has(k)) return Promise.resolve(cache.get(k));
        if (inflight.has(k)) {
            // Raise its priority if it is now needed sooner.
            let q = queue.find(function(x) { return x.key == k; });
            if (q && priority < q.priority) q.priority = priority;
            return inflight.get(k);
        }
        let p = new Promise(function(resolve, reject) {
            queue.push({ key: k, text: text, voice: voice, speed: speed, priority: priority, resolve: resolve, reject: reject });
        });
        inflight.set(k, p);
        pump();
        return p;
    }

    async function pump() {
        if (pumping) return;
        pumping = true;
        try {
            while (queue.length) {
                if (!state.loaded) { // nothing we can do until the model is in
                    let q = queue.splice(0); q.forEach(function(x) { inflight.delete(x.key); x.reject(new Error('voice not loaded')); });
                    break;
                }
                queue.sort(function(a, b) { return a.priority - b.priority; });
                let job = queue.shift();
                if (cache.has(job.key)) { inflight.delete(job.key); job.resolve(cache.get(job.key)); continue; }   // it came from the kept lines meanwhile
                try {
                    let r = await rpc('generate', { text: job.text, voice: job.voice, speed: job.speed, keep: kept.has(job.key) });
                    let out = { rate: r.rate || 24000, pcm: b64ToInt16(r.pcm || ''), ms: r.ms || 0, genMs: r.genMs || 0 };
                    if (out.genMs > 1 && out.ms > 600 && !r.kept) { let f = Math.min(6, out.genMs / out.ms); rtf = rtf == null ? f : rtf * 0.7 + f * 0.3; savePace(); }
                    cache.set(job.key, out);
                    if (cache.size > 700) { let first = cache.keys().next().value; cache.delete(first); }
                    job.resolve(out);
                } catch (e) {
                    job.reject(e);
                } finally {
                    inflight.delete(job.key);
                }
            }
        } finally {
            pumping = false;
        }
    }

    // Queue lines to synthesize ahead of time, in the order given.
    function prefetch(items, voice, speed, basePriority) {
        let p = basePriority == null ? 10 : basePriority;
        items.forEach(function(text, i) {
            partsOf(text).forEach(function(part, j) { synth(part, voice, speed, p + i + j * 0.01).catch(function() { }); });
        });
    }
    // Lines the host says in every game: kept on this computer once made, and fetched from there at once.
    async function keep(items, voice, speed) {
        let keys = [ ]; items.forEach(function(t) { partsOf(t).forEach(function(part) { kept.add(key(part, voice, speed)); keys.push(part); }); });
        keys = keys.filter(function(t) { let k = key(t, voice, speed); return !cache.has(k) && !inflight.has(k); });
        if (!keys.length) return;
        try {
            let r = await rpc('recall', { items: keys, voice: voice, speed: speed });
            (r.found || [ ]).forEach(function(f) { let k = key(f.text, voice, speed); if (!cache.has(k)) cache.set(k, { rate: f.rate, pcm: b64ToInt16(f.pcm), ms: f.ms, genMs: 0 }); });
        } catch (e) { }
    }
    function clearPrefetch() {
        let keep = queue.filter(function(x) { return x.priority <= 0; });
        let drop = queue.filter(function(x) { return x.priority > 0; });
        queue = keep;
        drop.forEach(function(x) { inflight.delete(x.key); x.reject(new Error('cancelled')); });
    }

    // ---- playback --------------------------------------------------------

    function stop() {
        speaking++;
        queue.forEach(function(q) { if (q.priority < 1) q.priority = 300 + q.priority; });   // no longer wanted now: behind what is
        if (playing) {
            let p = playing; playing = null;
            try { p.source.stop(); } catch (e) { }
            p.resolve(false);
        }
    }

    // Resolves true when the line has finished playing, false if stopped.
    async function speak(text, opts) {
        opts = opts || { };
        let voice = opts.voice || 'am_michael';
        let speed = +opts.speed || 1;
        let ctx = JPAudio.context();
        if (!ctx) throw new Error('no audio context');
        text = String(text || '').trim();
        stop();
        let mine = speaking, whole = key(text, voice, speed), parts = cache.has(whole) || inflight.has(whole) ? [ text ] : partsOf(text);
        let clips = parts.map(function(t, i) { return synth(t, voice, speed, i * 0.01); });
        clips.forEach(function(c) { c.catch(function() { }); });
        for (let i = 0; i < parts.length; i++) {
            let clip = await clips[i];
            if (mine != speaking) return false;
            if (i == 0 && parts.length > 1) { await holdBack(parts, voice, speed, clip); if (mine != speaking) return false; }
            await JPClock.whenRunning();
            if (mine != speaking) return false;
            let ok = await playClip(ctx, trimmed(clip, i < parts.length - 1 ? 0.22 : null), clip.rate, opts.volume);
            if (!ok || mine != speaking) return false;
        }
        return true;
    }
    // Starting the moment the first part is ready could leave a long hole before the next. Wait
    // just long enough that no hole is more than 0.7 s.
    async function holdBack(parts, voice, speed, first) {
        let work = 0, said = first.ms / 1000 - 0.8, wait = 0, f = pace();
        for (let j = 1; j < parts.length; j++) {
            let d = guessSeconds(parts[j], speed);
            if (!cache.has(key(parts[j], voice, speed))) work += d * f;
            wait = Math.max(wait, work - said - 0.7 * j);
            said += d - 0.8;
        }
        if (wait > 0.05) await new Promise(function(r) { setTimeout(r, Math.min(wait, 6) * 1000); });
    }
    function playClip(ctx, pcm, rate, volume) {
        return new Promise(function(resolve) {
            if (!pcm.length) { resolve(true); return; }
            let buf = ctx.createBuffer(1, pcm.length, rate);
            let ch = buf.getChannelData(0);
            for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
            let src = ctx.createBufferSource();
            src.buffer = buf;
            let gain = ctx.createGain();
            gain.gain.value = volume == null ? 1 : volume;
            src.connect(gain).connect(ctx.destination);
            let me = { source: src, resolve: resolve };
            playing = me;
            src.onended = function() { if (playing === me) { playing = null; resolve(true); } };
            if (ctx.state == 'suspended' && !JPClock.paused) ctx.resume().catch(function() { });
            src.start();
        });
    }

    function isPlaying() { return !!playing; }

    return {
        available: available, ensure: ensure, caps: caps, voices: voices, load: load, unload: unload,
        synth: synth, prefetch: prefetch, keep: keep, splitLine: splitLine, get rtf() { return rtf; }, get slow() { return slow(); }, get pace() { return pace(); }, clearPrefetch: clearPrefetch,
        speak: speak, stop: stop, isPlaying: isPlaying, onStatus: onStatus, rpc: rpc,
        get state() { return state; },
        get ready() { return state.loaded; },
        cacheSize: function() { return cache.size; },
        queueLength: function() { return queue.length; },
    };
})();
