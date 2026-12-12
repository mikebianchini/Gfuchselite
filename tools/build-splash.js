// Generates iOS launch screens (apple-touch-startup-image) into assets/splash/. Run: node tools/build-splash.js
// Needs playwright. Flat app background + centered logo, light and dark.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const SIZES = [ // [css w, css h, dpr]
  [440, 956, 3], [430, 932, 3], [428, 926, 3], [414, 896, 3], [414, 896, 2], [414, 736, 3],
  [402, 874, 3], [393, 852, 3], [390, 844, 3], [375, 812, 3], [375, 667, 2], [360, 780, 3],
];
const THEMES = { light: { bg: '#DDE6EA', logo: 'elite-logo-vert-black.svg' }, dark: { bg: '#0B0F14', logo: 'elite-logo-vert-white.svg' } };
(async () => {
  const root = path.join(__dirname, '..');
  const out = path.join(root, 'assets', 'splash'); fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch();
  for (const [w, h, d] of SIZES) for (const [name, t] of Object.entries(THEMES)) {
    const svg = fs.readFileSync(path.join(root, 'assets/logos', t.logo)).toString('base64');
    const c = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: d });
    const p = await c.newPage();
    await p.setContent(`<body style="margin:0;background:${t.bg};display:flex;align-items:center;justify-content:center;height:100vh"><img style="width:${Math.round(w * 0.34)}px" src="data:image/svg+xml;base64,${svg}"></body>`);
    await p.screenshot({ path: path.join(out, `${w}x${h}@${d}-${name}.png`) });
    await c.close();
  }
  await b.close();
})();
