import { HttpError, bad } from './errors.js';
import { toP, mulBps, mulDiv, divR, sum, validDate, addDays } from './money.js';
import { checkLines, balances } from './engine/ledger.js';
import { Stock, payslip, computeTax } from './engine/calc.js';

export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
const pad = n => String(n).padStart(4, '0');
export const nid = async (ctx, coll, prefix) => prefix + pad((await ctx.store.count(ctx.oid, coll)) + 1);
export async function audit(ctx, action, entity, entityId, detail) {
  await ctx.store.insert(ctx.oid, 'auditlog', { id: 'L' + String((await ctx.store.count(ctx.oid, 'auditlog')) + 1).padStart(6, '0'), at: new Date().toISOString(), user: ctx.user, action, entity, entityId, detail: detail || null });
}
export const acct = (ctx, key) => { const c = ctx.org.settings.accounts[key]; if (!c) throw bad(`Account mapping "${key}" is not set`); return c; };
const rmicro = (rate, ctx, currency) => { if (!currency || currency === ctx.org.currency) return 1e6; const n = Number(rate); if (!(n > 0) || !isFinite(n)) throw bad('Enter the exchange rate to the base currency'); return Math.round(n * 1e6); };
const fx = (amt, r) => r === 1e6 ? amt : mulDiv(amt, r, 1e6);
const cur = (ctx, d) => { const c = String(d.currency || ctx.org.currency).toUpperCase(); if (!/^[A-Z]{3}$/.test(c)) throw bad('Currency must be a 3-letter code'); return c; };

export async function postJ(ctx, { date, narration, lines, source, closing, reversalOf }) {
  if (!validDate(date)) throw bad('Enter a valid date');
  const lk = ctx.org.lockThrough; if (lk && date <= lk) throw new HttpError(409, `Period is locked through ${lk}`);
  lines = lines.filter(l => l.dr || l.cr).map(l => ({ a: l.a, dr: l.dr || 0, cr: l.cr || 0, memo: l.memo || '' }));
  const e = checkLines(lines, await ctx.store.list(ctx.oid, 'accounts')); if (e) throw bad(e);
  const j = { id: await nid(ctx, 'journals', 'J'), date, narration: String(narration || '').slice(0, 300), lines, total: sum(lines.map(l => l.dr)), source: source || null, closing: !!closing, reversalOf: reversalOf || null, at: new Date().toISOString(), by: ctx.user };
  await ctx.store.insert(ctx.oid, 'journals', j); await audit(ctx, 'journal.post', 'journal', j.id); return j;
}
export async function reverseJ(ctx, id, date) {
  const all = await ctx.store.list(ctx.oid, 'journals'), j = all.find(x => x.id === id);
  if (!j) throw new HttpError(404, 'Journal not found'); if (j.reversalOf) throw new HttpError(409, 'A reversal cannot be reversed'); if (j.closing) throw new HttpError(409, 'Closing journals cannot be reversed');
  if (all.some(x => x.reversalOf === id)) throw new HttpError(409, 'Journal is already reversed');
  return postJ(ctx, { date: date || today(), narration: 'Reversal of ' + id, lines: j.lines.map(l => ({ a: l.a, dr: l.cr, cr: l.dr })), reversalOf: id, source: { type: 'reversal', id } });
}
export const put = async (ctx, coll, prefix, d) => { const doc = { ...d, id: await nid(ctx, coll, prefix), createdAt: new Date().toISOString(), createdBy: ctx.user }; await ctx.store.insert(ctx.oid, coll, doc); await audit(ctx, coll + '.create', coll, doc.id); return doc; };
async function put0(ctx, coll, doc) { doc.createdAt = new Date().toISOString(); doc.createdBy = ctx.user; await ctx.store.insert(ctx.oid, coll, doc); await audit(ctx, coll + '.create', coll, doc.id); return doc; }
const lineCalc = l => { const net = Math.round(l.qty * l.price); return { net, tax: mulBps(net, l.taxRate || 0) }; };
const tryIssue = (st, q) => { try { return st.issue(q); } catch (e) { throw new HttpError(409, e.message); } };
const mi = d => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;

