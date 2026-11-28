import test, { before, after } from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { createApp } from '../src/app.js'; import { MemoryStore, SqliteStore } from '../src/store.js'; import { totp } from '../src/auth.js';
// Set PG_URL to run this whole suite against PostgreSQL (needs `npm i pg`): the adapter must behave identically.
let store = new MemoryStore(); if (process.env.PG_URL) { const { PgStore } = await import('../src/store.pg.js'); store = new PgStore(process.env.PG_URL); await store.q('DROP TABLE IF EXISTS records CASCADE'); store.ready = null; store = new PgStore(process.env.PG_URL); }
const app = createApp({ store, secret: 'x'.repeat(40), staticDir: 'public' }), srv = app.server();
let base; before(async () => { await new Promise(r => srv.listen(0, r)); base = `http://127.0.0.1:${srv.address().port}`; }); after(async () => { srv.close(); if (store.close) await store.close(); });
const api = async (method, p, body, { t, o } = {}) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}), ...(o ? { 'x-org': o } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };
const PW = 'correct horse battery'; const T = {}; let A, B;
const reg = async e => { const r = await api('POST', '/api/auth/register', { email: e, name: e.split('@')[0], password: PW }); assert.equal(r.s, 200); T[e] = r.b.token; return r.b.token; };
const jl = (a, dr, cr) => ({ a, dr, cr });
const post = (o, t, date, lines, narration = 'x') => api('POST', '/api/r/journals', { date, narration, lines }, { t, o });
const ledgerBal = async (o, t, acct) => { const r = await api('GET', `/api/report/ledger?account=${acct}&from=2020-01-01&to=2099-12-31`, null, { t, o }); return r.b.rows.at(-1).bal; };
const tb = async (o, t, asAt = '2099-12-31') => (await api('GET', `/api/report/tb?asAt=${asAt}`, null, { t, o })).b;

