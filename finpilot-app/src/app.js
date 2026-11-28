import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { HttpError, bad } from './errors.js';
import { toP, validDate, fmt, sum } from './money.js';
import { hashPw, checkPw, sign, verify, newTotpSecret, totpOk, RateLimit } from './auth.js';
import { ROLES, can } from './rbac.js';
import { RES, TOOLS_META } from './resources.js';
import { CALCS, parseInputs, calcMeta } from './catalog.js';
import { REPORTS, reportMeta } from './reports.js';
import { HOOKS, TOOLS, postJ, reverseJ, put, nid, audit, today } from './services.js';
import { CalcError, validateRule, computeTax } from './engine/calc.js';
import { trialBalance } from './engine/ledger.js';

const G = '_';
const COA = [['1000', 'Cash and Bank', 'A', 'cash'], ['1100', 'Trade Receivables', 'A', 'rec'], ['1150', 'Allowance for Doubtful Debts', 'A', 'rec'], ['1200', 'Inventory', 'A', 'inv'], ['1300', 'Prepayments', 'A', 'pre'], ['1400', 'Accrued Income', 'A', 'ca'], ['1450', 'Input Tax Recoverable', 'A', 'ca'], ['1500', 'Property, Plant and Equipment', 'A', 'nca'], ['1510', 'Accumulated Depreciation', 'A', 'nca'], ['1600', 'Employee Advances', 'A', 'ca'], ['2000', 'Trade Payables', 'L', 'cl'], ['2100', 'Taxes Payable', 'L', 'cl'], ['2200', 'Salaries Payable', 'L', 'cl'], ['2300', 'Accrued Expenses', 'L', 'cl'], ['2400', 'Unearned Revenue', 'L', 'cl'], ['2500', 'Long-term Loans', 'L', 'ncl'], ['3000', 'Share Capital', 'E', 'eq'], ['3100', 'Retained Earnings', 'E', 'eq'], ['4000', 'Sales Revenue', 'R', 'rev'], ['4900', 'Gain or Loss on Disposal', 'R', 'rev'], ['5000', 'Cost of Goods Sold', 'X', 'cogs'], ['5100', 'Salaries and Wages', 'X', 'opex'], ['5200', 'Rent', 'X', 'opex'], ['5300', 'Utilities', 'X', 'opex'], ['5400', 'Depreciation', 'X', 'opex', 1], ['5500', 'Bad Debt Expense', 'X', 'opex'], ['5600', 'Foreign Exchange Gain or Loss', 'X', 'opex'], ['5700', 'Inventory Write-down', 'X', 'cogs'], ['5900', 'Finance Costs', 'X', 'fin'], ['6000', 'Income Tax Expense', 'X', 'tax']];
const MAP = { cash: '1000', ar: '1100', allowance: '1150', inventory: '1200', prepaid: '1300', accruedIncome: '1400', taxRec: '1450', ppe: '1500', accDep: '1510', advances: '1600', ap: '2000', taxPay: '2100', salaryPay: '2200', accrued: '2300', unearned: '2400', loans: '2500', capital: '3000', re: '3100', sales: '4000', gainLoss: '4900', cogs: '5000', salaries: '5100', rent: '5200', util: '5300', dep: '5400', baddebt: '5500', fx: '5600', writedown: '5700', fin: '5900', taxExp: '6000' };
const PFX = { customers: 'C', suppliers: 'S', items: 'ITM', employees: 'EMP', assets: 'FA', payrules: 'PRL', taxrules: 'TR', taxreturns: 'RET', deadlines: 'DL', acceptances: 'ACC', risks: 'RSK', workpapers: 'WP', findings: 'FND', clients: 'CL', engagements: 'ENG', staff: 'STF', timesheets: 'TS', docrequests: 'DOC', banklines: 'BK', budgets: 'B' };
const PERMS = ['read', 'ledger.post', 'ledger.approve', 'ledger.reverse', 'period.close', 'party.write', 'bank.write', 'assets.write', 'inventory.write', 'budget.write', 'tax.write', 'tax.approve', 'payroll.run', 'payroll.read', 'coa.write', 'settings.write', 'adjust.post', 'firm.manage', 'firm.time', 'audit.write', 'audit.review', 'audit.approve', 'admin.users'];
const MONEYKEYS = new Set(['total', 'charge', 'gainOrLoss', 'profit', 'amount', 'net', 'tax', 'taxable', 'credits', 'proceeds', 'invoice_total']);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const any = (ctx, perm) => [].concat(perm).some(p => ctx.can(p));

