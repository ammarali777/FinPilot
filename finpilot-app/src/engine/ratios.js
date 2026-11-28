import { addDays } from '../money.js';
import { financialPosition, pnl, balances } from './ledger.js';
const days = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5) + 1;
/** Every ratio states formula and period; unavailable inputs give null + reason, never a guess. Ratios are analytical (float), not postings. */
export function ratios(accts, js, from, to, x = {}) {
  const o = financialPosition(accts, js, addDays(from, -1)), c = financialPosition(accts, js, to), p = pnl(accts, js, from, to), t = p.totals;
  const bal = balances(js, { to }), balO = balances(js, { to: addDays(from, -1) });
  const G = (m, type, groups) => accts.filter(a => a.type === type && groups.includes(a.group)).reduce((s, a) => s + (m[a.code] || 0), 0);
  const L = (m, groups) => -G(m, 'L', groups);
  const cur = { ca: G(bal, 'A', ['cash', 'rec', 'inv', 'pre', 'ca']), cl: L(bal, ['cl']), cash: G(bal, 'A', ['cash']), inv: G(bal, 'A', ['inv']), pre: G(bal, 'A', ['pre']), rec: G(bal, 'A', ['rec']), ap: L(bal, ['cl']), debt: L(bal, ['ncl']) };
  const op = { inv: G(balO, 'A', ['inv']), rec: G(balO, 'A', ['rec']), ap: L(balO, ['cl']) };
  const avg = (a, b) => (a + b) / 2, N = days(from, to), out = [];
  const add = (name, formula, num, den, unit, reason) => { let v = null, r = reason || null; if (!r) { if (num == null || den == null) r = 'Required input not available'; else if (!den) r = 'Denominator is zero'; else v = num / den; } out.push({ name, formula, value: v == null ? null : unit === 'pct' ? v * 100 : v, unit, reason: v == null ? r : null }); };
  const avgA = avg(o.totals.assets, c.totals.assets), avgE = avg(o.totals.equity, c.totals.equity), avgCE = avg(o.totals.assets - L(balO, ['cl']), c.totals.assets - cur.cl);
  add('Current ratio', 'Current assets ÷ Current liabilities', cur.ca, cur.cl, 'x');
  add('Quick ratio', '(Current assets − Inventory − Prepayments) ÷ Current liabilities', cur.ca - cur.inv - cur.pre, cur.cl, 'x');
  add('Cash ratio', 'Cash ÷ Current liabilities', cur.cash, cur.cl, 'x');
  out.push({ name: 'Working capital', formula: 'Current assets − Current liabilities', value: cur.ca - cur.cl, unit: 'money' });
  add('Gross profit margin', 'Gross profit ÷ Revenue × 100', t.gross, t.revenue, 'pct');
  add('Operating profit margin', 'Operating profit ÷ Revenue × 100', t.operating, t.revenue, 'pct');
  add('Net profit margin', 'Net profit ÷ Revenue × 100', t.net, t.revenue, 'pct');
  add('Return on assets', 'Net profit ÷ Average total assets × 100', t.net, avgA, 'pct');
  add('Return on equity', 'Net profit ÷ Average equity × 100', t.net, avgE > 0 ? avgE : 0, 'pct', avgE <= 0 ? 'Average equity is not positive' : null);
  add('Return on capital employed', 'EBIT ÷ Average (Total assets − Current liabilities) × 100', t.operating, avgCE, 'pct');
  add('Inventory turnover', 'Cost of goods sold ÷ Average inventory', t.cogs, avg(op.inv, cur.inv), 'x');
  add('Receivables turnover', 'Credit sales ÷ Average receivables', x.creditSales, avg(op.rec, cur.rec), 'x');
  add('Payables turnover', 'Credit purchases ÷ Average payables', x.creditPurchases, avg(op.ap, cur.ap), 'x');
  add('Asset turnover', 'Revenue ÷ Average total assets', t.revenue, avgA, 'x');
  add('Inventory days', 'Average inventory ÷ COGS × days', avg(op.inv, cur.inv) * N, t.cogs, 'x');
  add('Receivable days', 'Average receivables ÷ Credit sales × days', x.creditSales == null ? null : avg(op.rec, cur.rec) * N, x.creditSales, 'x');
  add('Payable days', 'Average payables ÷ Credit purchases × days', x.creditPurchases == null ? null : avg(op.ap, cur.ap) * N, x.creditPurchases, 'x');
  const id = out.find(r => r.name === 'Inventory days'), rd = out.find(r => r.name === 'Receivable days'), pd = out.find(r => r.name === 'Payable days');
  const ok3 = [id, rd, pd].every(r => r.value != null);
  out.push({ name: 'Cash conversion cycle', formula: 'Inventory days + Receivable days − Payable days', value: ok3 ? id.value + rd.value - pd.value : null, unit: 'x', reason: ok3 ? null : 'Needs inventory, receivable and payable days' });
  add('Debt to equity', 'Long-term debt ÷ Total equity', cur.debt, c.totals.equity > 0 ? c.totals.equity : 0, 'x', c.totals.equity <= 0 ? 'Equity is not positive' : null);
  add('Debt ratio', 'Total liabilities ÷ Total assets', c.totals.liabilities, c.totals.assets, 'x');
  add('Interest coverage', 'EBIT ÷ Finance costs', t.operating, t.finance, 'x');
  add('Equity ratio', 'Total equity ÷ Total assets', c.totals.equity, c.totals.assets, 'x');
  const eps = x.shares > 0 ? t.net / x.shares : null; // paisa per share
  out.push({ name: 'Earnings per share', formula: 'Profit ÷ Weighted average ordinary shares', value: eps == null ? null : Math.round(eps), unit: 'money', reason: eps == null ? 'Enter weighted average shares' : null });
  add('Price to earnings', 'Market price per share ÷ EPS', x.price != null && eps ? x.price : null, eps, 'x', eps ? null : 'Needs share price and shares');
  add('Dividend payout', 'Dividends ÷ Net profit', x.dividends, t.net > 0 ? t.net : 0, 'pct', t.net <= 0 ? 'Net profit is not positive' : null);
  add('Dividend yield', 'Dividend per share ÷ Market price × 100', x.dps, x.price, 'pct');
  return { period: { from, to, days: N }, ratios: out };
}
