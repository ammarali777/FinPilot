import { divR, mulBps, mulDiv, sum } from '../money.js';
export class CalcError extends Error {}
const E = m => { throw new CalcError(m); };
export const S = (label, value, type = 'money') => [label, value, type];

/* ---------- Depreciation (accounting, not tax) ---------- */
export function depreciation({ cost, residual = 0, life, method, rateBps, startMonth = 1, totalUnits, units = [] }) {
  if (!(cost > 0) || residual < 0 || residual > cost) E('Cost must be positive and residual between 0 and cost');
  const dep = cost - residual, rows = []; let acc = 0;
  const push = (period, months, ch) => { ch = Math.max(0, Math.min(ch, dep - acc)); acc += ch; rows.push({ period, months, charge: ch, acc, nbv: cost - acc }); };
  if (method === 'uop') {
    if (!(totalUnits > 0)) E('Estimated total units must be positive');
    if (sum(units) > totalUnits) E('Actual units exceed the estimate; revise the estimate first');
    units.forEach((u, i) => { if (u < 0) E('Units must not be negative'); push(i + 1, null, mulDiv(dep, u, totalUnits)); });
    return rows;
  }
  if (!Number.isInteger(life) || life < 1) E('Useful life must be a whole number of years');
  if (!(startMonth >= 1 && startMonth <= 12)) E('Start month must be 1 to 12');
  const spans = [13 - startMonth]; let left = life * 12 - spans[0];
  while (left > 0) { spans.push(Math.min(12, left)); left -= 12; }
  if (method === 'sl') spans.forEach((m, i) => push(i + 1, m, i === spans.length - 1 ? dep - acc : mulDiv(dep, m, life * 12)));
  else if (method === 'rb') { if (!(rateBps > 0 && rateBps <= 10000)) E('Rate must be between 0 and 100'); spans.forEach((m, i) => push(i + 1, m, Math.min(mulDiv(cost - acc, rateBps * m, 120000), cost - acc - residual))); }
  else if (method === 'ddb') spans.forEach((m, i) => push(i + 1, m, Math.min(mulDiv(cost - acc, 2 * m, life * 12), cost - acc - residual)));
  else if (method === 'syd') { if (startMonth !== 1) E('Sum-of-years-digits needs a January start'); const Sy = life * (life + 1) / 2; spans.forEach((m, i) => push(i + 1, m, i === life - 1 ? dep - acc : mulDiv(dep, life - i, Sy))); }
  else E('Unknown depreciation method');
  return rows;
}

/* ---------- Investment appraisal ---------- */
const pv = (flows, r) => flows.reduce((s, f, t) => s + f / Math.pow(1 + r, t), 0);
export function irr(flows) {
  if (!flows.some(f => f > 0) || !flows.some(f => f < 0)) return { value: null, reason: 'Needs at least one inflow and one outflow' };
  let lo = -0.99, hi = 10, fl = pv(flows, lo); const fh = pv(flows, hi);
  if (fl === 0) return { value: lo }; if (fh === 0) return { value: hi };
  if (fl * fh > 0) return { value: null, reason: 'No root between -99% and 1000% (flows may have no or several IRRs)' };
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2, f = pv(flows, mid); if (Math.abs(f) < 1e-7 || hi - lo < 1e-13) return { value: mid }; if (f * fl > 0) { lo = mid; fl = f; } else hi = mid; }
  return { value: null, reason: 'Did not converge in 200 iterations' };
}
export function appraise(flows, ratePct) {
  if (flows.length < 2 || !(flows[0] < 0)) E('Enter at least two cash flows; the first is the initial outlay (negative)');
  const r = ratePct / 100; if (!(r > -1)) E('Rate must exceed -100%');
  const npv = Math.round(pv(flows, r)), I = irr(flows);
  let rem = -flows[0], pb = null; for (let t = 1; t < flows.length; t++) { if (flows[t] > 0 && flows[t] >= rem) { pb = t - 1 + rem / flows[t]; break; } rem -= flows[t]; }
  let cum = flows[0], dpb = null; for (let t = 1; t < flows.length; t++) { const d = flows[t] / Math.pow(1 + r, t); if (d > 0 && cum + d >= 0) { dpb = t - 1 + -cum / d; break; } cum += d; }
  return { npv, irr: I, payback: pb, discountedPayback: dpb, pi: (pv(flows, r) - flows[0]) / -flows[0] };
}
export const wacc = ({ equity, debt, ke, kd, tax }) => { const V = equity + debt; if (!(V > 0)) E('Equity and debt must be positive'); return { weightE: equity / V, weightD: debt / V, wacc: equity / V * ke + debt / V * kd * (1 - tax / 100) }; };

