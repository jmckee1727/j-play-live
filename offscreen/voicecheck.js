// offscreen/voicecheck.js -- does the studio voice come out right on this graphics processor?
//
// ONNX Runtime's WebGPU kernels garble Kokoro on some GPUs with no error at all:
// the voice comes out muffled ("underwater"), hissy or broken up, while the CPU
// (WebAssembly) build of the same model sounds right. Kokoro is deterministic, so
// the same line from the GPU and the CPU should match almost exactly (on good GPUs
// every band is within about 0.1 dB). This compares a short line from each, once
// per GPU and browser version, and remembers the verdict on this computer.

const KEY = 'jp-webgpu-voice-check-v1';
export const CHECK_TEXT = 'This is Jeopardy! For eight hundred dollars, this planet is the largest in our solar system.';
export const LIMIT_DB = 4;   // q8 vs fp32 on the CPU differ by about 1 dB at most

export function gpuKey(gpu) {
    let chrome = (navigator.userAgent.match(/Chrome\/(\d+)/) || [ ])[1] || '';
    return [ gpu && gpu.vendor, gpu && gpu.architecture, gpu && gpu.description, chrome ].join('|');
}
export function remembered(key) {
    try { let all = JSON.parse(localStorage.getItem(KEY) || '{}'); return all[key] || null; } catch (e) { return null; }
}
export function remember(key, verdict) {
    try { let all = JSON.parse(localStorage.getItem(KEY) || '{}'); all[key] = verdict; localStorage.setItem(KEY, JSON.stringify(all)); } catch (e) { }
}

// a, b: Float32Array clips at the same rate. Returns { ok, worstDb, why }.
export function compare(a, b, rate) {
    let fa = features(a, rate), fb = features(b, rate);
    if (fa.nonFinite || fa.rms < 0.003 || !fa.frames) return { ok: false, worstDb: null, why: 'no usable sound from the graphics processor' };
    let lenRatio = fa.seconds / Math.max(0.01, fb.seconds);
    if (lenRatio < 0.85 || lenRatio > 1.15) return { ok: false, worstDb: null, why: 'clip length ' + fa.seconds + ' s vs ' + fb.seconds + ' s' };
    let worst = 0;
    for (let i = 0; i < fa.bandsDb.length; i++) worst = Math.max(worst, Math.abs(fa.bandsDb[i] - fb.bandsDb[i]));
    worst = +worst.toFixed(1);
    return { ok: worst <= LIMIT_DB, worstDb: worst, why: worst <= LIMIT_DB ? '' : 'spectrum differs by ' + worst + ' dB' };
}

// Hann-windowed 1024-point FFT, hop 256, averaged over voiced frames.
const BANDS = [ [80, 300], [300, 1000], [1000, 2000], [2000, 4000], [4000, 6000], [6000, 8000], [8000, 12000] ];
function fft(re, im) {
    let n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
        let ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let cr = 1, ci = 0;
            for (let k = 0; k < len / 2; k++) {
                let ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
                re[i + k + len / 2] = re[i + k] - ar; im[i + k + len / 2] = im[i + k] - ai;
                re[i + k] += ar; im[i + k] += ai;
                let t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
            }
        }
    }
}
function features(x, rate) {
    const N = 1024, H = 256;
    let win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
    let acc = new Float64Array(N / 2), frames = 0, nan = 0, clip = 0, peak = 0, sum2 = 0;
    for (let i = 0; i < x.length; i++) { let v = x[i]; if (!Number.isFinite(v)) { nan++; continue; } let a = Math.abs(v); if (a > peak) peak = a; if (a >= 0.999) clip++; sum2 += v * v; }
    let rms = Math.sqrt(sum2 / Math.max(1, x.length));
    let flat = 0, flatN = 0;
    for (let s = 0; s + N <= x.length; s += H) {
        let re = new Float64Array(N), im = new Float64Array(N), e = 0;
        for (let i = 0; i < N; i++) { let v = Number.isFinite(x[s + i]) ? x[s + i] : 0; re[i] = v * win[i]; e += v * v; }
        if (Math.sqrt(e / N) < rms * 0.3) continue;   // skip pauses
        fft(re, im);
        let lg = 0, ar = 0;
        for (let k = 1; k < N / 2; k++) { let p = re[k] * re[k] + im[k] * im[k]; acc[k] += p; lg += Math.log(p + 1e-20); ar += p; }
        flat += Math.exp(lg / (N / 2 - 1)) / (ar / (N / 2 - 1) + 1e-20); flatN++;
        frames++;
    }
    let tot = 0; for (let k = 1; k < N / 2; k++) tot += acc[k];
    let bands = BANDS.map(function(b) {
        let e = 0;
        for (let k = 1; k < N / 2; k++) { let f = k * rate / N; if (f >= b[0] && f < b[1]) e += acc[k]; }
        return +(10 * Math.log10((e + 1e-20) / (tot + 1e-20))).toFixed(2);
    });
    let cen = 0; for (let k = 1; k < N / 2; k++) cen += acc[k] * k * rate / N; cen /= (tot + 1e-20);
    return { seconds: +(x.length / rate).toFixed(2), rms: +rms.toFixed(4), peak: +peak.toFixed(3), clipped: clip, nonFinite: nan, frames, centroidHz: Math.round(cen), flatness: +(flat / Math.max(1, flatN)).toFixed(4), bandsDb: bands };
}