export const HOOKS = {
  async journals(ctx, d) {
    const lines = d.lines.map(l => ({ a: l.a, dr: l.dr || 0, cr: l.cr || 0, memo: l.memo || '' })), total = sum(lines.map(l => l.dr)), th = ctx.org.settings.approvalThreshold || 0;
    const e = checkLines(lines, await ctx.store.list(ctx.oid, 'accounts')); if (e) throw bad(e); if (!validDate(d.date)) throw bad('Enter a valid date');
    if (ctx.org.lockThrough && d.date <= ctx.org.lockThrough) throw new HttpError(409, `Period is locked through ${ctx.org.lockThrough}`);
    if (th && total >= th) return { pending: await put(ctx, 'drafts', 'D', { date: d.date, narration: d.narration, lines, total, status: 'pending' }) };
    return postJ(ctx, { date: d.date, narration: d.narration, lines });
  },
  async invoices(ctx, d) {
    const cust = await ctx.store.get(ctx.oid, 'customers', d.customer), currency = cur(ctx, d), r = rmicro(d.rate, ctx, currency);
    let net = 0, tax = 0, nF = 0, tF = 0; for (const l of d.lines) { const c = lineCalc(l); net += c.net; tax += c.tax; nF += fx(c.net, r); tF += fx(c.tax, r); }
    if (net + tax <= 0) throw bad('Invoice total must be greater than zero');
    const doc = { ...d, currency, rate: r / 1e6, net, tax, total: net + tax, totalFn: nF + tF, paid: 0, paidFn: 0, status: 'open' };
    doc.id = await nid(ctx, 'invoices', 'INV');
    const j = await postJ(ctx, { date: d.date, narration: `Invoice ${doc.id} - ${cust.name}`, source: { type: 'invoice', id: doc.id }, lines: [{ a: acct(ctx, 'ar'), dr: nF + tF }, { a: acct(ctx, 'sales'), cr: nF }, ...(tF ? [{ a: acct(ctx, 'taxPay'), cr: tF }] : [])] });
    doc.journal = j.id; return put0(ctx, 'invoices', doc);
  },
  async bills(ctx, d) {
    const sup = await ctx.store.get(ctx.oid, 'suppliers', d.supplier), currency = cur(ctx, d), r = rmicro(d.rate, ctx, currency), byAcct = {};
    let net = 0, tax = 0, nF = 0, tF = 0; for (const l of d.lines) { const c = lineCalc(l), f = fx(c.net, r); net += c.net; tax += c.tax; nF += f; tF += fx(c.tax, r); byAcct[l.account] = (byAcct[l.account] || 0) + f; }
    if (net + tax <= 0) throw bad('Bill total must be greater than zero');
    const doc = { ...d, currency, rate: r / 1e6, net, tax, total: net + tax, totalFn: nF + tF, paid: 0, paidFn: 0, status: 'open' }; doc.id = await nid(ctx, 'bills', 'BILL');
    const j = await postJ(ctx, { date: d.date, narration: `Bill ${doc.id} - ${sup.name}`, source: { type: 'bill', id: doc.id }, lines: [...Object.entries(byAcct).map(([a, dr]) => ({ a, dr })), ...(tF ? [{ a: acct(ctx, 'taxRec'), dr: tF }] : []), { a: acct(ctx, 'ap'), cr: nF + tF }] });
    doc.journal = j.id; return put0(ctx, 'bills', doc);
  },
  async receipts(ctx, d) {
    const inv = await ctx.store.get(ctx.oid, 'invoices', d.invoice); if (!inv || inv.status !== 'open') throw new HttpError(409, 'Invoice is not open'); if (inv.customer !== d.customer) throw bad('Invoice belongs to a different customer');
    const rem = inv.total - inv.paid; if (d.amount > rem) throw bad('Receipt exceeds the invoice balance'); const r = rmicro(d.rate, ctx, inv.currency);
    const cash = fx(d.amount, r), relief = d.amount === rem ? inv.totalFn - inv.paidFn : mulDiv(inv.totalFn, d.amount, inv.total), diff = cash - relief;
    const doc = { ...d, currency: inv.currency, bank: d.bank || acct(ctx, 'cash'), cashFn: cash }; doc.id = await nid(ctx, 'receipts', 'RCT');
    const j = await postJ(ctx, { date: d.date, narration: `Receipt ${doc.id} for ${inv.id}`, source: { type: 'receipt', id: doc.id }, lines: [{ a: doc.bank, dr: cash }, { a: acct(ctx, 'ar'), cr: relief }, ...(diff > 0 ? [{ a: acct(ctx, 'fx'), cr: diff }] : diff < 0 ? [{ a: acct(ctx, 'fx'), dr: -diff }] : [])] });
    doc.journal = j.id; await ctx.store.update(ctx.oid, 'invoices', inv.id, { paid: inv.paid + d.amount, paidFn: inv.paidFn + relief, status: d.amount === rem ? 'paid' : 'open' }); return put0(ctx, 'receipts', doc);
  },
  async payments(ctx, d) {
    const bill = await ctx.store.get(ctx.oid, 'bills', d.bill); if (!bill || bill.status !== 'open') throw new HttpError(409, 'Bill is not open'); if (bill.supplier !== d.supplier) throw bad('Bill belongs to a different supplier');
    const rem = bill.total - bill.paid; if (d.amount > rem) throw bad('Payment exceeds the bill balance'); const r = rmicro(d.rate, ctx, bill.currency), wht = d.wht || 0;
    const gross = fx(d.amount, r), relief = d.amount === rem ? bill.totalFn - bill.paidFn : mulDiv(bill.totalFn, d.amount, bill.total), diff = gross - relief;
    if (wht > gross) throw bad('Withholding exceeds the payment');
    const doc = { ...d, currency: bill.currency, bank: d.bank || acct(ctx, 'cash'), grossFn: gross }; doc.id = await nid(ctx, 'payments', 'PAY');
    const j = await postJ(ctx, { date: d.date, narration: `Payment ${doc.id} for ${bill.id}`, source: { type: 'payment', id: doc.id }, lines: [{ a: acct(ctx, 'ap'), dr: relief }, ...(diff > 0 ? [{ a: acct(ctx, 'fx'), dr: diff }] : diff < 0 ? [{ a: acct(ctx, 'fx'), cr: -diff }] : []), { a: doc.bank, cr: gross - wht }, ...(wht ? [{ a: acct(ctx, 'taxPay'), cr: wht }] : [])] });
    doc.journal = j.id; await ctx.store.update(ctx.oid, 'bills', bill.id, { paid: bill.paid + d.amount, paidFn: bill.paidFn + relief, status: d.amount === rem ? 'paid' : 'open' }); return put0(ctx, 'payments', doc);
  },
  async movements(ctx, d) {
    const item = await ctx.store.get(ctx.oid, 'items', d.item), loc = d.location || item.location || 'Main';
    const ex = await ctx.store.get(ctx.oid, 'stock', `${item.id}|${loc}`), st = new Stock(item.method, ex?.state);
    const save = async (l, s) => { const k = `${item.id}|${l}`, e = await ctx.store.get(ctx.oid, 'stock', k), doc = { id: k, item: item.id, location: l, state: s.state() }; e ? await ctx.store.update(ctx.oid, 'stock', k, doc) : await ctx.store.insert(ctx.oid, 'stock', doc); };
    let lines = [], cost = 0; const need = (v, m) => { if (!v) throw bad(m); return v; };
    if (d.type === 'receipt') { need(d.qty > 0, 'Quantity must be positive'); cost = Math.round(d.qty * need(d.unitCost, 'Enter the unit cost')); st.receive(d.qty, cost); lines = [{ a: acct(ctx, 'inventory'), dr: cost }, { a: need(d.counter, 'Choose the account to credit'), cr: cost }]; }
    else if (d.type === 'issue') { need(d.qty > 0, 'Quantity must be positive'); cost = tryIssue(st, d.qty); lines = [{ a: d.counter || acct(ctx, 'cogs'), dr: cost }, { a: acct(ctx, 'inventory'), cr: cost }]; }
    else if (d.type === 'adjust') { need(d.qty, 'Quantity must not be zero'); if (d.qty > 0) { cost = Math.round(d.qty * need(d.unitCost, 'Enter the unit cost')); st.receive(d.qty, cost); lines = [{ a: acct(ctx, 'inventory'), dr: cost }, { a: need(d.counter, 'Choose the account to credit'), cr: cost }]; } else { cost = tryIssue(st, -d.qty); lines = [{ a: need(d.counter, 'Choose the expense account to debit'), dr: cost }, { a: acct(ctx, 'inventory'), cr: cost }]; } }
    else if (d.type === 'transfer') { need(d.qty > 0 && d.toLocation && d.toLocation !== loc, 'Enter a quantity and a different destination'); cost = tryIssue(st, d.qty); const e2 = await ctx.store.get(ctx.oid, 'stock', `${item.id}|${d.toLocation}`), s2 = new Stock(item.method, e2?.state); s2.receive(d.qty, cost); await save(d.toLocation, s2); }
    else if (d.type === 'writedown') { const nrv = need(d.unitCost, 'Enter net realisable value per unit'), wd = st.v - Math.round(st.q * nrv); if (wd <= 0) throw new HttpError(409, 'Cost does not exceed net realisable value; no write-down is required'); cost = wd; st.writeDown(wd); lines = [{ a: need(d.counter, 'Choose the write-down expense account'), dr: wd }, { a: acct(ctx, 'inventory'), cr: wd }]; }
    else throw bad('Unknown movement type');
    const doc = { ...d, location: loc, cost }; doc.id = await nid(ctx, 'movements', 'MOV');
    if (lines.length) { const j = await postJ(ctx, { date: d.date, narration: `Stock ${d.type} ${item.sku}`, source: { type: 'movement', id: doc.id }, lines }); doc.journal = j.id; }
    await save(loc, st); return put0(ctx, 'movements', doc);
  },
  async payruns(ctx, d) {
    if (!/^\d{4}-\d{2}$/.test(d.month)) throw bad('Month must be YYYY-MM'); if ((await ctx.store.list(ctx.oid, 'payruns')).some(p => p.month === d.month)) throw new HttpError(409, 'Payroll for this month has already been run');
    const emps = (await ctx.store.list(ctx.oid, 'employees')).filter(e => e.status !== 'left'); if (!emps.length) throw bad('No active employees');
    const adj = {}; for (const [i, ln] of String(d.adjustments || '').split('\n').map(s => s.trim()).filter(Boolean).entries()) { const [id, k, v] = ln.split(',').map(x => x.trim()); const a = ['ot', 'bonus', 'advance'].includes(k) ? (k === 'ot' ? Number(v) : toP(v)) : null; if (!id || a == null || !isFinite(a)) throw bad(`Adjustment line ${i + 1}: use EMP0001,ot,10 or EMP0001,bonus,5000 or EMP0001,advance,1000`); (adj[id] ||= {})[k] = a; }
    const rules = (await ctx.store.list(ctx.oid, 'payrules')).map(r => ({ ...r, employer: r.employer === 'yes' })), taxRules = (await ctx.store.list(ctx.oid, 'taxrules')).filter(r => r.type === 'salary' && r.status === 'approved' && r.effectiveFrom <= d.date && (!r.effectiveTo || r.effectiveTo >= d.date));
    const warnings = taxRules.length ? [] : ['No approved salary tax rule is in force; income tax was not withheld.'], s = ctx.org.settings, slips = [];
    for (const e of emps) {
      const a = adj[e.id] || {}, base = { basic: e.basic, allowances: e.allowances || 0, otHours: a.ot || 0, otRateBps: s.otRateBps || 10000, hoursPerMonth: s.hoursPerMonth || 208, bonus: a.bonus || 0, advance: a.advance || 0, rules };
      const g = payslip(base).gross, annualTax = taxRules[0] ? computeTax(taxRules[0], { income: g * 12 }).net : 0;
      slips.push({ employee: e.id, name: e.name, ...payslip({ ...base, incomeTax: divR(annualTax, 12) }) });
    }
    const gross = sum(slips.map(x => x.gross)), er = sum(slips.map(x => sum(x.employer.map(y => y.amount)))), net = sum(slips.map(x => x.net)), tax = sum(slips.map(x => x.incomeTax)), adv = sum(slips.map(x => x.advance)), liab = {};
    for (const x of slips) for (const y of [...x.deductions, ...x.employer]) liab[y.account] = (liab[y.account] || 0) + y.amount;
    const j = await postJ(ctx, { date: d.date, narration: `Payroll ${d.month}`, source: { type: 'payroll', id: d.month }, lines: [{ a: acct(ctx, 'salaries'), dr: gross + er }, { a: acct(ctx, 'salaryPay'), cr: net }, ...Object.entries(liab).map(([a, cr]) => ({ a, cr })), ...(tax ? [{ a: acct(ctx, 'taxPay'), cr: tax }] : []), ...(adv ? [{ a: acct(ctx, 'advances'), cr: adv }] : [])] });
    const doc = await put(ctx, 'payruns', 'PR', { month: d.month, date: d.date, journal: j.id, gross, net, employerCost: gross + er, incomeTax: tax, warnings });
    for (const x of slips) await put(ctx, 'payslips', 'PS', { ...x, month: d.month, payrun: doc.id }); return doc;
  },
  async adjustments(ctx, d) {
    const k = d.type, A = key => acct(ctx, key), need = (v, m) => { if (!v) throw bad(m); return v; }; let lines, rev = d.autoReverse === 'yes';
    if (k === 'accrual') lines = [{ a: need(d.account, 'Choose the expense account'), dr: need(d.amount, 'Enter an amount') }, { a: A('accrued'), cr: d.amount }];
    else if (k === 'accruedIncome') lines = [{ a: A('accruedIncome'), dr: need(d.amount, 'Enter an amount') }, { a: need(d.account, 'Choose the revenue account'), cr: d.amount }];
    else if (k === 'prepaymentRelease') lines = [{ a: need(d.account, 'Choose the expense account'), dr: need(d.amount, 'Enter an amount') }, { a: A('prepaid'), cr: d.amount }];
    else if (k === 'deferredIncomeRelease') lines = [{ a: A('unearned'), dr: need(d.amount, 'Enter an amount') }, { a: need(d.account, 'Choose the revenue account'), cr: d.amount }];
    else if (k === 'badDebt') lines = [{ a: A('baddebt'), dr: need(d.amount, 'Enter an amount') }, { a: A('allowance'), cr: d.amount }];
    else if (k === 'impairment') lines = [{ a: need(d.account, 'Choose the impairment expense account'), dr: need(d.amount, 'Enter an amount') }, { a: A('accDep'), cr: d.amount }];
    else if (k === 'taxProvision') lines = [{ a: A('taxExp'), dr: need(d.amount, 'Enter an amount') }, { a: A('taxPay'), cr: d.amount }];
    else if (k === 'fxRevalue') {
      const rates = {}; for (const p of String(d.rates || '').split(',').map(s => s.trim()).filter(Boolean)) { const [c, v] = p.split('='); if (!/^[A-Z]{3}$/.test(c?.trim()) || !(Number(v) > 0)) throw bad('Rates: use USD=280.5,EUR=300'); rates[c.trim()] = Math.round(Number(v) * 1e6); }
      const agg = {}, add = (a, dr, cr) => { agg[a] ||= { a, dr: 0, cr: 0 }; agg[a].dr += dr; agg[a].cr += cr; }; const missing = new Set();
      for (const [coll, ctrl, isAr] of [['invoices', A('ar'), true], ['bills', A('ap'), false]]) for (const x of await ctx.store.list(ctx.oid, coll)) { if (x.status !== 'open' || x.currency === ctx.org.currency) continue; const r = rates[x.currency]; if (!r) { missing.add(x.currency); continue; } const diff = fx(x.total - x.paid, r) - (x.totalFn - x.paidFn); if (!diff) continue; if (isAr) diff > 0 ? (add(ctrl, diff, 0), add(A('fx'), 0, diff)) : (add(A('fx'), -diff, 0), add(ctrl, 0, -diff)); else diff > 0 ? (add(A('fx'), diff, 0), add(ctrl, 0, diff)) : (add(ctrl, -diff, 0), add(A('fx'), 0, -diff)); }
      if (missing.size) throw bad('Enter a closing rate for ' + [...missing].join(', ')); lines = Object.values(agg).filter(l => l.dr !== l.cr).map(l => l.dr > l.cr ? { a: l.a, dr: l.dr - l.cr } : { a: l.a, cr: l.cr - l.dr }); if (!lines.length) throw new HttpError(409, 'No foreign-currency balances need revaluation'); rev = d.autoReverse !== 'no';
    } else throw bad('Unknown adjustment type');
    const j = await postJ(ctx, { date: d.date, narration: `${k}: ${d.description || ''}`.slice(0, 300), source: { type: 'adjustment', id: k }, lines });
    let rj = null; if (rev) rj = await postJ(ctx, { date: addDays(d.date, 1), narration: 'Auto-reversal of ' + j.id, reversalOf: j.id, lines: j.lines.map(l => ({ a: l.a, dr: l.cr, cr: l.dr })) });
    return put(ctx, 'adjustments', 'ADJ', { ...d, journal: j.id, reversal: rj?.id || null });
  },
};

