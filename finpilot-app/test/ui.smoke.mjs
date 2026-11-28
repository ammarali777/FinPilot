// UI smoke test. Needs jsdom (not a runtime dependency):  npm i --no-save jsdom && node test/ui.smoke.mjs
import { JSDOM } from 'jsdom'; import { createApp } from '../src/app.js'; import { MemoryStore } from '../src/store.js'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const app = createApp({ store: new MemoryStore(), secret: 'y'.repeat(40), staticDir: path.join(root, 'public') }), srv = app.server(); await new Promise(r => srv.listen(0, r)); const base = `http://127.0.0.1:${srv.address().port}`;
const dom = new JSDOM(`<!doctype html><body><div id="app"></div><div id="modal"></div><div id="toast"></div></body>`, { url: base + '/', pretendToBeVisual: true }), w = dom.window;
const nativeFetch = globalThis.fetch; Object.assign(globalThis, { window: w, document: w.document, sessionStorage: w.sessionStorage, location: w.location, addEventListener: w.addEventListener.bind(w) }); Object.defineProperty(globalThis, 'navigator', { value: w.navigator, configurable: true }); globalThis.fetch = (u, o) => nativeFetch(new URL(u, base), o);
const errors = []; process.on('unhandledRejection', e => errors.push('unhandled: ' + e.message)); w.addEventListener('error', e => errors.push(e.message));
await import(pathToFileURL(path.join(root, 'public/app.js')));
const $ = (s, r = w.document) => r.querySelector(s), $$ = (s, r = w.document) => [...r.querySelectorAll(s)], sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, what, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = f(); if (v) return v; } catch { } await sleep(15); } throw new Error('timeout waiting for ' + what); };
const type = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); el.dispatchEvent(new w.Event('change', { bubbles: true })); };
const submit = f => f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
let passed = 0; const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else passed++; };
// register -> create organisation
await until(() => $('[data-form="login"]'), 'login form'); $('[data-a="tab"][data-m="register"]').click(); await until(() => $('[data-form="register"]'), 'register form');
let f = $('[data-form="register"]'); type($('[data-f="name"]', f), 'Test User'); type($('[data-f="email"]', f), 'ui@x.com'); type($('[data-f="password"]', f), 'a long enough password'); submit(f);
await until(() => $('[data-form="org"]'), 'org form'); f = $('[data-form="org"]'); type($('[data-f="name"]', f), 'UI Test Ltd'); submit(f); await until(() => $('.nav'), 'shell'); ok($('aside .brand').textContent === 'FinPilot', 'shell renders');
const labels = $$('.nav button').map(b => b.textContent); for (const l of ['Overview', 'Reports', 'Calculators', 'Journals', 'Sales invoices', 'Purchase bills', 'Fixed assets', 'Payroll runs', 'Tax rules', 'Working papers', 'Engagements', 'Setup']) ok(labels.includes(l), 'nav has ' + l);
// every screen renders without an error panel
for (const v of $$('.nav button').map(b => b.dataset.v)) { $(`.nav button[data-v="${v}"]`).click(); await until(() => $('main') && !$('main').textContent.includes('Loading'), 'screen ' + v); ok(!$('main .err'), `screen ${v} has no error: ${$('main .err')?.textContent || ''}`); }
// post a journal through the real form
$(`.nav button[data-v="r:journals"]`).click(); await until(() => $('[data-a="new"]'), 'new button'); $('[data-a="new"]').click(); await until(() => $('#modal form'), 'journal modal'); f = $('#modal form');
type($('[data-f="date"]', f), '2026-03-01'); type($('[data-f="narration"]', f), 'Capital introduced'); const rows = $$('[data-row]', f); type($('[data-c="a"]', rows[0]), '1000'); type($('[data-c="dr"]', rows[0]), '50,000'); type($('[data-c="a"]', rows[1]), '3000'); type($('[data-c="cr"]', rows[1]), '50000');
ok(/Balanced/.test($('[data-total]', f).textContent), 'live total shows balanced'); submit(f); await until(() => $('#tbl')?.textContent.includes('J0001'), 'journal listed'); ok($('#tbl').textContent.includes('50,000.00'), 'amount formatted');
// unbalanced journal shows an inline error and keeps the modal open
$('[data-a="new"]').click(); await until(() => $('#modal form'), 'second modal'); f = $('#modal form'); type($('[data-f="date"]', f), '2026-03-02'); type($('[data-f="narration"]', f), 'bad'); const r2 = $$('[data-row]', f); type($('[data-c="a"]', r2[0]), '1000'); type($('[data-c="dr"]', r2[0]), '10'); type($('[data-c="a"]', r2[1]), '3000'); type($('[data-c="cr"]', r2[1]), '9'); submit(f); await until(() => $('#ferr .err'), 'inline error'); ok(/differ/.test($('#ferr').textContent), 'unbalanced journal rejected with message'); $('[data-a="close"]').click();
// reverse
await until(() => $('[data-a="act"][data-act="reverse"]'), 'reverse button'); $('[data-a="act"][data-act="reverse"]').click(); await until(() => $('#modal form'), 'reverse modal'); submit($('#modal form')); await until(() => $('#tbl')?.textContent.includes('Reversed'), 'reversed tag');
// reports
$('.nav button[data-v="reports"]').click(); await until(() => $('[data-form="report"]'), 'report form'); submit($('[data-form="report"]')); await until(() => $('main .card table'), 'report table'); ok(/Total/.test($('main').textContent), 'trial balance has totals');
// calculators
$('.nav button[data-v="calcs"]').click(); await until(() => $('[data-form="calc"]'), 'calc form'); type($('[data-a="calcsel"]'), 'cvp'); await until(() => $('[data-f="vcu"]'), 'cvp inputs'); f = $('[data-form="calc"]'); type($('[data-f="price"]', f), '100'); type($('[data-f="vcu"]', f), '60'); type($('[data-f="fixed"]', f), '4000'); submit(f); await until(() => $('main .kv'), 'calc result'); ok(/Break-evenunits100/.test($('main .kv').textContent.replace(/\s/g, '')), 'break-even units = 100'); ok($('[data-f="price"]').value === '100', 'inputs preserved after calculating');
// escaping: hostile text is not interpreted as HTML
$('.nav button[data-v="r:customers"]').click(); await until(() => $('[data-a="new"]'), 'customers'); $('[data-a="new"]').click(); await until(() => $('#modal form'), 'customer modal'); f = $('#modal form'); type($('[data-f="name"]', f), '<img src=x onerror=alert(1)>'); submit(f); await until(() => $('#tbl')?.textContent.includes('<img'), 'customer listed'); ok(!$('#tbl img'), 'hostile name rendered as text, not HTML');
console.log(`UI smoke: ${passed} checks passed`, errors.length ? 'JS errors: ' + errors.join('; ') : '');
if (errors.length) process.exitCode = 1; srv.close(); setTimeout(() => process.exit(), 50);
