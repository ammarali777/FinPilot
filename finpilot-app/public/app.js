const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { token: sessionStorage.getItem('fp.t'), org: sessionStorage.getItem('fp.o'), meta: null, orgs: [], lists: {}, rep: { id: null, params: {}, out: null }, calc: { id: null, out: null }, needCode: false };
const fmt = n => { if (n == null) return ''; const g = n < 0; n = Math.abs(Math.round(n)); return (g ? '(' : '') + String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + String(n % 100).padStart(2, '0') + (g ? ')' : ''); };
const rs = n => { const g = n < 0; n = Math.abs(n); return (g ? '-' : '') + Math.floor(n / 100) + '.' + String(n % 100).padStart(2, '0'); };
const today = () => new Date().toLocaleDateString('en-CA'), yStart = () => today().slice(0, 4) + '-01-01';
const MONEY = new Set(['total', 'paid', 'amount', 'cost', 'accDep', 'gross', 'net', 'incomeTax', 'employerCost', 'wht', 'costRate', 'billRate', 'basic', 'feeBudget', 'value']);
const LABEL = { id: 'Ref', by: 'Posted by', createdBy: 'Created by', reviewedBy: 'Reviewed by', accDep: 'Accumulated depreciation', incomeTax: 'Income tax', employerCost: 'Employer cost', rateBps: 'Rate', journal: 'Journal', reversal: 'Reversal', status: 'Status', total: 'Total', paid: 'Paid', wht: 'Tax withheld', costRate: 'Cost / hour', billRate: 'Bill / hour', qty: 'Qty', cost: 'Cost', ackRef: 'Acknowledgement' };
const GROUPS = ['Accounting', 'Sales', 'Purchases', 'Stock and assets', 'Payroll', 'Tax', 'Audit', 'Practice'];
const TAGS = new Set(['status', 'decision', 'severity', 'type', 'kind', 'method', 'inherent', 'control']);

async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json', ...(S.token ? { authorization: 'Bearer ' + S.token } : {}), ...(S.org ? { 'x-org': S.org } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  if (r.status === 401 && S.token && !path.startsWith('/api/auth/login')) { logout(); throw new Error('Your session has ended. Sign in again.'); }
  if (!r.ok) throw new Error(j?.error || 'The request failed'); return j;
}
function toast(m, bad) { const t = $('#toast'); t.textContent = m; t.className = 'on' + (bad ? ' bad' : ''); clearTimeout(toast.h); toast.h = setTimeout(() => t.className = '', 4000); }
const can = p => !S.meta || [].concat(p || 'read').some(x => S.meta.can[x]);
const refLabel = (ref, d) => !d ? '' : ref === 'accounts' ? `${d.code} ${d.name}` : d.name || d.title || d.id;
const lookup = (ref, id) => { const d = (S.lists[ref] || []).find(x => x.id === id); return d ? refLabel(ref, d) : id; };
async function loadRefs(fields) { const need = new Set(); for (const f of fields) { if (f.t === 'ref') need.add(f.ref); (f.cols || []).forEach(c => c.t === 'ref' && need.add(c.ref)); } await Promise.all([...need].filter(r => !S.lists[r]).map(async r => { S.lists[r] = (await api('GET', `/api/r/${r}`)).rows; })); }
const refOpts = (ref, sel, blank = true) => (blank ? '<option value="">Select</option>' : '') + (S.lists[ref] || []).map(d => `<option value="${esc(d.id)}"${d.id === sel ? ' selected' : ''}>${esc(refLabel(ref, d))}</option>`).join('');