export const TOOLS = {
  async depreciate(ctx, p) {
    if (!validDate(p.date)) throw bad('Enter a valid date'); const target = mi(p.date), A = await ctx.store.list(ctx.oid, 'assets'); let total = 0; const detail = [];
    for (const a of A.filter(x => x.status !== 'disposed' && x.acquired <= p.date)) {
      const dep = a.cost - a.residual, N = a.life * 12; let acc = a.accDep || 0, run = 0; const last = a.lastDepMonth ?? mi(a.acquired) - 1;
      for (let m = last + 1; m <= target; m++) { const k = m - mi(a.acquired) + 1, nbv = a.cost - acc; let c = a.method === 'sl' ? mulDiv(dep, k, N) - mulDiv(dep, k - 1, N) : a.method === 'rb' ? mulDiv(nbv, a.ratePct, 120000) : mulDiv(nbv, 2, N); c = Math.max(0, Math.min(c, a.cost - a.residual - acc)); acc += c; run += c; }
      if (target > last) { await ctx.store.update(ctx.oid, 'assets', a.id, { accDep: acc, lastDepMonth: target }); if (run) detail.push({ asset: a.id, name: a.name, charge: run }); total += run; }
    }
    if (!total) throw new HttpError(409, 'No depreciation is due up to this date');
    const j = await postJ(ctx, { date: p.date, narration: 'Depreciation to ' + p.date, source: { type: 'depreciation', id: p.date }, lines: [{ a: acct(ctx, 'dep'), dr: total }, { a: acct(ctx, 'accDep'), cr: total }] });
    return { journal: j.id, total, detail };
  },
  async disposeasset(ctx, p) {
    const a = await ctx.store.get(ctx.oid, 'assets', p.asset); if (!a || a.status === 'disposed') throw new HttpError(409, 'Asset not found or already disposed');
    if ((a.lastDepMonth ?? -1) < mi(p.date)) throw new HttpError(409, 'Run depreciation up to the disposal month first'); const proceeds = p.proceeds || 0, nbv = a.cost - (a.accDep || 0), gl = proceeds - nbv;
    const j = await postJ(ctx, { date: p.date, narration: `Disposal of ${a.name}`, source: { type: 'disposal', id: a.id }, lines: [{ a: p.bank || acct(ctx, 'cash'), dr: proceeds }, { a: acct(ctx, 'accDep'), dr: a.accDep || 0 }, ...(gl < 0 ? [{ a: acct(ctx, 'gainLoss'), dr: -gl }] : []), { a: acct(ctx, 'ppe'), cr: a.cost }, ...(gl > 0 ? [{ a: acct(ctx, 'gainLoss'), cr: gl }] : [])] });
    await ctx.store.update(ctx.oid, 'assets', a.id, { status: 'disposed', disposedOn: p.date }); return { journal: j.id, gainOrLoss: gl };
  },
  async lock(ctx, p) { if (!validDate(p.date)) throw bad('Enter a valid date'); if (ctx.org.lockThrough && p.date < ctx.org.lockThrough) throw new HttpError(409, 'A locked period cannot be reopened'); await ctx.setOrg({ lockThrough: p.date }); await audit(ctx, 'period.lock', 'org', ctx.oid, p.date); return { lockThrough: p.date }; },
  async closeyear(ctx, p) {
    if (!validDate(p.date)) throw bad('Enter a valid date'); if (ctx.org.lockThrough && p.date <= ctx.org.lockThrough) throw new HttpError(409, 'Date is inside a locked period');
    if ((await ctx.store.list(ctx.oid, 'drafts')).some(x => x.status === 'pending' && x.date <= p.date)) throw new HttpError(409, 'Resolve pending approvals dated on or before this date first');
    const accts = await ctx.store.list(ctx.oid, 'accounts'), m = balances(await ctx.store.list(ctx.oid, 'journals'), { to: p.date }), lines = []; let net = 0;
    for (const a of accts.filter(x => x.type === 'R' || x.type === 'X')) { const b = m[a.code] || 0; if (!b) continue; lines.push(b > 0 ? { a: a.code, cr: b } : { a: a.code, dr: -b }); net += b; }
    if (!lines.length) throw new HttpError(409, 'There are no profit or loss balances to close'); lines.push(net > 0 ? { a: acct(ctx, 're'), dr: net } : { a: acct(ctx, 're'), cr: -net });
    const j = await postJ(ctx, { date: p.date, narration: 'Year-end closing entry', closing: true, source: { type: 'close', id: p.date }, lines }); await ctx.setOrg({ lockThrough: p.date }); await audit(ctx, 'period.close', 'org', ctx.oid, p.date); return { journal: j.id, profit: -net, lockThrough: p.date };
  },
  async bankautomatch(ctx, p) {
    const bl = (await ctx.store.list(ctx.oid, 'banklines')).filter(b => b.account === p.account && b.status === 'open'), js = await ctx.store.list(ctx.oid, 'journals');
    const used = new Set((await ctx.store.list(ctx.oid, 'recon')).filter(r => r.active).map(r => r.journal + '#' + r.line)); let n = 0;
    for (const b of bl) {
      outer: for (const j of js) for (let i = 0; i < j.lines.length; i++) {
        const l = j.lines[i]; if (l.a !== p.account || used.has(j.id + '#' + i) || l.dr - l.cr !== b.amount || Math.abs((new Date(j.date) - new Date(b.date)) / 864e5) > 7) continue;
        used.add(j.id + '#' + i); await put(ctx, 'recon', 'RC', { bankLine: b.id, journal: j.id, line: i, active: true }); await ctx.store.update(ctx.oid, 'banklines', b.id, { status: 'matched' }); n++; break outer;
      }
    }
    return { matched: n, unmatched: bl.length - n };
  },
  async billengagement(ctx, p) {
    const e = await ctx.store.get(ctx.oid, 'engagements', p.engagement); if (!e) throw new HttpError(404, 'Engagement not found'); const cl = await ctx.store.get(ctx.oid, 'clients', e.client);
    const ts = (await ctx.store.list(ctx.oid, 'timesheets')).filter(t => t.engagement === e.id && t.billed !== 'yes'), staff = Object.fromEntries((await ctx.store.list(ctx.oid, 'staff')).map(s => [s.id, s])); if (!ts.length) throw new HttpError(409, 'No unbilled time on this engagement');
    const by = {}; for (const t of ts) by[t.staff] = (by[t.staff] || 0) + t.hours;
    let cust = (await ctx.store.list(ctx.oid, 'customers')).find(c => c.name === cl.name); if (!cust) cust = await put(ctx, 'customers', 'C', { name: cl.name, taxId: cl.taxId || '' });
    const lines = Object.entries(by).map(([s, h]) => ({ desc: `${e.title} - ${staff[s]?.name || s}`, qty: h, price: staff[s]?.billRate || 0, taxRate: Math.round((p.taxRate || 0) * 100) }));
    if (lines.some(l => !l.price)) throw bad('Every staff member billed needs a billing rate');
    const inv = await HOOKS.invoices(ctx, { customer: cust.id, date: p.date || today(), due: p.date || today(), lines, engagement: e.id, ref: e.title });
    for (const t of ts) await ctx.store.update(ctx.oid, 'timesheets', t.id, { billed: 'yes' }); return { invoice: inv.id, total: inv.total };
  },
  async genbudget(ctx, p) {
    const accts = await ctx.store.list(ctx.oid, 'accounts'), m = balances(await ctx.store.list(ctx.oid, 'journals'), { from: `${p.fromYear}-01-01`, to: `${p.fromYear}-12-31`, noClosing: true });
    const lines = accts.filter(a => (a.type === 'R' || a.type === 'X') && m[a.code]).map(a => ({ account: a.code, annual: mulBps(Math.abs(m[a.code]), 10000 + Math.round((p.growth || 0) * 100)) })); if (!lines.length) throw new HttpError(409, `No profit or loss activity found in ${p.fromYear}`);
    return put(ctx, 'budgets', 'B', { name: p.name || `Incremental ${Number(p.fromYear) + 1}`, year: Number(p.fromYear) + 1, method: 'incremental', lines });
  },
  async settings(ctx, p) {
    const s = { ...ctx.org.settings, accounts: { ...ctx.org.settings.accounts } }; if (p.approvalThreshold != null) s.approvalThreshold = p.approvalThreshold; if (p.hoursPerMonth) s.hoursPerMonth = p.hoursPerMonth; if (p.otRate != null) s.otRateBps = Math.round(p.otRate * 100);
    if (p.accountMap) { const codes = new Set((await ctx.store.list(ctx.oid, 'accounts')).map(a => a.code)); for (const ln of String(p.accountMap).split('\n').map(x => x.trim()).filter(Boolean)) { const [k, v] = ln.split('=').map(x => x.trim()); if (!(k in s.accounts) || !codes.has(v)) throw bad(`Invalid mapping "${ln}"`); s.accounts[k] = v; } }
    await ctx.setOrg({ settings: s }); await audit(ctx, 'settings.update', 'org', ctx.oid); return s;
  },
};
