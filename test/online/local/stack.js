// A throwaway copy of the online service on this computer, for the online tests: the same
// database (supabase/schema.sql), sign-in, REST and realtime programs Supabase runs, in Docker.
// Nothing here can reach the live service.
//   node test/online/local/stack.js up      start it, make twelve players, stay up as the gateway
//   PROPOSED=1 ... up                       with supabase/proposed/*.sql applied on top
// Each player gets a gateway port of their own, so a test can drop one player's connection:
//   POST http://127.0.0.1:8100/net {"player":"Ann","mode":"up"|"cut"|"hole"}
//     cut   the connection is closed and refused       (Wi-Fi off)
//     hole  it stays open and nothing gets through     (a laptop lid, a dead router)
const { execFileSync, spawnSync } = require('child_process');
const http = require('http'), net = require('net'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..', '..', '..');
const NET = 'jpl-test', NAMES = [ 'Ann', 'Bob', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ida', 'Jo', 'Kit', 'Lou' ],
    PORTS = Object.fromEntries(NAMES.map((n, i) => [ n, 8101 + i ])), CONTROL = 8100;
const SECRET = crypto.randomBytes(32).toString('hex'), PASS = crypto.randomBytes(12).toString('hex');
const b64 = x => Buffer.from(typeof x == 'string' ? x : JSON.stringify(x)).toString('base64url');
function jwt(role) { const h = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ role, iss: 'supabase', iat: 1700000000, exp: 4000000000 }); return h + '.' + crypto.createHmac('sha256', SECRET).update(h).digest('base64url'); }
const ANON = jwt('anon'), SERVICE = jwt('service_role');
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: [ 'ignore', 'pipe', 'pipe' ] }).trim();
const wait = ms => new Promise(r => setTimeout(r, ms));
function sql(text, user) {
    const r = spawnSync('docker', [ 'exec', '-i', '-e', 'PGPASSWORD=' + PASS, 'jpl-db', 'psql', '-h', '127.0.0.1', '-U', user || 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At', '-q' ], { input: text, encoding: 'utf8' });
    if (r.status) throw new Error('sql: ' + r.stderr.slice(0, 600));
    return r.stdout.trim();
}
async function until(what, fn, s) { const t0 = Date.now(); let last; while (Date.now() - t0 < (s || 60) * 1000) { try { if (await fn()) return; } catch (e) { last = e; } await wait(400); } throw new Error(what + ' did not come up: ' + (last && last.message)); }
const run = (name, image, env, args) => docker('run', '-d', '--rm', '--name', name, '--network', NET, ...Object.entries(env).flatMap(([ k, v ]) => [ '-e', k + '=' + v ]), ...(args.pre || [ ]), image, ...(args.post || [ ]));

async function up() {
    const running = docker('ps', '-q', '--filter', 'name=jpl-'); if (running) docker('stop', '-t', '1', ...running.split('\n'));
    await wait(500);
    try { docker('network', 'create', NET); } catch (e) { }
    run('jpl-db', 'supabase/postgres:15.8.1.085', { POSTGRES_PASSWORD: PASS, POSTGRES_HOST: '/var/run/postgresql', JWT_SECRET: SECRET, JWT_EXP: '3600' }, { post: [ 'postgres', '-c', 'config_file=/etc/postgresql/postgresql.conf', '-c', 'log_min_messages=fatal' ] });
    // The image starts, sets itself up and restarts once: ready means it answers over TCP twice.
    await until('database', async () => { sql('select 1'); await wait(1500); return sql('select 1') == '1'; }, 90);
    sql(`alter user authenticator with password '${PASS}'; alter user supabase_auth_admin with password '${PASS}'; create schema if not exists _realtime; alter schema _realtime owner to supabase_admin;`, 'supabase_admin');
    run('jpl-auth', 'supabase/gotrue:v2.182.1', { GOTRUE_API_HOST: '0.0.0.0', GOTRUE_API_PORT: '9999', API_EXTERNAL_URL: 'http://localhost', GOTRUE_DB_DRIVER: 'postgres', GOTRUE_DB_DATABASE_URL: `postgres://supabase_auth_admin:${PASS}@jpl-db:5432/postgres`, GOTRUE_SITE_URL: 'http://localhost', GOTRUE_JWT_SECRET: SECRET, GOTRUE_JWT_EXP: '3600', GOTRUE_JWT_AUD: 'authenticated', GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_JWT_ADMIN_ROLES: 'service_role', GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true', GOTRUE_MAILER_AUTOCONFIRM: 'true', GOTRUE_RATE_LIMIT_HEADER: '' }, { pre: [ '-p', '127.0.0.1:9999:9999' ] });
    await until('sign-in', async () => (await fetch('http://127.0.0.1:9999/health')).ok);
    sql(fs.readFileSync(path.join(ROOT, 'supabase', 'schema.sql'), 'utf8') + "\ninsert into public.meta values ('max_game_id', '9604');");
    const dir = path.join(ROOT, 'supabase', 'proposed');
    if (process.env.PROPOSED && fs.existsSync(dir)) for (const f of fs.readdirSync(dir).filter(f => /\.sql$/.test(f)).sort()) { sql(fs.readFileSync(path.join(dir, f), 'utf8')); console.log('applied proposed/' + f); }
    run('jpl-rest', 'postgrest/postgrest:v13.0.7', { PGRST_DB_URI: `postgres://authenticator:${PASS}@jpl-db:5432/postgres`, PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: SECRET }, { pre: [ '-p', '127.0.0.1:9998:3000' ] });
    run('jpl-realtime', 'supabase/realtime:v2.86.0', { PORT: '4000', DB_HOST: 'jpl-db', DB_PORT: '5432', DB_USER: 'supabase_admin', DB_PASSWORD: PASS, DB_NAME: 'postgres', DB_AFTER_CONNECT_QUERY: 'SET search_path TO _realtime', DB_ENC_KEY: 'supabaserealtime', API_JWT_SECRET: SECRET, METRICS_JWT_SECRET: SECRET, REALTIME_IP_VERSION: 'ipv4', DB_IP_VERSION: 'ipv4', SECRET_KEY_BASE: crypto.randomBytes(48).toString('hex'), ERL_AFLAGS: '-proto_dist inet_tcp', DNS_NODES: "''", RLIMIT_NOFILE: '10000', APP_NAME: 'realtime', SEED_SELF_HOST: 'true', RUN_JANITOR: 'true' }, { pre: [ '-p', '127.0.0.1:9997:4000' ] });
    for (const n of Object.keys(PORTS)) {
        const r = await fetch('http://127.0.0.1:9999/admin/users', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + SERVICE }, body: JSON.stringify({ email: 'jplay-test-' + n.toLowerCase() + '@example.com', password: 'testpass-' + n, email_confirm: true }) });
        const u = await r.json(); if (!u.id) throw new Error('user: ' + JSON.stringify(u));
        sql(`insert into public.profiles (id, name) values ('${u.id}', 'Test ${n}')`);
    }
    await until('realtime', async () => (await fetch('http://127.0.0.1:9997/api/tenants/realtime-dev/health', { headers: { authorization: 'Bearer ' + ANON } })).status == 200, 90);
    // Realtime makes its message table with its first connection; then the channel policies go on.
    await until('realtime tables', () => sql("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='realtime' and c.relname='messages'") == '1', 60);
    sql(fs.readFileSync(path.join(ROOT, 'supabase', 'realtime.sql'), 'utf8'), 'supabase_admin');
}

// ---- the gateway: one port per player, all to the same service ----
const link = { };
// Stand-ins for the service's two functions (their source is in the live project, not here): an
// account that is confirmed at once, with its name; and the caller's account, gone.
function fn(q, s, cors) {
    let b = ''; q.on('data', d => b += d); q.on('end', async () => {
        const say = (code, o) => { s.writeHead(code, Object.assign({ 'content-type': 'application/json' }, cors)); s.end(JSON.stringify(o)); };
        const admin = (m, p, o) => fetch('http://127.0.0.1:9999/admin/users' + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + SERVICE }, body: o && JSON.stringify(o) }).then(r => r.json());
        try {
            if (/signup$/.test(q.url)) {
                const o = JSON.parse(b), name = String(o.name || '').trim(), lit = name.replace(/'/g, "''");
                if (!/^[A-Za-z0-9][A-Za-z0-9 _.'-]{0,18}[A-Za-z0-9.]$/.test(name)) return say(400, { error: 'Names are 2 to 20 letters, numbers and spaces.' });
                if (sql(`select count(*) from public.profiles where name = '${lit}'`) != '0') return say(409, { error: 'That name is taken.' });
                const u = await admin('POST', '', { email: o.email, password: o.password, email_confirm: true });
                if (!u.id) return say(400, { error: u.msg || 'sign-up failed' });
                sql(`insert into public.profiles (id, name) values ('${u.id}', '${lit}')`); say(200, { ok: true });
            } else {
                const id = JSON.parse(Buffer.from(String(q.headers.authorization).split('.')[1], 'base64url')).sub;
                if (!/^[0-9a-f-]{36}$/.test(id)) return say(401, { error: 'not signed in' });
                await admin('DELETE', '/' + id).catch(() => { }); say(200, { ok: true });
            }
        } catch (e) { say(500, { error: e.message }); }
    });
}
function gateway(name, port) {
    const me = link[name] = { mode: 'up', socks: new Set() };
    const target = url => { let m; if ((m = url.match(/^\/auth\/v1(\/.*)/))) return [ 9999, m[1] ]; if ((m = url.match(/^\/rest\/v1(\/.*)/))) return [ 9998, m[1] ]; if ((m = url.match(/^\/realtime\/v1\/api(\/.*)/))) return [ 9997, '/api' + m[1] ]; if ((m = url.match(/^\/realtime\/v1\/websocket(.*)/))) return [ 9997, '/socket/websocket' + m[1].replace(/apikey=[^&]*/, 'apikey=' + ANON) ]; return null; };
    const heads = h => { const o = Object.assign({ }, h, { host: 'realtime-dev.localhost', apikey: ANON }); if (!o.authorization || /sb_publishable/.test(o.authorization)) o.authorization = 'Bearer ' + ANON; return o; };
    const srv = http.createServer((q, s) => {
        const cors = { 'access-control-allow-origin': q.headers.origin || '*', 'access-control-allow-headers': q.headers['access-control-request-headers'] || '*', 'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS', 'access-control-allow-private-network': 'true', 'access-control-expose-headers': '*' };
        if (me.mode == 'cut') { q.socket.destroy(); return; }
        if (me.mode == 'hole') return;                       // never answers
        if (q.method == 'OPTIONS') { s.writeHead(204, cors); s.end(); return; }
        if (/^\/functions\/v1\/(signup|delete_account)$/.test(q.url)) { fn(q, s, cors); return; }
        const t = target(q.url); if (!t) { s.writeHead(404, cors); s.end(); return; }
        const p = http.request({ host: '127.0.0.1', port: t[0], path: t[1], method: q.method, headers: heads(q.headers) }, r => { const h = Object.assign({ }, r.headers); for (const k in h) if (/^access-control/.test(k)) delete h[k]; s.writeHead(r.statusCode, Object.assign(h, cors)); r.pipe(s); });
        p.on('error', () => { s.destroy(); }); q.pipe(p);
    });
    srv.on('upgrade', (q, sock, head) => {
        const t = target(q.url); if (me.mode != 'up' || !t) { sock.destroy(); return; }
        const up = net.connect(t[0], '127.0.0.1', () => { const h = heads(q.headers); up.write('GET ' + t[1] + ' HTTP/1.1\r\n' + Object.entries(h).map(([ k, v ]) => k + ': ' + v).join('\r\n') + '\r\n\r\n'); if (head.length) up.write(head); });
        const pair = { sock, up, dead: false }; me.socks.add(pair);
        // In a hole, both ends stay open and every byte is lost, for good: that connection never recovers.
        sock.on('data', d => { if (!pair.dead) up.write(d); }); up.on('data', d => { if (!pair.dead) sock.write(d); });
        const end = () => { me.socks.delete(pair); if (!pair.dead) { sock.destroy(); } up.destroy(); };
        for (const x of [ sock, up ]) { x.on('close', end); x.on('error', end); }
    });
    srv.listen(port, '127.0.0.1');
    me.set = mode => { me.mode = mode; for (const p of [ ...me.socks ]) { if (mode == 'cut') { p.sock.destroy(); p.up.destroy(); } else if (mode == 'hole') { p.dead = true; } } };
}
(async () => {
    if (process.argv[2] != 'up') { console.log('usage: stack.js up'); process.exit(1); }
    const t0 = Date.now();
    await up();
    for (const n in PORTS) gateway(n, PORTS[n]);
    http.createServer((q, s) => { let b = ''; q.on('data', d => b += d); q.on('end', () => { try { const o = b ? JSON.parse(b) : { }; let out = 'ok'; if (q.url == '/net') link[o.player].set(o.mode); else if (q.url == '/sql') out = sql(o.q); s.end(out); } catch (e) { s.statusCode = 500; s.end(e.message); } }); }).listen(CONTROL, '127.0.0.1');
    console.log('READY in ' + Math.round((Date.now() - t0) / 1000) + ' s');
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