/* ---------- generic fields ---------- */
const SLAB = [{ k: 'from', l: 'From', t: 'money' }, { k: 'to', l: 'To', t: 'money' }, { k: 'fixed', l: 'Fixed tax', t: 'money' }, { k: 'rate', l: 'Rate %', t: 'pct' }];
const inp = (f, v, extra = '') => f.t === 'select' ? `<select ${extra}>${f.t === 'select' && !f.req ? '<option value=""></option>' : ''}${f.options.map(([k, l]) => `<option value="${esc(k)}"${k === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`
  : f.t === 'ref' ? `<select ${extra}>${refOpts(f.ref, v)}</select>` : f.t === 'textarea' ? `<textarea ${extra}>${esc(v)}</textarea>`
  : `<input ${extra} type="${f.t === 'date' ? 'date' : 'text'}" ${['money', 'number', 'pct'].includes(f.t) ? 'inputmode="decimal"' : ''} value="${esc(v)}">`;
const lineRow = (cols, v = {}) => `<tr data-row>${cols.map(c => `<td>${inp(c, v[c.k] ?? '', `data-c="${c.k}" aria-label="${esc(c.l)}"`)}</td>`).join('')}<td><button type="button" class="b g s" data-a="rmrow">Remove</button></td></tr>`;
const toForm = (f, v) => f.t === 'money' ? (v == null ? '' : rs(v)) : f.t === 'pct' ? (v == null ? '' : String(v / 100)) : v ?? '';
function fieldHtml(f, v) {
  if (f.t === 'lines' || f.t === 'slabs') { const cols = f.t === 'slabs' ? SLAB : f.cols, rows = (Array.isArray(v) && v.length ? v : [{}, {}]).map(r => Object.fromEntries(cols.map(c => { const val = f.t === 'slabs' && c.k === 'rate' ? r.rateBps : r[c.k]; return [c.k, toForm(c, val)]; })));
    return `<div class="span" data-lines="${f.k}"><label>${esc(f.l)}</label><table class="lines"><thead><tr>${cols.map(c => `<th>${esc(c.l)}</th>`).join('')}<th></th></tr></thead><tbody>${rows.map(r => lineRow(cols, r)).join('')}</tbody></table><div class="row"><button type="button" class="b g s" data-a="addrow" data-k="${f.k}">Add line</button><span class="note" data-total></span></div></div>`; }
  return `<label class="${f.t === 'textarea' ? 'span' : ''}">${esc(f.l)}${f.req ? ' *' : ''}${inp(f, toForm(f, v), `data-f="${f.k}"`)}</label>`;
}
function collect(root, fields) {
  const o = {}; for (const f of fields) {
    if (f.t === 'lines' || f.t === 'slabs') { const cols = f.t === 'slabs' ? SLAB : f.cols; o[f.k] = [...root.querySelectorAll(`[data-lines="${f.k}"] [data-row]`)].map(r => Object.fromEntries(cols.map(c => [c.k, r.querySelector(`[data-c="${c.k}"]`).value]))); }
    else o[f.k] = root.querySelector(`[data-f="${f.k}"]`)?.value ?? '';
  } return o;
}
function showModal(html) { $('#modal').innerHTML = `<div class="modal-back" data-a="mback"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`; const f = $('#modal input,#modal select,#modal textarea'); f && f.focus(); }
const closeModal = () => { $('#modal').innerHTML = ''; };
async function openForm({ title, fields, values = {}, submit = 'Save', run, wide }) {
  await loadRefs(fields); showModal(`<h2>${esc(title)}</h2><div id="ferr"></div><form data-form="modal"><div class="grid">${fields.map(f => fieldHtml(f, values[f.k])).join('')}</div><div class="foot"><button type="button" class="b g" data-a="close">Cancel</button><button class="b">${esc(submit)}</button></div></form>`);
  const form = $('#modal form'); form._fields = fields; form._run = run; updTotals(form);
}
const kv = o => `<dl class="kv">${Object.entries(o).map(([k, v]) => `<dt>${esc(k.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()))}</dt><dd>${Array.isArray(v) ? (v.length ? tableHtml(Object.keys(v[0]).map(k => [k, k, MONEY.has(k) || k === 'charge' ? 'money' : 'text']), v) : 'None') : esc(typeof v === 'object' && v ? JSON.stringify(v) : v)}</dd>`).join('')}</dl>`;
function updTotals(form) { const box = form.querySelector('[data-lines] [data-total]'); if (!box) return; const t = form.querySelector('[data-lines]'); let d = 0, c = 0, has = false; t.querySelectorAll('[data-row]').forEach(r => { const a = r.querySelector('[data-c="dr"]'), b = r.querySelector('[data-c="cr"]'); if (a && b) { has = true; d += Math.round(parseFloat(a.value.replace(/,/g, '')) * 100) || 0; c += Math.round(parseFloat(b.value.replace(/,/g, '')) * 100) || 0; } }); box.textContent = has ? `Debit ${fmt(d)}   Credit ${fmt(c)}${d === c && d ? '   Balanced' : ''}` : ''; }

/* ---------- tables ---------- */
function tableHtml(cols, rows) {
  if (!rows.length) return '<div class="empty">No records.</div>';
  return `<table class="t"><thead><tr>${cols.map(([k, l, t]) => `<th class="${t === 'money' || t === 'num' ? 'n' : ''}">${esc(l)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr class="${r.bold ? 'bold' : ''} ${r.head ? 'head' : ''}">${cols.map(([k, l, t], i) => { const v = r[k]; return `<td class="${t === 'money' || t === 'num' ? 'n' : ''} ${i === 0 && r.indent ? 'ind' : ''}">${t === 'money' ? (v == null ? '' : fmt(v)) : t === 'num' ? (v == null ? '' : esc(typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(2) : v)) : esc(v)}</td>`; }).join('')}</tr>`).join('')}</tbody></table>`;
}
const csv = (cols, rows) => [cols.map(c => c[1]).join(','), ...rows.map(r => cols.map(([k, , t]) => { let v = r[k]; if (v == null) return ''; if (t === 'money') v = (v / 100).toFixed(2); return /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v; }).join(','))].join('\n');

/* ---------- auth and boot ---------- */
function logout() { sessionStorage.clear(); S.token = null; S.org = null; S.meta = null; S.lists = {}; renderAuth(); }
function renderAuth(mode = 'login', err = '') {
  $('#app').innerHTML = `<div class="auth"><div class="brand">FinPilot</div><div class="card"><div class="tabs"><button class="b ${mode === 'login' ? '' : 'g'}" data-a="tab" data-m="login">Sign in</button><button class="b ${mode === 'register' ? '' : 'g'}" data-a="tab" data-m="register">Create account</button></div>${err ? `<div class="err">${esc(err)}</div>` : ''}<form data-form="${mode}"><div class="grid">${mode === 'register' ? '<label class="span">Full name<input data-f="name" autocomplete="name"></label>' : ''}<label class="span">Email<input data-f="email" type="email" autocomplete="email"></label><label class="span">Password${mode === 'register' ? ' (10 or more characters)' : ''}<input data-f="password" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}"></label>${S.needCode ? '<label class="span">Verification code<input data-f="code" inputmode="numeric" autocomplete="one-time-code"></label>' : ''}</div><div class="foot"><button class="b">${mode === 'login' ? 'Sign in' : 'Create account'}</button></div></form></div></div>`;
}
async function boot() {
  if (!S.token) return renderAuth();
  try { S.orgs = await api('GET', '/api/orgs'); } catch { return; }
  if (!S.orgs.length) return renderOrgCreate(); if (!S.orgs.some(o => o.id === S.org)) S.org = S.orgs[0].id; sessionStorage.setItem('fp.o', S.org);
  S.meta = await api('GET', '/api/meta'); S.lists = {}; go(location.hash.slice(1) || 'overview');
}
function renderOrgCreate() { $('#app').innerHTML = `<div class="auth"><div class="brand">FinPilot</div><div class="card"><h2>Create your first organisation</h2><form data-form="org"><div class="grid"><label class="span">Name<input data-f="name"></label><label class="span">Base currency<input data-f="currency" value="PKR" maxlength="3"></label></div><div class="foot"><button class="b">Create</button></div></form></div></div>`; }

