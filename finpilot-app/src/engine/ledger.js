import { sum, addDays } from '../money.js';
export const TYPES = { A: 'Asset', L: 'Liability', E: 'Equity', R: 'Revenue', X: 'Expense' };
export const GROUPS = { A: ['cash', 'rec', 'inv', 'pre', 'ca', 'nca'], L: ['cl', 'ncl'], E: ['eq'], R: ['rev'], X: ['cogs', 'opex', 'fin', 'tax'] };

export function checkLines(lines, accts) {
  if (!Array.isArray(lines) || lines.length < 2) return 'A journal needs at least two lines';
  const codes = new Set(accts.map(a => a.code)); let d = 0, c = 0;
  for (const l of lines) {
    if (!codes.has(l.a)) return `Unknown account ${l.a}`;
    if (!Number.isSafeInteger(l.dr) || !Number.isSafeInteger(l.cr) || l.dr < 0 || l.cr < 0) return 'Amounts must be non-negative whole paisa';
    if ((l.dr > 0) === (l.cr > 0)) return 'Each line needs exactly one of debit or credit';
    d += l.dr; c += l.cr;
  }
  return d !== c ? 'Debits and credits differ' : null;
}
/** Net debit-minus-credit per account over posted journals. Closing journals can be excluded for P&L-type queries. */
export function balances(js, { from, to, noClosing } = {}) {
  const m = {};
  for (const j of js) {
    if ((noClosing && j.closing) || (from && j.date < from) || (to && j.date > to)) continue;
    for (const l of j.lines) m[l.a] = (m[l.a] || 0) + l.dr - l.cr;
  }
  return m;
}
export function trialBalance(accts, js, to) {
  const m = balances(js, { to }); let td = 0, tc = 0;
  const rows = accts.filter(a => m[a.code]).sort((a, b) => a.code < b.code ? -1 : 1).map(a => { const n = m[a.code], d = n > 0 ? n : 0, c = n < 0 ? -n : 0; td += d; tc += c; return { code: a.code, name: a.name, debit: d, credit: c }; });
  return { rows, totalDebit: td, totalCredit: tc, balanced: td === tc };
}
const pick = (accts, m, f, sign) => accts.filter(f).map(a => ({ code: a.code, name: a.name, group: a.group, amt: (m[a.code] || 0) * sign })).filter(r => r.amt);
export function pnl(accts, js, from, to) {
  const m = balances(js, { from, to, noClosing: true });
  const rev = pick(accts, m, a => a.type === 'R', -1), g = x => pick(accts, m, a => a.type === 'X' && a.group === x, 1), t = x => sum(x.map(r => r.amt));
  const cogs = g('cogs'), opex = g('opex'), fin = g('fin'), tax = g('tax');
  const gross = t(rev) - t(cogs), operating = gross - t(opex), pbt = operating - t(fin), net = pbt - t(tax);
  return { rev, cogs, opex, fin, tax, totals: { revenue: t(rev), cogs: t(cogs), gross, opex: t(opex), operating, finance: t(fin), pbt, tax: t(tax), net } };
}
export function financialPosition(accts, js, to) {
  const m = balances(js, { to });
  const assets = pick(accts, m, a => a.type === 'A', 1), liabilities = pick(accts, m, a => a.type === 'L', -1), equity = pick(accts, m, a => a.type === 'E', -1);
  const current = -sum(accts.filter(a => a.type === 'R' || a.type === 'X').map(a => m[a.code] || 0));
  const T = { assets: sum(assets.map(r => r.amt)), liabilities: sum(liabilities.map(r => r.amt)) };
  T.equity = sum(equity.map(r => r.amt)) + current; T.check = T.assets - T.liabilities - T.equity;
  return { assets, liabilities, equity, currentProfit: current, totals: T };
}
const grp = (accts, type, groups) => accts.filter(a => a.type === type && groups.includes(a.group)).map(a => a.code);
export function cashFlow(accts, js, from, to) {
  const o = balances(js, { to: addDays(from, -1), noClosing: true }), c = balances(js, { to, noClosing: true });
  const d = codes => sum(codes.map(k => (c[k] || 0) - (o[k] || 0)));
  const profit = pnl(accts, js, from, to).totals.net;
  const dep = sum(accts.filter(a => a.nonCash).map(a => (c[a.code] || 0) - (o[a.code] || 0)));
  const dRec = d(grp(accts, 'A', ['rec'])), dInv = d(grp(accts, 'A', ['inv'])), dPre = d(grp(accts, 'A', ['pre', 'ca']));
  const dCl = -d(grp(accts, 'L', ['cl'])), dNcl = -d(grp(accts, 'L', ['ncl'])), dNca = d(grp(accts, 'A', ['nca'])), dEq = -d(grp(accts, 'E', ['eq']));
  const operating = profit + dep - dRec - dInv - dPre + dCl, investing = -(dNca + dep), financing = dEq + dNcl;
  const actual = d(grp(accts, 'A', ['cash'])), net = operating + investing + financing;
  return { lines: [['Profit for the period', profit], ['Depreciation and other non-cash charges', dep], ['Change in receivables', -dRec], ['Change in inventory', -dInv], ['Change in prepayments and other current assets', -dPre], ['Change in current liabilities', dCl]], operating, investing, financing, net, actual, difference: actual - net, opening: sum(grp(accts, 'A', ['cash']).map(k => o[k] || 0)) };
}
export function equityStatement(accts, js, from, to) {
  const open = financialPosition(accts, js, addDays(from, -1)).totals.equity, close = financialPosition(accts, js, to).totals.equity;
  const profit = pnl(accts, js, from, to).totals.net;
  return { opening: open, profit, other: close - open - profit, closing: close };
}
