import type { Pool } from "pg";

// A Supabase-compatible query client over Neon (node-postgres).
//
// The app talks to Supabase's PostgREST client; this shim translates the same
// builder calls (from/select/filters/insert/update/upsert/delete/rpc) into SQL,
// so a deployment can point at Neon without touching the data-access modules.
// Only the surface the app actually uses is implemented.

export type DbError = { message: string; code?: string };
export type DbResult<T = unknown> = { data: T | null; error: DbError | null; count?: number | null };

type Filter = { sql: string; params: unknown[] };

type SelectItem =
  | { kind: "column"; column: string; alias?: string }
  | {
      kind: "embed";
      rel: string;
      alias: string;
      fk: string | null;
      inner: boolean;
      columns: SelectItem[];
      many: boolean;
    };

export type Relation = { table: string; refTable: string; column: string; refColumn: string; name: string };

export type RelationMap = Map<string, Relation[]>;

const IDENT = /^[a-z_][a-z0-9_]*$/i;

function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`invalid identifier "${name}"`);
  return `"${name}"`;
}

/** Split a PostgREST select list on top-level commas. */
function splitTop(spec: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of spec) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim() !== "") parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

function parseSelect(spec: string): SelectItem[] {
  return splitTop(spec).map((part) => {
    const embed = /^(?:([a-zA-Z_][a-zA-Z0-9_]*):)?([a-zA-Z_][a-zA-Z0-9_]*)(?:!([a-zA-Z_][a-zA-Z0-9_]*))?\((.*)\)$/.exec(part);
    if (embed) {
      const [, alias, rel, hint, innerColumns] = embed;
      return {
        kind: "embed" as const,
        rel,
        alias: alias ?? rel,
        fk: hint === undefined || hint === "inner" ? null : hint,
        inner: hint === "inner",
        columns: parseSelect(innerColumns),
        many: false,
      };
    }
    const aliased = /^([a-zA-Z_][a-zA-Z0-9_]*):([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(part);
    if (aliased) return { kind: "column" as const, column: aliased[2], alias: aliased[1] };
    return { kind: "column" as const, column: part };
  });
}

/** Read the column list for a select spec; used when building json_build_object. */
function columnSql(items: SelectItem[], base: string, relations: RelationMap, params: unknown[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (item.kind === "column") {
      if (item.column === "*") {
        out.push(`${base}.*`);
      } else if (item.column === "count") {
        out.push(`count(*)`);
      } else {
        out.push(item.alias ? `${base}.${ident(item.column)} as ${ident(item.alias)}` : `${base}.${ident(item.column)}`);
      }
      continue;
    }
    out.push(embedSql(item, base, relations, params));
  }
  return out;
}

function findRelation(relations: RelationMap, table: string, item: Extract<SelectItem, { kind: "embed" }>): Relation | null {
  const key = table.replace(/^"|"$/g, "");
  const list = relations.get(key) ?? [];
  const candidates = list.filter((rel) => rel.refTable === item.rel || rel.table === item.rel);
  if (item.fk) {
    const named = candidates.find((rel) => rel.name === item.fk);
    if (named) return named;
  }
  // Prefer a FK on the base table (many-to-one) when it is unambiguous.
  const forward = candidates.filter((rel) => rel.table === key && rel.refTable === item.rel);
  if (forward.length > 0) return forward[0];
  const reverse = candidates.filter((rel) => rel.table === item.rel && rel.refTable === key);
  return reverse[0] ?? null;
}

function embedSql(item: Extract<SelectItem, { kind: "embed" }>, base: string, relations: RelationMap, params: unknown[]): string {
  const relation = findRelation(relations, base, item);
  if (!relation) throw new Error(`no relation found for embed "${item.rel}" on ${base}`);
  const forward = relation.table === base.replace(/^"|"$/g, "");
  const columns = item.columns.length > 0 ? item.columns : [{ kind: "column" as const, column: "*" }];
  const fieldPairs: string[] = [];
  for (const col of columns) {
    if (col.kind === "column") {
      if (col.column === "*") {
        fieldPairs.push(`to_jsonb(r) as ${ident(item.alias)}`);
      } else {
        fieldPairs.push(`'${col.column}', r.${ident(col.column)}`);
      }
    } else {
      const nested = embedSql(col, relation.refTable === base ? relation.table : relation.refTable, relations, params);
      fieldPairs.push(`'${col.alias}', (${nested})`);
    }
  }
  const build = fieldPairs.length === 1 && fieldPairs[0].includes("to_jsonb(r)")
    ? fieldPairs[0].replace("to_jsonb(r)", "jsonb_build_object(" + columns.map((c) => (c.kind === "column" ? `'${c.column}', r.${ident(c.column)}` : "")).join(",") + ")")
    : `jsonb_build_object(${fieldPairs.join(", ")})`;
  const join = forward
    ? `r.${ident(relation.refColumn)} = ${base}.${ident(relation.column)}`
    : `r.${ident(relation.column)} = ${base}.${ident(relation.refColumn)}`;
  const query = `select ${build} as ${ident(item.alias)} from ${ident(relation.refTable)} r where ${join}`;
  if (forward) return `(${query} limit 1)`;
  return `coalesce((select jsonb_agg(${build}) from ${ident(relation.refTable)} r where ${join}), '[]'::jsonb) as ${ident(item.alias)}`;
}

function wrapSingle(data: unknown, mode: "single" | "maybeSingle"): DbResult {
  const rows = Array.isArray(data) ? data : data === null ? [] : [data];
  if (mode === "single") {
    if (rows.length !== 1) return { data: null, error: { message: `expected one row, got ${rows.length}` } };
    return { data: rows[0] ?? null, error: null };
  }
  if (rows.length === 0) return { data: null, error: null };
  if (rows.length > 1) return { data: null, error: { message: `expected at most one row, got ${rows.length}` } };
  return { data: rows[0] ?? null, error: null };
}

function filterSql(column: string, op: string, value: unknown, params: unknown[]): Filter {
  const col = column.includes(".") ? column : ident(column);
  const push = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };
  switch (op) {
    case "eq":
      if (value === null) return { sql: `${col} is null`, params };
      return { sql: `${col} = ${push(value)}`, params };
    case "neq":
      if (value === null) return { sql: `${col} is not null`, params };
      return { sql: `${col} <> ${push(value)}`, params };
    case "gt":
      return { sql: `${col} > ${push(value)}`, params };
    case "gte":
      return { sql: `${col} >= ${push(value)}`, params };
    case "lt":
      return { sql: `${col} < ${push(value)}`, params };
    case "lte":
      return { sql: `${col} <= ${push(value)}`, params };
    case "like":
      return { sql: `${col} like ${push(value)}`, params };
    case "ilike":
      return { sql: `${col} ilike ${push(value)}`, params };
    case "is":
      return { sql: `${col} is ${value === null ? "null" : String(value) === "true" ? "true" : "false"}`, params };
    case "in": {
      const list = Array.isArray(value) ? value : [value];
      if (list.length === 0) return { sql: `false`, params };
      const holders = list.map((v) => push(v)).join(", ");
      return { sql: `${col} in (${holders})`, params };
    }
    case "not": {
      const negated = filterSql(column, "eq", value, params);
      return { sql: `not (${negated.sql})`, params };
    }
    case "ts": {
      const holder = push(value);
      return { sql: `${col} @@ plainto_tsquery('simple', ${holder})`, params };
    }
    case "ts": {
      const holder = push(value);
      return { sql: `${col} @@ plainto_tsquery('simple', ${holder})`, params };
    }
    default:
      throw new Error(`unsupported filter "${op}"`);
  }
}

/** Minimal PostgREST-style builder over a pg Pool. */
const relationCache = new WeakMap<Pool, Promise<RelationMap>>();

/** Foreign keys for the pool, introspected once and cached. */
export function relationsFor(pool: Pool): Promise<RelationMap> {
  let pending = relationCache.get(pool);
  if (!pending) {
    pending = loadRelations(pool).catch((error) => {
      relationCache.delete(pool);
      throw error;
    });
    relationCache.set(pool, pending);
  }
  return pending;
}

export class NeonQuery implements PromiseLike<DbResult> {
  private readonly pool: Pool;
  private readonly relations: RelationMap | null;
  private readonly claims: Record<string, unknown> | null;
  private table: string;
  private action: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private selectSpec: string | null = null;
  private wantCount: "exact" | null = null;
  private headOnly = false;
  private filters: Filter[] = [];
  private orderSpec: { column: string; ascending: boolean; nullsFirst?: boolean }[] = [];
  private limitN: number | null = null;
  private offsetN: number | null = null;
  private singleMode: "single" | "maybeSingle" | null = null;
  private payload: Record<string, unknown> | Record<string, unknown>[] | null = null;
  private onConflict: string | null = null;
  private columnsForInsert: string[] | null = null;

  constructor(pool: Pool, relations: RelationMap | null, table: string, claims: Record<string, unknown> | null = null) {
    this.pool = pool;
    this.relations = relations;
    this.table = table;
    this.claims = claims;
  }

  /** Run SQL, as the authenticated role with JWT claims when the request is a member's. */
  private async exec(sql: string, params: unknown[]): Promise<{ rows: Record<string, unknown>[] }> {
    if (!this.claims) return this.pool.query(sql, params);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(this.claims)]);
      await client.query("set local role authenticated");
      const result = await client.query(sql, params);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  select(columns = "*", options?: { count?: "exact"; head?: boolean }): this {
    if (this.action === "select") this.selectSpec = columns;
    else this.selectSpec = columns;
    if (options?.count === "exact") this.wantCount = "exact";
    if (options?.head === true) this.headOnly = true;
    return this;
  }

  insert(rows: Record<string, unknown> | Record<string, unknown>[]): this {
    this.action = "insert";
    this.payload = rows;
    return this;
  }

  upsert(rows: Record<string, unknown> | Record<string, unknown>[], options?: { onConflict?: string }): this {
    this.action = "upsert";
    this.payload = rows;
    this.onConflict = options?.onConflict ?? null;
    return this;
  }

  update(values: Record<string, unknown>): this {
    this.action = "update";
    this.payload = values;
    return this;
  }

  delete(): this {
    this.action = "delete";
    return this;
  }

  eq(column: string, value: unknown): this { this.filters.push(filterSql(column, "eq", value, [])); return this; }
  neq(column: string, value: unknown): this { this.filters.push(filterSql(column, "neq", value, [])); return this; }
  gt(column: string, value: unknown): this { this.filters.push(filterSql(column, "gt", value, [])); return this; }
  gte(column: string, value: unknown): this { this.filters.push(filterSql(column, "gte", value, [])); return this; }
  lt(column: string, value: unknown): this { this.filters.push(filterSql(column, "lt", value, [])); return this; }
  lte(column: string, value: unknown): this { this.filters.push(filterSql(column, "lte", value, [])); return this; }
  like(column: string, value: unknown): this { this.filters.push(filterSql(column, "like", value, [])); return this; }
  ilike(column: string, value: unknown): this { this.filters.push(filterSql(column, "ilike", value, [])); return this; }
  is(column: string, value: unknown): this { this.filters.push(filterSql(column, "is", value, [])); return this; }
  in(column: string, values: unknown[]): this { this.filters.push(filterSql(column, "in", values, [])); return this; }
  not(column: string, op: "eq" | "in" | "is", value: unknown): this { this.filters.push(filterSql(column, "not", value, [])); return this; }

  or(expression: string): this {
    // PostgREST syntax: "col.eq.value,col2.is.null". ANDed with other filters.
    const parts = expression.split(",").map((part) => {
      const [column, op, ...rest] = part.split(".");
      const value = rest.join(".");
      const filter = op === "neq" ? filterSql(column, "neq", value, [])
        : op === "lt" ? filterSql(column, "lt", value, [])
        : op === "gt" ? filterSql(column, "gt", value, [])
        : filterSql(column, "eq", value, []);
      return filter;
    });
    // Re-number each part's placeholders in the shared parameter list.
    const params: unknown[] = [];
    const sqls = parts.map((part) => part.sql.replace(/\$(\d+)/g, (_, index) => {
      params.push(part.params[Number(index) - 1]);
      return `$${params.length}`;
    }));
    this.filters.push({ sql: `(${sqls.join(" or ")})`, params });
    return this;
  }

  textSearch(column: string, query: string, _options?: { type?: string; config?: string }): this {
    this.filters.push(filterSql(column, "ts", query, []));
    return this;
  }

  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): this {
    this.orderSpec.push({ column, ascending: options?.ascending !== false, nullsFirst: options?.nullsFirst });
    return this;
  }

  limit(count: number): this {
    this.limitN = count;
    return this;
  }

  range(from: number, to: number): this {
    this.offsetN = from;
    this.limitN = to - from + 1;
    return this;
  }

  single(): this { this.singleMode = "single"; return this; }
  maybeSingle(): this { this.singleMode = "maybeSingle"; return this; }

  then<TResult1 = DbResult, TResult2 = never>(
    onfulfilled?: ((value: DbResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.run().then(onfulfilled, onrejected);
  }

  private buildWhere(): { where: string; params: unknown[] } {
    const params: unknown[] = [];
    const clauses: string[] = [];
    for (const filter of this.filters) {
      const sql = filter.sql.replace(/\$(\d+)/g, (_, index) => {
        params.push(filter.params[Number(index) - 1]);
        return `$${params.length}`;
      });
      clauses.push(sql);
    }
    return { where: clauses.length > 0 ? ` where ${clauses.join(" and ")}` : "", params };
  }

  private async run(): Promise<DbResult> {
    const params: unknown[] = [];
    const table = ident(this.table);
    try {
      if (this.action === "select") {
        const spec = this.selectSpec ?? "*";
        const items = parseSelect(spec);
        const relations = this.relations ?? (await relationsFor(this.pool));
        const selected = items.length > 0 ? columnSql(items, table, relations, params) : ["*"];
        const selectList = selected.join(", ");
        if (this.headOnly) {
          const { where, params: whereParams } = this.buildWhere();
          const result = await this.exec(`select count(*)::int as count from ${table}${where}`, whereParams);
          const rows = (result.rows[0] as { count?: number } | undefined) ?? {};
          return { data: null, error: null, count: rows.count ?? 0 };
        }
        const where = this.buildWhere();
        const order = this.orderSpec.length > 0
          ? ` order by ${this.orderSpec.map((o) => `${ident(o.column)} ${o.ascending ? "asc" : "desc"}`).join(", ")}`
          : "";
        const limit = this.limitN !== null ? ` limit ${Math.max(0, Math.floor(this.limitN))}` : "";
        const offset = this.offsetN !== null ? ` offset ${Math.max(0, Math.floor(this.offsetN))}` : "";
        const sql = `select ${selectList} from ${table}${where.where}${order}${limit}${offset}`;
        const result = await this.exec(sql, where.params);
        const data: unknown = result.rows;
        if (this.singleMode) return wrapSingle(data, this.singleMode);
        let count: number | null = null;
        if (this.wantCount === "exact") {
          const counted = await this.exec(`select count(*)::int as count from ${table}${where.where}`, where.params);
          count = (counted.rows[0] as { count: number }).count;
        }
        return { data, error: null, count };
      }

      if (this.action === "insert" || this.action === "upsert") {
        const rows = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}];
        if (rows.length === 0) return { data: [], error: null };
        const columns = this.columnsForInsert ?? Object.keys(rows[0]);
        const values: string[] = [];
        for (const row of rows) {
          const holders = columns.map((column) => {
            params.push(row[column] === undefined ? null : row[column]);
            return `$${params.length}`;
          });
          values.push(`(${holders.join(", ")})`);
        }
        const conflict = this.onConflict
          ? ` on conflict (${this.onConflict.split(",").map((c) => ident(c.trim())).join(", ")}) do update set ${columns
              .filter((c) => !this.onConflict!.split(",").map((x) => x.trim()).includes(c))
              .map((c) => `${ident(c)} = excluded.${ident(c)}`)
              .join(", ")}`
          : this.action === "upsert"
            ? " on conflict do nothing"
            : "";
        const returning = this.selectSpec ? `${this.selectSpec === "*" ? "" : " " + this.selectSpec}` : "";
        const sql = `insert into ${table} (${columns.map(ident).join(", ")}) values ${values.join(", ")}${conflict} returning ${this.selectSpec && this.selectSpec !== "*" ? selectListFor(this.selectSpec) : "*"}`;
        void returning;
        const result = await this.exec(sql, params);
        if (this.singleMode) return wrapSingle(result.rows, this.singleMode);
        return { data: result.rows, error: null };
      }

      if (this.action === "update") {
        const values = this.payload as Record<string, unknown> | null;
        if (!values) throw new Error("update needs values");
        const sets: string[] = [];
        for (const [column, value] of Object.entries(values)) {
          params.push(value === undefined ? null : value);
          sets.push(`${ident(column)} = $${params.length}`);
        }
        const { where, params: whereParams } = this.buildWhere();
        const offset = params.length;
        const whereShifted = where.replace(/\$(\d+)/g, (_, index) => `$${Number(index) + offset}`);
        const sql = `update ${table} set ${sets.join(", ")}${whereShifted}${this.selectSpec ? " returning *" : ""}`;
        const result = await this.exec(sql, [...params, ...whereParams]);
        if (this.singleMode) return wrapSingle(result.rows, this.singleMode);
        return { data: this.selectSpec ? result.rows : null, error: null };
      }

      // delete
      const { where, params: whereParams } = this.buildWhere();
      const sql = `delete from ${table}${where}${this.selectSpec ? " returning *" : ""}`;
      const result = await this.exec(sql, whereParams);
      if (this.singleMode) return wrapSingle(result.rows, this.singleMode);
      return { data: this.selectSpec ? result.rows : null, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { data: null, error: { message } };
    }
  }
}