/* ---------- Cost accounting ---------- */
export function cvp({ price, vcu, fixed, actualUnits = 0, targetProfit = 0 }) {
  const cu = price - vcu; if (!(price > 0) || !(cu > 0)) E('Price must exceed variable cost per unit');
  const beUnits = Math.ceil(fixed / cu), beSales = mulDiv(fixed, price, cu);
  const actualSales = price * actualUnits, contribution = cu * actualUnits;
  return [S('Contribution per unit', cu), S('Contribution margin ratio (%)', cu / price * 100, 'pct'), S('P/V ratio (%)', cu / price * 100, 'pct'), S('Break-even units', beUnits, 'num'), S('Break-even sales', beSales),
    S('Actual sales', actualSales), S('Total contribution', contribution), S('Profit', contribution - fixed), S('Margin of safety (sales)', actualSales - beSales), S('Margin of safety (%)', actualSales ? (actualSales - beSales) / actualSales * 100 : 0, 'pct'),
    S('Units for target profit', Math.ceil((fixed + targetProfit) / cu), 'num')];
}
export function costing({ dm, dl, de, foh, wipOpen = 0, wipClose = 0, fgOpen = 0, fgClose = 0, selling = 0 }) {
  const prime = dm + dl + de, factory = prime + foh, cop = factory + wipOpen - wipClose, cogs = cop + fgOpen - fgClose;
  return [S('Prime cost', prime), S('Factory cost', factory), S('Cost of production', cop), S('Cost of goods sold', cogs), S('Cost of sales', cogs + selling)];
}
export function absVsMarginal({ produced, sold, price, vcu, fixed, openUnits = 0 }) {
  const closeUnits = openUnits + produced - sold; if (closeUnits < 0) E('Sold units exceed available units');
  const fr = Math.round(fixed / produced), marginal = sold * (price - vcu) - fixed;
  // absorption profit = marginal profit + fixed overhead carried in (closing - opening) inventory at the absorption rate
  const abs2 = marginal + (closeUnits - openUnits) * fr;
  return [S('Fixed overhead rate per unit', fr), S('Marginal costing profit', marginal), S('Absorption costing profit', abs2), S('Difference', abs2 - marginal)];
}
export function variances(v) {
  const fu = x => (x >= 0 ? 'Favourable' : 'Adverse'), rows = [];
  const add = (n, x) => rows.push({ variance: n, amount: x, nature: x === 0 ? 'Nil' : fu(x) });
  add('Material price', Math.round((v.mSp - v.mAp) * v.mAq)); add('Material usage', Math.round((v.mSq - v.mAq) * v.mSp));
  add('Labour rate', Math.round((v.lSr - v.lAr) * v.lAh)); add('Labour efficiency', Math.round((v.lSh - v.lAh) * v.lSr));
  add('Fixed overhead expenditure', v.fBud - v.fAct); add('Fixed overhead volume', Math.round((v.aUnits - v.bUnits) * (v.fBud / v.bUnits)));
  return rows;
}
export const flexBudget = ({ fixed, vcu, budgetUnits, actualUnits, actualCost }) => { const fb = fixed + vcu * actualUnits, v = fb - actualCost; return [S('Original budget', fixed + vcu * budgetUnits), S('Flexed budget', fb), S('Actual cost', actualCost), S('Variance (positive = favourable)', v), S('Nature', v >= 0 ? 'Favourable' : 'Adverse', 'text')]; };
export function loan({ principal, ratePct, months }) {
  if (!(principal > 0) || !(months >= 1) || !(ratePct >= 0)) E('Enter a positive amount, a rate and a term in months');
  const r = ratePct / 1200, emi = r === 0 ? Math.round(principal / months) : Math.round(principal * r * Math.pow(1 + r, months) / (Math.pow(1 + r, months) - 1));
  const rows = []; let bal = principal;
  for (let i = 1; i <= months; i++) { const int = Math.round(bal * r), pay = i === months ? bal + int : emi; rows.push({ n: i, payment: pay, interest: int, principal: pay - int, balance: bal - (pay - int) }); bal -= pay - int; }
  return { emi, rows };
}