/* ---------- shell and routing ---------- */
function shell(main) {
  const res = S.meta.resources, groups = GROUPS.map(g => [g, Object.entries(res).filter(([k, d]) => d.group === g && can(d.readPerm || 'read'))]).filter(([, l]) => l.length), v = S.view;
  const item = (k, l) => `<button data-a="nav" data-v="${esc(k)}" class="${v === k ? 'on' : ''}">${esc(l)}</button>`;
  $('#app').innerHTML = `<div class="shell"><aside><div class="brand">FinPilot</div><select aria-label="Organisation" data-a="orgsel">${S.orgs.map(o => `<option value="${esc(o.id)}"${o.id === S.org ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}</select><div class="nav">${item('overview', 'Overview')}${item('reports', 'Reports')}${item('calcs', 'Calculators')}${groups.map(([g, l]) => `<div class="grp">${esc(g)}</div>${l.map(([k, d]) => item('r:' + k, d.label)).join('')}`).join('')}<div class="grp">Administration</div>${item('setup', 'Setup')}</div><div class="who">${esc(S.meta.role)}<br><button class="b g s" data-a="logout">Sign out</button></div></aside><main>${main}</main></div>`;
}
async function go(v) {
  S.view = v; location.hash = v; shell('<div class="empty">Loading</div>');
  try { const html = v === 'overview' ? await vOverview() : v === 'reports' ? await vReports() : v === 'calcs' ? vCalcs() : v === 'setup' ? await vSetup() : v.startsWith('r:') ? await vRes(v.slice(2)) : await vOverview(); shell(html); }
  catch (e) { shell(`<div class="err">${esc(e.message)}</div>`); }
}
async function vOverview() {
  if (!can('read')) return '<h1>No access</h1><p class="empty">Your role does not include viewing records for this organisation.</p>';
  const m = S.meta, a = m.org.settings.accounts, [tb, rt, dl, dr] = await Promise.all([api('GET', '/api/report/tb'), api('GET', `/api/report/ratios?from=${yStart()}&to=${today()}`), api('GET', '/api/r/deadlines'), api('GET', '/api/r/drafts')]);
  const bal = c => { const r = tb.rows.find(x => x.code === c); return r ? r.debit - r.credit : 0; }, pl = await api('GET', `/api/report/pnl?from=${yStart()}&to=${today()}`), np = pl.rows.find(r => r.label === 'Profit for the period')?.amt || 0;
  const open = dl.rows.filter(d => d.status === 'open').sort((x, y) => x.due < y.due ? -1 : 1).slice(0, 6), pend = dr.rows.filter(d => d.status === 'pending').length;
  return `<div class="head"><h1>${esc(m.org.name)}</h1><span class="note">${m.org.lockThrough ? 'Periods locked through ' + esc(m.org.lockThrough) : 'No period locked'}${pend ? ` · ${pend} journal(s) awaiting approval` : ''}</span></div><div class="kpis"><div class="card"><span>Cash and bank</span><b>${fmt(bal(a.cash))}</b></div><div class="card"><span>Receivables</span><b>${fmt(bal(a.ar))}</b></div><div class="card"><span>Payables</span><b>${fmt(-bal(a.ap))}</b></div><div class="card"><span>Net profit this year</span><b>${fmt(np)}</b></div></div><section class="card"><h2>Financial ratios, ${esc(yStart())} to ${esc(today())}</h2>${tableHtml(rt.cols, rt.rows)}</section><section class="card"><h2>Upcoming deadlines</h2>${open.length ? tableHtml([['title', 'Deadline', 'text'], ['type', 'Type', 'text'], ['due', 'Due', 'text']], open) : '<div class="empty">No open deadlines.</div>'}</section>`;
}
async function vReports() {
  const R = S.meta.reports.filter(r => !r.perm || can(r.perm)), cur = R.find(r => r.id === S.rep.id) || R[0]; S.rep.id = cur.id; await loadRefs(cur.params);
  const groups = [...new Set(R.map(r => r.group))], p = S.rep.params, def = k => p[k] ?? (k === 'from' ? yStart() : k === 'to' || k === 'asAt' ? today() : '');
  return `<div class="head"><h1>Reports</h1></div><section class="card noprint"><form data-form="report"><div class="row"><label class="grow">Report<select data-a="repsel">${groups.map(g => `<optgroup label="${esc(g)}">${R.filter(r => r.group === g).map(r => `<option value="${r.id}"${r.id === cur.id ? ' selected' : ''}>${esc(r.label)}</option>`).join('')}</optgroup>`).join('')}</select></label>${cur.params.map(f => `<label>${esc(f.l)}${inp(f, def(f.k), `data-f="${f.k}"`)}</label>`).join('')}<button class="b">Run</button></div></form></section>${S.rep.out ? `<section class="card"><div class="head"><h2>${esc(S.rep.out.title)}</h2><span class="noprint"><button class="b g s" data-a="print">Print</button> <button class="b g s" data-a="csv">Copy CSV</button></span></div>${tableHtml(S.rep.out.cols, S.rep.out.rows)}${S.rep.out.notes.map(n => `<p class="note">${esc(n)}</p>`).join('')}</section>` : ''}`;
}
function vCalcs() {
  const C = S.meta.calcs, cur = C.find(c => c.id === S.calc.id) || C[0], groups = [...new Set(C.map(c => c.group))], vals = S.calc.vals || {}; S.calc.id = cur.id;
  const o = S.calc.out;
  return `<div class="head"><h1>Calculators</h1></div><section class="card"><form data-form="calc"><div class="row"><label class="grow">Calculator<select data-a="calcsel">${groups.map(g => `<optgroup label="${esc(g)}">${C.filter(c => c.group === g).map(c => `<option value="${c.id}"${c.id === cur.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>`).join('')}</select></label></div><div class="grid">${cur.inputs.map(f => { const t = f.t === 'moneylist' || f.t === 'numlist' ? 'textarea' : f.t; return `<label class="${t === 'textarea' ? 'span' : ''}">${esc(f.l)}${f.req ? ' *' : ''}${inp({ ...f, t }, vals[f.k] ?? '', `data-f="${f.k}"`)}</label>`; }).join('')}</div><div class="foot"><button class="b">Calculate</button></div></form><details><summary>Method and limitations</summary><p>${esc(cur.formula)}</p><p>${esc(cur.limits)}</p></details></section>${o ? `<section class="card"><h2>Result</h2>${o.summary ? `<dl class="kv">${o.summary.map(([l, v, t]) => `<dt>${esc(l)}</dt><dd>${v == null ? 'n/a' : t === 'money' ? fmt(v) : t === 'pct' ? Number(v).toFixed(2) + '%' : typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(4) : esc(v)}</dd>`).join('')}</dl>` : ''}${o.table ? tableHtml(o.table.cols, o.table.rows) : ''}${(o.notes || []).map(n => `<p class="note">${esc(n)}</p>`).join('')}</section>` : ''}`;
}
async function vRes(res) {
  const def = S.meta.resources[res]; if (!def) return '<div class="err">Unknown screen</div>'; const data = await api('GET', `/api/r/${res}`); const rows = data.rows.slice().reverse(); await loadRefs(def.fields || []);
  S.cur = { res, def, rows }; const tools = S.meta.tools.filter(t => t.res === res && can(t.perm)), canNew = !def.readonly && can(def.perm);
  return `<div class="head"><h1>${esc(def.label)}</h1><div class="row noprint">${rows.length > 8 ? '<input class="search" data-a="search" placeholder="Search" aria-label="Search">' : ''}${tools.map(t => `<button class="b g" data-a="tool" data-id="${t.id}">${esc(t.label)}</button>`).join('')}${canNew ? '<button class="b" data-a="new">New</button>' : ''}</div></div><section class="card" id="tbl">${resTable(rows)}</section>`;
}
function cell(def, k, v) {
  const f = def.fields?.find(x => x.k === k); if (v == null || v === '') return '';
  if (f?.t === 'money' || MONEY.has(k) && typeof v === 'number') return fmt(v); if (f?.t === 'pct') return (v / 100) + '%'; if (f?.t === 'ref') return esc(lookup(f.ref, v));
  if (k === 'lines' && Array.isArray(v)) return v.map(l => `${esc(l.a)} ${l.dr ? 'Dr ' + fmt(l.dr) : 'Cr ' + fmt(l.cr)}`).join('<br>');
  if (TAGS.has(k)) { const o = f?.options?.find(([x]) => x === v); return `<span class="tag ${['paid', 'approved', 'posted', 'accept', 'done', 'resolved', 'matched', 'active', 'received', 'completed'].includes(v) ? 'ok' : ['rejected', 'decline', 'high', 'disposed'].includes(v) ? 'bad' : ''}">${esc(o ? o[1] : v)}</span>`; }
  return esc(v);
}
function resTable(rows) {
  const { def, res } = S.cur, cols = [...def.cols]; if (res === 'journals' || res === 'drafts') cols.push('lines');
  const acts = r => { const out = []; if (def.actions) for (const a of def.actions) if (can(a.perm) && (!a.show || r[a.show])) out.push(`<button class="b g s" data-a="act" data-id="${esc(r.id)}" data-act="${a.id}">${esc(a.label)}</button>`);
    if (def.transitions) for (const [to, p] of Object.entries(def.transitions[r.status] || {})) if (can(p)) out.push(`<button class="b g s" data-a="tr" data-id="${esc(r.id)}" data-to="${to}">${esc(to[0].toUpperCase() + to.slice(1))}</button>`);
    if (!def.hook && !def.readonly && can(def.perm) && (!def.transitions || r.status === 'draft')) out.push(`<button class="b g s" data-a="edit" data-id="${esc(r.id)}">Edit</button>`); return out.join(' '); };
  if (!rows.length) return '<div class="empty">No records yet.</div>';
  return `<table class="t"><thead><tr>${cols.map(k => `<th>${esc(LABEL[k] || def.fields?.find(f => f.k === k)?.l || k[0].toUpperCase() + k.slice(1))}</th>`).join('')}<th></th></tr></thead><tbody>${rows.map(r => `<tr>${cols.map(k => `<td class="${MONEY.has(k) ? 'n' : ''}">${cell(def, k, r[k])}</td>`).join('')}<td class="act noprint">${acts(r)}${r.reversed ? '<span class="tag bad">Reversed</span>' : ''}</td></tr>`).join('')}</tbody></table>`;
}
async function vSetup() {
  const m = S.meta, mem = can('admin.users') ? await api('GET', '/api/members') : [], tools = m.tools.filter(t => t.res === 'setup' && can(t.perm)), me = await api('GET', '/api/me');
  return `<div class="head"><h1>Setup</h1></div><div class="grid"><section class="card"><h2>Organisation</h2><p>${esc(m.org.name)} (${esc(m.org.currency)})</p><p class="note">${m.org.lockThrough ? 'Periods locked through ' + esc(m.org.lockThrough) : 'No period is locked'}</p><div class="row">${tools.map(t => `<button class="b g" data-a="tool" data-id="${t.id}">${esc(t.label)}</button>`).join('')}</div><div class="row"><button class="b g" data-a="neworg">New organisation</button><button class="b g" data-a="consol">Consolidate</button></div></section><section class="card"><h2>Account security</h2><p>${me.mfa ? 'Two-step verification is on.' : 'Two-step verification is off.'}</p>${me.mfa ? '' : '<button class="b" data-a="mfa">Set up two-step verification</button>'}</section></div>${can('admin.users') ? `<section class="card"><h2>People and roles</h2>${tableHtml([['user', 'Email', 'text'], ['role', 'Role', 'text']], mem)}<form data-form="member"><div class="row"><label class="grow">Email<input data-f="email" type="email"></label><label>Role<select data-f="role">${m.roles.map(r => `<option value="${r}">${r.replace(/_/g, ' ')}</option>`).join('')}<option value="remove">Remove access</option></select></label><button class="b">Save</button></div></form></section>` : ''}`;
}

/* ---------- events ---------- */
const act = {
  tab: b => renderAuth(b.dataset.m), logout, close: closeModal, mback: (b, e) => { if (e.target === b) closeModal(); },
  nav: b => go(b.dataset.v), print: () => window.print(), rmrow: b => { const f = b.closest('form'); b.closest('[data-row]').remove(); f && updTotals(f); },
  addrow: b => { const f = b.closest('form'), def = f._fields.find(x => x.k === b.dataset.k), cols = def.t === 'slabs' ? SLAB : def.cols; b.closest('[data-lines]').querySelector('tbody').insertAdjacentHTML('beforeend', lineRow(cols)); },
  csv: async () => { const t = csv(S.rep.out.cols, S.rep.out.rows); try { await navigator.clipboard.writeText(t); toast('CSV copied'); } catch { showModal(`<h2>CSV</h2><textarea>${esc(t)}</textarea><div class="foot"><button class="b" data-a="close">Close</button></div>`); } },
  async new() { const { res, def } = S.cur; openForm({ title: 'New ' + def.label.toLowerCase(), fields: def.fields, submit: def.hook ? 'Post' : 'Save', run: async b => { const r = await api('POST', `/api/r/${res}`, b); delete S.lists[res]; closeModal(); toast(r.pending ? 'Sent for approval' : 'Saved'); go(S.view); } }); },
  async edit(b) { const { res, def, rows } = S.cur, row = rows.find(r => r.id === b.dataset.id), fields = def.updatable ? def.fields.filter(f => def.updatable.includes(f.k)) : def.fields; openForm({ title: 'Edit ' + (row.name || row.id), fields, values: row, run: async body => { await api('PUT', `/api/r/${res}/${row.id}`, body); delete S.lists[res]; closeModal(); toast('Saved'); go(S.view); } }); },
  async act(b) { const { res, def } = S.cur, a = def.actions.find(x => x.id === b.dataset.act), done = () => { closeModal(); go(S.view); }; if (a.ask) return openForm({ title: a.label, fields: a.ask, submit: a.label, run: async body => { await api('POST', `/api/r/${res}/${b.dataset.id}/${a.id}`, body); toast(a.label + ' done'); done(); } }); try { await api('POST', `/api/r/${res}/${b.dataset.id}/${a.id}`, {}); toast(a.label + ' done'); go(S.view); } catch (e) { toast(e.message, 1); } },
  async tr(b) { const { res, def } = S.cur, to = b.dataset.to, need = def.needs?.[to], send = async body => { await api('POST', `/api/r/${res}/${b.dataset.id}/transition`, { to, ...body }); closeModal(); toast('Updated'); go(S.view); }; if (need) return openForm({ title: 'Mark as ' + to, fields: [{ k: need, l: need === 'ackRef' ? 'Acknowledgement reference from the authority' : need, t: 'text', req: 1 }], run: send }); try { await send({}); } catch (e) { toast(e.message, 1); } },
  tool(b) { const t = S.meta.tools.find(x => x.id === b.dataset.id); openForm({ title: t.label, fields: t.fields, submit: 'Run', run: async body => { const r = await api('POST', `/api/do/${t.id}`, body); showModal(`<h2>${esc(t.label)}</h2>${kv(r)}<div class="foot"><button class="b" data-a="close">Close</button></div>`); S.org && S.meta.org && (S.meta = await api('GET', '/api/meta')); S.lists = {}; if (S.view.startsWith('r:')) go(S.view); } }); },
  neworg: () => openForm({ title: 'New organisation', fields: [{ k: 'name', l: 'Name', t: 'text', req: 1 }, { k: 'currency', l: 'Base currency', t: 'text' }], run: async b => { const o = await api('POST', '/api/orgs', b); S.org = o.id; sessionStorage.setItem('fp.o', o.id); closeModal(); boot(); } }),
  async consol() { showModal(`<h2>Consolidate</h2><form data-form="consol"><div class="grid">${S.orgs.map(o => `<label><span><input type="checkbox" data-org="${esc(o.id)}"> ${esc(o.name)}</span></label>`).join('')}</div><div class="row"><label>As at<input type="date" data-f="asAt" value="${today()}"></label></div><div class="foot"><button type="button" class="b g" data-a="close">Cancel</button><button class="b">Run</button></div></form>`); },
  async mfa() { try { const s = await api('POST', '/api/auth/mfa/setup', {}); showModal(`<h2>Two-step verification</h2><p>Add this key to your authenticator app, then enter the 6-digit code.</p><p><b>${esc(s.secret)}</b></p><form data-form="mfa"><div class="row"><label class="grow">Code<input data-f="code" inputmode="numeric"></label><button class="b">Enable</button></div></form>`); } catch (e) { toast(e.message, 1); } },
};
document.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (!b || ['SELECT', 'INPUT'].includes(b.tagName) && b.dataset.a !== 'nav') return; const f = act[b.dataset.a]; if (f) { e.preventDefault(); f(b, e); } });
document.addEventListener('change', async e => {
  const a = e.target.dataset.a; if (a === 'orgsel') { S.org = e.target.value; sessionStorage.setItem('fp.o', S.org); S.rep.out = null; boot(); }
  if (a === 'repsel') { S.rep = { id: e.target.value, params: {}, out: null }; go('reports'); } if (a === 'calcsel') { S.calc = { id: e.target.value, out: null, vals: {} }; go('calcs'); }
});
document.addEventListener('input', e => { const f = e.target.closest('form'); if (f && e.target.closest('[data-lines]')) updTotals(f); if (e.target.dataset.a === 'search') { const q = e.target.value.toLowerCase(), rows = S.cur.rows.filter(r => JSON.stringify(r).toLowerCase().includes(q)); $('#tbl').innerHTML = resTable(rows); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
addEventListener('hashchange', () => { if (S.meta && location.hash.slice(1) !== S.view) go(location.hash.slice(1) || 'overview'); });
const val = (f, k) => f.querySelector(`[data-f="${k}"]`)?.value ?? '';
document.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, kind = f.dataset.form, btn = f.querySelector('button:not([type])'); if (btn) btn.disabled = true;
  const err = m => { const box = $('#ferr'); box ? box.innerHTML = `<div class="err">${esc(m)}</div>` : toast(m, 1); };
  try {
    if (kind === 'login' || kind === 'register') {
      const body = { email: val(f, 'email'), password: val(f, 'password'), name: val(f, 'name'), code: val(f, 'code') };
      try { const r = await api('POST', `/api/auth/${kind}`, body); S.token = r.token; sessionStorage.setItem('fp.t', r.token); S.needCode = false; boot(); }
      catch (x) { if (x.message === 'MFA_REQUIRED') { S.needCode = true; renderAuth('login', 'Enter the code from your authenticator app.'); } else renderAuth(kind, x.message); }
    } else if (kind === 'org') { const o = await api('POST', '/api/orgs', { name: val(f, 'name'), currency: val(f, 'currency') }); S.org = o.id; sessionStorage.setItem('fp.o', o.id); boot(); }
    else if (kind === 'modal') { try { await f._run(collect(f, f._fields)); } catch (x) { err(x.message); } }
    else if (kind === 'report') { const cur = S.meta.reports.find(r => r.id === S.rep.id), p = {}; cur.params.forEach(x => { p[x.k] = val(f, x.k); }); S.rep.params = p; const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== '')); try { S.rep.out = await api('GET', `/api/report/${cur.id}?${q}`); } catch (x) { S.rep.out = null; toast(x.message, 1); } go('reports'); }
    else if (kind === 'calc') { const cur = S.meta.calcs.find(c => c.id === S.calc.id), body = {}; cur.inputs.forEach(x => { body[x.k] = val(f, x.k); }); try { S.calc.out = await api('POST', `/api/calc/${cur.id}`, body); } catch (x) { S.calc.out = null; toast(x.message, 1); } S.calc.vals = body; go('calcs'); }
    else if (kind === 'member') { await api('POST', '/api/members', { email: val(f, 'email'), role: val(f, 'role') }); toast('Saved'); go('setup'); }
    else if (kind === 'mfa') { await api('POST', '/api/auth/mfa/enable', { code: val(f, 'code') }); closeModal(); toast('Two-step verification is on'); go('setup'); }
    else if (kind === 'consol') { const r = await api('POST', '/api/consolidate', { orgs: [...f.querySelectorAll('[data-org]:checked')].map(x => x.dataset.org), asAt: val(f, 'asAt') }); showModal(`<h2>${esc(r.title)}</h2>${tableHtml(r.cols, r.rows)}${r.notes.map(n => `<p class="note">${esc(n)}</p>`).join('')}<div class="foot"><button class="b" data-a="close">Close</button></div>`); }
  } catch (x) { err(x.message); } finally { if (btn) btn.disabled = false; }
});
boot();
