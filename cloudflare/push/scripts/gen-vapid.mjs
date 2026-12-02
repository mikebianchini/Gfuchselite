// Makes the VAPID key pair for web push. Run once:  node scripts/gen-vapid.mjs
// Then:  npx wrangler secret put VAPID_JWK   and paste the single line it prints. Never commit that line.
import { webcrypto as c } from 'node:crypto';
const kp = await c.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await c.subtle.exportKey('jwk', kp.privateKey);
console.log(JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }));
