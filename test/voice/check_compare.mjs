// check_compare.mjs -- does the studio voice self-check (offscreen/voicecheck.js) pass good
// GPU audio and catch garbled audio? Uses the WAVs that gpu_check.mjs saved in test/voice/out.
// Usage: node test/voice/check_compare.mjs [gpuRunName]   (default webgpu-lowpower)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
globalThis.navigator ??= { userAgent: 'node' };
const here = path.dirname(fileURLToPath(import.meta.url));
const { compare } = await import(pathToFileURL(path.join(here, '../../offscreen/voicecheck.js')).href);
const OUT = path.join(here, 'out');
function readWav(f) {
    let b = fs.readFileSync(f), rate = b.readUInt32LE(24), bits = b.readUInt16LE(34);
    let i = 12; while (i < b.length && b.toString('ascii', i, i + 4) != 'data') i += 8 + b.readUInt32LE(i + 4);
    let n = b.readUInt32LE(i + 4), d = i + 8, x;
    if (bits == 16) { x = new Float32Array(n / 2); for (let k = 0; k < x.length; k++) x[k] = b.readInt16LE(d + 2 * k) / 32768; }
    else { x = new Float32Array(n / 4); for (let k = 0; k < x.length; k++) x[k] = b.readFloatLE(d + 4 * k); }
    return { x, rate };
}
// "underwater": a steep low-pass (4 one-pole stages at ~900 Hz) plus a little wobble
function muffle(x, rate) {
    let y = Float32Array.from(x), a = Math.exp(-2 * Math.PI * 900 / rate);
    for (let s = 0; s < 4; s++) { let p = 0; for (let i = 0; i < y.length; i++) { p = (1 - a) * y[i] + a * p; y[i] = p; } }
    for (let i = 0; i < y.length; i++) y[i] *= 2.5 * (1 + 0.3 * Math.sin(2 * Math.PI * 6 * i / rate));
    return y;
}
function hiss(x) { let y = Float32Array.from(x); for (let i = 0; i < y.length; i++) y[i] += (Math.random() * 2 - 1) * 0.05; return y; }
function lightLowpass(x, rate) { let y = Float32Array.from(x), a = Math.exp(-2 * Math.PI * 3000 / rate), p = 0; for (let i = 0; i < y.length; i++) { p = (1 - a) * y[i] + a * p; y[i] = p; } return y; }
const gpuRun = process.argv[2] || 'webgpu-lowpower';
let rows = [], bad = 0;
for (let n = 0; n < 10; n++) {
    let ref = path.join(OUT, 'wasm-fp32', 'line' + n + '.wav');
    if (!fs.existsSync(ref)) continue;
    let r = readWav(ref);
    let tests = [ [ 'same clip', r.x, true ], [ 'muffled', muffle(r.x, r.rate), false ], [ 'hiss', hiss(r.x), false ], [ 'mild 3 kHz low-pass', lightLowpass(r.x, r.rate), false ] ];
    for (let other of [ gpuRun, 'wasm-q8' ]) { let f = path.join(OUT, other, 'line' + n + '.wav'); if (fs.existsSync(f)) tests.push([ other, readWav(f).x, true ]); }
    for (let [ name, y, expect ] of tests) {
        let v = compare(y, r.x, r.rate);
        let okRow = v.ok === expect; if (!okRow) bad++;
        rows.push('line ' + n + '  ' + name.padEnd(20) + ' ok=' + v.ok + ' worst=' + v.worstDb + ' dB' + (v.why ? ' (' + v.why + ')' : '') + (okRow ? '' : '   <-- UNEXPECTED'));
    }
}
console.log(rows.join('\n'));
console.log(rows.length ? (bad ? bad + ' unexpected verdicts' : 'all verdicts as expected') : 'no WAVs found in ' + OUT);
