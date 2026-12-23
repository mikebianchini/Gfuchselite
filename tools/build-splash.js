// Generates iOS launch screens (apple-touch-startup-image) into assets/splash/ and the native iPhone app launch image
// (ios/App/App/Assets.xcassets/Splash.imageset). Run: node tools/build-splash.js   (needs playwright)
// Each image is the first frame of the in-page loading screen (#gfe-boot in index.html): background, faint blueprint grid, GF logo,
// no field lines yet, so the hand-off from the launch image to the animated loader is seamless. Light and dark.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const SIZES = [ // [css w, css h, dpr]
  [440, 956, 3], [430, 932, 3], [428, 926, 3], [414, 896, 3], [414, 896, 2], [414, 736, 3],
  [402, 874, 3], [393, 852, 3], [390, 844, 3], [375, 812, 3], [375, 667, 2], [360, 780, 3],
];
(async () => {
  const root = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const cssA = src.indexOf('/* Loading screen (v3.253.0)'), cssB = src.indexOf('.no-scrollbar::-webkit-scrollbar');
  const htmlA = src.indexOf('<div id="gfe-boot"'), htmlB = src.indexOf('<script>window.__gfeBootT0');
  if (cssA < 0 || cssB < 0 || htmlA < 0 || htmlB < 0) throw new Error('loading screen markup not found in index.html');
  const logo = f => 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(root, 'assets/logos', f)).toString('base64');
  const css = src.slice(cssA, cssB);
  const html = src.slice(htmlA, htmlB).replace('assets/logos/elite-logo-vert-black.svg', logo('elite-logo-vert-black.svg')).replace('assets/logos/elite-logo-vert-white.svg', logo('elite-logo-vert-white.svg'));
  const still = '#gfe-boot{transition:none!important}#gfe-boot .gb-p,#gfe-boot .gb-t{display:none!important}#gfe-boot .gb-logo{animation:none!important}#gfe-boot .gb-svg{animation-play-state:paused!important;animation-delay:0s!important}';
  const out = path.join(root, 'assets', 'splash'); fs.mkdirSync(out, { recursive: true });
  const iosOut = path.join(root, 'ios/App/App/Assets.xcassets/Splash.imageset');
  const b = await chromium.launch();
  for (const [w, h, d] of SIZES) for (const name of ['light', 'dark']) {
    const c = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: d });
    const p = await c.newPage();
    await p.setContent(`<!DOCTYPE html><html class="${name === 'dark' ? 'dark' : ''}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%}${css}${still}</style></head><body>${html}</body></html>`);
    await p.waitForTimeout(400);
    const file = path.join(out, `${w}x${h}@${d}-${name}.png`);
    await p.screenshot({ path: file });
    if (w === 430 && h === 932 && d === 3 && fs.existsSync(iosOut)) fs.copyFileSync(file, path.join(iosOut, `splash-${name}.png`));
    await c.close();
  }
  await b.close();
})();