/* ---------- Inventory valuation ---------- */
export class Stock {
  constructor(method = 'fifo', st) { this.method = method; this.layers = st?.layers || []; this.q = st?.q || 0; this.v = st?.v || 0; }
  receive(q, totalCost) { if (!(q > 0) || totalCost < 0) E('Quantity must be positive'); if (this.method === 'fifo') this.layers.push({ q, t: totalCost }); this.q += q; this.v += totalCost; }
  issue(q) {
    if (!(q > 0)) E('Quantity must be positive'); if (q > this.q + 1e-9) E('Insufficient stock');
    let cost = 0;
    if (this.method === 'fifo') { let need = q; while (need > 1e-9) { const l = this.layers[0], take = Math.min(need, l.q), c = take === l.q ? l.t : Math.round(l.t * take / l.q); cost += c; l.q -= take; l.t -= c; need -= take; if (l.q <= 1e-9) this.layers.shift(); } }
    else cost = q === this.q ? this.v : Math.round(this.v * q / this.q);
    this.q -= q; this.v -= cost; return cost;
  }
  writeDown(amt) { if (amt <= 0) return; if (this.method === 'fifo' && this.layers.length) { let left = amt; const tot = this.v; this.layers.forEach((l, i) => { const share = i === this.layers.length - 1 ? left : Math.round(amt * l.t / tot); l.t -= share; left -= share; }); } this.v -= amt; }
  state() { return { layers: this.layers, q: this.q, v: this.v }; }
}
export function valuation({ method, lines, nrvPerUnit }) {
  const s = new Stock(method), rows = [];
  for (const l of lines) { if (l.t === 'R') { s.receive(l.q, Math.round(l.q * l.c)); rows.push({ move: 'Receipt', qty: l.q, cost: Math.round(l.q * l.c), onhandQty: s.q, onhandValue: s.v }); } else { const c = s.issue(l.q); rows.push({ move: 'Issue', qty: l.q, cost: c, onhandQty: s.q, onhandValue: s.v }); } }
  const nrv = nrvPerUnit != null ? Math.round(nrvPerUnit * s.q) : null;
  return { rows, qty: s.q, cost: s.v, nrv, carrying: nrv == null ? s.v : Math.min(s.v, nrv), writedown: nrv == null ? 0 : Math.max(0, s.v - nrv) };
}