function selectListFor(spec: string): string {
  if (spec === "*") return "*";
  return parseSelect(spec)
    .map((item) => (item.kind === "column" ? (item.alias ? `${ident(item.column)} as ${ident(item.alias)}` : ident(item.column)) : ident(item.alias)))
    .join(", ");
}

/** Load single-column foreign keys so embeds can be resolved without hints. */
export async function loadRelations(pool: Pool): Promise<RelationMap> {
  const result = await pool.query<{ table_name: string; ref_table: string; column_name: string; ref_column: string; constraint_name: string }>(
    `select
       c.conrelid::regclass::text as table_name,
       c.confrelid::regclass::text as ref_table,
       a.attname as column_name,
       af.attname as ref_column,
       c.conname as constraint_name
     from pg_constraint c
     join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     join pg_attribute af on af.attrelid = c.confrelid and af.attnum = c.confkey[1]
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace`,
  );
  const map: RelationMap = new Map();
  for (const row of result.rows) {
    const table = row.table_name.replace(/^public\./, "");
    const refTable = row.ref_table.replace(/^public\./, "");
    const list = map.get(table) ?? [];
    list.push({ table, refTable, column: row.column_name, refColumn: row.ref_column, name: row.constraint_name });
    map.set(table, list);
  }
  return map;
}

