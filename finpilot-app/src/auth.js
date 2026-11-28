import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
export const hashPw = (pw, salt = randomBytes(16).toString('hex')) => ({ salt, hash: scryptSync(pw, salt, 64).toString('hex') });
export const checkPw = (pw, u) => { const h = Buffer.from(scryptSync(pw, u.salt, 64).toString('hex')), k = Buffer.from(u.hash); return h.length === k.length && timingSafeEqual(h, k); };
const b64 = s => Buffer.from(s).toString('base64url');
export const sign = (payload, secret, ttlMs = 12 * 3600e3) => { const body = b64(JSON.stringify({ ...payload, e: Date.now() + ttlMs })); return body + '.' + createHmac('sha256', secret).update(body).digest('base64url'); };
export function verify(tok, secret) {
  const [body, sig] = String(tok || '').split('.'); if (!body || !sig) return null;
  const exp = createHmac('sha256', secret).update(body).digest('base64url'); if (sig.length !== exp.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.e > Date.now() ? p : null; } catch { return null; }
}
// RFC 6238 TOTP (SHA-1, 30s, 6 digits) for MFA
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newTotpSecret = () => { let o = '', bits = ''; for (const x of randomBytes(20)) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i + 5 <= bits.length; i += 5) o += B32[parseInt(bits.slice(i, i + 5), 2)]; return o; };
const unb32 = s => { let bits = ''; for (const c of s) bits += B32.indexOf(c).toString(2).padStart(5, '0'); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
export function totp(secret, t = Date.now()) { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(t / 30000))); const h = createHmac('sha1', unb32(secret)).update(c).digest(), o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); }
export const totpOk = (secret, code, t = Date.now()) => [-1, 0, 1].some(d => totp(secret, t + d * 30000) === String(code).trim());
export class RateLimit { constructor(max, win) { this.max = max; this.win = win; this.h = new Map(); }
  hit(k) { const n = Date.now(), a = (this.h.get(k) || []).filter(t => n - t < this.win); a.push(n); this.h.set(k, a); return a.length <= this.max; } reset(k) { this.h.delete(k); } }
