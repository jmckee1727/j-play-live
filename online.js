// online.js -- accounts and online play: sign-in, the cloud copy of your
// results, lobbies, the matchmaking queue, ratings, and the realtime channel
// an online game runs on. Talks to the J-Play Live service (Supabase) through
// the vendored supabase-js. Nothing here runs until you sign in.
window.JPOnline = (function() {
    const URL = 'https://ckcgupksgfadhtyhycdl.supabase.co';
    const KEY = 'sb_publishable_yuyifKD-n51bRtmdzH_vlA_EdUgeJWX';
    let client = null, user = null, profile = null, ready = null;
    const log = [ ];
    function mlog(m) { log.push({ t: Date.now(), m: m }); if (log.length > 400) log.shift(); }

    // The session lives in the extension's storage, so every j-archive.com page (www or not) shares it.
    const storage = {
        getItem: function(k) { return new Promise(function(r) { try { chrome.storage.local.get([ k ], function(o) { r(o && o[k] != null ? o[k] : null); }); } catch (e) { r(null); } }); },
        setItem: function(k, v) { return new Promise(function(r) { try { let o = { }; o[k] = v; chrome.storage.local.set(o, function() { r(); }); } catch (e) { r(); } }); },
        removeItem: function(k) { return new Promise(function(r) { try { chrome.storage.local.remove([ k ], function() { r(); }); } catch (e) { r(); } }); },
    };
    let token = null;      // the session's access token, for the one call that can't wait
    function available() { return typeof supabase !== 'undefined' && !!supabase.createClient; }
    function init() {
        if (ready) return ready;
        if (!available()) return (ready = Promise.resolve(false));
        // Signing in once keeps you signed in on this computer: the service's sessions don't expire (no time box or
        // inactivity limit), the session sits in the extension's storage, and its tokens are renewed as you play.
        client = supabase.createClient(URL, KEY, { auth: { storage: storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'jpLiveAuth' },
            // A dropped connection is noticed by a missed heartbeat: every 10 seconds, not the default 30.
            realtime: { heartbeatIntervalMs: 10000 } });
        ready = restore().then(function(u) {
            user = u;
            return user ? loadProfile().then(function() { return true; }, function() { return true; }) : false;
        }).catch(function(e) { mlog('session: ' + e.message); return false; });
        client.auth.onAuthStateChange(function(ev, session) { token = session ? session.access_token : null; user = session ? session.user : null; if (!user) profile = null; });
        return ready;
    }
    // The saved session, renewed if it's old. A renewal that fails because the network or the service is briefly away
    // (the computer just woke, Wi-Fi is back, the free project is starting up) is tried again a few times, and if it
    // still can't get through, you stay signed in with the saved session: supabase-js keeps it and renews it once the
    // service answers. Only a session the service itself has ended (signed out, account deleted) asks for a sign-in.
    async function restore() {
        let waits = [ 1000, 3000 ];
        for (let i = 0; ; i++) {
            let r = await client.auth.getSession().catch(function(e) { return { data: { }, error: e }; });
            let session = r.data && r.data.session;
            if (session) { token = session.access_token; return session.user; }
            let saved = await savedSession();
            if (!saved) return null;   // nothing saved, or the service ended it
            if (i >= waits.length) { mlog('session: renewal still failing (' + (r.error ? r.error.message : '?') + '); staying signed in'); return saved.user || null; }
            mlog('session: renewal failed (' + (r.error ? r.error.message : '?') + '); trying again');
            await new Promise(function(res) { setTimeout(res, waits[i]); });
        }
    }
    async function savedSession() {
        let raw = await storage.getItem('jpLiveAuth');
        if (!raw) return null;
        try { let o = typeof raw == 'string' ? JSON.parse(raw) : raw; return o && o.refresh_token ? o : null; } catch (e) { return null; }
    }
    async function loadProfile() {
        if (!user) return null;
        let r = await client.from('profiles').select('*').eq('id', user.id).maybeSingle();
        profile = r.data || null;
        if (profile) client.from('profiles').update({ last_seen: new Date().toISOString() }).eq('id', user.id).then(function() { });
        return profile;
    }
    async function signUp(email, password, name) {
        let r = await fetch(URL + '/functions/v1/signup', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: KEY }, body: JSON.stringify({ email: email, password: password, name: name }) });
        let body = { }; try { body = await r.json(); } catch (e) { }
        if (!r.ok) throw new Error(body.error || ('sign-up failed (' + r.status + ')'));
        return signIn(email, password);
    }
    async function signIn(email, password) {
        let r = await client.auth.signInWithPassword({ email: email, password: password });
        if (r.error) throw new Error(/invalid/i.test(r.error.message) ? 'Wrong email or password.' : r.error.message);
        user = r.data.user;
        await loadProfile();
        return profile;
    }
    // Signing out here leaves your other computers signed in (supabase-js's default would end every session).
    async function signOut() { try { await client.auth.signOut({ scope: 'local' }); } catch (e) { } user = null; profile = null; }
    // Removes the account and everything filed under it.
    async function deleteAccount() {
        let s = await client.auth.getSession();
        let token = s.data && s.data.session ? s.data.session.access_token : null;
        if (!token) throw new Error('not signed in');
        let r = await fetch(URL + '/functions/v1/delete_account', { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + token } });
        let body = { }; try { body = await r.json(); } catch (e) { }
        if (!r.ok) throw new Error(body.error || ('could not delete the account (' + r.status + ')'));
        await signOut();
    }
    async function rpc(fn, args) {
        let r = await client.rpc(fn, args || { });
        if (r.error) throw new Error(r.error.message || String(r.error));
        return r.data;
    }
    async function rename(name) { let r = await client.from('profiles').update({ name: name }).eq('id', user.id); if (r.error) throw new Error(/unique|duplicate/i.test(r.error.message) ? 'That name is taken.' : r.error.message); profile.name = name; }

    // ---- the cloud copy of your results ---------------------------------------
    // entries: the extension's saved games (yours only); returns the ids of every game you've played, per the service.
    // The names of the people beside you stay on this computer: the service gets "Player 2".
    async function syncUp(entries) {
        let rows = (entries || [ ]).filter(function(e) { return e.gameId && e.id; }).map(function(e) {
            return { user_id: user.id, archive_game_id: +e.gameId, mode: (e.others || [ ]).some(function(o) { return !o.saved; }) ? 'local' : 'solo', local_id: e.id, played_at: e.date, score: e.score || 0, coryat: e.coryat, place: e.place, players: 1 + ((e.others || [ ]).length), won: !!e.won, answered: e.answered, correct: e.correct, dd: e.dd || null, fj: e.fj || null, opponents: (e.contestants || [ ]).concat((e.others || [ ]).map(function(o, i) { return { name: 'Player ' + (i + 2), score: o.score }; })) };
        });
        for (let i = 0; i < rows.length; i += 100) {
            let r = await client.from('results').upsert(rows.slice(i, i + 100), { onConflict: 'user_id,local_id', ignoreDuplicates: true });
            if (r.error) mlog('sync: ' + r.error.message);
        }
        let ids = [ ]; for (let e of entries || [ ]) if (e.gameId) ids.push(+e.gameId);
        return rpc('sync_played', { p_ids: ids });
    }
    async function myResults(limit) { let r = await client.from('results').select('*').eq('user_id', user.id).order('played_at', { ascending: false }).limit(limit || 200); return r.data || [ ]; }
    async function leaderboard() { let r = await client.from('leaderboard').select('*'); return (r.data || [ ]).map(function(x) { let o = Object.assign({ }, x); for (let k in o) if (k != 'id' && k != 'name' && o[k] != null) o[k] = +o[k] || 0; return o; }); }

    // ---- rooms and the queue -------------------------------------------------------
    function createRoom(gameId, settings) { return rpc('create_room', { p_game: gameId, p_settings: settings || { } }); }
    function joinRoom(code) { return rpc('join_room', { p_code: code }); }
    function roomState(id) { return rpc('room_state', { p_room: id }); }
    function setRoom(id, gameId, settings) { return rpc('set_room', { p_room: id, p_game: gameId, p_settings: settings }); }
    function startRoom(id) { return rpc('start_room', { p_room: id }); }
    function setPlayerStatus(id, ready, mic) { return rpc('set_player_status', { p_room: id, p_ready: ready, p_mic: mic }); }
    function leaveRoom(id) { return rpc('leave_room', { p_room: id }); }
    function abandonRoom(id) { return rpc('abandon_room', { p_room: id }); }
    function finishRoom(id, results) { return rpc('finish_room', { p_room: id, p_results: results }); }
    function enqueue(mode) { return rpc('enqueue', { p_mode: mode }); }
    function matchMe() { return rpc('match_me', { }); }
    function dequeue() { return rpc('dequeue', { }); }
    // The tab is closing: out of the queue at once, so nobody is matched with someone who isn't there.
    function dequeueNow() {
        if (!token) return;
        try { fetch(URL + '/rest/v1/rpc/dequeue', { method: 'POST', keepalive: true, headers: { apikey: KEY, authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}' }).catch(function() { }); } catch (e) { }
    }
    // What the service knows about right now: how many others are waiting for each kind of
    // match, and (if set there) the weekly match hour. A service without the function answers
    // null, once per page, and everything works as if nobody had asked.
    let noOnlineNow = false;
    async function onlineNow() {
        if (!user || noOnlineNow) return null;
        try { return await rpc('online_now', { }); } catch (e) { if (/online_now|schema cache|does not exist/i.test(e.message)) noOnlineNow = true; return null; }
    }

    // ---- saved games: playing against people who aren't online (ghost.js) ---------------
    // A service without these functions answers null once, and nothing about them is shown.
    let noSaved = false;
    async function savedCall(fn, args) {
        if (!user || noSaved) return null;
        try { return await rpc(fn, args || { }); } catch (e) { if (/saved_game|offer_game|withdraw_games|schema cache|does not exist/i.test(e.message)) noSaved = true; mlog(fn + ': ' + e.message); return null; }
    }
    function savedHome() { return savedCall('saved_games_home'); }              // { news: [ { name, game, score, yours } ], mine, open }
    function findSaved() { return savedCall('find_saved_game'); }               // { id, game, name, score, run } or null
    function getSaved(id) { return savedCall('saved_game', { p_id: id }); }
    function offerGame(game, run, score) { return savedCall('offer_game', { p_game: game, p_run: run, p_score: score }); }
    function finishSaved(id, score, theirs) { return savedCall('finish_saved_game', { p_id: id, p_score: score, p_their_score: theirs }); }
    function withdrawGames() { return savedCall('withdraw_games'); }

    // ---- the weekly match hour -------------------------------------------------------
    // One hour a week when everyone who wants a match looks for one at the same time. The time is
    // kept by the clock of one city, so it stays put there when the clocks change. The service
    // can move it (meta 'match_hour', same fields) without a new version of the extension.
    const MATCH_HOUR = { day: 0, hour: 20, minutes: 60, tz: 'America/New_York' };   // day 0 = Sunday
    const DAY2 = [ 'SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA' ];
    let matchCfg = MATCH_HOUR;
    function setMatchHour(c) {
        if (!c || typeof c != 'object') return;
        let ok = c.day >= 0 && c.day <= 6 && c.hour >= 0 && c.hour <= 23 && c.minutes >= 15 && c.minutes <= 240;
        try { new Intl.DateTimeFormat('en-US', { timeZone: c.tz }); } catch (e) { ok = false; }
        if (ok && c.tz) matchCfg = { day: Math.floor(c.day), hour: Math.floor(c.hour), minutes: Math.floor(c.minutes), tz: String(c.tz) };
    }
    // The wall clock in a time zone at an instant, as if it were UTC.
    function wallAt(t, tz) {
        let o = { }; for (let p of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(t))) o[p.type] = +p.value;
        return Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second);
    }
    // The instant at which that zone's clock shows `wall`.
    function fromWall(wall, tz) { let t = wall; for (let i = 0; i < 3; i++) t += wall - wallAt(t, tz); return t; }
    // The match hour that is on now, or the next one.
    function matchHour(now, cfg) {
        cfg = cfg || matchCfg; now = now == null ? Date.now() : now;
        let w = new Date(wallAt(now, cfg.tz));
        for (let d = -1; d < 9; d++) {
            let day = new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate() + d, cfg.hour));
            if (day.getUTCDay() != cfg.day) continue;
            let start = fromWall(day.getTime(), cfg.tz), end = start + cfg.minutes * 60000;
            if (end > now) return { start: start, end: end, on: start <= now };
        }
        return null;
    }
    function icsLocal(t, tz) { return new Date(wallAt(t, tz)).toISOString().replace(/[-:]/g, '').slice(0, 15); }
    const HOUR_TITLE = 'J-Play Live match hour', HOUR_TEXT = 'Open any game on j-archive.com, click Play Live, then Unrated match or Ranked match.';
    function matchHourGoogle(now) {
        let m = matchHour(now), tz = matchCfg.tz;
        return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(HOUR_TITLE) + '&dates=' + icsLocal(m.start, tz) + '/' + icsLocal(m.end, tz) +
            '&ctz=' + encodeURIComponent(tz) + '&recur=' + encodeURIComponent('RRULE:FREQ=WEEKLY;BYDAY=' + DAY2[matchCfg.day]) + '&details=' + encodeURIComponent(HOUR_TEXT) + '&location=' + encodeURIComponent('https://j-archive.com');
    }
    // A calendar file any other calendar opens, with a reminder ten minutes before.
    function matchHourIcs(now) {
        let m = matchHour(now), tz = matchCfg.tz;
        return [ 'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//J-Play Live//Match hour//EN', 'BEGIN:VEVENT', 'UID:match-hour@j-play-live', 'DTSTAMP:' + new Date(now == null ? Date.now() : now).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z',
            'DTSTART;TZID=' + tz + ':' + icsLocal(m.start, tz), 'DTEND;TZID=' + tz + ':' + icsLocal(m.end, tz), 'RRULE:FREQ=WEEKLY;BYDAY=' + DAY2[matchCfg.day],
            'SUMMARY:' + HOUR_TITLE, 'DESCRIPTION:' + HOUR_TEXT.replace(/,/g, '\\,'), 'URL:https://j-archive.com', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + HOUR_TITLE, 'TRIGGER:-PT10M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '' ].join('\r\n');
    }
    function reroll(id) { return rpc('reroll_game', { p_room: id }); }
    function noteMaxGame(id) { if (user && id > 0) rpc('note_max_game', { p_id: id }).catch(function() { }); }

    // ---- the game channel ----------------------------------------------------------
    // Broadcast messages between the players of one room, with presence, an
    // inbox that waitFor() reads (a message may land before the game is ready
    // for it), and a clock synced to the host's for the buzzer race.
    let channel = null, roomId = null, inbox = [ ], seq = 0, listeners = [ ], present = { }, presenceCb = null, offset = 0, hostId = null, rtt = null;
    // Catch-up after a dropped connection: every message carries its sender's own running
    // number (n). Each client keeps what it sent and the highest number it has seen from
    // each sender; when its channel comes back after a drop (a Wi-Fi blip, a laptop lid, a
    // tab Chrome put to sleep) it asks everyone to send again what came after those
    // numbers, and a message seen twice is dropped. Without this, a message missed during
    // the drop was gone for good and that player's game stalled ("Connection lost").
    let sentN = 0, sentLog = [ ], lastFrom = { }, seenIds = { }, joins = 0, reconnectCb = null;
    let conn = 0;          // counts connect()/disconnect() calls: work left over from an earlier room stops itself
    let stopTrying = null; // ends a connect() that is still trying
    function nap(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }
    // Joins the room's channel, trying again until it gets in: the realtime service refuses or
    // ignores the first tries while it wakes up. Rejects at the deadline, or when disconnect()
    // is called meanwhile. Once in, the channel is kept up: supabase-js rejoins after a dropped
    // socket by itself, and a channel the service closed (which it never reopens) or can't get
    // back within a few seconds is replaced here.
    //   opts: { onRetry(n, why), tryMs, retryMs, deadlineMs, quiet }
    //   quiet: coming back to a game that is going on. This page listens and may speak, but isn't shown as
    //   present until arrive(), so nobody waits for a player whose page isn't ready yet.
    function connect(id, host, onPresence, opts) {
        disconnect();
        opts = Object.assign({ tryMs: 12000, retryMs: 1500, deadlineMs: 180000, onRetry: null }, opts || { });
        roomId = id; hostId = host; presenceCb = onPresence || null; inbox = [ ]; present = { }; offset = 0; rtt = null;
        shown = !opts.quiet; sentLog = [ ]; lastFrom = { }; seenIds = { }; joins = 0;
        // The others drop a number they have already had from this player, and after a reload this page no
        // longer knows how far it got: it goes on from the clock, which is always further.
        sentN = opts.quiet ? Date.now() : 0;
        let mine = conn, t0 = Date.now(), left = new Promise(function(r) { stopTrying = r; });
        return (async function() {
            for (let n = 1; ; n++) {
                let r = await Promise.race([ openChannel(id, mine, opts), left ]);
                if (mine != conn) throw new Error('left the game while joining');
                if (r === true) { stopTrying = null; return true; }
                if (Date.now() - t0 > opts.deadlineMs) { disconnect(); throw new Error('could not join the game channel (' + r + ')'); }
                mlog('join try ' + n + ' failed (' + r + ')');
                if (opts.onRetry) { try { opts.onRetry(n, r); } catch (e) { } }
                await Promise.race([ nap(Math.min(opts.retryMs * n, 5000)), left ]);
                if (mine != conn) throw new Error('left the game while joining');
            }
        })();
    }
    // One channel for the room: resolves true when it's joined, or the reason it wasn't.
    async function openChannel(id, mine, opts) {
        if (channel) { let old = channel; channel = null; try { await Promise.race([ client.removeChannel(old), nap(500) ]); } catch (e) { } }
        if (mine != conn) return 'left';
        return new Promise(function(resolve) {
            let settled = false, joined = false, dead = false, watchdog = null;
            let ch = channel = client.channel('room:' + id, { config: { private: true, broadcast: { self: false, ack: false }, presence: { key: user.id } } });
            let current = function() { return mine == conn && channel === ch && !dead; };
            let settle = function(v) { if (!settled) { settled = true; clearTimeout(limit); if (v !== true) dead = true; resolve(v); } };
            let limit = setTimeout(function() { settle('no answer'); }, opts.tryMs);
            ch.on('broadcast', { event: 'g' }, function(m) { if (current()) deliver(m.payload); });
            ch.on('presence', { event: 'sync' }, function() {
                if (!current()) return;
                let st = ch.presenceState(), now = { };
                for (let k in st) now[k] = (st[k][0] || { });
                present = now;
                if (presenceCb) presenceCb(present);
            });
            ch.subscribe(function(status, err) {
                if (!current()) return;
                mlog('channel ' + status + (err ? ': ' + err.message : ''));
                if (status == 'SUBSCRIBED') {
                    clearTimeout(watchdog); watchdog = null;
                    joined = true; line(false);
                    if (shown) track(ch);
                    if (++joins > 1) {
                        mlog('rejoined; asking for what was missed');
                        send('replay', { since: Object.assign({ }, lastFrom) });
                        // And the other way round: what this player sent lately may have gone into a dead
                        // connection (a drop is noticed late), so it goes out again; the others drop repeats.
                        repeat(sentLog.filter(function(p) { return p.ts > Date.now() - 90000; }));
                        if (reconnectCb) { try { reconnectCb(); } catch (e) { } }
                    }
                    settle(true);
                } else if (!joined) settle(status);
                else if (line(true), status == 'CLOSED') reopen(id, mine, opts, ch);
                else if (!watchdog) watchdog = setTimeout(function() { watchdog = null; if (current()) reopen(id, mine, opts, ch); }, 8000);
            });
        });
    }
    // What the others see of this player. `rejoin` says that this version, as a host, can bring a player back
    // into the game; older versions don't say it.
    let shown = true;
    function track(ch) { ch.track({ user_id: user.id, name: profile ? profile.name : '?', at: Date.now(), rejoin: 1 }); }
    function arrive() { shown = true; if (channel) track(channel); }

    // Tells the game when this player's own line goes down in the middle of it, and when it's back.
    let lineCb = null;
    function line(down) { if (lineCb) { try { lineCb(down); } catch (e) { mlog('line: ' + e.message); } } }
    function onLine(fn) { lineCb = fn || null; }
    // A channel lost in the middle of a game: open a new one, for as long as the game is still on.
    async function reopen(id, mine, opts, lost) {
        if (channel !== lost) return;
        mlog('channel lost; opening another');
        for (let n = 1; mine == conn; n++) {
            let r = await openChannel(id, mine, opts);
            if (r === true || mine != conn) return;
            await nap(Math.min(opts.retryMs * n, 5000));
        }
    }
    function disconnect() {
        conn++;
        if (stopTrying) { let f = stopTrying; stopTrying = null; f('left'); }
        let old = channel; channel = null;
        if (old) { try { client.removeChannel(old); } catch (e) { } }
        roomId = null; listeners = [ ]; reconnectCb = null; lineCb = null;
    }
    // The realtime service goes cold when nobody has opened a channel for days, and the
    // first players then wait minutes at "Joining the game…" while it comes up. Opening a
    // throwaway public channel as soon as someone heads for online play wakes it early.
    let warmed = null;
    function warmup() {
        if (warmed || !client) return warmed || Promise.resolve(false);
        warmed = new Promise(function(resolve) {
            let ch = client.channel('warmup-' + Math.random().toString(36).slice(2, 8)), done = false;
            let finish = function(ok) { if (done) return; done = true; try { client.removeChannel(ch); } catch (e) { } mlog('warmup ' + (ok ? 'ok' : 'failed')); if (!ok) warmed = null; resolve(ok); };
            ch.subscribe(function(status) { if (status == 'SUBSCRIBED') finish(true); else if (status == 'CHANNEL_ERROR' || status == 'TIMED_OUT' || status == 'CLOSED') finish(false); });
            setTimeout(function() { finish(false); }, 20000);
        });
        return warmed;
    }
    // What another player's computer may tell this one: each message has its own fields, and each
    // field its own kind. Numbers become numbers, text becomes short text, and anything else is left out.
    const HOST_ONLY = [ 'lights', 'buzzwin', 'scores', 'finished', 'interlude', 'interlude_end', 'startclue', 'verdict', 'paused', 'resumed', 'countdown', 'start', 'abort', 'pong', 'state' ];
    function num(v) { v = typeof v == 'number' ? v : typeof v == 'string' && v.trim() !== '' ? +v : NaN; return isFinite(v) ? v : undefined; }
    function yesNo(v) { return v === true ? true : v === false ? false : undefined; }
    function text(max) { return function(v) { return typeof v == 'string' ? v.slice(0, max) : typeof v == 'number' && isFinite(v) ? String(v) : undefined; }; }
    function listOf(kind, max) { return function(v) { return Array.isArray(v) ? v.slice(0, max).map(kind).filter(function(x) { return x !== undefined; }) : undefined; }; }
    function mapOf(kind, max) { return function(v) { if (!v || typeof v != 'object' || Array.isArray(v)) return undefined; let o = { }; for (let k of Object.keys(v).slice(0, max)) { if (k == '__proto__') continue; let x = kind(v[k]); if (x !== undefined) o[k.slice(0, 80)] = x; } return o; }; }
    function shape(fields) { return function(v) { if (!v || typeof v != 'object' || Array.isArray(v)) return undefined; let o = { }; for (let k in fields) { if (!Object.prototype.hasOwnProperty.call(v, k)) continue; let x = fields[k](v[k]); if (x !== undefined) o[k] = x; } return o; }; }
    const NAME = text(80), LINE = text(400), HEARD = listOf(listOf(LINE, 12), 40), SCORES = mapOf(num, 12);
    const VERDICT = { vid: NAME, outcome: NAME, yes: num, no: num, of: num, want: NAME };
    const DELTA = shape({ before: num, after: num, delta: num });
    const FIELDS = {
        ping: { t0: num }, pong: { to: NAME, t0: num, th: num }, replay: { since: mapOf(num, 12) },
        ready: { num: num, attempt: num, rtt: num }, lights: { num: num, attempt: num, at: num },
        buzz: { num: num, attempt: num, off: num }, buzzwin: { num: num, attempt: num, type: NAME, who: NAME, right: yesNo, off: num, times: listOf(shape({ who: NAME, off: num }), 12) },
        response: { num: num, attempt: num, typed: LINE, phrases: HEARD, interim: LINE, forced: yesNo, who: NAME },
        wager: { num: num, amount: num, forced: yesNo, who: NAME }, fjwager: { amount: num, forced: yesNo, who: NAME },
        fjanswer: { got: shape({ typed: LINE, phrases: HEARD, interim: LINE }), forced: yesNo, who: NAME },
        pick: { num: num, round: NAME }, startclue: { num: num, round: NAME, control: NAME, seq: num },
        scores: { num: num, seq: num, scores: SCORES }, fjdone: { }, left: { },
        finished: { deltas: function(v) { let o = mapOf(DELTA, 12)(v); if (o && typeof v.error == 'string') o.error = v.error.slice(0, 400); return o; }, scores: SCORES, verdicts: listOf(shape(VERDICT), 40) },
        call: { kind: NAME, vid: NAME, who: NAME, want: NAME, said: LINE, correct: LINE, label: LINE },
        interlude: { id: num, kind: NAME, vid: NAME, who: NAME, want: NAME, said: LINE, correct: LINE, label: LINE, caller: NAME, seconds: num },
        interlude_end: { id: num, control: NAME, scores: SCORES, seq: num },
        // Someone back after closing the tab asks for the game, and the host answers between two clues (live.js, sendState).
        rejoin: { },
        state: { to: NAME, stage: NAME, round: NAME, control: NAME, scores: SCORES, played: listOf(num, 61), last: num, sseq: num, cseq: num, iseq: num, names: listOf(NAME, 12),
            recs: listOf(shape({ id: num, k: NAME, n: num, w: NAME, a: num, o: NAME, s: text(80) }), 200), crecs: listOf(shape({ w: NAME, n: num, y: yesNo, d: yesNo }), 200),
            traj: listOf(listOf(num, 13), 61), hs: mapOf(shape({ b: num, s: num }), 12), voted: listOf(NAME, 200) },
        ballot: { vid: NAME, yes: yesNo }, verdict: VERDICT, paused: { id: num, by: NAME }, resumed: { id: num }, resume: { id: num },
        countdown: { left: num }, start: { at: num }, abort: { reason: LINE },
    };
    function clean(p) {
        if (!p || typeof p != 'object' || typeof p.t != 'string' || !Object.prototype.hasOwnProperty.call(FIELDS, p.t) || typeof p.from != 'string') return null;
        if (HOST_ONLY.indexOf(p.t) >= 0 && hostId && p.from != hostId) return null;      // only the host's to say
        let o = shape(FIELDS[p.t])(p);
        o.t = p.t; o.from = p.from.slice(0, 80);
        for (let k of [ 'n', 'ts' ]) { let x = num(p[k]); if (x !== undefined) o[k] = x; }
        return o;
    }
    function deliver(p) {
        p = clean(p);
        if (!p) return;
        if (p.from && p.n != null) {
            let mid = p.from + ':' + p.n;
            if (seenIds[mid]) return;   // a replayed message this client already has
            seenIds[mid] = true;
            if (!(lastFrom[p.from] >= p.n)) lastFrom[p.from] = p.n;
        }
        if (p.t == 'replay') { resend(p); return; }
        p.seq = ++seq; p.rx = Date.now();   // receipt time (never `at`: the host's lights message names its moment in `at`)
        mlog('<- ' + p.t + ' ' + JSON.stringify(p).slice(0, 120));
        if (p.t == 'ping' && user && hostId == user.id) { send('pong', { to: p.from, t0: p.t0, th: Date.now() }); return; }
        inbox.push(p); if (inbox.length > 300) inbox.shift();
        for (let l of listeners.slice()) { try { if (l.type == p.t && (!l.pred || l.pred(p))) { l.fn(p); } } catch (e) { mlog('listener: ' + e.message); } }
    }
    function send(type, data) {
        if (!channel) return;
        let p = Object.assign({ t: type, from: user.id, ts: Date.now() }, data || { });
        if (type != 'ping' && type != 'pong' && type != 'replay') { p.n = ++sentN; sentLog.push(p); if (sentLog.length > 400) sentLog.shift(); }
        mlog('-> ' + type + ' ' + JSON.stringify(data || { }).slice(0, 120));
        channel.send({ type: 'broadcast', event: 'g', payload: p });
    }
    // Someone came back from a drop: send again what they missed of ours (once each; they drop repeats).
    function resend(req) {
        if (!channel || !user) return;
        let since = req.since && req.since[user.id] != null ? +req.since[user.id] : 0;
        let missed = sentLog.filter(function(p) { return p.n > since; }).slice(-120);
        mlog('replay for ' + req.from + ': ' + missed.length + ' message(s) after ' + since);
        repeat(missed);
    }
    // Paced (20 a second), so a long catch-up stays under the service's message rate.
    function repeat(list) {
        let mine = conn;
        list.slice(-120).forEach(function(p, i) { setTimeout(function() { if (channel && mine == conn) channel.send({ type: 'broadcast', event: 'g', payload: p }); }, i * 50); });
    }
    function onReconnect(fn) { reconnectCb = fn || null; }
    function on(type, fn, pred) { let l = { type: type, fn: fn, pred: pred }; listeners.push(l); return function() { let i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); }; }
    // The first unconsumed message of that type matching pred, waiting up to timeoutMs; null on timeout.
    // The promise has a cancel(): it stops listening without consuming anything and resolves null
    // (for a wait that lost a race -- a waiter left behind would swallow the next message).
    let waits = new Set();
    function dropWaits() { for (let f of [ ...waits ]) f(); }      // the game starts over from the host's word: whatever it waited for is off
    function waitFor(type, pred, timeoutMs) {
        for (let p of inbox) if (!p.used && p.t == type && (!pred || pred(p))) { p.used = true; let r = Promise.resolve(p); r.cancel = function() { }; return r; }
        let off = null, t = null, done = false, res = null;
        let pr = new Promise(function(resolve) {
            res = resolve;
            off = on(type, function(p) { if (done || p.used) return; done = true; p.used = true; if (t) clearTimeout(t); off(); resolve(p); }, pred);
            t = setTimeout(function() { if (done) return; done = true; off(); resolve(null); }, timeoutMs == null ? 30000 : timeoutMs);
        });
        pr.cancel = function() { if (done) return; done = true; if (t) clearTimeout(t); if (off) off(); res(null); };
        waits.add(pr.cancel); pr.then(function() { waits.delete(pr.cancel); });
        return pr;
    }
    // The first unconsumed message of any of several types matching pred (which sees p.t); null on timeout.
    function waitForAny(types, pred, timeoutMs) {
        for (let p of inbox) if (!p.used && types.indexOf(p.t) >= 0 && (!pred || pred(p))) { p.used = true; let r = Promise.resolve(p); r.cancel = function() { }; return r; }
        let offs = [ ], t = null, done = false, res = null;
        let pr = new Promise(function(resolve) {
            res = resolve;
            let take = function(p) { if (done || p.used) return; done = true; p.used = true; if (t) clearTimeout(t); offs.forEach(function(f) { f(); }); resolve(p); };
            for (let ty of types) offs.push(on(ty, take, pred));
            t = setTimeout(function() { if (done) return; done = true; offs.forEach(function(f) { f(); }); resolve(null); }, timeoutMs == null ? 30000 : timeoutMs);
        });
        pr.cancel = function() { if (done) return; done = true; if (t) clearTimeout(t); offs.forEach(function(f) { f(); }); res(null); };
        waits.add(pr.cancel); pr.then(function() { waits.delete(pr.cancel); });
        return pr;
    }
    // Everything a player sent before their message number n is dealt with (it's all in the state they sent).
    function dealtWith(from, n) { for (let p of inbox) if (p.from == from && p.n < n) p.used = true; }
    // Everything unconsumed of a type (e.g. all the wagers that have come in).
    function drain(type, pred) { let out = [ ]; for (let p of inbox) if (!p.used && p.t == type && (!pred || pred(p))) { p.used = true; out.push(p); } return out; }
    function isPresent(userId) { return !!present[userId]; }
    function presence() { return present; }
    // Clock: a few pings to the host; the sample with the shortest round trip wins.
    async function syncClock() {
        if (!user || user.id == hostId) { offset = 0; return 0; }
        let best = null;
        for (let i = 0; i < 6; i++) {
            let t0 = Date.now();
            send('ping', { t0: t0 });
            let pong = await waitFor('pong', function(p) { return p.to == user.id && p.t0 == t0; }, 2500);
            if (pong) { let r = Date.now() - t0; let off = pong.th - (t0 + r / 2); if (!best || r < best.rtt) best = { rtt: r, off: off }; }
            await new Promise(function(r) { setTimeout(r, 250); });
        }
        if (best || offset == 0) offset = best ? best.off : 0;   // a re-sync that got no answer keeps the old offset
        if (best) rtt = best.rtt;
        mlog('clock offset ' + offset + ' ms' + (best ? ' (rtt ' + best.rtt + ')' : ' (no pong)'));
        return offset;
    }
    function hostNow() { return Date.now() + offset; }

    return {
        available: available, init: init, get user() { return user; }, get profile() { return profile; }, get signedIn() { return !!user; },
        signUp: signUp, signIn: signIn, signOut: signOut, deleteAccount: deleteAccount, loadProfile: loadProfile, rename: rename, rpc: rpc,
        syncUp: syncUp, myResults: myResults, leaderboard: leaderboard,
        createRoom: createRoom, setPlayerStatus: setPlayerStatus, joinRoom: joinRoom, roomState: roomState, setRoom: setRoom, startRoom: startRoom, leaveRoom: leaveRoom, abandonRoom: abandonRoom, finishRoom: finishRoom,
        savedHome: savedHome, findSaved: findSaved, getSaved: getSaved, offerGame: offerGame, finishSaved: finishSaved, withdrawGames: withdrawGames,
        onlineNow: onlineNow, matchHour: matchHour, setMatchHour: setMatchHour, matchHourGoogle: matchHourGoogle, matchHourIcs: matchHourIcs,
        enqueue: enqueue, matchMe: matchMe, dequeue: dequeue, dequeueNow: dequeueNow, reroll: reroll, noteMaxGame: noteMaxGame,
        connect: connect, warmup: warmup, disconnect: disconnect, send: send, onLine: onLine, cleanMessage: clean, arrive: arrive, dealtWith: dealtWith, dropWaits: dropWaits, on: on, waitFor: waitFor, waitForAny: waitForAny, drain: drain, get log() { return log; }, isPresent: isPresent, presence: presence, syncClock: syncClock, hostNow: hostNow, onReconnect: onReconnect, get rtt() { return rtt; },
        get roomId() { return roomId; }, get hostId() { return hostId; }, log: log,
    };
})();
