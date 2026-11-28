// Money = integer paisa. Rates = integer basis points (1% = 100). No floats in authoritative amounts.
export const MAXP = 1e13;
export function toP(s, signed = false) {
  if (typeof s === 'number') return Number.isSafeInteger(s) && Math.abs(s) <= MAXP && (signed || s >= 0) ? s : null;
  const m = /^\s*(-?)(\d[\d,]*)(?:\.(\d{1,2}))?\s*$/.exec(String(s ?? ''));
  if (!m || (m[1] && !signed)) return null;
  const v = Number(m[2].replace(/,/g, '')) * 100 + Number((m[3] || '').padEnd(2, '0') || 0);
  return v > MAXP ? null : m[1] ? -v : v;
}
export function toBps(s) {
  const m = /^\s*(\d{1,3})(?:\.(\d{1,2}))?\s*$/.exec(String(s ?? ''));
  return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0') || 0) : null;
}
export const fmt = n => { const g = n < 0; n = Math.abs(n); return (g ? '(' : '') + String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + String(n % 100).padStart(2, '0') + (g ? ')' : ''); };
export function divR(a, b) {
  if (!b) throw new Error('Division by zero');
  const A = BigInt(Math.round(a)), B = BigInt(Math.round(b)), neg = (A < 0n) !== (B < 0n);
  const aa = A < 0n ? -A : A, bb = B < 0n ? -B : B, q = (aa * 2n + bb) / (2n * bb);
  return Number(neg ? -q : q);
}
export const mulBps = (a, bps) => divR(a * bps, 10000);
export const mulDiv = (a, n, d) => { const neg = (a < 0) !== (n < 0), A = BigInt(Math.abs(Math.round(a))), N = BigInt(Math.abs(Math.round(n))), D = BigInt(d), q = Number((A * N * 2n + D) / (2n * D)); return neg ? -q : q; };
export const sum = xs => xs.reduce((s, x) => s + x, 0);
export const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const validDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(new Date(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