export function createApp({ store, secret, staticDir }) {
  const loginRl = new RateLimit(5, 15 * 60e3), regRl = new RateLimit(20, 3600e3);
  let tail = Promise.resolve(); const serial = fn => { const r = tail.then(fn); tail = r.catch(() => {}); return r; };

  async function coerce(ctx, fields, body, { partial, inLines } = {}) {
    const out = {};
    for (const f of fields) {
      let v = body?.[f.k]; const blank = v == null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && !v.length);
      if (blank) { if (f.req && !partial) throw bad(`${f.l} is required`); if (f.def != null && !partial) out[f.k] = f.def; continue; }
      switch (f.t) {
        case 'text': case 'textarea': v = String(v).trim().slice(0, f.t === 'text' ? 200 : 5000); if (f.pattern && !new RegExp(f.pattern).test(v)) throw bad(`${f.l} is not in the expected format`); break;
        case 'number': v = Number(v); if (!isFinite(v)) throw bad(`${f.l} must be a number`); if (inLines && f.k === 'qty' && !(v > 0)) throw bad('Quantity must be greater than zero'); break;
        case 'pct': { const n = Number(v); if (!isFinite(n) || n < 0 || n > 1000) throw bad(`${f.l} must be between 0 and 1000`); v = Math.round(n * 100); break; }
        case 'money': v = toP(v, f.signed); if (v == null) throw bad(`${f.l} must be a valid amount`); break;
        case 'date': if (!validDate(v)) throw bad(`${f.l} must be a valid date`); break;
        case 'select': if (!f.options.some(([k]) => k === v)) throw bad(`${f.l} is not a valid choice`); break;
        case 'ref': if (!(await ctx.store.get(ctx.oid, f.ref, String(v)))) throw bad(`${f.l} was not found`); v = String(v); break;
        case 'lines': { if (!Array.isArray(v) || v.length > 200) throw bad(`${f.l} are invalid`); const rows = []; for (const r of v) { if (f.cols.every(c => r?.[c.k] == null || String(r[c.k]).trim() === '')) continue; rows.push(await coerce(ctx, f.cols, r, { inLines: true })); } if (!rows.length && f.req) throw bad(`${f.l} are required`); v = rows; break; }
        case 'slabs': { if (!Array.isArray(v)) throw bad('Slabs are invalid'); v = await Promise.all(v.map(async r => { const o = await coerce(ctx, [{ k: 'from', l: 'Slab from', t: 'money', req: 1 }, { k: 'to', l: 'Slab to', t: 'money' }, { k: 'fixed', l: 'Slab fixed amount', t: 'money' }, { k: 'rate', l: 'Slab rate', t: 'pct', req: 1 }], r); return { from: o.from, to: o.to ?? null, fixed: o.fixed || 0, rateBps: o.rate }; })); break; }
        default: throw bad('Unsupported field');
      }
      out[f.k] = v;
    }
    return out;
  }
  const rowOut = (res, d) => d;

  async function auth(req, needOrg) {
    const p = verify((req.headers.authorization || '').replace(/^Bearer /, ''), secret); if (!p) throw new HttpError(401, 'Sign in required');
    const user = await store.get(G, 'users', p.u); if (!user || user.disabled) throw new HttpError(401, 'Sign in required');
    const ctx = { store, user: user.id, userDoc: user };
    if (needOrg) {
      const oid = req.headers['x-org']; if (!oid) throw bad('Choose an organisation');
      const mem = await store.get(G, 'memberships', oid + ':' + user.id); if (!mem || !mem.role) throw new HttpError(403, 'You do not have access to this organisation');
      ctx.oid = oid; ctx.org = await store.get(G, 'orgs', oid); ctx.role = mem.role; ctx.can = p2 => can(mem.role, p2);
      ctx.setOrg = async patch => { ctx.org = await store.update(G, 'orgs', oid, patch); };
    }
    ctx.need = perm => { if (!any(ctx, perm)) throw new HttpError(403, 'Your role does not permit this action'); };
    return ctx;
  }
  const display = o => Array.isArray(o) ? o.map(display) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' && MONEYKEYS.has(k) ? fmt(v) : display(v)])) : o;
  const sessionOf = user => ({ token: sign({ u: user.id }, secret), user: { id: user.id, name: user.name, mfa: !!user.mfaSecret } });
  const ip = req => req.socket.remoteAddress || '';

  const taxcompute = async (ctx, p) => {
    const rules = (await ctx.store.list(ctx.oid, 'taxrules')).filter(r => r.status === 'approved' && r.type === p.type && r.effectiveFrom <= p.date && (!r.effectiveTo || r.effectiveTo >= p.date) && (!p.taxpayer || !r.taxpayer || r.taxpayer === p.taxpayer));
    if (!rules.length) throw new HttpError(409, 'No approved tax rule of this type is in force on that date');
    const rule = rules.sort((a, b) => a.effectiveFrom < b.effectiveFrom ? 1 : -1)[0], r = computeTax(rule, { income: p.income, deductions: p.deductions || 0, credits: p.credits || 0 });
    const rec = await put(ctx, 'taxcomps', 'TC', { rule: rule.id, ruleSnapshot: rule, inputs: { type: p.type, date: p.date, income: p.income, deductions: p.deductions || 0, credits: p.credits || 0 }, result: r });
    return { record: rec.id, rule: `${rule.id} ${rule.name} (${rule.taxYear || 'no tax year'}), source: ${rule.source}`, taxable: r.taxable, tax: r.tax, credits: r.credits, net: r.net, effectiveRatePct: (r.effectiveBps / 100).toFixed(2) };
  };
  const toolMap = { ...TOOLS, taxcompute };
  const tools = [...TOOLS_META, { id: 'taxcompute', label: 'Compute tax', res: 'taxrules', perm: 'tax.write', fields: [{ k: 'type', l: 'Tax type', t: 'select', req: 1, options: [['income', 'Income'], ['corporate', 'Corporate'], ['salary', 'Salary'], ['sales', 'Sales tax'], ['withholding', 'Withholding']] }, { k: 'date', l: 'Computation date', t: 'date', req: 1 }, { k: 'taxpayer', l: 'Taxpayer type', t: 'text' }, { k: 'income', l: 'Taxable income', t: 'money', req: 1 }, { k: 'deductions', l: 'Deductions', t: 'money' }, { k: 'credits', l: 'Tax credits', t: 'money' }] }];

  const routes = [];
  const R = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler, ...opts });

  R('POST', '/api/auth/register', async ({ req, body }) => {
    if (!regRl.hit(ip(req))) throw new HttpError(429, 'Too many attempts. Try again later.');
    const email = String(body.email || '').trim().toLowerCase(), name = String(body.name || '').trim().slice(0, 100), pw = String(body.password || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) throw bad('Enter your name and a valid email');
    if (pw.length < 10) throw bad('Password must be at least 10 characters');
    if (await store.get(G, 'users', email)) throw bad('Registration could not be completed with these details');
    const u = { id: email, name, ...hashPw(pw), createdAt: new Date().toISOString() }; await store.insert(G, 'users', u); return sessionOf(u);
  }, { open: 1 });
  R('POST', '/api/auth/login', async ({ req, body }) => {
    const email = String(body.email || '').trim().toLowerCase(), key = email + '|' + ip(req); if (!loginRl.hit(key)) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
    const u = await store.get(G, 'users', email), ok = u ? checkPw(String(body.password || ''), u) : (hashPw('x'), false);
    if (!u || !ok || u.disabled) throw new HttpError(401, 'Email or password is incorrect');
    if (u.mfaSecret && !totpOk(u.mfaSecret, body.code || '')) throw new HttpError(401, body.code ? 'The verification code is incorrect' : 'MFA_REQUIRED');
    loginRl.reset(key); return sessionOf(u);
  }, { open: 1 });
  R('GET', '/api/me', async ({ ctx }) => ({ id: ctx.user, name: ctx.userDoc.name, mfa: !!ctx.userDoc.mfaSecret }), { noOrg: 1 });
  R('POST', '/api/auth/mfa/setup', async ({ ctx }) => { const s = newTotpSecret(); await store.update(G, 'users', ctx.user, { mfaPending: s }); return { secret: s, uri: `otpauth://totp/FinPilot:${encodeURIComponent(ctx.user)}?secret=${s}&issuer=FinPilot` }; }, { noOrg: 1 });
  R('POST', '/api/auth/mfa/enable', async ({ ctx, body }) => { const s = ctx.userDoc.mfaPending; if (!s || !totpOk(s, body.code || '')) throw bad('The verification code is incorrect'); await store.update(G, 'users', ctx.user, { mfaSecret: s, mfaPending: null }); return { enabled: true }; }, { noOrg: 1, mut: 1 });
  R('POST', '/api/auth/mfa/disable', async ({ ctx, body }) => { if (!checkPw(String(body.password || ''), ctx.userDoc) || !totpOk(ctx.userDoc.mfaSecret || '', body.code || '')) throw bad('Password or code is incorrect'); await store.update(G, 'users', ctx.user, { mfaSecret: null }); return { enabled: false }; }, { noOrg: 1, mut: 1 });

  R('GET', '/api/orgs', async ({ ctx }) => { const out = []; for (const m of await store.list(G, 'memberships')) if (m.user === ctx.user && m.role) { const o = await store.get(G, 'orgs', m.org); out.push({ id: o.id, name: o.name, role: m.role, currency: o.currency }); } return out; }, { noOrg: 1 });
  R('POST', '/api/orgs', async ({ ctx, body }) => {
    const name = String(body.name || '').trim().slice(0, 120), currency = String(body.currency || 'PKR').toUpperCase(); if (!name || !/^[A-Z]{3}$/.test(currency)) throw bad('Enter a name and a 3-letter currency code');
    const id = 'O' + randomBytes(4).toString('hex'); await store.insert(G, 'orgs', { id, name, currency, lockThrough: null, settings: { accounts: { ...MAP }, approvalThreshold: 0, hoursPerMonth: 208, otRateBps: 10000 }, createdAt: new Date().toISOString() });
    await store.insert(G, 'memberships', { id: id + ':' + ctx.user, org: id, user: ctx.user, role: ctx.userDoc.firmOwner ? 'firm_owner' : 'owner' });
    for (const [code, n, type, group, nc] of COA) await store.insert(id, 'accounts', { id: code, code, name: n, type, group, nonCash: nc ? 'yes' : 'no', ic: 'no' });
    return { id, name, currency };
  }, { noOrg: 1, mut: 1 });
  R('GET', '/api/members', async ({ ctx }) => { ctx.need('admin.users'); return (await store.list(G, 'memberships')).filter(m => m.org === ctx.oid && m.role).map(m => ({ user: m.user, role: m.role })); });
  R('POST', '/api/members', async ({ ctx, body }) => {
    ctx.need('admin.users'); const email = String(body.email || '').trim().toLowerCase(), role = body.role === 'remove' ? null : body.role;
    if (role && !ROLES[role]) throw bad('Unknown role'); if (role === 'owner' && ctx.role !== 'owner' && ctx.role !== 'firm_owner') throw new HttpError(403, 'Only an owner can grant the owner role');
    if (!(await store.get(G, 'users', email))) throw bad('That person must register first');
    const ms = (await store.list(G, 'memberships')).filter(m => m.org === ctx.oid && m.role), cur = ms.find(m => m.user === email);
    if (cur && ['owner', 'firm_owner'].includes(cur.role) && !['owner', 'firm_owner'].includes(role) && ms.filter(m => ['owner', 'firm_owner'].includes(m.role)).length < 2) throw new HttpError(409, 'The organisation must keep at least one owner');
    const id = ctx.oid + ':' + email; (await store.get(G, 'memberships', id)) ? await store.update(G, 'memberships', id, { role }) : await store.insert(G, 'memberships', { id, org: ctx.oid, user: email, role });
    await audit(ctx, 'member.role', 'user', email, role || 'removed'); return { user: email, role };
  }, { mut: 1 });

  R('GET', '/api/meta', async ({ ctx }) => ({ resources: RES, tools, reports: reportMeta(), calcs: calcMeta(), roles: Object.keys(ROLES), role: ctx?.role || null, can: ctx ? Object.fromEntries(PERMS.map(p => [p, ctx.can(p)])) : {}, org: ctx ? { id: ctx.oid, name: ctx.org.name, currency: ctx.org.currency, lockThrough: ctx.org.lockThrough, settings: ctx.org.settings } : null, today: today() }), { optOrg: 1 });

  R('GET', '/api/r/:res', async ({ ctx, params, query }) => {
    const def = RES[params.res], coll = params.res; if (!def) throw new HttpError(404, 'Unknown resource'); ctx.need(def.readPerm || 'read');
    let rows = await store.list(ctx.oid, coll);
    if (coll === 'journals') { const rev = new Set(rows.filter(j => j.reversalOf).map(j => j.reversalOf)); rows = rows.map(j => ({ ...j, reversible: !j.reversalOf && !j.closing && !rev.has(j.id), reversed: rev.has(j.id) })); }
    if (coll === 'drafts') rows = rows.map(d => ({ ...d, pending: d.status === 'pending' }));
    const total = rows.length, lim = Math.min(Number(query.limit) || 1000, 5000); return { rows: rows.slice(-lim), total };
  });
  R('POST', '/api/r/:res', async ({ ctx, params, body }) => {
    const def = RES[params.res]; if (!def || def.readonly) throw new HttpError(404, 'Unknown resource'); ctx.need(def.perm);
    const d = await coerce(ctx, def.fields, body);
    if (params.res === 'taxrules') { try { validateRule({ slabs: d.slabs, rateBps: d.rateBps, effectiveFrom: d.effectiveFrom, effectiveTo: d.effectiveTo }); } catch (e) { throw bad(e.message); } if (!d.slabs && d.rateBps == null) throw bad('Enter slabs or a flat rate'); }
    if (def.hook) return HOOKS[params.res](ctx, d);
    const first = def.transitions ? Object.keys(def.transitions)[0] : null;
    if (params.res === 'accounts') { if (await store.get(ctx.oid, 'accounts', d.code)) throw new HttpError(409, 'Account code already exists'); const grp = { A: ['cash', 'rec', 'inv', 'pre', 'ca', 'nca'], L: ['cl', 'ncl'], E: ['eq'], R: ['rev'], X: ['cogs', 'opex', 'fin', 'tax'] }; if (!grp[d.type].includes(d.group)) throw bad('Group does not match the account type'); const doc = { ...d, id: d.code }; await store.insert(ctx.oid, 'accounts', doc); await audit(ctx, 'accounts.create', 'accounts', d.code); return doc; }
    return put(ctx, params.res, PFX[params.res] || 'X', { ...(def.defaults || {}), ...d, ...(first ? { status: first } : {}) });
  }, { mut: 1 });
  R('PUT', '/api/r/:res/:id', async ({ ctx, params, body }) => {
    const def = RES[params.res]; if (!def || def.hook || def.readonly) throw new HttpError(405, 'Posted records cannot be edited; use a reversal or adjustment'); ctx.need(def.perm);
    const doc = await store.get(ctx.oid, params.res, params.id); if (!doc) throw new HttpError(404, 'Not found'); if (def.transitions && doc.status !== 'draft') throw new HttpError(409, 'Only drafts can be edited');
    const fields = def.updatable ? def.fields.filter(f => def.updatable.includes(f.k)) : def.fields, d = await coerce(ctx, fields, body, { partial: true }); const out = await store.update(ctx.oid, params.res, params.id, d); await audit(ctx, params.res + '.update', params.res, params.id); return out;
  }, { mut: 1 });
  R('POST', '/api/r/:res/:id/:action', async ({ ctx, params, body }) => {
    const { res, id, action } = params, def = RES[res]; if (!def) throw new HttpError(404, 'Unknown resource');
    if (res === 'journals' && action === 'reverse') { ctx.need('ledger.reverse'); if (body.date && !validDate(body.date)) throw bad('Enter a valid date'); return reverseJ(ctx, id, body.date); }
    if (res === 'drafts' && (action === 'approve' || action === 'reject')) {
      ctx.need('ledger.approve'); const d = await store.get(ctx.oid, 'drafts', id); if (!d || d.status !== 'pending') throw new HttpError(409, 'Nothing pending to approve');
      if (d.createdBy === ctx.user) throw new HttpError(403, 'A different person must approve this journal');
      if (action === 'reject') { if (!String(body.reason || '').trim()) throw bad('Enter a reason'); await store.update(ctx.oid, 'drafts', id, { status: 'rejected', reason: String(body.reason).slice(0, 300), decidedBy: ctx.user }); await audit(ctx, 'journal.reject', 'drafts', id); return { status: 'rejected' }; }
      const j = await postJ(ctx, { date: d.date, narration: d.narration, lines: d.lines, source: { type: 'approval', id } }); await store.update(ctx.oid, 'drafts', id, { status: 'approved', decidedBy: ctx.user, journal: j.id }); return j;
    }
    if (action === 'transition' && def.transitions) {
      const doc = await store.get(ctx.oid, res, id); if (!doc) throw new HttpError(404, 'Not found'); const to = String(body.to || ''), p = def.transitions[doc.status]?.[to]; if (!p) throw new HttpError(409, `Cannot move from ${doc.status} to ${to}`); ctx.need(p);
      if (def.checker?.includes(to) && [doc.createdBy, doc.reviewedBy].includes(ctx.user)) throw new HttpError(403, 'A different person must review and approve this');
      const patch = { status: to, [to + 'By']: ctx.user, [to + 'At']: new Date().toISOString() }, need = def.needs?.[to]; if (need) { const v = String(body[need] || '').trim(); if (!v) throw bad(`Enter the ${need === 'ackRef' ? 'acknowledgement reference' : need}`); patch[need] = v.slice(0, 100); }
      if (res === 'taxrules') validateRule(doc); const out = await store.update(ctx.oid, res, id, patch); await audit(ctx, res + '.' + to, res, id); return out;
    }
    throw new HttpError(404, 'Unknown action');
  }, { mut: 1 });

  R('POST', '/api/do/:tool', async ({ ctx, params, body }) => {
    const meta = tools.find(t => t.id === params.tool); if (!meta) throw new HttpError(404, 'Unknown tool'); ctx.need(meta.perm);
    const p = await coerce(ctx, meta.fields, body); if (params.tool === 'taxcompute') return display(await toolMap.taxcompute(ctx, p));
    if (params.tool === 'genbudget' && p.growth != null) p.growth = p.growth / 100; return display(await toolMap[params.tool](ctx, p));
  }, { mut: 1 });
  R('GET', '/api/report/:id', async ({ ctx, params, query }) => { const r = REPORTS.find(x => x.id === params.id); if (!r) throw new HttpError(404, 'Unknown report'); ctx.need(r.perm || 'read'); try { return await r.run(ctx, query); } catch (e) { if (e instanceof CalcError) throw bad(e.message); throw e; } });
  R('POST', '/api/calc/:id', async ({ ctx, params, body }) => { ctx.need('read'); const d = CALCS.find(c => c.id === params.id); if (!d) throw new HttpError(404, 'Unknown calculator'); return d.run(parseInputs(d, body)); });
  R('POST', '/api/consolidate', async ({ ctx, req, body }) => {
    const ids = [...new Set([].concat(body.orgs || []))]; if (ids.length < 2) throw bad('Choose at least two organisations'); const asAt = validDate(body.asAt) ? body.asAt : today(), agg = {}, names = {}, ic = new Set(); let cur = null;
    for (const id of ids) {
      const mem = await store.get(G, 'memberships', id + ':' + ctx.user); if (!mem?.role || !can(mem.role, 'read')) throw new HttpError(403, 'You do not have access to all selected organisations'); const o = await store.get(G, 'orgs', id);
      if (cur && cur !== o.currency) throw bad('Entities have different currencies; currency translation is not supported'); cur = o.currency;
      const accts = await store.list(id, 'accounts'), tb = trialBalance(accts, await store.list(id, 'journals'), asAt); accts.forEach(a => { names[a.code] ||= a.name; if (a.ic === 'yes') ic.add(a.code); }); tb.rows.forEach(r => { agg[r.code] = (agg[r.code] || 0) + r.debit - r.credit; });
    }
    let elim = 0; const rows = Object.keys(agg).sort().map(c => { const n = agg[c], isIc = ic.has(c); if (isIc) elim += n; const f = isIc ? 0 : n; return { code: c, name: names[c] + (isIc ? ' (eliminated)' : ''), debit: f > 0 ? f : 0, credit: f < 0 ? -f : 0, interco: isIc ? n : null }; });
    return { title: `Consolidated trial balance at ${asAt}`, cols: [['code', 'Code', 'text'], ['name', 'Account', 'text'], ['debit', 'Debit', 'money'], ['credit', 'Credit', 'money'], ['interco', 'Intercompany net before elimination', 'money']], rows, notes: [elim === 0 ? 'Intercompany balances eliminate to zero.' : `Intercompany balances do not eliminate: difference ${fmt(Math.abs(elim))}. Reconcile the entities before consolidating.`] };
  });

  const headers = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'", 'cache-control': 'no-store' };
  const send = (res, status, body, type = 'application/json; charset=utf-8') => { res.writeHead(status, { ...headers, 'content-type': type }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
        const f = url.pathname === '/' ? 'index.html' : url.pathname.slice(1); if (f.includes('..') || !MIME[path.extname(f)]) return send(res, 404, { error: 'Not found' });
        try { return send(res, 200, await readFile(path.join(staticDir, f)), MIME[path.extname(f)]); } catch { return send(res, 404, { error: 'Not found' }); }
      }
      let body = {}; if (req.method === 'POST' || req.method === 'PUT') { const chunks = []; let n = 0; for await (const c of req) { n += c.length; if (n > 1e6) throw new HttpError(413, 'Request too large'); chunks.push(c); } try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; } catch { throw bad('Invalid JSON'); } }
      let route, m; for (const r of routes) if (r.method === req.method && (m = r.re.exec(url.pathname))) { route = r; break; }
      if (!route) throw new HttpError(404, 'Not found');
      const query = Object.fromEntries(url.searchParams), params = m.groups || {};
      const result = await serial(async () => {
        const ctx = route.open ? null : await auth(req, !route.noOrg && !(route.optOrg && !req.headers['x-org']));
        const run = () => route.handler({ req, ctx, params, query, body });
        return route.mut || (req.method !== 'GET' && !route.open) ? store.tx(run) : run();
      });
      return send(res, 200, result);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof CalcError) return send(res, 400, { error: e.message });
      console.error(e); return send(res, 500, { error: 'Something went wrong. Nothing was saved.' });
    }
  }
  return { handle, server: () => http.createServer(handle) };
}
