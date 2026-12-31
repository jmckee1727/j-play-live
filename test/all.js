// Every offline check, several at a time:  node test/all.js [jobs at once, default: cores - 1] [only names matching this]
// The unit checks, a whole made-up game in each of the harness's modes, and the browser checks when there is
// a browser (PW_CHROME=/path/to/chrome, or Playwright's own). Prints one line each and the end of what failed.
const { spawn } = require('child_process'), path = require('path'), os = require('os');
const T = __dirname, node = process.execPath;
const N = +process.argv[2] || Math.max(1, os.cpus().length - 1), only = process.argv[3] ? new RegExp(process.argv[3]) : null;
const MODES = [ 'PLAIN=1', 'SWEEP=1', 'MULTI=2', 'MULTI=3', 'CHAMP=1', 'NOCONT=1', 'EDIT=1', 'CASCADE=1', 'CONTROL=1', 'CONCEDE=1', 'REWIND=1', 'REWINDFJ=1', 'PAUSE=1', 'MEDIA=full', 'NOINTRO=1', 'EASY=1', 'SHORT=1' ];
let jobs = [ 'online/join_test.js', 'online/replay_test.js', 'messages_test.js', 'online/match_hour_test.js', 'voice_lines_test.js', 'judge/judge_test.js', 'keys_test.js', 'ghost_test.js', 'settings_test.js', 'newcomer_test.js', 'daily_unit.js', 'daily_test.js', 'short_test.js' ]
    .filter(f => require('fs').existsSync(path.join(T, f))).map(f => ({ name: f, args: [ path.join(T, f) ], env: { }, ok: (code) => code == 0 }));
jobs = jobs.concat(MODES.map(m => ({ name: 'game ' + m, args: [ path.join(T, 'harness.js') ], env: Object.assign({ FIXTURE: process.env.FIXTURE || 'synthetic' }, Object.fromEntries([ m.split('=') ])), ok: (code, out) => /^ERRORS: 0/m.test(out) })));
if (only) jobs = jobs.filter(j => only.test(j.name));
let failed = 0, t0 = Date.now();
async function run(j) {
    const t = Date.now();
    const r = await new Promise(res => { let out = ''; const p = spawn(node, j.args, { env: Object.assign({ }, process.env, j.env) }); p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); p.on('close', code => res({ code, out })); });
    const good = j.ok(r.code, r.out); if (!good) failed++;
    console.log((good ? 'ok    ' : 'FAILED') + ' ' + j.name + ' (' + Math.round((Date.now() - t) / 1000) + ' s)' + (good ? '' : '\n' + r.out.split('\n').slice(-14).join('\n')));
}
require('child_process').execFileSync(node, [ path.join(T, 'make_fixture.js') ]);
(async () => { const q = jobs.slice(); await Promise.all(Array.from({ length: N }, async () => { while (q.length) await run(q.shift()); })); console.log(failed ? failed + ' FAILED' : 'ALL OK', jobs.length, 'checks,', Math.round((Date.now() - t0) / 1000), 's'); process.exit(failed ? 1 : 0); })();
