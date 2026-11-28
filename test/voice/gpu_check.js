// gpu_check.js -- runs the studio voice (Kokoro, the same vendored build the
// extension ships) on one device/dtype, measures each line's spectrum and posts
// the results and WAVs back to gpu_check.mjs. Opened by gpu_check.mjs.
import { KokoroTTS, env } from '../../vendor/kokoro.web.js';
import { LINES, features } from './spectrum.mjs';
env.wasmPaths = new URL('../../vendor/', location.href).href;

const q = new URLSearchParams(location.search);
const device = q.get('device') || 'wasm', dtype = q.get('dtype') || 'q8', label = q.get('label') || device + '-' + dtype;
const log = (s) => { document.getElementById('log').textContent += '\n' + s; };

function wav16(f32, rate) {
    let n = f32.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    let w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { let x = Math.max(-1, Math.min(1, f32[i] || 0)); v.setInt16(44 + i * 2, x < 0 ? x * 32768 : x * 32767, true); }
    let bytes = new Uint8Array(buf), s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

async function post(obj) {
    await fetch('/result?label=' + encodeURIComponent(label), { method: 'POST', body: JSON.stringify(obj) });
}

(async function() {
    let out = { label, device, dtype, ua: navigator.userAgent, crossOriginIsolated: self.crossOriginIsolated, adapter: null, lines: [ ] };
    try {
        if (device == 'webgpu') {
            let a = navigator.gpu && await navigator.gpu.requestAdapter();
            if (!a) throw new Error('no WebGPU adapter');
            let i = a.info || { };
            out.adapter = { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description };
            log('adapter ' + JSON.stringify(out.adapter));
        }
        let t0 = performance.now();
        let tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype, device });
        out.loadMs = Math.round(performance.now() - t0);
        await tts.generate('Ready.', { voice: 'am_michael', speed: 1 });
        for (let text of LINES) {
            let t1 = performance.now();
            let a = await tts.generate(text, { voice: 'am_michael', speed: 1 });
            let genMs = Math.round(performance.now() - t1);
            out.lines.push({ text, rate: a.sampling_rate, samples: a.audio.length, genMs, feats: features(a.audio, a.sampling_rate), wav: wav16(a.audio, a.sampling_rate) });
            log(genMs + ' ms  ' + text.slice(0, 50));
        }
    } catch (e) {
        out.error = (e && e.stack) || String(e);
        log('ERROR ' + out.error);
    }
    await post(out);
    log('posted');
})();
