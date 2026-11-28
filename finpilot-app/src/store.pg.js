// PostgreSQL adapter: same contract as MemoryStore/SqliteStore. Requires:  npm i pg
// Usage:  new PgStore(process.env.DATABASE_URL)   (see README: "Connecting your database")
import { IMMUTABLE } from './store.js';
const guard = coll => { if (IMMUTABLE.has(coll)) throw new Error(`Collection ${coll} is append-only`); };
export class PgStore {
  constructor(url) {
    this.client = null;
    this.ready = import('pg').then(async ({ default: pg }) => {
      this.pool = new pg.Pool({ connectionString: url });
      await this.pool.query(`CREATE TABLE IF NOT EXISTS records(org text NOT NULL, coll text NOT NULL, id text NOT NULL, seq bigserial, data jsonb NOT NULL, PRIMARY KEY(org, coll, id));
        CREATE INDEX IF NOT EXISTS records_list ON records(org, coll, seq);
        CREATE OR REPLACE FUNCTION fp_append_only() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'append-only collection'; END $$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS fp_no_change ON records;
        CREATE TRIGGER fp_no_change BEFORE UPDATE OR DELETE ON records FOR EACH ROW WHEN (OLD.coll IN ('journals','auditlog','taxcomps')) EXECUTE FUNCTION fp_append_only();`);
    });
  }
  async q(sql, p) { await this.ready; return (this.client || this.pool).query(sql, p); }
  async get(org, coll, id) { return (await this.q('SELECT data FROM records WHERE org=$1 AND coll=$2 AND id=$3', [org, coll, id])).rows[0]?.data ?? null; }
  async list(org, coll) { return (await this.q('SELECT data FROM records WHERE org=$1 AND coll=$2 ORDER BY seq', [org, coll])).rows.map(r => r.data); }
  async insert(org, coll, doc) { await this.q('INSERT INTO records(org,coll,id,data) VALUES($1,$2,$3,$4::jsonb)', [org, coll, doc.id, JSON.stringify(doc)]); return doc; }
  async update(org, coll, id, patch) { guard(coll); const r = await this.q('UPDATE records SET data = data || $4::jsonb WHERE org=$1 AND coll=$2 AND id=$3 RETURNING data', [org, coll, id, JSON.stringify(patch)]); if (!r.rows[0]) throw new Error('Not found'); return r.rows[0].data; }
  async count(org, coll) { return (await this.q('SELECT count(*)::int c FROM records WHERE org=$1 AND coll=$2', [org, coll])).rows[0].c; }
  async tx(fn) { await this.ready; const c = await this.pool.connect(); this.client = c; try { await c.query('BEGIN'); const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } finally { this.client = null; c.release(); } }
  async close() { await this.ready; await this.pool.end(); }
}
