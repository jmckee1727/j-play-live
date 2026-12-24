// Joining an online game when the realtime service is slow, refuses the first tries, or closes
// the channel mid-game. Runs online.js on the real vendored supabase-js, against a stand-in
// WebSocket that speaks just enough of the service's protocol (no network, no accounts).
// Run: node test/online/join_test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const ROOT = path.join(__dirname, '..', '..');

function world(plan) {
    // plan(joinNumber, topic) -> 'ok' | 'error' | 'silent'
    const seen = { joins: 0, sockets: [ ], sent: [ ], binary: 0 };
    class FakeSocket {
        constructor(url) {
            this.url = url; this.readyState = 0; this.topics = { }; seen.sockets.push(this);
            setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen({ }); }, 1);
        }
        send(raw) {
            if (typeof raw != 'string') { seen.binary++; return; }   // broadcasts go out as binary frames
            const [ joinRef, ref, topic, event, payload ] = JSON.parse(raw);
            seen.sent.push({ topic, event, payload });
            const reply = status => setTimeout(() => this.push([ joinRef, ref, topic, 'phx_reply', { status, response: status == 'ok' ? { postgres_changes: [ ] } : { reason: 'tenant is starting' } } ]), 1);
            if (event == 'phx_join') { const what = plan(++seen.joins, topic); if (what != 'silent') reply(what); if (what == 'ok') this.topics[topic] = joinRef; }
            else if (event == 'heartbeat' || event == 'phx_leave') reply('ok');
        }
        push(msg) { if (this.onmessage) this.onmessage({ data: JSON.stringify(msg) }); }
        close() { this.readyState = 3; if (this.onclose) this.onclose({ code: 1000, wasClean: true }); }
    }
    const ctx = { console, setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams, Headers, Request, Response, AbortController, TextEncoder, TextDecoder, crypto, atob, btoa, WebSocket: FakeSocket, performance,
        fetch: async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }) };
    ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
    ctx.chrome = { storage: { local: { get(k, cb) { cb({ }); }, set(o, cb) { if (cb) cb(); }, remove(k, cb) { if (cb) cb(); } } } };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'vendor', 'supabase.js'), 'utf8') + '\n;this.supabase = supabase;', ctx);
    // Signed in, without a service to sign in to.
    vm.runInContext(`{ const make = supabase.createClient; supabase = Object.assign({ }, supabase, { createClient() { const c = make.apply(null, arguments); c.auth.getSession = async () => ({ data: { session: { user: { id: 'me' }, access_token: 'x' } } }); c.auth.onAuthStateChange = () => ({ data: { } }); return c; } }); this.supabase = supabase; }`, ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'online.js'), 'utf8'), ctx);
    return { api: ctx.JPOnline, seen };
}
const wait = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
async function test(name, fn) {
    const t0 = Date.now();
    try { await fn(); console.log('PASS ' + name + ' (' + (Date.now() - t0) + ' ms)'); }
    catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); }
}

(async () => {
    await test('joins at once when the service is up', async () => {
        const w = world(() => 'ok'); await w.api.init();
        assert.equal(await w.api.connect('r1', 'host'), true);
        assert.equal(w.seen.joins, 1);
    });
    await test('gets in when the service refuses the first tries', async () => {
        const w = world(n => n < 3 ? 'error' : 'ok'); await w.api.init();
        const tries = [ ];
        assert.equal(await w.api.connect('r2', 'host', null, { retryMs: 30, onRetry: n => tries.push(n) }), true);
        assert.ok(w.seen.joins >= 3, 'joins ' + w.seen.joins);
        assert.ok(tries.length >= 1, 'the screen hears about the tries');
    });
    await test('a try that never answers is given up and the next one gets in', async () => {
        const w = world(n => n == 1 ? 'silent' : 'ok'); await w.api.init();
        assert.equal(await w.api.connect('r3', 'host', null, { retryMs: 30, tryMs: 200 }), true);
    });
    await test('gives up at the deadline and says why', async () => {
        const w = world(() => 'error'); await w.api.init();
        await assert.rejects(w.api.connect('r4', 'host', null, { retryMs: 20, tryMs: 100, deadlineMs: 500 }), /could not join/);
    });
    await test('leaving while it is still trying stops the tries', async () => {
        const w = world(() => 'error'); await w.api.init();
        const p = w.api.connect('r5', 'host', null, { retryMs: 40, deadlineMs: 5000 }).then(() => 'in', e => e.message);
        await wait(80); w.api.disconnect();
        assert.match(await p, /left/);
        const n = w.seen.joins; await wait(300);
        assert.equal(w.seen.joins, n, 'no more joins after leaving');
    });
    await test('comes back by itself when the service closes the channel mid-game, and asks for what it missed', async () => {
        const w = world(() => 'ok'); await w.api.init();
        await w.api.connect('r6', 'host', null, { retryMs: 30 });
        let back = 0; w.api.onReconnect(() => back++);
        const sock = w.seen.sockets[0], topic = 'realtime:room:r6';
        sock.push([ sock.topics[topic], null, topic, 'phx_close', { } ]);
        await wait(400);
        assert.equal(w.seen.joins, 2, 'joined again');
        assert.equal(back, 1, 'the game is told once');
        assert.ok(w.api.log.some(l => /^-> replay/.test(l.m)), 'asked for a replay');
    });
    await test('what you sent just before a drop goes out again once you are back', async () => {
        const w = world(() => 'ok'); await w.api.init();
        await w.api.connect('r7', 'host', null, { retryMs: 30 });
        w.api.send('fjwager', { amount: 500 });
        const frames = () => w.seen.binary, before = frames();
        const sock = w.seen.sockets[0], topic = 'realtime:room:r7';
        sock.push([ sock.topics[topic], null, topic, 'phx_close', { } ]);
        await wait(500);
        assert.ok(frames() - before >= 2, 'the wager and the replay request went out after the rejoin: ' + (frames() - before));
    });
    console.log(failed ? failed + ' FAILED' : 'join test: ok');
    process.exit(failed ? 1 : 0);
})();