export type SqlClient = {
  from(table: string): NeonQuery;
  rpc(name: string, args?: Record<string, unknown>): NeonRpc;
};

export class NeonRpc implements PromiseLike<DbResult> {
  private readonly pool: Pool;
  private readonly name: string;
  private readonly args: Record<string, unknown>;
  private readonly claims: Record<string, unknown> | null;
  constructor(pool: Pool, name: string, args: Record<string, unknown>, claims: Record<string, unknown> | null = null) {
    this.pool = pool;
    this.name = name;
    this.args = args;
    this.claims = claims;
  }
  then<TResult1 = DbResult, TResult2 = never>(
    onfulfilled?: ((value: DbResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.run().then(onfulfilled, onrejected);
  }
  private async exec(sql: string, params: unknown[]): Promise<{ rows: Record<string, unknown>[] }> {
    if (!this.claims) return this.pool.query(sql, params);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(this.claims)]);
      await client.query("set local role authenticated");
      const result = await client.query(sql, params);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  async run(): Promise<DbResult> {
    const params: unknown[] = [];
    const holders = Object.entries(this.args).map(([key, value]) => {
      params.push(value);
      return `${ident(key)} => $${params.length}`;
    });
    const sql = `select * from public.${ident(this.name)}(${holders.join(", ")})`;
    try {
      const result = await this.exec(sql, params);
      return { data: result.rows, error: null };
    } catch (error) {
      return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
    }
  }
}

export function createSqlClient(pool: Pool, claims: Record<string, unknown> | null = null): SqlClient {
  return {
    from: (table: string) => new NeonQuery(pool, null, table, claims),
    rpc: (name: string, args: Record<string, unknown> = {}) => new NeonRpc(pool, name, args, claims),
  };
}
