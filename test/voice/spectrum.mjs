// spectrum.mjs -- the test lines and a small spectrum summary of a clip
// (shared by the browser page and the Node comparison).
export const LINES = [
    'This 19th century novel begins, call me Ishmael.',
    'In 1969, Neil Armstrong became the first person to walk on the moon.',
    'It\'s the largest ocean on Earth, covering about one third of the planet\'s surface.',
    'The answer is, what is photosynthesis? You\'re correct, for eight hundred dollars.',
    'Here are the categories: world capitals, famous painters, and words that rhyme with cat.',
    'This Shakespearean king divides his kingdom among his daughters, with tragic results.',
    'Sorry, that\'s incorrect. The correct response was, who is Marie Curie?',
    'It\'s a Daily Double! You have four thousand two hundred dollars. How much would you like to wager?',
    'Measured in hertz, it\'s the number of complete cycles a wave makes in one second.',
    'Founded in 1636, it is the oldest institution of higher learning in the United States.',
];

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
export function features(x, rate) {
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
export const BAND_NAMES = BANDS.map(function(b) { return b[0] + '-' + b[1]; });
