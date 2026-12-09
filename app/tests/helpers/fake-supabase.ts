/**
 * A small in-memory stand-in for the Supabase client, enough to run the app's REAL server actions
 * (actions/review.ts, actions/review-mode.ts) in `node --test` and look at what they wrote.
 *
 * What it keeps faithful to Postgres (this is what the "no duplicate, no improper change" tests lean on):
 *   - `update(...).eq(...).lte(...)` filters AND writes in one atomic step, so a guarded UPDATE that no longer
 *     matches changes nothing and answers an empty list — a replay or a second tab is a no-op;
 *   - `upsert(row, { onConflict })` matches on the conflict columns (the UNIQUE (user_id, item_type, item_id) of
 *     review_schedule), so one key can never become two rows; a new row gets the table's column defaults;
 *     `ignoreDuplicates: true` (ON CONFLICT DO NOTHING) leaves an existing row exactly as it was and reports 0 affected;
 *   - every call yields once before it runs, so two actions started together really interleave.
 * It does NOT emulate RLS: the tests check the filters the code writes (`.eq("user_id", …)`).
 */

export type Row = Record<string, unknown>;

export type WriteLog = {
  op: "update" | "upsert" | "insert" | "delete";
  table: string;
  /** The columns the call sent. */
  payload: Row;
  /** How many rows it changed or created. */
  affected: number;
};

const DEFAULTS: Record<string, Row> = {
  review_schedule: {
    specialty_id: null,
    ease_factor: 2.5,
    interval_days: 1,
    repetitions: 0,
    last_reviewed_at: null,
    lapses: 0,
    suspended: false,
  },
};

type Filter = (r: Row) => boolean;

class Builder implements PromiseLike<{ data: unknown; error: null | { message: string }; count?: number }> {
  private op: "select" | "update" | "upsert" | "insert" | "delete" = "select";
  private filters: Filter[] = [];
  private patch: Row = {};
  private rows: Row[] = [];
  private conflict: string[] = [];
  private ignoreDup = false;
  private returning = false;
  private one: "maybe" | "single" | null = null;
  private orderBy: { col: string; asc: boolean }[] = [];
  private max = Infinity;
  private head = false;
  private span: { from: number; to: number } | null = null;

  private db: FakeDb;
  private table: string;

