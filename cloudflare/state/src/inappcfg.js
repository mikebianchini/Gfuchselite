// Shared in-app card payment settings + math (worker side). The app mirrors this in index.html (cardFeePct / cardFeeCents / inAppOn).
// In-app payments are ready only when ALL of: the var CLOVER_INAPP = "1", the secret CLOVER_PRIVATE_KEY, and in the app's data
// Gina's switch (cal.clover.autoCheckout + inAppCard) plus the Clover PUBLIC key and merchant ID (both safe to expose in a page).
export const DEFAULT_FEE_PCT = 3.7;
export const clv = (data) => (data && data.cal && data.cal.clover) || {};
export function feePct(data) { const v = Number(clv(data).feePct); return Number.isFinite(v) && v >= 0 && v <= 10 ? v : DEFAULT_FEE_PCT; }
export const feeCentsFor = (cashCents, pct = DEFAULT_FEE_PCT) => Math.floor((Number(cashCents) * Math.round(pct * 100) + 5000) / 10000);
export const appSwitchOn = (data) => { const c = clv(data); return !!(c.autoCheckout && c.inAppCard && c.publicKey && c.merchantId); };
export const inAppReady = (env, data) => env.CLOVER_INAPP === '1' && !!env.CLOVER_PRIVATE_KEY && appSwitchOn(data);
// Clover wants a version-4 UUID for the idempotency-key header. Derived from the attempt (intent token + one-time card token + amount),
// so a retry of the SAME attempt after a network error reuses the key (no double charge) and a new card entry gets a new key.
export async function idempotencyKey(...parts) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('|'))));
  d[6] = (d[6] & 0x0f) | 0x40; d[8] = (d[8] & 0x3f) | 0x80;
  const h = [...d.slice(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