/* ---------- Forecasting (transparent statistics) ---------- */
export function forecast({ series, method, ahead = 3, window = 3, alpha = 0.3, weights, period = 4 }) {
  const n = series.length; if (n < 3) E('Provide at least 3 historical values');
  const fc = [], fit = [], mean = a => a.reduce((s, x) => s + x, 0) / a.length; let note = '';
  const ols = ys => { const xm = (ys.length - 1) / 2, ym = mean(ys); let sxy = 0, sxx = 0; ys.forEach((y, i) => { sxy += (i - xm) * (y - ym); sxx += (i - xm) ** 2; }); const b = sxx ? sxy / sxx : 0, a = ym - b * xm; const ssT = ys.reduce((s, y) => s + (y - ym) ** 2, 0), ssR = ys.reduce((s, y, i) => s + (y - a - b * i) ** 2, 0); return { a, b, r2: ssT ? 1 - ssR / ssT : 1 }; };
  if (method === 'sma' || method === 'wma') {
    if (!(window >= 1 && window <= n)) E('Window must be between 1 and the number of values');
    const w = method === 'wma' ? weights : Array(window).fill(1); if (!w || w.length !== window || sum(w) <= 0) E('Weights must match the window size');
    const avg = h => { const t = h.slice(-window); return t.reduce((s, x, i) => s + x * w[i], 0) / sum(w); };
    for (let i = window; i < n; i++) fit[i] = avg(series.slice(0, i)); const h = series.slice(); for (let k = 0; k < ahead; k++) { const f = avg(h); fc.push(f); h.push(f); }
    note = 'Forecast is flat; moving averages lag trends.';
  } else if (method === 'ses') {
    if (!(alpha > 0 && alpha <= 1)) E('Alpha must be above 0 and at most 1'); let l = series[0]; fit[0] = l; for (let i = 1; i < n; i++) { fit[i] = l; l = alpha * series[i] + (1 - alpha) * l; } for (let k = 0; k < ahead; k++) fc.push(l);
    note = 'Forecast is flat; no trend or seasonality is modelled.';
  } else if (method === 'linear' || method === 'seasonal') {
    let { a, b, r2 } = ols(series), idx = null;
    if (method === 'seasonal') { // iterate: seasonal indices from detrended data, trend from deseasonalised data
      if (!(period >= 2 && n >= period * 2)) E('Seasonal method needs at least two full cycles');
      idx = Array(period).fill(0);
      for (let it = 0; it < 20; it++) { const dev = Array.from({ length: period }, () => []); series.forEach((y, i) => dev[i % period].push(y - a - b * i)); const raw = dev.map(mean), c = mean(raw); idx = raw.map(x => x - c); ({ a, b, r2 } = ols(series.map((y, i) => y - idx[i % period]))); }
    }
    for (let i = 0; i < n; i++) fit[i] = a + b * i + (idx ? idx[i % period] : 0); for (let k = 0; k < ahead; k++) fc.push(a + b * (n + k) + (idx ? idx[(n + k) % period] : 0));
    note = `Trend fitted by least squares (slope ${b.toFixed(2)}, R² ${r2.toFixed(3)}); assumes the past trend continues.`;
  } else if (method === 'growth') {
    if (series[0] <= 0 || series[n - 1] <= 0) E('Growth method needs positive values'); const g = Math.pow(series[n - 1] / series[0], 1 / (n - 1)) - 1; for (let k = 1; k <= ahead; k++) fc.push(series[n - 1] * Math.pow(1 + g, k)); note = `Compound growth ${(g * 100).toFixed(2)}% per period applied to the last value.`;
  } else E('Unknown method');
  const errs = []; fit.forEach((f, i) => { if (f != null) errs.push(Math.abs(series[i] - f)); });
  return { forecast: fc, mae: errs.length ? mean(errs) : null, note: note + ' Projections are estimates, not guaranteed outcomes.' };
}

/* ---------- Audit ---------- */
export const materiality = ({ base, pctBps, perfPct, trivialPct }) => { if (!(base > 0) || !(pctBps > 0)) E('Enter a benchmark amount and percentage'); const m = mulBps(base, pctBps); return [S('Overall materiality', m), S('Performance materiality', mulBps(m, Math.round(perfPct * 100))), S('Clearly trivial threshold', mulBps(m, Math.round(trivialPct * 100)))]; };
export const auditRisk = ({ target, ir, cr }) => { if ([target, ir, cr].some(x => !(x > 0 && x <= 100))) E('Enter percentages between 0 and 100'); const dr = target / ((ir / 100) * (cr / 100)); return { dr: Math.min(100, dr), note: dr > 100 ? 'Inherent and control risk already satisfy the target; detection risk capped at 100%.' : 'Acceptable detection risk = Audit risk ÷ (Inherent risk × Control risk).' }; };
export function musSize({ bookValue, tolerable, confidence, expected = 0, expansion = 1.6 }) {
  if (!(bookValue > 0 && tolerable > 0) || !(confidence > 0 && confidence < 100)) E('Enter positive amounts and a confidence between 0 and 100');
  const rf = -Math.log(1 - confidence / 100), den = tolerable - expected * expansion; if (den <= 0) E('Expected misstatement is too large for the tolerable misstatement');
  return { rf, n: Math.ceil(bookValue * rf / den) };
}
const rng = seed => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };
export function sampleItems({ method, pop, n, seed = 1, strata = [] }) {
  if (!pop.length) E('Population is empty'); if (!(n >= 1)) E('Sample size must be at least 1'); n = Math.min(n, pop.length);
  const r = rng(seed), pick = [];
  if (method === 'random') { const ix = pop.map((_, i) => i); for (let i = ix.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [ix[i], ix[j]] = [ix[j], ix[i]]; } ix.slice(0, n).sort((a, b) => a - b).forEach(i => pick.push({ ...pop[i], basis: 'Random' })); }
  else if (method === 'systematic') { const k = Math.floor(pop.length / n), s = Math.floor(r() * k); for (let i = s; i < pop.length && pick.length < n; i += k) pick.push({ ...pop[i], basis: `Every ${k}th from ${s + 1}` }); }
  else if (method === 'mus') { const tot = sum(pop.map(p => Math.max(0, p.amt))); if (!tot) E('Population value is zero'); const iv = Math.max(1, Math.floor(tot / n)); let hit = Math.floor(r() * iv), cum = 0; const seen = new Set(); for (const p of pop) { const a = Math.max(0, p.amt); cum += a; while (hit < cum && hit >= cum - a) { if (!seen.has(p.ref)) { seen.add(p.ref); pick.push({ ...p, basis: a >= iv ? 'Key item (≥ interval)' : 'Monetary unit' }); } hit += iv; } } }
  else if (method === 'stratified') {
    const th = strata.slice().sort((a, b) => a - b); if (!th.length) E('Enter at least one stratum threshold');
    const lvl = p => th.filter(t => p.amt >= t).length, groups = Array.from({ length: th.length + 1 }, () => []); pop.forEach(p => groups[lvl(p)].push(p));
    groups.forEach((g, i) => { if (!g.length) return; if (i === th.length) { g.forEach(p => pick.push({ ...p, basis: 'Top stratum (100%)' })); return; } const k = Math.min(g.length, Math.max(1, Math.round(n * g.length / pop.length))), rr = rng(seed + i + 1), ix = g.map((_, j) => j); for (let a = ix.length - 1; a > 0; a--) { const b = Math.floor(rr() * (a + 1)); [ix[a], ix[b]] = [ix[b], ix[a]]; } ix.slice(0, k).forEach(j => pick.push({ ...g[j], basis: `Stratum ${i + 1} random` })); });
  } else E('Unknown sampling method');
  return pick;
}

