// gpu_check.mjs -- does the studio voice sound the same on the graphics card as on the CPU?
//
// Serves the extension folder (cross-origin isolated, like the extension), opens
// Chrome on test/voice/gpu_check.html once per configuration (WebGPU fp32 on the
// default GPU, WebGPU fp32 forced to the low-power GPU, WASM fp32, WASM q8), and
// compares each line's spectrum with the WASM fp32 run. Writes WAVs and a JSON
// report to test/voice/out/. No dependencies: Node 18+ and Google Chrome.
//
//   node test/voice/gpu_check.mjs                 # all configurations
//   RUNS=webgpu-default,wasm-fp32 node test/voice/gpu_check.mjs
//   HEADED=1 node test/voice/gpu_check.mjs        # show the Chrome window
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BAND_NAMES } from './spectrum.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = path.join(HERE, 'out');
fs.mkdirSync(OUT, { recursive: true });
const PROFILE = path.join(os.tmpdir(), 'jplay-voice-check-profile');   // keeps the model download between runs

const ALL = {
    'webgpu-default': { device: 'webgpu', dtype: 'fp32', flags: [ ] },
    'webgpu-highperf': { device: 'webgpu', dtype: 'fp32', flags: [ '--use-webgpu-power-preference=force-high-performance' ] },
    'webgpu-lowpower': { device: 'webgpu', dtype: 'fp32', flags: [ '--use-webgpu-power-preference=force-low-power' ] },
    'wasm-fp32': { device: 'wasm', dtype: 'fp32', flags: [ ] },
    'wasm-q8': { device: 'wasm', dtype: 'q8', flags: [ ] },
};
const RUNS = (process.env.RUNS || 'wasm-fp32,webgpu-default,webgpu-highperf,webgpu-lowpower,wasm-q8').split(',').filter(function(r) { return ALL[r]; });

function chromePath() {
    if (process.env.CHROME) return process.env.CHROME;
    let c = process.platform == 'darwin' ? [ '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' ]
        : process.platform == 'win32' ? [ path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'), path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe') ]
        : [ '/usr/bin/google-chrome', '/usr/bin/chromium' ];
    return c.find(function(p) { try { return fs.existsSync(p); } catch (e) { return false; } });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
let waiting = null;
const server = http.createServer(function(req, res) {
    let u = new URL(req.url, 'http://localhost');
    if (req.method == 'POST' && u.pathname == '/result') {
        let chunks = [ ];
        req.on('data', function(c) { chunks.push(c); });
        req.on('end', function() { res.writeHead(200); res.end('ok'); if (waiting) waiting(JSON.parse(Buffer.concat(chunks).toString('utf8'))); });
        return;
    }
    let p = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname)));
    if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' });
    fs.createReadStream(p).pipe(res);
});

function runOne(name, port) {
    let cfg = ALL[name], chrome = chromePath();
    if (!chrome) throw new Error('Google Chrome not found (set CHROME=...)');
    let url = 'http://localhost:' + port + '/test/voice/gpu_check.html?device=' + cfg.device + '&dtype=' + cfg.dtype + '&label=' + name;
    let args = [ '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check', '--enable-unsafe-webgpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding' ]
        .concat(process.env.HEADED ? [ ] : [ '--headless=new' ], cfg.flags, [ url ]);
    console.log('\n== ' + name + ': ' + cfg.device + ' ' + cfg.dtype + (cfg.flags.length ? ' ' + cfg.flags.join(' ') : ''));
    let proc = spawn(chrome, args, { stdio: 'ignore' });
    return new Promise(function(resolve) {
        let timer = setTimeout(function() { waiting = null; try { proc.kill(); } catch (e) { } resolve({ label: name, error: 'timed out after 15 minutes' }); }, 15 * 60 * 1000);
        waiting = function(r) { clearTimeout(timer); waiting = null; setTimeout(function() { try { proc.kill(); } catch (e) { } resolve(r); }, 500); };
    });
}

function compare(ref, run) {
    return run.lines.map(function(l, i) {
        let r = ref && ref.lines[i];
        let d = r ? l.feats.bandsDb.map(function(v, k) { return +(v - r.feats.bandsDb[k]).toFixed(2); }) : null;
        return { i, seconds: l.feats.seconds, refSeconds: r ? r.feats.seconds : null, centroidHz: l.feats.centroidHz, refCentroidHz: r ? r.feats.centroidHz : null,
            flatness: l.feats.flatness, refFlatness: r ? r.feats.flatness : null, nonFinite: l.feats.nonFinite, clipped: l.feats.clipped,
            bandDiffDb: d, maxAbsBandDiffDb: d ? Math.max.apply(null, d.map(Math.abs)) : null };
    });
}

server.listen(0, '127.0.0.1', async function() {
    let port = server.address().port, results = { };
    for (let name of RUNS) {
        let r = await runOne(name, port);
        results[name] = r;
        if (r.error) { console.log('  ERROR: ' + r.error.split('\n')[0]); continue; }
        console.log('  adapter: ' + JSON.stringify(r.adapter) + '  load ' + r.loadMs + ' ms');
        let dir = path.join(OUT, name); fs.mkdirSync(dir, { recursive: true });
        r.lines.forEach(function(l, i) { fs.writeFileSync(path.join(dir, 'line' + i + '.wav'), Buffer.from(l.wav, 'base64')); delete l.wav; });
    }
    let ref = results['wasm-fp32'] && !results['wasm-fp32'].error ? results['wasm-fp32'] : null;
    let report = { when: new Date().toISOString(), platform: process.platform + ' ' + os.release(), cpu: os.cpus()[0] && os.cpus()[0].model, bands: BAND_NAMES, runs: { } };
    console.log('\nBands: ' + BAND_NAMES.join(' | ') + ' Hz. Differences are dB against wasm-fp32 (the CPU, full precision).');
    for (let name of RUNS) {
        let r = results[name];
        if (r.error) { report.runs[name] = { error: r.error }; continue; }
        let cmp = compare(ref, r);
        let worst = cmp.reduce(function(m, c) { return Math.max(m, c.maxAbsBandDiffDb || 0); }, 0);
        let bad = cmp.filter(function(c) { return (c.maxAbsBandDiffDb || 0) > 6 || c.nonFinite > 0; }).length;
        report.runs[name] = { adapter: r.adapter, device: r.device, dtype: r.dtype, loadMs: r.loadMs, genMs: r.lines.map(function(l) { return l.genMs; }), worstBandDiffDb: worst, linesOver6Db: bad, lines: cmp };
        console.log(name.padEnd(16) + ' worst band diff ' + worst.toFixed(1).padStart(5) + ' dB, lines over 6 dB: ' + bad + '/' + cmp.length + (r.adapter ? '  [' + [r.adapter.vendor, r.adapter.architecture, r.adapter.description].filter(Boolean).join(' / ') + ']' : ''));
        cmp.forEach(function(c) { console.log('   line ' + c.i + ': ' + (c.bandDiffDb ? c.bandDiffDb.map(function(v) { return (v >= 0 ? '+' : '') + v.toFixed(1); }).join(' ') : '-') + '  centroid ' + c.centroidHz + ' vs ' + c.refCentroidHz + ' Hz  len ' + c.seconds + ' vs ' + c.refSeconds + ' s' + (c.nonFinite ? '  NON-FINITE ' + c.nonFinite : '')); });
    }
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
    console.log('\nWAVs and report.json in ' + OUT);
    server.close();
    process.exit(0);
});
