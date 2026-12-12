// Builds full-bleed maskable app icons from assets/icons/icon-512.png. Run: node tools/build-maskable.js
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  const dir = path.join(__dirname, '..', 'assets', 'icons');
  const src = fs.readFileSync(path.join(dir, 'icon-512.png')).toString('base64');
  const b = await chromium.launch();
  for (const n of [192, 512]) {
    const p = await b.newPage({ viewport: { width: n, height: n } });
    await p.setContent(`<body style="margin:0;background:#010101;width:${n}px;height:${n}px;display:flex;align-items:center;justify-content:center"><img style="width:${Math.round(n * 0.9)}px" src="data:image/png;base64,${src}"></body>`);
    await p.screenshot({ path: path.join(dir, `icon-maskable-${n}.png`) });
    await p.close();
  }
  await b.close();
})();
