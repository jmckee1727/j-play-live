// The store's two promo tiles, drawn with the site's own styles:  PW_CHROME=... node test/promo.js [outdir]
const { chromium } = require('playwright'), path = require('path');
const R = path.resolve(__dirname, '..'), OUT = process.argv[2] || path.join(R, 'store');
const mark = n => '<svg viewBox="0 0 32 32" width="' + n + '" height="' + n + '"><circle cx="16" cy="16" r="15" fill="#fc3"/><circle cx="16" cy="16" r="10.5" fill="#fff"/><circle cx="16" cy="16" r="5.5" fill="#e2231a"/></svg>';
const card = (w, h, cat, val, text, px) => '<div class="try lit" style="width:' + w + 'px;height:' + h + 'px;min-height:0;padding:30px"><div class="try-cat" style="font-size:' + px * 0.85 + 'px">' + cat + '<b>$' + val + '</b></div><div class="try-text" style="min-height:0;max-width:none;font-size:' + px + 'px">' + text + '</div></div>';
const TILES = {
    'promo-small': [ 440, 280, '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:280px;gap:14px">' + mark(104) + '<div style="font:bold 52px/1 \'JP Clue\'">J-Play Live</div><div style="font-size:20px;color:#c3caf5">Play any archived game, live</div></div>' ],
    'promo-marquee': [ 1400, 560, '<div style="display:grid;grid-template-columns:1fr 690px;gap:60px;align-items:center;height:560px;padding:0 80px"><div>' + mark(92) + '<div style="font:bold 84px/1.05 \'JP Clue\';margin:22px 0 18px">J-Play Live</div><div style="font-size:29px;line-height:1.4;color:#c3caf5">The host reads the clue. You ring in and answer out loud.</div></div>' + card(690, 400, 'World capitals', 400, 'This capital of Kenya has a national park inside its city limits', 42) + '</div>' ],
};
(async () => {
    const b = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined, args: [ '--no-sandbox', '--allow-file-access-from-files' ] });
    for (const n in TILES) {
        const [ w, h, html ] = TILES[n], p = await b.newPage({ viewport: { width: w, height: h } });
        await p.goto('file://' + path.join(R, 'welcome.html'));
        await p.evaluate(x => { document.body.innerHTML = x; document.body.style.cssText = 'background:#101a78;color:#fff;overflow:hidden'; }, html);
        await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(200);
        await p.screenshot({ path: path.join(OUT, n + '.png') }); console.log(n, w + 'x' + h);
    }
    await b.close();
})();
