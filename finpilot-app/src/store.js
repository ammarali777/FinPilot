// Storage adapter contract (all async so a network database can replace it):
//   get(org,coll,id) list(org,coll) insert(org,coll,doc) update(org,coll,id,patch) count(org,coll) tx(fn)
// IMMUTABLE collections reject update/delete in every adapter. Implement this same shape for your own database.
export const IMMUTABLE = new Set(['journals', 'auditlog', 'taxcomps']);
const guard = coll => { if (IMMUTABLE.has(coll)) throw new Error(`Collection ${coll} is append-only`); };

export class MemoryStore {
  constructor() { this.m = new Map(); }
  _c(org, coll) { const k = org + '|' + coll; if (!this.m.has(k)) this.m.set(k, new Map()); return this.m.get(k); }
  async get(org, coll, id) { const v = this._c(org, coll).get(id); return v ? structuredClone(v) : null; }
  async list(org, coll) { return [...this._c(org, coll).values()].map(v => structuredClone(v)); }
  async insert(org, coll, doc) { const c = this._c(org, coll); if (c.has(doc.id)) throw new Error('Duplicate id ' + doc.id); c.set(doc.id, structuredClone(doc)); return doc; }
  async update(org, coll, id, patch) { guard(coll); const c = this._c(org, coll), v = c.get(id); if (!v) throw new Error('Not found'); const n = { ...v, ...structuredClone(patch) }; c.set(id, n); return structuredClone(n); }
  async count(org, coll) { return this._c(org, coll).size; }
  async tx(fn) { const snap = new Map([...this.m].map(([k, v]) => [k, new Map(v)])); try { return await fn(); } catch (e) { this.m = snap; throw e; } }
}

export class SqliteStore {
  constructor(file) {
    this.ready = import('node:sqlite').then(({ DatabaseSync }) => {
      this.db = new DatabaseSync(file);
      this.db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS records(org TEXT NOT NULL, coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(org,coll,id));
        CREATE TRIGGER IF NOT EXISTS no_upd BEFORE UPDATE ON records WHEN OLD.coll IN ('journals','auditlog','taxcomps') BEGIN SELECT RAISE(ABORT,'append-only'); END;
        CREATE TRIGGER IF NOT EXISTS no_del BEFORE DELETE ON records WHEN OLD.coll IN ('journals','auditlog','taxcomps') BEGIN SELECT RAISE(ABORT,'append-only'); END;`);
    });
  }
  async get(org, coll, id) { await this.ready; const r = this.db.prepare('SELECT data FROM records WHERE org=? AND coll=? AND id=?').get(org, coll, id); return r ? JSON.parse(r.data) : null; }
  async list(org, coll) { await this.ready; return this.db.prepare('SELECT data FROM records WHERE org=? AND coll=? ORDER BY rowid').all(org, coll).map(r => JSON.parse(r.data)); }
  async insert(org, coll, doc) { await this.ready; this.db.prepare('INSERT INTO records(org,coll,id,data) VALUES(?,?,?,?)').run(org, coll, doc.id, JSON.stringify(doc)); return doc; }
  async update(org, coll, id, patch) { guard(coll); const v = await this.get(org, coll, id); if (!v) throw new Error('Not found'); const n = { ...v, ...patch }; this.db.prepare('UPDATE records SET data=? WHERE org=? AND coll=? AND id=?').run(JSON.stringify(n), org, coll, id); return n; }
  async count(org, coll) { await this.ready; return this.db.prepare('SELECT COUNT(*) c FROM records WHERE org=? AND coll=?').get(org, coll).c; }
  async tx(fn) { await this.ready; this.db.exec('BEGIN'); try { const r = await fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
}
