# FinPilot

A rules-based digital chartered accountant for companies and CA firms. No AI: every figure comes from double-entry journals, published formulas and configurable rules.

## Run
Requires Node.js 22.13 or later. No packages to install.

    npm run dev               # development server with automatic restarts
    npm start                 # http://localhost:3000, data in data/finpilot.db (SQLite)
    npm test                  # engine and API tests

Set `FINPILOT_SECRET` (32+ random characters) so sessions survive restarts. `PORT` and `FINPILOT_DB` are optional.
Run behind HTTPS in production (a reverse proxy such as Caddy or nginx).

## Connecting your database
All data access goes through one adapter contract (`src/store.js`): `get, list, insert, update, count, tx`.

- **PostgreSQL:** `npm i pg`, then start with `DATABASE_URL=postgres://user:pass@host/db node server.js`. The adapter (`src/store.pg.js`) creates its table and the append-only trigger itself. The full API test suite passes against PostgreSQL 16: `PG_URL=... node --test test/api.test.js`.
- **Any other database:** copy `src/store.pg.js`, implement the six methods, and make `journals`, `auditlog` and `taxcomps` reject updates and deletes (see `IMMUTABLE`). Passing `test/api.test.js` against your adapter is the acceptance test.

Data is stored as documents (`records` table: organisation, collection, id, JSON). If you later want a fully normalised relational schema, the collections and fields are defined in `src/resources.js`; the adapter is the only code that would change.

## What it covers
- **Ledger:** chart of accounts, journals with maker-checker approval above a threshold, reversal-only corrections, period lock, year-end closing, trial balance, ledger, profit or loss, financial position, indirect cash flow, changes in equity.
- **Sales and purchases:** invoices, bills, receipts, payments with withholding, foreign currency with realised and unrealised exchange differences, ageing, bank statement matching and reconciliation.
- **Stock and assets:** FIFO and weighted-average stock with locations and transfers, NRV write-downs, fixed-asset register, straight-line / reducing-balance / double-declining depreciation runs, disposals.
- **Payroll:** employees, configurable deductions and employer contributions, overtime, bonuses, advances, income tax from your approved salary rule, payslips and a posted journal.
- **Tax:** effective-dated rules with source reference, draft then approved by a different person, reproducible computations stored immutably, return tracking where "acknowledged" requires the authority's reference, deadlines, sales-tax summary. **No statutory rate is built in; you enter the rules.**
- **Audit:** client acceptance, risk assessment, working papers with independent review and approval, findings, materiality, audit-risk model, monetary-unit sample size, random / systematic / MUS / stratified selection with a recorded seed, analytical review, going-concern indicators.
- **Practice:** clients, engagements, staff, timesheets, document requests, billing from unbilled time, profitability.
- **Planning and analysis:** 27 ratios with stated formulas, budgets and variances, forecasts (moving average, weighted, exponential, regression, seasonal, growth), CVP, costing, variances, NPV / IRR / payback / WACC / ARR, loan amortisation.
- **Consolidation:** trial balances of several entities with intercompany elimination (same currency only).

## Security
Passwords are hashed with scrypt; sessions are signed tokens; two-step verification (TOTP) is supported; sign-in and registration are rate-limited; every route checks organisation membership and a role permission (deny by default); the append-only rule is enforced in the application and in the database; strict content-security headers; all user text is escaped.

## Limits you should know
- No client portal, document storage, e-filing connection to FBR or SECP, employee self-service, bank feeds or email.
- Consolidation does not translate currencies. Specific-identification stock is not supported.
- Rules for tax, payroll deductions and overtime are yours to configure and approve. Check them with a qualified professional; the software does not give legal or tax advice.
- Audit opinions and certifications remain with authorised professionals.
- Run a database backup schedule appropriate to your own database.