  // (no parameter properties: Node's type stripping does not support them)
  constructor(db: FakeDb, table: string) {
    this.db = db;
    this.table = table;
  }

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (this.op === "select") this.head = !!opts?.head;
    else this.returning = true;
    return this;
  }
  eq(col: string, v: unknown) {
    this.filters.push((r) => r[col] === v);
    return this;
  }
  neq(col: string, v: unknown) {
    this.filters.push((r) => r[col] !== v);
    return this;
  }
  /** PostgREST `.not(col, "is", null)` = IS NOT NULL (the only form the app uses); `.not(col, "eq", v)` = <> v. */
  not(col: string, op: string, v: unknown) {
    if (op === "is" && v === null) this.filters.push((r) => r[col] != null);
    else if (op === "eq") this.filters.push((r) => r[col] !== v);
    else throw new Error(`FakeDb.not: operator "${op}" is not supported by the stand-in`);
    return this;
  }
  lte(col: string, v: unknown) {
    this.filters.push((r) => String(r[col]) <= String(v));
    return this;
  }
  lt(col: string, v: unknown) {
    this.filters.push((r) => String(r[col]) < String(v));
    return this;
  }
  gte(col: string, v: unknown) {
    this.filters.push((r) => String(r[col]) >= String(v));
    return this;
  }
  in(col: string, vs: unknown[]) {
    this.filters.push((r) => vs.includes(r[col]));
    return this;
  }
  order(col: string, o?: { ascending?: boolean }) {
    this.orderBy.push({ col, asc: o?.ascending !== false });
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  /** PostgREST `.range(from, to)` — inclusive on both ends, applied after the ordering. */
  range(from: number, to: number) {
    this.span = { from, to };
    return this;
  }
  maybeSingle() {
    this.one = "maybe";
    return this;
  }
  single() {
    this.one = "single";
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.patch = patch;
    return this;
  }
  upsert(rows: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.op = "upsert";
    this.rows = Array.isArray(rows) ? rows : [rows];
    this.conflict = (opts?.onConflict ?? "").split(",").filter(Boolean);
    this.ignoreDup = opts?.ignoreDuplicates === true;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.op = "insert";
    this.rows = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }

  then<R1, R2>(
    onF?: ((v: { data: unknown; error: null | { message: string }; count?: number }) => R1 | PromiseLike<R1>) | null,
    onR?: ((e: unknown) => R2 | PromiseLike<R2>) | null,
  ) {
    return this.run().then(onF, onR);
  }

  private async run() {
    await Promise.resolve(); // let a concurrent caller reach its own step first
    if (this.db.failWrites && this.op !== "select")
      return { data: null, error: { message: "simulated write failure" } };
    const all = this.db.rows(this.table);
    const match = (r: Row) => this.filters.every((f) => f(r));
    let data: unknown;
    let count: number | undefined;

    if (this.op === "update") {
      const hit = all.filter(match);
      for (const r of hit) Object.assign(r, this.patch);
      this.db.log.push({ op: "update", table: this.table, payload: this.patch, affected: hit.length });
      data = this.returning ? hit.map((r) => ({ ...r })) : null;
    } else if (this.op === "delete") {
      const hit = all.filter(match);
      this.db.tables[this.table] = all.filter((r) => !hit.includes(r));
      this.db.log.push({ op: "delete", table: this.table, payload: {}, affected: hit.length });
      data = null;
    } else if (this.op === "upsert" || this.op === "insert") {
      if (this.op === "insert") {
        // A UNIQUE constraint registered with FakeDb.unique(): the whole call fails with Postgres' 23505, nothing is written.
        for (const row of this.rows) {
          for (const cols of this.db.uniques[this.table] ?? []) {
            if (all.some((r) => cols.every((c) => r[c] === row[c]))) {
              return { data: null, error: { message: `duplicate key value violates unique constraint on ${this.table}`, code: "23505" } as unknown as { message: string } };
            }
          }
        }
      }
      const out: Row[] = [];
      for (const row of this.rows) {
        const existing =
          this.op === "upsert" && this.conflict.length
            ? all.find((r) => this.conflict.every((c) => r[c] === row[c]))
            : undefined;
        if (existing && this.ignoreDup) {
          // ON CONFLICT DO NOTHING (PostgREST `ignoreDuplicates`): the row stays as it was, nothing is affected.
          this.db.log.push({ op: this.op, table: this.table, payload: row, affected: 0 });
          continue;
        }
        if (existing) {
          Object.assign(existing, row);
          out.push(existing);
        } else {
          const fresh = { ...(DEFAULTS[this.table] ?? {}), ...row };
          all.push(fresh);
          out.push(fresh);
        }
        this.db.log.push({ op: this.op, table: this.table, payload: row, affected: 1 });
      }
      data = this.returning ? out.map((r) => ({ ...r })) : null;
    } else {
      let hit = all.filter(match).map((r) => ({ ...r }));
      for (const { col, asc } of [...this.orderBy].reverse())
        hit = hit.sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (asc ? 1 : -1));
      if (Number.isFinite(this.max)) hit = hit.slice(0, this.max);
      if (this.span) hit = hit.slice(this.span.from, this.span.to + 1);
      count = hit.length;
      data = this.head ? null : hit;
    }

    if (this.one && Array.isArray(data)) {
      const first = (data as Row[])[0] ?? null;
      return { data: first, error: this.one === "single" && !first ? { message: "no rows" } : null };
    }
    return { data, error: null, count };
  }
}

export class FakeDb {
  tables: Record<string, Row[]> = {};
  log: WriteLog[] = [];
  /** When true every write answers an error (the read side keeps working). */
  failWrites = false;
  /** UNIQUE constraints enforced on insert (see unique()). */
  uniques: Record<string, string[][]> = {};
  /** What `client().rpc(name, args)` answers, by function name. */
  rpcHandlers: Record<string, (args: Row) => unknown> = {};

  /** Enforce UNIQUE (cols) on `insert` into `table`, like email_log's (user_id, kind, context_id). */
  unique(table: string, cols: string[]) {
    (this.uniques[table] ??= []).push(cols);
    return this;
  }

  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }
  seed(table: string, rows: Row[]) {
    this.rows(table).push(...rows.map((r) => ({ ...(DEFAULTS[table] ?? {}), ...r })));
    return this;
  }
  /** Row(s) of a table matching every given column. */
  find(table: string, where: Row): Row[] {
    return this.rows(table).filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));
  }
  writesTo(table: string, op?: WriteLog["op"]): WriteLog[] {
    return this.log.filter((w) => w.table === table && (!op || w.op === op));
  }
  /** What createClient() / createAdminClient() hand out. `userId` null = signed out. */
  client(userId: string | null = null) {
    return {
      auth: {
        getUser: async () => ({ data: { user: userId ? { id: userId } : null } }),
      },
      from: (table: string) => new Builder(this, table),
      rpc: async (name: string, args: Row = {}) => {
        const handler = this.rpcHandlers[name];
        if (!handler) return { data: null, error: { message: `FakeDb: no rpc handler for ${name}` } };
        return { data: handler(args), error: null };
      },
    };
  }
}
