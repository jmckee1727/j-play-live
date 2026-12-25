// The host's stock lines are kept on the computer under a key that doesn't say which processor made them: lines made
// garbled on the graphics chip come back after "Processor" is chosen, and Reset settings doesn't clear them.
//   [EXT=...] node test/review/lines_test.js        runs the real functions of offscreen/tts.js against a stand-in cache
const fs = require('fs'), path = require('path');
const EXT = path.resolve(process.env.EXT || path.join(__dirname, '..', '..')), src = fs.readFileSync(path.join(EXT, 'offscreen', 'tts.js'), 'utf8');
const v = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8')).version, at = src.indexOf("const LINES = ");
if (at < 0) { console.log('fine  ' + v + '  no lines are kept in this version'); process.exit(); }
const part = src.slice(at, src.indexOf('async function generate(opts)')), store = new Map();
const caches = { open: async () => ({ match: async u => store.has(u) ? new Response(store.get(u)) : undefined, keys: async () => [ ...store.keys() ], put: async (u, r) => { store.set(u, await r.text()); } }) };
const live = fs.readFileSync(path.join(EXT, 'live.js'), 'utf8'), cpuBuild = eval('(' + live.slice(live.indexOf('function cpuBuild(c)'), live.indexOf('function voiceMb(c)')) + ')');
(async () => {
    const make = current => new Function('caches', 'current', part + '; return { recall, keepLine };')(caches, current);
    await make({ device: 'webgpu', dtype: 'fp32' }).keepLine({ text: 'Correct.', voice: 'am_michael', speed: 1.15 }, { rate: 24000, pcm: 'GARBLED', ms: 900 });
    const cpu = cpuBuild({ cached: { fp32: true }, cores: 8, deviceMemory: 8 }), small = cpuBuild({ cached: { fp32: true }, cores: 2, deviceMemory: 4 });
    const r = await make({ device: 'wasm', dtype: cpu }).recall({ items: [ 'Correct.' ], voice: 'am_michael', speed: 1.15 });
    const bad = r.found.some(f => f.pcm == 'GARBLED');
    console.log((bad ? 'BUG   ' : 'fine  ') + v + '  after choosing Processor (build ' + cpu + ', on a small computer ' + small + ') the graphics chip\'s line is played: ' + JSON.stringify(r.found));
    const cleared = /jplay-lines/.test(live) || /caches\.delete/.test(src); console.log((cleared ? 'fine  ' : 'BUG   ') + v + '  nothing ever clears kept lines');
})();