/* ---------- Tax (rules are data; nothing is hard-coded) ---------- */
export function validateRule(r) {
  if (r.slabs?.length) { let prev = 0; r.slabs.forEach((s, i) => { if (s.from !== prev) E('Slabs must be contiguous starting at 0'); if (i < r.slabs.length - 1) { if (s.to == null || s.to <= s.from) E('Each slab needs a higher upper limit'); prev = s.to; } else if (s.to != null) E('The last slab must be open-ended'); }); }
  else if (r.rateBps == null) E('Enter slabs or a flat rate');
  if (r.effectiveTo && r.effectiveTo < r.effectiveFrom) E('Effective end is before start');
}
export function computeTax(rule, { income, deductions = 0, credits = 0 }) {
  const taxable = Math.max(0, income - deductions - (rule.exemption || 0)); let tax = 0, band = null;
  if (rule.slabs?.length) { band = rule.slabs.find(s => taxable >= s.from && (s.to == null || taxable < s.to)); tax = band.fixed + mulBps(taxable - band.from, band.rateBps); }
  else tax = taxable > (rule.threshold || 0) ? mulBps(taxable, rule.rateBps) : 0;
  const net = Math.max(0, tax - credits);
  return { taxable, tax, credits, net, band, effectiveBps: income > 0 ? Math.round(net * 10000 / income) : 0 };
}
export const taxRecon = ({ pbt, add = [], less = [] }) => { const a = sum(add), l = sum(less); return [S('Profit before tax', pbt), S('Add: inadmissible and timing items', a), S('Less: allowable items', l), S('Taxable income', pbt + a - l)]; };

/* ---------- Payroll ---------- */
export function payslip({ basic, allowances = 0, otHours = 0, otRateBps = 0, hoursPerMonth = 208, bonus = 0, advance = 0, rules = [], incomeTax = 0 }) {
  const ot = otHours ? mulDiv(mulBps(basic, otRateBps), Math.round(otHours * 100), hoursPerMonth * 100) : 0, gross = basic + allowances + ot + bonus;
  const emp = [], er = [];
  for (const r of rules) { const base = r.basis === 'gross' ? gross : basic, amt = r.basis === 'fixed' ? r.amount : mulBps(base, r.rateBps); (r.employer ? er : emp).push({ name: r.name, amount: amt, account: r.account }); }
  const ded = sum(emp.map(d => d.amount)), net = gross - ded - incomeTax - advance;
  if (net < 0) E('Deductions exceed pay');
  return { basic, allowances, overtime: ot, bonus, gross, deductions: emp, employer: er, incomeTax, advance, net, employerCost: gross + sum(er.map(x => x.amount)) };
}