test('registration, login, rate limit, tenant isolation, roles', async () => {
  assert.equal((await api('POST', '/api/auth/register', { email: 'weak@x.com', name: 'w', password: 'short' })).s, 400);
  const own = await reg('owner@x.com'); for (const e of ['ctrl@x.com', 'bk@x.com', 'tax@x.com', 'am@x.com', 'ap@x.com', 'aud@x.com', 'emp@x.com', 'out@x.com']) await reg(e);
  assert.equal((await api('POST', '/api/auth/register', { email: 'owner@x.com', name: 'o', password: PW })).s, 400);
  assert.equal((await api('GET', '/api/me')).s, 401); assert.equal((await api('GET', '/api/me', null, { t: 'bad.token' })).s, 401);
  const o = await api('POST', '/api/orgs', { name: 'Alpha Ltd' }, { t: own }); assert.equal(o.s, 200); A = o.b.id;
  for (const [e, r] of [['ctrl@x.com', 'controller'], ['bk@x.com', 'bookkeeper'], ['tax@x.com', 'tax_manager'], ['am@x.com', 'audit_manager'], ['ap@x.com', 'audit_partner'], ['aud@x.com', 'external_auditor'], ['emp@x.com', 'employee']]) assert.equal((await api('POST', '/api/members', { email: e, role: r }, { t: own, o: A })).s, 200);
  assert.equal((await api('GET', '/api/r/journals', null, { t: T['out@x.com'], o: A })).s, 403); // other tenant
  assert.equal((await api('GET', '/api/r/journals', null, { t: T['emp@x.com'], o: A })).s, 403); // role without read
  assert.equal((await api('GET', '/api/r/accounts', null, { t: own, o: A })).b.rows.length, 30);
  assert.equal((await api('POST', '/api/members', { email: 'bk@x.com', role: 'owner' }, { t: T['ctrl@x.com'], o: A })).s, 403);
  assert.equal((await api('POST', '/api/members', { email: 'owner@x.com', role: 'accountant' }, { t: own, o: A })).s, 409); // last owner
  for (let i = 0; i < 5; i++) await api('POST', '/api/auth/login', { email: 'out@x.com', password: 'wrong-password-1' });
  assert.equal((await api('POST', '/api/auth/login', { email: 'out@x.com', password: 'wrong-password-1' })).s, 429);
  const nl = await api('POST', '/api/auth/login', { email: 'nobody@x.com', password: 'wrong-password-1' }); assert.equal(nl.b.error, 'Email or password is incorrect');
});
test('journals: validation, immutability, reversal, trial balance', async () => {
  const t = T['owner@x.com'];
  assert.equal((await post(A, t, '2026-01-01', [jl('1000', '100000', ''), jl('3000', '', '100000')])).s, 200);
  assert.equal((await post(A, t, '2026-01-02', [jl('1000', '100', ''), jl('3000', '', '99.99')])).s, 400);
  assert.equal((await post(A, t, '2026-01-02', [jl('1000', '1.234', ''), jl('3000', '', '1.234')])).s, 400);
  assert.equal((await post(A, t, '2026-01-02', [jl('9999', '5', ''), jl('3000', '', '5')])).s, 400);
  assert.equal((await post(A, t, '2026-13-40', [jl('1000', '5', ''), jl('3000', '', '5')])).s, 400);
  assert.equal((await api('PUT', '/api/r/journals/J0001', { narration: 'tamper' }, { t, o: A })).s, 405);
  await assert.rejects(store.update(A, 'journals', 'J0001', {}), /append-only/);
  const j = await post(A, t, '2026-01-10', [jl('5200', '500', ''), jl('1000', '', '500')]); assert.equal(j.s, 200);
  assert.equal((await api('POST', `/api/r/journals/${j.b.id}/reverse`, { date: '2026-01-11' }, { t, o: A })).s, 200);
  assert.equal((await api('POST', `/api/r/journals/${j.b.id}/reverse`, {}, { t, o: A })).s, 409);
  assert.equal((await tb(A, t)).rows.find(r => r.code === '5200'), undefined);
  assert.equal((await api('POST', '/api/r/journals', { date: '2026-01-10', narration: 'x', lines: [jl('1000', '5', ''), jl('3000', '', '5')] }, { t: T['aud@x.com'], o: A })).s, 403);
  assert.equal((await api('POST', '/api/r/journals', { date: '2026-01-10', narration: 'x', lines: [jl('1000', '5', ''), jl('3000', '', '5')] }, { t: T['bk@x.com'], o: A })).s, 200);
});
test('sales and purchases: invoice, receipts, bill, payment with withholding, ageing', async () => {
  const t = T['owner@x.com'], c = (await api('POST', '/api/r/customers', { name: 'Zed Traders' }, { t, o: A })).b.id, s = (await api('POST', '/api/r/suppliers', { name: 'Landlord' }, { t, o: A })).b.id;
  const inv = await api('POST', '/api/r/invoices', { customer: c, date: '2026-02-01', due: '2026-02-15', lines: [{ desc: 'Service', qty: '10', price: '1000', taxRate: '10' }] }, { t, o: A }); assert.equal(inv.s, 200); assert.equal(inv.b.total, 1100000); assert.equal(inv.b.id, 'INV0001');
  assert.equal((await api('POST', '/api/r/invoices', { customer: c, date: '2026-02-01', due: '2026-02-15', lines: [{ desc: 'x', qty: '-1', price: '5' }] }, { t, o: A })).s, 400);
  const r1 = await api('POST', '/api/r/receipts', { customer: c, invoice: 'INV0001', date: '2026-02-10', amount: '4000' }, { t, o: A }); assert.equal(r1.s, 200);
  assert.equal((await api('POST', '/api/r/receipts', { customer: c, invoice: 'INV0001', date: '2026-02-11', amount: '8000' }, { t, o: A })).s, 400);
  assert.equal((await api('POST', '/api/r/receipts', { customer: c, invoice: 'INV0001', date: '2026-02-11', amount: '7000' }, { t, o: A })).s, 200);
  assert.equal((await api('POST', '/api/r/receipts', { customer: c, invoice: 'INV0001', date: '2026-02-12', amount: '1' }, { t, o: A })).s, 409);
  const ag = (await api('GET', '/api/report/aging?kind=receivables&asAt=2026-03-01', null, { t, o: A })).b; assert.equal(ag.rows.length, 0);
  await api('POST', '/api/r/invoices', { customer: c, date: '2026-02-01', due: '2026-02-15', lines: [{ desc: 'Open', qty: '1', price: '500' }] }, { t, o: A });
  const ag2 = (await api('GET', '/api/report/aging?kind=receivables&asAt=2026-03-31', null, { t, o: A })).b; assert.equal(ag2.rows[0].b2, 50000 + 0); assert.equal(ag2.rows[0].total, 50000);
  const bill = await api('POST', '/api/r/bills', { supplier: s, date: '2026-02-05', due: '2026-02-20', lines: [{ desc: 'Rent', account: '5200', qty: '1', price: '3000' }] }, { t, o: A }); assert.equal(bill.s, 200);
  assert.equal((await api('POST', '/api/r/payments', { supplier: s, bill: 'BILL0001', date: '2026-02-20', amount: '3000', wht: '150' }, { t, o: A })).s, 200);
  assert.equal(await ledgerBal(A, t, '1000'), 10815500); // 100,000 capital + 5 + 11,000 receipts - 2,850 net payment
  const bs = (await api('GET', '/api/report/bs?asAt=2026-12-31', null, { t, o: A })).b; assert.match(bs.notes[0], /Assets equal/); assert.equal((await tb(A, t)).totalDebit, (await tb(A, t)).totalCredit);
  const tx = (await api('GET', '/api/report/taxsummary?from=2026-01-01&to=2026-12-31', null, { t, o: A })).b; assert.equal(tx.rows[0].amt, 100000); assert.equal(tx.rows[3].amt, 15000);
});
test('approval threshold enforces maker-checker', async () => {
  const o = T['owner@x.com'], c = T['ctrl@x.com'];
  assert.equal((await api('POST', '/api/do/settings', { approvalThreshold: '50000' }, { t: o, o: A })).s, 200);
  const big = await post(A, o, '2026-03-01', [jl('1000', '60000', ''), jl('3000', '', '60000')]); assert.equal(big.s, 200); assert.ok(big.b.pending); const id = big.b.pending.id;
  assert.equal((await api('POST', `/api/r/drafts/${id}/approve`, {}, { t: o, o: A })).s, 403);
  assert.equal((await api('POST', `/api/r/drafts/${id}/approve`, {}, { t: T['bk@x.com'], o: A })).s, 403);
  assert.equal((await api('POST', `/api/r/drafts/${id}/approve`, {}, { t: c, o: A })).s, 200);
  assert.equal((await api('POST', `/api/r/drafts/${id}/approve`, {}, { t: c, o: A })).s, 409);
  assert.equal((await post(A, o, '2026-03-02', [jl('1000', '1000', ''), jl('3000', '', '1000')])).b.pending, undefined);
  await api('POST', '/api/do/settings', { approvalThreshold: '0' }, { t: o, o: A });
});
test('tax rules: versioned, approved by a different person, reproducible computation', async () => {
  const taxm = T['tax@x.com'], o = T['owner@x.com'], rule = { name: 'Salary FY test', type: 'salary', taxYear: '2026', effectiveFrom: '2026-01-01', source: 'Test schedule', slabs: [{ from: '0', to: '1000000', fixed: '0', rate: '0' }, { from: '1000000', to: '', fixed: '0', rate: '10' }] };
  assert.equal((await api('POST', '/api/r/taxrules', rule, { t: T['bk@x.com'], o: A })).s, 403);
  assert.equal((await api('POST', '/api/r/taxrules', { ...rule, slabs: [{ from: '5', to: '', fixed: '0', rate: '1' }] }, { t: taxm, o: A })).s, 400);
  const r = await api('POST', '/api/r/taxrules', rule, { t: taxm, o: A }); assert.equal(r.s, 200); assert.equal(r.b.status, 'draft');
  assert.equal((await api('POST', '/api/do/taxcompute', { type: 'salary', date: '2026-04-30', income: '1440000' }, { t: taxm, o: A })).s, 409);
  assert.equal((await api('POST', `/api/r/taxrules/${r.b.id}/transition`, { to: 'approved' }, { t: taxm, o: A })).s, 403);
  assert.equal((await api('POST', `/api/r/taxrules/${r.b.id}/transition`, { to: 'approved' }, { t: o, o: A })).s, 200);
  assert.equal((await api('PUT', `/api/r/taxrules/${r.b.id}`, { name: 'changed' }, { t: taxm, o: A })).s, 409);
  const c = await api('POST', '/api/do/taxcompute', { type: 'salary', date: '2026-04-30', income: '1440000' }, { t: taxm, o: A }); assert.equal(c.s, 200); assert.equal(c.b.net, '44,000.00'); assert.match(c.b.rule, /Test schedule/);
  assert.equal((await api('POST', '/api/do/taxcompute', { type: 'salary', date: '2025-12-31', income: '1440000' }, { t: taxm, o: A })).s, 409); // before effective date
  await assert.rejects(store.update(A, 'taxcomps', c.b.record, {}), /append-only/);
  const ret = (await api('POST', '/api/r/taxreturns', { type: 'Annual return', period: '2026' }, { t: taxm, o: A })).b;
  for (const to of ['prepared', 'submitted']) assert.equal((await api('POST', `/api/r/taxreturns/${ret.id}/transition`, { to }, { t: taxm, o: A })).s, 200);
  assert.equal((await api('POST', `/api/r/taxreturns/${ret.id}/transition`, { to: 'acknowledged' }, { t: taxm, o: A })).s, 400); // needs reference
  assert.equal((await api('POST', `/api/r/taxreturns/${ret.id}/transition`, { to: 'acknowledged', ackRef: 'ACK-1' }, { t: taxm, o: A })).b.ackRef, 'ACK-1');
});
test('audit working papers need independent review and approval', async () => {
  const o = T['owner@x.com'], am = T['am@x.com'], ap = T['ap@x.com'], cl = (await api('POST', '/api/r/clients', { name: 'Client One' }, { t: o, o: A })).b, en = (await api('POST', '/api/r/engagements', { client: cl.id, title: 'FY26 audit', kind: 'audit', partner: 'P' }, { t: o, o: A })).b;
  const wp = (await api('POST', '/api/r/workpapers', { engagement: en.id, ref: 'A1', title: 'Cash', procedure: 'Confirmed' }, { t: am, o: A })).b, tr = (t, to) => api('POST', `/api/r/workpapers/${wp.id}/transition`, { to }, { t, o: A });
  assert.equal(wp.status, 'draft'); assert.equal((await tr(am, 'approved')).s, 409); assert.equal((await tr(am, 'prepared')).s, 200);
  assert.equal((await tr(am, 'reviewed')).s, 403); assert.equal((await tr(T['aud@x.com'], 'reviewed')).s, 403); assert.equal((await tr(ap, 'reviewed')).s, 200);
  assert.equal((await tr(ap, 'approved')).s, 403); assert.equal((await tr(o, 'approved')).s, 200); assert.equal((await api('PUT', `/api/r/workpapers/${wp.id}`, { title: 'x' }, { t: am, o: A })).s, 409);
});
test('period lock and year-end close keep statements consistent', async () => {
  const t = T['owner@x.com']; const before = (await api('GET', '/api/report/pnl?from=2026-01-01&to=2026-12-31', null, { t, o: A })).b, net = before.rows.find(r => r.label === 'Profit for the period').amt; assert.equal(net, 1050000 - 300000);
  assert.equal((await api('POST', '/api/do/closeyear', { date: '2026-12-31' }, { t: T['bk@x.com'], o: A })).s, 403);
  const c = await api('POST', '/api/do/closeyear', { date: '2026-12-31' }, { t, o: A }); assert.equal(c.s, 200); assert.equal(c.b.profit, '7,500.00');
  assert.equal((await post(A, t, '2026-06-01', [jl('1000', '5', ''), jl('3000', '', '5')])).s, 409);
  assert.equal((await api('POST', '/api/r/journals/J0001/reverse', { date: '2026-06-01' }, { t, o: A })).s, 409);
  assert.equal((await api('POST', '/api/do/lock', { date: '2026-06-30' }, { t, o: A })).s, 409);
  const after = (await api('GET', '/api/report/pnl?from=2026-01-01&to=2026-12-31', null, { t, o: A })).b; assert.equal(after.rows.find(r => r.label === 'Profit for the period').amt, net);
  assert.match((await api('GET', '/api/report/bs?asAt=2026-12-31', null, { t, o: A })).b.notes[0], /Assets equal/); assert.equal((await api('GET', '/api/report/cashflow?from=2026-01-01&to=2026-12-31', null, { t, o: A })).b.notes[0].startsWith('Agrees'), true);
  assert.equal((await post(A, t, '2027-01-05', [jl('1000', '5', ''), jl('3000', '', '5')])).s, 200);
});
test('assets, inventory, payroll, adjustments, FX, bank, budgets in one entity', async () => {
  const t = T['owner@x.com']; B = (await api('POST', '/api/orgs', { name: 'Beta Ltd' }, { t })).b.id; const o = B, P = (p, b) => api('POST', p, b, { t, o }), G = p => api('GET', p, null, { t, o });
  await post(o, t, '2026-01-01', [jl('1000', '1000000', ''), jl('3000', '', '1000000')]);
  // fixed assets
  const fa = (await P('/api/r/assets', { name: 'Press', acquired: '2026-01-15', cost: '120000', residual: '0', life: '10', method: 'sl' })).b; assert.equal(fa.id, 'FA0001');
  const d1 = await P('/api/do/depreciate', { date: '2026-03-31' }); assert.equal(d1.s, 200); assert.equal(d1.b.total, '3,000.00'); assert.equal((await P('/api/do/depreciate', { date: '2026-03-31' })).s, 409);
  assert.equal((await P('/api/do/depreciate', { date: '2026-04-30' })).b.total, '1,000.00'); assert.equal((await P('/api/do/disposeasset', { asset: 'FA0001', date: '2026-05-31', proceeds: '1' })).s, 409);
  const ds = await P('/api/do/disposeasset', { asset: 'FA0001', date: '2026-04-30', proceeds: '115000' }); assert.equal(ds.s, 200); assert.match(ds.b.gainOrLoss, /1,000\.00/); assert.equal((await P('/api/do/disposeasset', { asset: 'FA0001', date: '2026-04-30' })).s, 409);
  // inventory
  const it = (await P('/api/r/items', { sku: 'A1', name: 'Widget', method: 'fifo' })).b.id, mv = b => P('/api/r/movements', { item: it, date: '2026-02-01', ...b });
  assert.equal((await mv({ type: 'receipt', qty: '10', unitCost: '100', counter: '2000' })).s, 200); assert.equal((await mv({ type: 'receipt', qty: '10', unitCost: '200', counter: '2000' })).s, 200);
  assert.equal((await mv({ type: 'issue', qty: '15' })).b.cost, 200000); assert.equal((await mv({ type: 'issue', qty: '100' })).s, 409);
  assert.equal((await mv({ type: 'writedown', unitCost: '150', counter: '5700' })).b.cost, 25000); assert.equal((await mv({ type: 'writedown', unitCost: '150', counter: '5700' })).s, 409);
  const sv = (await G('/api/report/stock')).b.rows[0]; assert.equal(sv.value, 75000); assert.equal(await ledgerBal(o, t, '1200'), sv.value);
  // payroll
  await P('/api/r/payrules', { name: 'Provident fund', basis: 'basic', rateBps: '10', account: '2100' }); await P('/api/r/employees', { name: 'Ali', basic: '100000', allowances: '20000' });
  const pr = await P('/api/r/payruns', { month: '2026-03', date: '2026-03-31' }); assert.equal(pr.s, 200); assert.equal(pr.b.net, 11000000); assert.match(pr.b.warnings[0], /No approved salary tax rule/); assert.equal((await P('/api/r/payruns', { month: '2026-03', date: '2026-03-31' })).s, 409);
  const tr = (await P('/api/r/taxrules', { name: 'Salary', type: 'salary', effectiveFrom: '2026-01-01', source: 'Test', slabs: [{ from: '0', to: '1000000', fixed: '0', rate: '0' }, { from: '1000000', to: '', fixed: '0', rate: '10' }] })).b;
  assert.equal((await api('POST', `/api/r/taxrules/${tr.id}/transition`, { to: 'approved' }, { t: T['tax@x.com'], o })).s, 403); // not a member here
  assert.equal((await P(`/api/r/taxrules/${tr.id}/transition`, { to: 'approved' })).s, 403); // creator cannot approve own rule
  await api('POST', '/api/members', { email: 'tax@x.com', role: 'tax_manager' }, { t, o }); assert.equal((await api('POST', `/api/r/taxrules/${tr.id}/transition`, { to: 'approved' }, { t: T['tax@x.com'], o })).s, 200);
  const pr2 = await P('/api/r/payruns', { month: '2026-04', date: '2026-04-30', adjustments: 'EMP0001,bonus,10000' }); assert.equal(pr2.b.warnings.length, 0); assert.ok(pr2.b.incomeTax > 366667); assert.equal((await P('/api/r/payruns', { month: '2026-05', date: '2026-05-31', adjustments: 'EMP0001,oops,5' })).s, 400);
  // accrual with auto-reversal
  const ad = await P('/api/r/adjustments', { type: 'accrual', date: '2026-03-31', amount: '5000', account: '5300', autoReverse: 'yes' }); assert.equal(ad.s, 200); assert.ok(ad.b.reversal);
  assert.equal((await P('/api/r/adjustments', { type: 'accrual', date: '2026-03-31', amount: '5000' })).s, 400);
  // FX: invoice in USD, revaluation, realised gain
  const cu = (await P('/api/r/customers', { name: 'Overseas' })).b.id; assert.equal((await P('/api/r/invoices', { customer: cu, date: '2026-05-01', due: '2026-05-31', currency: 'USD', lines: [{ desc: 'x', qty: '1', price: '1000' }] })).s, 400);
  const fi = (await P('/api/r/invoices', { customer: cu, date: '2026-05-01', due: '2026-05-31', currency: 'USD', rate: '280', lines: [{ desc: 'Export', qty: '1', price: '1000' }] })).b; assert.equal(fi.totalFn, 28000000);
  assert.equal((await P('/api/r/adjustments', { type: 'fxRevalue', date: '2026-05-31', rates: 'EUR=300' })).s, 400); assert.equal((await P('/api/r/adjustments', { type: 'fxRevalue', date: '2026-05-31', rates: 'USD=290' })).s, 200);
  assert.equal((await P('/api/r/receipts', { customer: cu, invoice: fi.id, date: '2026-06-10', amount: '1000', rate: '285' })).s, 200); assert.equal(await ledgerBal(o, t, '5600'), -500000);
  // bank reconciliation
  await post(o, t, '2026-02-01', [jl('1000', '5000', ''), jl('3000', '', '5000')]); await P('/api/r/banklines', { account: '1000', date: '2026-02-03', description: 'Deposit', amount: '5000' });
  const am = await P('/api/do/bankautomatch', { account: '1000' }); assert.equal(am.b.matched, 1); assert.match((await G('/api/report/bankrec?account=1000&asAt=2026-12-31')).b.notes[0], /Reconciled/);
  // budget variance
  await P('/api/r/budgets', { name: 'FY26', year: '2026', method: 'fixed', lines: [{ account: '5100', annual: '120000' }] }); const bv = (await G('/api/report/budgetvar?budget=B0001&from=2026-01-01&to=2026-03-31')).b.rows.find(r => r.account.startsWith('5100')); assert.equal(bv.budget, 3000000); assert.equal(bv.nature, 'Adverse');
  const g = await P('/api/do/genbudget', { fromYear: '2026', growth: '10' }); assert.equal(g.s, 200);
  const tbb = await tb(o, t); assert.equal(tbb.totalDebit, tbb.totalCredit);
  const fp = (await G('/api/report/bs?asAt=2026-12-31')).b; assert.match(fp.notes[0], /Assets equal/);
  assert.equal((await G('/api/report/ratios?from=2026-01-01&to=2026-12-31')).s, 200); assert.equal((await G('/api/report/analytics?from=2026-03-01&to=2026-06-30&threshold=10')).s, 200); assert.equal((await G('/api/report/goingconcern?from=2026-01-01&to=2026-12-31')).s, 200);
});
test('calculators, validation and consolidation', async () => {
  const t = T['owner@x.com']; const c = await api('POST', '/api/calc/cvp', { price: '100', vcu: '60', fixed: '4000', units: '150' }, { t, o: A }); assert.equal(c.s, 200); assert.equal(c.b.summary.find(x => x[0] === 'Break-even units')[1], 100);
  assert.equal((await api('POST', '/api/calc/cvp', { price: 'abc', vcu: '1', fixed: '1' }, { t, o: A })).s, 400); assert.equal((await api('POST', '/api/calc/nope', {}, { t, o: A })).s, 404);
  const c1 = (await api('POST', '/api/orgs', { name: 'Parent' }, { t })).b.id, c2 = (await api('POST', '/api/orgs', { name: 'Sub' }, { t })).b.id, c3 = (await api('POST', '/api/orgs', { name: 'US Sub', currency: 'USD' }, { t })).b.id;
  await api('POST', '/api/r/accounts', { code: '1700', name: 'Intercompany receivable', type: 'A', group: 'ca', ic: 'yes' }, { t, o: c1 }); await api('POST', '/api/r/accounts', { code: '2700', name: 'Intercompany payable', type: 'L', group: 'cl', ic: 'yes' }, { t, o: c2 });
  assert.equal((await api('POST', '/api/r/accounts', { code: '1700', name: 'dup', type: 'A', group: 'ca' }, { t, o: c1 })).s, 409); assert.equal((await api('POST', '/api/r/accounts', { code: '1701', name: 'bad', type: 'A', group: 'cl' }, { t, o: c1 })).s, 400);
  await post(c1, t, '2026-01-01', [jl('1000', '5000', ''), jl('3000', '', '5000')]); await post(c1, t, '2026-01-02', [jl('1700', '1000', ''), jl('1000', '', '1000')]); await post(c2, t, '2026-01-02', [jl('1000', '1000', ''), jl('2700', '', '1000')]);
  const k = await api('POST', '/api/consolidate', { orgs: [c1, c2], asAt: '2026-12-31' }, { t, o: c1 }); assert.equal(k.s, 200); assert.match(k.b.notes[0], /eliminate to zero/); assert.equal(k.b.rows.find(r => r.code === '1000').debit, 500000); assert.equal(k.b.rows.some(r => r.code === '1700' && r.debit), false);
  assert.equal((await api('POST', '/api/consolidate', { orgs: [c1, c3] }, { t, o: c1 })).s, 400); assert.equal((await api('POST', '/api/consolidate', { orgs: [c1, A] }, { t: T['bk@x.com'], o: A })).s, 403);
});
test('MFA: enrol, require code, reject wrong code', async () => {
  const t = await reg('mfa@x.com'), s = (await api('POST', '/api/auth/mfa/setup', {}, { t })).b.secret;
  assert.equal((await api('POST', '/api/auth/mfa/enable', { code: '000000' }, { t })).s, 400); assert.equal((await api('POST', '/api/auth/mfa/enable', { code: totp(s) }, { t })).s, 200);
  const l1 = await api('POST', '/api/auth/login', { email: 'mfa@x.com', password: PW }); assert.equal(l1.s, 401); assert.equal(l1.b.error, 'MFA_REQUIRED');
  assert.equal((await api('POST', '/api/auth/login', { email: 'mfa@x.com', password: PW, code: '123456' })).s, 401); assert.equal((await api('POST', '/api/auth/login', { email: 'mfa@x.com', password: PW, code: totp(s) })).s, 200);
});
test('audit trail records actions; static files and headers are safe', async () => {
  const t = T['owner@x.com'], log = (await api('GET', '/api/report/auditlog?limit=500', null, { t, o: A })).b; const acts = new Set(log.rows.map(r => r.action)); for (const a of ['journal.post', 'period.close', 'member.role']) assert.ok(acts.has(a), 'missing ' + a + ' in ' + [...acts].join());
  const r = await fetch(base + '/'); assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.match(r.headers.get('content-security-policy'), /script-src 'self'/); assert.equal((await fetch(base + '/../package.json')).status, 404); assert.equal((await fetch(base + '/src/app.js')).status, 404);
  assert.equal((await api('POST', '/api/r/journals', { x: 1 }, { t, o: A })).s, 400);
});
test('SQLite adapter persists, rolls back, and enforces append-only in the database itself', async () => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'fp-')), 't.db'); let s = new SqliteStore(f);
  await s.insert('o', 'journals', { id: 'J1', v: 1 }); await assert.rejects(s.update('o', 'journals', 'J1', { v: 2 }), /append-only/); assert.throws(() => s.db.prepare("UPDATE records SET data='{}' WHERE coll='journals'").run(), /append-only/); assert.throws(() => s.db.prepare("DELETE FROM records WHERE coll='journals'").run(), /append-only/);
  await assert.rejects(s.tx(async () => { await s.insert('o', 'customers', { id: 'C1' }); throw new Error('boom'); }), /boom/); assert.equal(await s.get('o', 'customers', 'C1'), null);
  await s.insert('o', 'customers', { id: 'C2', n: 'x' }); await s.update('o', 'customers', 'C2', { n: 'y' }); s.db.close(); s = new SqliteStore(f); assert.equal((await s.get('o', 'customers', 'C2')).n, 'y'); assert.equal((await s.get('o', 'journals', 'J1')).v, 1);
});
