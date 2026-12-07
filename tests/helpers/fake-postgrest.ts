/**
 * An in-memory PostgREST for the transfer tests (tests/transfer.test.ts),
 * behind a fetch stub. It covers what the transfer tools send and imitates
 * the platform where they depend on it:
 *
 *   - select / eq / neq / in / gt / gte / lt / lte / order / limit, with every
 *     read capped at `maxRows` rows (db-max-rows);
 *   - POST with columns= and missing=default, upsert through on_conflict +
 *     resolution=merge-duplicates, PATCH; PGRST102 for an array body whose
 *     objects differ in keys without columns=;
 *   - each request is one statement: foreign keys, NOT NULL on parent
 *     columns and validation rules are checked at its end, and a failure
 *     rolls the whole statement back;
 *   - POST /entities creates the table and its core fields (id, label,
 *     created_at / updated_at); data rows get audit timestamps and computed
 *     columns (a small JsonLogic subset);
 *   - a field's derived ctype: computed when its entity's computed_fields name
 *     it, rollup when it has a definition, whose link field (90262), value field
 *     (90264) and filter columns (90265) must exist when it is saved. A rollup
 *     column cannot be written, and no aggregate is ever calculated;
 *   - serial ids whose sequence does not advance past an explicit id; the key
 *     rules of typeid_assign / typenumber_assign: a supplied Typed Id or Typed
 *     Number must carry the table's type_prefix (90237), a Typed Number its
 *     type_digits (90287), and a Typed Number table numbers new rows from a
 *     counter of its own;
 *   - the formats without a column of their own: a filter field is a computed
 *     boolean (selected by name, left out of *, never written), a
 *     multi-reference has no column at all; a reference_table may name a
 *     filter, `<table>:<field>` (91101 when that field is no boolean or
 *     filter); the order column, which has no field;
 *   - attachable entities: switching `attachable` on makes the attached_to
 *     field, the link entity <t>_links (link_of, <t>_id, attached_to,
 *     is_parent) and the <t>:view_all / <t>:manage_all permissions; a record
 *     attached on insert gets its parent link (91019 when the target has not
 *     switched the entity on in entity_attachables, 91018 when the record does
 *     not exist); attached_to never changes (91025); a client's link may not
 *     be a parent link (91028) nor repeat the record's parent (91027), and a
 *     pair is unique;
 *   - is.true / is.false / is.null and like (`*` and `\_`) filters;
 *   - file fields (common.file_blobs): a value with base64 `content` stores
 *     the bytes and keeps the metadata with size, sha256, entity, id and
 *     field; an empty value deletes them; the stored value sent back keeps
 *     them; anything else is refused (90294). GET /rpc/get_file_content
 *     answers the bytes with their sha256 as ETag (90295 as 404 for none);
 *   - /rpc/has_permission (the caller holds admin unless `admin: false`);
 *   - /rpc/get_userinfo in the platform's shape ({user_id, …}) and
 *     /rpc/fix_id_sequence (ok, missing = PGRST202, denied = 42501, null,
 *     and `busy` answers of 90232 first);
 *   - the self-hosted API-key exchange (GET /api/auth/token) and 401 for
 *     tokens marked `rejected`, for the token refresh.
 */

export type Row = Record<string, unknown>;

export interface Captured {
  method: string;
  url: URL;
  /** The table or rpc/<name>. */
  target: string;
  body: unknown;
  prefer?: string;
}

export interface FakeOptions {
  /** db-max-rows: no read returns more rows. */
  maxRows?: number;
  fixIdSequence?: 'ok' | 'missing' | 'denied' | 'null';
  /** The id get_userinfo reports. */
  userId?: number;
  /** Whether has_permission('admin') answers true (default). */
  admin?: boolean;
}

interface ForeignKey {
  column: string;
  table: string;
}

interface TableDef {
  key: string;
  serial?: boolean;
  generated?: (row: Row) => string;
  unique?: string[];
  defaults?: (row: Row) => Row;
  foreign?: ForeignKey[];
  /** A data table (created by POST /entities). */
  data?: boolean;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: Row,
  ) {
    super(String(body.message));
  }
}

function fail(
  status: number,
  code: string,
  message: string,
  details: string | null = null,
  hint: string | null = null,
): HttpError {
  return new HttpError(status, { code, message, details, hint });
}

const TYPENUMBER = /^([A-Za-z][A-Za-z0-9]{0,9})-([0-9]{1,18})$/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * A tiny JsonLogic: var, ==, !=, !, and, or, +, *, cat, and
 * get [table, id, column] — another row as the trigger sees it (like
 * set_record: rows inserted earlier in the statement, never later ones).
 */
export function evaluate(
  rule: unknown,
  data: Row,
  lookup?: (table: string, id: unknown) => Row | undefined,
): unknown {
  if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) {
    return rule;
  }
  const [op, raw] = Object.entries(rule as Row)[0];
  const args = (Array.isArray(raw) ? raw : [raw]).map((a) =>
    evaluate(a, data, lookup),
  );
  switch (op) {
    case 'get':
      return lookup?.(String(args[0]), args[1])?.[String(args[2])] ?? null;
    case 'var':
      return data[String(args[0])] ?? null;
    case '==':
      return args[0] === args[1];
    case '!=':
      return args[0] !== args[1];
    case '!':
      return !args[0];
    case 'and':
      return args.every(Boolean);
    case 'or':
      return args.some(Boolean);
    case '+':
      return args.reduce((s: number, a) => s + Number(a), 0);
    case '*':
      return args.reduce((s: number, a) => s * Number(a), 1);
    case 'cat':
      return args.map((a) => a ?? '').join('');
    default:
      throw new Error(`fake JsonLogic: unsupported operator ${op}`);
  }
}

/** The columns a rollup filter names. */
function filterVars(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(filterVars);
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([op, arg]) =>
    op === 'var' ? [String(arg)] : filterVars(arg),
  );
}

/** What a rollup column holds with no child: the format's zero value. */
function emptyAggregate(format: unknown): unknown {
  if (format === 'date' || format === 'date-time') return null;
  return ['integer', 'int32', 'int64', 'number', 'float', 'double'].includes(
    String(format),
  )
    ? 0
    : '';
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : 1;
}

/** A filter value in the type of the column's value. */
function coerce(sample: unknown, text: string): unknown {
  if (typeof sample === 'number') return Number(text);
  if (typeof sample === 'boolean') return text === 'true';
  return text;
}

/** `(a,"b,c",d)` → ['a', 'b,c', 'd']. */
function parseList(text: string): string[] {
  const inner = text.replace(/^\(/, '').replace(/\)$/, '');
  const out: string[] = [];
  let current = '';
  let quoted = false;
  let wasQuoted = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quoted) {
      if (ch === '\\') current += inner[++i];
      else if (ch === '"') quoted = false;
      else current += ch;
    } else if (ch === '"') {
      quoted = true;
      wasQuoted = true;
    } else if (ch === ',') {
      out.push(current);
      current = '';
      wasQuoted = false;
    } else {
      current += ch;
    }
  }
  if (current || wasQuoted || out.length) out.push(current);
  return out;
}

interface Filter {
  column: string;
  op: string;
  value: string;
  list?: string[];
}

const RESERVED = new Set([
  'select',
  'order',
  'limit',
  'offset',
  'columns',
  'on_conflict',
]);

function splitColumns(text: string | null): string[] | undefined {
  if (text === null) return undefined;
  return parseList(`(${text})`);
}

export class FakePostgrest {
  readonly requests: Captured[] = [];
  /** Answer a request instead of the fake (failure injection). */
  intercept?: (request: Captured) => Response | undefined;
  /** Milliseconds every request takes. */
  latency = 0;
  /** Per table, the most writes in progress at once (needs `latency`). */
  readonly peakWrites = new Map<string, number>();
  /** fix_id_sequence answers 90232 (table busy) this many times first. */
  busy = 0;
  /** Bearer tokens GET /api/auth/token issued for an x-api-key, in order. */
  readonly issued: string[] = [];
  /** Tokens the fake answers with 401. */
  readonly rejected = new Set<string>();
  maxRows: number;
  fixIdSequence: NonNullable<FakeOptions['fixIdSequence']>;
  readonly userId: number;
  readonly admin: boolean;

  /** File bytes by `<table>.<id>.<field>`. */
  readonly blobs = new Map<string, Uint8Array>();
  private readonly defs = new Map<string, TableDef>();
  private readonly store = new Map<string, Map<string, Row>>();
  private readonly sequences = new Map<string, number>();
  private readonly sorted = new Map<string, number[]>();
  private readonly writing = new Map<string, number>();
  private tick = 0;

  constructor(
    readonly host: string,
    options: FakeOptions = {},
  ) {
    this.maxRows = options.maxRows ?? 1000;
    this.fixIdSequence = options.fixIdSequence ?? 'ok';
    this.userId = options.userId ?? 1;
    this.admin = options.admin ?? true;

    this.define('modules', {
      key: 'id',
      serial: true,
      unique: ['module_name', 'module_slug'],
      foreign: [
        { column: 'view_permission', table: 'permissions' },
        { column: 'manage_permission', table: 'permissions' },
        { column: 'admin_permission', table: 'permissions' },
        { column: 'default_viewer_role_id', table: 'roles' },
        { column: 'default_manager_role_id', table: 'roles' },
        { column: 'default_admin_role_id', table: 'roles' },
      ],
      defaults: () => ({
        description: '',
        module_type: 'domain',
        view_permission: 'user:read',
        manage_permission: null,
        admin_permission: null,
        default_viewer_role_id: null,
        default_manager_role_id: null,
        default_admin_role_id: null,
        logo_color: '',
        icon_name: '',
        home_page: '',
        settings: {},
        dashboard_config: {},
        catalog_module_code: '',
        domain_code: '',
        access_scope: 'basic',
      }),
    });
    this.define('permissions', {
      key: 'permission_name',
      foreign: [{ column: 'module_id', table: 'modules' }],
      defaults: () => ({ description: '', module_id: null }),
    });
    this.define('permission_hierarchy', {
      key: 'id',
      generated: (r) =>
        `${r.including_permission_name}.${r.included_permission_name}`,
      foreign: [
        { column: 'including_permission_name', table: 'permissions' },
        { column: 'included_permission_name', table: 'permissions' },
      ],
      defaults: () => ({ origin: 'user' }),
    });
    this.define('roles', {
      key: 'id',
      serial: true,
      unique: ['slug', 'role_name'],
      foreign: [{ column: 'module_id', table: 'modules' }],
      defaults: (r) => ({
        slug: String(r.role_name ?? '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_'),
        description: '',
        origin: 'user',
        module_id: null,
        catalog_role_code: '',
      }),
    });
    this.define('role_permissions', {
      key: 'id',
      generated: (r) => `${r.role_id}.${r.permission_name}`,
      foreign: [
        { column: 'role_id', table: 'roles' },
        { column: 'permission_name', table: 'permissions' },
      ],
      defaults: () => ({ granted_at: this.now(), granted_by: null }),
    });
    this.define('entities', {
      key: 'table_name',
      foreign: [
        { column: 'module_id', table: 'modules' },
        { column: 'view_permission', table: 'permissions' },
        { column: 'edit_permission', table: 'permissions' },
      ],
      defaults: (r) => ({
        singular: '',
        plural: r.table_name,
        plural_label: '',
        icon_url: '',
        description: '',
        view_permission: 'user:read',
        edit_permission: 'user:read',
        id_column: 'id',
        label_column: '',
        label_parent: '',
        order_column: '',
        managed: true,
        searchable: false,
        is_child: false,
        edit_mode: 'auto',
        cube_mode: 'auto',
        audit_log: false,
        computed_fields: [],
        validation_rules: [],
        select_rule: {},
        entity_type: 'unclassified',
        type_prefix: '',
        type_digits: 0,
        attachable: false,
        attach_permission: '',
        attach_on_target_delete: '',
        link_of: null,
        catalog_entity_code: '',
        catalog_owner_module: '',
        catalog_entity_aliases: [],
      }),
    });
    this.define('fields', {
      key: 'id',
      generated: (r) => `${r.table_name}.${r.field_name}`,
      foreign: [{ column: 'table_name', table: 'entities' }],
      defaults: () => ({
        description: '',
        format: 'text',
        is_pk: false,
        default_value: '',
        field_order: 0,
        input_type: 'default',
        width: 'default',
        ctype: '',
        searchable: false,
        enum_values: null,
        reference_table: '',
        reference_delete_mode: '',
        relationship_label: '',
        singular_label_parent: '',
        plural_label_parent: '',
        precision: 2,
        unique_value: false,
        cube_type: 'auto',
        input_type_rule: {},
        catalog_field_code: '',
        rollup: {},
        filter: {},
      }),
    });
    this.define('users', {
      key: 'id',
      serial: true,
      unique: ['external_id'],
      defaults: () => ({ display_name: '', is_disabled: false }),
    });
    this.define('entity_attachables', {
      key: 'id',
      generated: (r) => `${r.target}.${r.attachable}`,
      foreign: [
        { column: 'target', table: 'entities' },
        { column: 'attachable', table: 'entities' },
      ],
    });
    this.insert('permissions', [
      { permission_name: 'user:read', description: 'Signed-in users' },
      { permission_name: 'admin', description: 'Administrators' },
    ]);
  }

  get postgrestUrl(): string {
    return `https://${this.host}/rest`;
  }

  // ------------------------------------------------------------ test API

  /** Insert rows as one statement (platform triggers apply); returns copies. */
  insert(table: string, rows: Row[]): Row[] {
    return this.statement(() => {
      const out: Row[] = [];
      for (const row of rows) out.push(this.insertRow(table, { ...row }));
      return out;
    }).map((r) => structuredClone(r));
  }

  /** Update one row by its key. */
  update(table: string, key: unknown, changes: Row): void {
    this.statement(() => {
      const row = this.tableOf(table).get(String(key));
      if (!row) throw new Error(`fake: no ${table} row ${key}`);
      this.updateRow(table, row, changes);
      return [row];
    });
  }

  /** Set columns past the triggers, as the platform's rollup upkeep does. */
  setStored(table: string, key: unknown, values: Row): void {
    const row = this.tableOf(table).get(String(key));
    if (!row) throw new Error(`fake: no ${table} row ${key}`);
    Object.assign(row, values);
  }

  /** The rows of a table, ordered by key; copies. */
  rows(table: string): Row[] {
    const def = this.defOf(table);
    return [...this.tableOf(table).values()]
      .sort((a, b) => compare(a[def.key], b[def.key]))
      .map((r) => structuredClone(r));
  }

  row(table: string, key: unknown): Row | undefined {
    const row = this.tableOf(table).get(String(key));
    return row && structuredClone(row);
  }

  /** The requests since `from` (an index into requests) that write. */
  writesSince(from = 0): Captured[] {
    return this.requests.slice(from).filter((r) => r.method !== 'GET');
  }

  // --------------------------------------------------------------- HTTP

  async handle(url: URL, init: RequestInit = {}): Promise<Response> {
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    const body =
      typeof init.body === 'string' && init.body
        ? JSON.parse(init.body)
        : undefined;
    const target = decodeURIComponent(url.pathname.replace(/^\/rest\//, ''));
    const captured: Captured = {
      method,
      url,
      target,
      body,
      prefer: headers.get('prefer') ?? undefined,
    };
    this.requests.push(captured);
    if (this.latency) {
      const step = method === 'GET' ? 0 : 1;
      const writes = (this.writing.get(target) ?? 0) + step;
      this.writing.set(target, writes);
      if (writes > (this.peakWrites.get(target) ?? 0)) {
        this.peakWrites.set(target, writes);
      }
      await Bun.sleep(this.latency);
      this.writing.set(target, (this.writing.get(target) as number) - step);
    }
    const intercepted = this.intercept?.(captured);
    if (intercepted) return intercepted;
    if (url.pathname === '/api/auth/token' && headers.get('x-api-key')) {
      // The self-hosted API-key exchange: a fresh JWT each time.
      const b64 = (o: unknown) =>
        Buffer.from(JSON.stringify(o)).toString('base64url');
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const token = `${b64({ alg: 'none' })}.${b64({ exp, n: this.issued.length })}.sig`;
      this.issued.push(token);
      return json({ access_token: token, expires_in: 3600 });
    }
    if (!url.pathname.startsWith('/rest/')) {
      return new Response('<html>not found</html>', { status: 404 });
    }
    const bearer = headers.get('authorization')?.replace(/^Bearer /, '');
    if (bearer && this.rejected.has(bearer)) {
      return json({ code: 'PGRST301', message: 'JWT expired' }, 401);
    }
    try {
      if (target.startsWith('rpc/')) {
        return this.rpc(
          target.slice(4),
          body ?? Object.fromEntries(url.searchParams),
        );
      }
      if (!this.defs.has(target)) {
        throw fail(
          404,
          'PGRST205',
          `Could not find the table 'public.${target}' in the schema cache`,
        );
      }
      if (method === 'GET') return this.get(target, url);
      if (method === 'POST')
        return this.post(target, url, body, captured.prefer);
      if (method === 'PATCH')
        return this.patch(target, url, body, captured.prefer);
      throw fail(405, 'PGRST117', `Unsupported HTTP method: ${method}`);
    } catch (error) {
      if (error instanceof HttpError) return json(error.body, error.status);
      throw error;
    }
  }

  private get(table: string, url: URL): Response {
    const params = url.searchParams;
    const filters = this.filtersOf(params);
    const def = this.defOf(table);
    const orderParam = params.get('order');
    const [orderColumn, direction] = orderParam
      ? orderParam.split('.')
      : [undefined, undefined];
    const limit = Math.min(
      params.has('limit')
        ? Number(params.get('limit'))
        : Number.POSITIVE_INFINITY,
      this.maxRows,
    );
    const select = splitColumns(params.get('select'));
    this.checkColumns(
      table,
      [...(select?.filter((c) => c !== '*') ?? []), ...filters.map((f) => f.column)],
      'read',
    );

    let rows: Row[];
    const keyIn = filters.find((f) => f.column === def.key && f.op === 'in');
    const range = def.data ? keyRange(filters, def.key) : undefined;
    if (range && range.high - range.low <= 100_000 && !keyIn) {
      // A bounded id range on a data table: look the ids up directly.
      rows = [];
      const map = this.tableOf(table);
      for (let id = range.low; id <= range.high && rows.length < limit; id++) {
        const row = map.get(String(id));
        if (row && filters.every((f) => this.matches(row, f))) rows.push(row);
      }
      return json(rows.map((r) => this.project(table, r, select)));
    }
    const numericKeys = this.sortedKeys(table);
    if (keyIn) {
      rows = (keyIn.list ?? [])
        .map((k) => this.tableOf(table).get(k))
        .filter((r): r is Row => !!r)
        .filter((r) => filters.every((f) => this.matches(r, f)));
      if (orderColumn) this.sort(rows, orderColumn, direction);
      rows = rows.slice(0, limit);
    } else if (orderColumn === def.key && direction !== 'desc' && numericKeys) {
      // Keyset over the sorted keys: fast enough for large tables.
      let start = 0;
      for (const f of filters) {
        if (f.column !== def.key) continue;
        const v = Number(f.value);
        if (f.op === 'gt') start = Math.max(start, upperBound(numericKeys, v));
        if (f.op === 'gte') start = Math.max(start, lowerBound(numericKeys, v));
      }
      const upper = filters
        .filter(
          (f) => f.column === def.key && (f.op === 'lte' || f.op === 'lt'),
        )
        .map((f) =>
          f.op === 'lte' ? Number(f.value) : Number(f.value) - 1e-9,
        );
      const max = upper.length ? Math.min(...upper) : Number.POSITIVE_INFINITY;
      rows = [];
      const map = this.tableOf(table);
      for (let i = start; i < numericKeys.length && rows.length < limit; i++) {
        if (numericKeys[i] > max) break;
        const row = map.get(String(numericKeys[i])) as Row;
        if (filters.every((f) => this.matches(row, f))) rows.push(row);
      }
    } else {
      rows = [...this.tableOf(table).values()].filter((r) =>
        filters.every((f) => this.matches(r, f)),
      );
      if (orderColumn) this.sort(rows, orderColumn, direction);
      rows = rows.slice(0, limit);
    }
    return json(rows.map((r) => this.project(table, r, select)));
  }

  private post(
    table: string,
    url: URL,
    body: unknown,
    prefer: string | undefined,
  ): Response {
    const params = url.searchParams;
    const columns = splitColumns(params.get('columns'));
    const onConflict = params.get('on_conflict');
    const preferences = new Set((prefer ?? '').split(',').map((p) => p.trim()));
    const rows = (Array.isArray(body) ? body : [body]) as Row[];
    if (!columns && Array.isArray(body) && rows.length > 1) {
      const keys = JSON.stringify(Object.keys(rows[0]).sort());
      if (rows.some((r) => JSON.stringify(Object.keys(r).sort()) !== keys)) {
        throw fail(400, 'PGRST102', 'All object keys must match');
      }
    }
    this.checkColumns(
      table,
      columns ?? rows.flatMap((r) => Object.keys(r)),
      'write',
    );
    const def = this.defOf(table);
    const missingDefault = preferences.has('missing=default');
    const merge = preferences.has('resolution=merge-duplicates');
    // An is_a / has_a entity is a view: an upsert on it fails when planned.
    if ((onConflict || merge) && def.data && this.chainOf(table).length > 1) {
      throw fail(
        400,
        '42P10',
        'there is no unique or exclusion constraint matching the ON CONFLICT specification',
      );
    }

    const written = this.statement(() => {
      const out: Row[] = [];
      for (const raw of rows) {
        const row: Row = {};
        for (const c of columns ?? Object.keys(raw)) {
          if (c in raw) row[c] = raw[c];
          else if (!missingDefault) row[c] = null;
        }
        if (onConflict && merge) {
          if (onConflict !== def.key) {
            throw new Error(`fake: on_conflict ${onConflict} is not the key`);
          }
          const existing =
            row[def.key] === undefined
              ? undefined
              : this.tableOf(table).get(String(row[def.key]));
          if (existing) {
            this.updateRow(table, existing, row);
            out.push(existing);
            continue;
          }
        }
        out.push(this.insertRow(table, row));
      }
      return out;
    });

    if (!preferences.has('return=representation')) {
      return new Response(null, { status: 201 });
    }
    const select = splitColumns(params.get('select'));
    return json(
      written.map((r) => this.project(table, r, select)),
      201,
    );
  }

  private patch(
    table: string,
    url: URL,
    body: unknown,
    prefer: string | undefined,
  ): Response {
    const filters = this.filtersOf(url.searchParams);
    const changes = body as Row;
    this.checkColumns(table, Object.keys(changes), 'write');
    this.checkColumns(
      table,
      filters.map((f) => f.column),
      'read',
    );
    const rows = [...this.tableOf(table).values()].filter((r) =>
      filters.every((f) => this.matches(r, f)),
    );
    this.statement(() => {
      for (const row of rows) this.updateRow(table, row, changes);
      return rows;
    });
    if ((prefer ?? '').includes('return=representation')) {
      return json(rows.map((r) => this.project(table, r, undefined)));
    }
    return new Response(null, { status: 204 });
  }

  private rpc(name: string, body: unknown): Response {
    if (name === 'get_file_content') {
      const { entity, id, field } = body as Row;
      const bytes = this.blobs.get(`${entity}.${id}.${field}`);
      const stored = this.tableOf(String(entity)).get(String(id))?.[
        String(field)
      ] as Row | undefined;
      if (!bytes || !stored) {
        throw fail(404, '42P01', 'File not found', null, '{"code":"90295"}');
      }
      return new Response(bytes, {
        headers: {
          'content-type': String(stored.content_type ?? 'application/octet-stream'),
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(String(stored.file_name ?? field))}`,
          etag: `"${stored.sha256}"`,
        },
      });
    }
    if (name === 'record_ref_canonical') {
      // The key as its type prints it; NULL for no data table.
      const ref = String((body as Row).p_ref ?? '');
      const colon = ref.indexOf(':');
      const table = ref.slice(0, colon);
      const key = ref.slice(colon + 1);
      if (colon <= 0 || !this.defs.get(table)?.data) return json(null);
      const numeric = [...this.tableOf(table).values()].some(
        (r) => typeof r[this.defOf(table).key] === 'number',
      );
      return json(`${table}:${numeric ? Number(key) : key}`);
    }
    if (name === 'has_permission') {
      return json(this.admin);
    }
    if (name === 'get_userinfo') {
      // The platform's shape (0080_public_functions.sql): user_id, not id.
      return json({
        user_id: this.userId,
        external_id: 'auth0|importer',
        email: 'importer@example.test',
        display_name: 'Importer',
      });
    }
    if (name !== 'fix_id_sequence') {
      throw fail(
        404,
        'PGRST202',
        `Could not find the function public.${name} in the schema cache`,
      );
    }
    const table = String((body as Row | undefined)?.p_table);
    if (this.busy > 0) {
      this.busy--;
      throw fail(
        400,
        '90232',
        `Table ${table} is busy, try again`,
        null,
        JSON.stringify({
          table,
          hint: `Another transaction is writing to ${table}.`,
        }),
      );
    }
    switch (this.fixIdSequence) {
      case 'missing':
        throw fail(
          404,
          'PGRST202',
          'Could not find the function public.fix_id_sequence(p_table) in the schema cache',
          'Searched for the function public.fix_id_sequence with parameter p_table',
        );
      case 'denied':
        throw fail(
          403,
          '42501',
          `Permission denied: cannot fix the id sequence of ${table}`,
          null,
          '{"code":"90106"}',
        );
      case 'null':
        return json(null);
    }
    const def = this.defs.get(table);
    if (!def?.data) return json(null);
    const key = this.keyRules(table);
    if (key?.idType === 'has_a') return json(null);
    let max = 0;
    for (const row of this.tableOf(table).values()) {
      const id = row[def.key];
      if (typeof id === 'number' && id > max) max = id;
      const number = key?.kind === 'typenumber' ? TYPENUMBER.exec(String(id)) : null;
      if (number && number[1] === key?.prefix && Number(number[2]) > max) {
        max = Number(number[2]);
      }
    }
    const next = Math.max(this.sequences.get(table) ?? 1, max + 1);
    this.sequences.set(table, next);
    return json(next);
  }

  // ---------------------------------------------------------- statements

  private undo: Array<() => void> | undefined;
  private touched: Array<{ table: string; row: Row }> = [];

  /** Run writes as one statement: checks at its end, rollback on failure. */
  private statement(run: () => Row[]): Row[] {
    this.undo = [];
    this.touched = [];
    try {
      const rows = run();
      for (const { table, row } of this.touched) this.checkRow(table, row);
      return rows;
    } catch (error) {
      for (const step of this.undo.reverse()) step();
      throw error;
    } finally {
      this.undo = undefined;
    }
  }

  private insertRow(table: string, input: Row): Row {
    const def = this.defOf(table);
    let row = input;
    if (def.defaults) row = { ...def.defaults(row), ...row };
    if (def.generated) row[def.key] = def.generated(row);
    if (table === 'fields') this.deriveField(row);
    if (def.data) this.assignKey(table, row);
    if (def.serial && (row[def.key] === undefined || row[def.key] === null)) {
      const next = this.sequences.get(table) ?? 1;
      this.sequences.set(table, next + 1);
      row[def.key] = next;
    }
    if (def.data) this.triggers(table, row, true);
    const map = this.tableOf(table);
    const key = String(row[def.key]);
    if (map.has(key)) {
      throw fail(
        409,
        '23505',
        `duplicate key value violates unique constraint "${table}_pkey"`,
        `Key (${def.key})=(${key}) already exists.`,
      );
    }
    this.checkUnique(table, row);
    map.set(key, row);
    this.sorted.delete(table);
    this.undo?.push(() => {
      map.delete(key);
      this.sorted.delete(table);
    });
    this.touched.push({ table, row });
    if (table === 'entities') {
      this.createTable(row);
      if (row.attachable === true) this.makeAttachable(row);
    }
    if (def.data) this.attach(table, row);
    return row;
  }

  private updateRow(table: string, row: Row, changes: Row): void {
    const before = { ...row };
    this.undo?.push(() => {
      for (const k of Object.keys(row)) delete row[k];
      Object.assign(row, before);
    });
    if (
      this.defOf(table).data &&
      'attached_to' in changes &&
      changes.attached_to !== before.attached_to &&
      'attached_to' in before
    ) {
      throw fail(400, '91025', `The parent of a record of ${table} cannot change`);
    }
    Object.assign(row, changes);
    if (table === 'entities' && row.attachable === true && !before.attachable) {
      this.makeAttachable(row);
    }
    if (this.defOf(table).data) this.triggers(table, row, false, before);
    if (table === 'fields') this.deriveField(row, before);
    this.checkUnique(table, row);
    this.touched.push({ table, row });
    if (table === 'entities' && 'computed_fields' in changes) {
      // The platform's no-op write, which re-derives the entity's fields.
      for (const field of this.fieldsOf(String(row.table_name))) {
        this.updateRow('fields', field, {});
      }
    }
  }

  /**
   * The derived ctype of a field, before it is stored, as the triggers on
   * fields have it. The label column keeps its marker, whatever names it.
   */
  private deriveField(row: Row, before?: Row): void {
    if (row.format === 'filter') {
      row.ctype = 'filter';
      return;
    }
    const disable = () => {
      if (row.input_type === 'default' || row.input_type === 'readonly') {
        row.input_type = 'disabled';
      }
    };
    if (!row.ctype || row.ctype === 'computed') {
      const rules = this.tableOf('entities').get(String(row.table_name))
        ?.computed_fields as Row[] | undefined;
      if (rules?.some((c) => c.name === row.field_name)) {
        row.ctype = 'computed';
        disable();
      } else {
        row.ctype = '';
      }
    }
    const definition = row.rollup as Row;
    if (!Object.keys(definition ?? {}).length) {
      if (row.ctype === 'rollup') row.ctype = '';
      return;
    }
    if (!before || !Bun.deepEquals(before.rollup, row.rollup)) {
      this.checkRollup(row, definition);
    }
    row.ctype = 'rollup';
    disable();
  }

  /** What the platform checks when a rollup definition is saved. */
  private checkRollup(row: Row, definition: Row): void {
    const fields = this.tableOf('fields');
    // As on the wire: the message a template, its values in the JSON hint.
    const refuse = (code: string, tail: string, values: Row): HttpError =>
      fail(
        400,
        code,
        `Rollup \${field_name} on \${table}: ${tail}`,
        null,
        JSON.stringify({
          table: row.table_name,
          field_name: row.field_name,
          ...values,
        }),
      );
    const link = String(definition.link_field);
    const [child] = link.split('.');
    const linkField = fields.get(link);
    if (
      (linkField?.format !== 'reference' && linkField?.format !== 'parent') ||
      linkField.reference_table !== row.table_name
    ) {
      throw refuse(
        '90262',
        'link_field ${link_field} must name a reference or parent field of another entity that points at ${table}',
        { link_field: link },
      );
    }
    if (definition.function !== 'count') {
      const value = String(definition.value_field);
      if (!fields.has(`${child}.${value}`)) {
        throw refuse(
          '90264',
          'value_field ${value_field} must name a field of ${link_table} that ${function} can aggregate',
          {
            value_field: value,
            link_table: child,
            function: definition.function,
            problem: 'no such field',
          },
        );
      }
    }
    for (const column of filterVars(definition.filter)) {
      if (!fields.has(`${child}.${column}`)) {
        throw refuse('90265', 'the filter cannot be compiled: ${problem}', {
          problem: `column ${column} does not exist on ${child}`,
        });
      }
    }
  }

  /** POST /entities: the physical table and its core fields. */
  private createTable(entity: Row): void {
    const table = String(entity.table_name);
    const key = String(entity.id_column || 'id');
    this.define(table, { key, serial: true, data: true });
    this.undo?.push(() => {
      this.defs.delete(table);
      this.store.delete(table);
      this.sequences.delete(table);
    });
    const core: Row[] = [
      {
        field_name: key,
        title: 'ID',
        format: 'integer',
        ctype: 'id',
        is_pk: true,
        field_order: 0,
        input_type: 'readonly',
      },
    ];
    if (entity.label_column) {
      core.push({
        field_name: entity.label_column,
        title: String(entity.singular_label ?? entity.label_column),
        format: 'text',
        ctype: 'label',
        field_order: 1,
        input_type: 'required',
      });
    }
    core.push(
      {
        field_name: 'created_at',
        title: 'Created at',
        format: 'date-time',
        ctype: 'audit',
        field_order: 900,
        input_type: 'readonly',
      },
      {
        field_name: 'updated_at',
        title: 'Updated at',
        format: 'date-time',
        ctype: 'audit',
        field_order: 901,
        input_type: 'readonly',
      },
    );
    for (const field of core)
      this.insertRow('fields', { ...field, table_name: table });
  }

  /** What switching `attachable` on makes (dd_attach_entity_changed). */
  private makeAttachable(entity: Row): void {
    const table = String(entity.table_name);
    const links = `${table}_links`;
    this.insertRow('fields', {
      table_name: table,
      field_name: 'attached_to',
      title: 'Attached to',
      format: 'reference-polymorph',
      ctype: 'attached_to',
      default_value: '',
      field_order: 25,
    });
    this.insertRow('entities', {
      table_name: links,
      singular_label: 'Link',
      module_id: entity.module_id,
      view_permission: entity.view_permission,
      edit_permission: entity.edit_permission,
      entity_type: 'polymorph_junction',
      link_of: table,
      label_column: '',
    });
    for (const field of [
      {
        field_name: `${table}_id`,
        format: 'parent',
        reference_table: table,
        reference_delete_mode: 'cascade',
        field_order: 2,
      },
      {
        field_name: 'attached_to',
        format: 'reference-polymorph',
        ctype: 'attached_to',
        field_order: 3,
      },
      { field_name: 'is_parent', format: 'boolean', field_order: 4 },
    ]) {
      this.insertRow('fields', { ...field, table_name: links });
    }
    const permissions = this.tableOf('permissions');
    for (const name of [`${table}:view_all`, `${table}:manage_all`]) {
      if (!permissions.has(name)) {
        this.insertRow('permissions', {
          permission_name: name,
          module_id: entity.module_id,
        });
      }
    }
    const pair = `${table}:manage_all.${table}:view_all`;
    if (!this.tableOf('permission_hierarchy').has(pair)) {
      this.insertRow('permission_hierarchy', {
        including_permission_name: `${table}:manage_all`,
        included_permission_name: `${table}:view_all`,
        origin: 'system',
      });
    }
  }

  /**
   * A record of an attachable entity, and a link row (attach_check): the
   * parent link a record attached on insert gets, and the rules a link row a
   * client writes meets.
   */
  private attach(table: string, row: Row): void {
    const entity = this.tableOf('entities').get(table);
    if (!entity) return;
    const checkTarget = (attachable: string, ref: string): void => {
      const colon = ref.indexOf(':');
      const target = ref.slice(0, colon);
      const key = ref.slice(colon + 1);
      const allowed = this.chainOf(target).some((level) =>
        this.tableOf('entity_attachables').has(`${level}.${attachable}`),
      );
      if (!allowed) {
        throw fail(400, '91019', `${target} has not switched ${attachable} on`);
      }
      const keyType = this.defs.get(target);
      const numeric = keyType && this.tableOf(target).size
        ? typeof [...this.tableOf(target).values()][0][keyType.key] === 'number'
        : false;
      if (!this.defs.has(target) || !this.holds(target, numeric ? Number(key) : key)) {
        throw fail(400, '91018', `No record ${ref}`);
      }
    };
    if (entity.attachable === true) {
      if (row.attached_to === undefined || row.attached_to === null) {
        row.attached_to = '';
      }
      const ref = String(row.attached_to);
      if (!ref) return;
      checkTarget(table, ref);
      const key = row[this.defOf(table).key];
      this.insertRow(`${table}_links`, {
        [`${table}_id`]: key,
        attached_to: ref,
        is_parent: true,
      });
      return;
    }
    const of = entity.link_of;
    if (typeof of !== 'string' || !of) return;
    if (row.is_parent === undefined || row.is_parent === null) {
      row.is_parent = false;
    }
    const record = this.tableOf(of).get(String(row[`${of}_id`]));
    if (row.is_parent === true) {
      // Only the platform writes a parent link: from attach() above.
      if (record?.attached_to !== row.attached_to) {
        throw fail(400, '91028', 'A parent link is written by the platform');
      }
    } else {
      if (record && record.attached_to === row.attached_to) {
        throw fail(400, '91027', 'A link to the record\'s own parent');
      }
      checkTarget(of, String(row.attached_to));
    }
    for (const other of this.tableOf(`${of}_links`).values()) {
      if (
        other !== row &&
        other[`${of}_id`] === row[`${of}_id`] &&
        other.attached_to === row.attached_to
      ) {
        throw fail(409, '23505', 'duplicate key value violates unique constraint "links_attached_to_unique"');
      }
    }
  }

  /** Audit timestamps, rollup and computed columns of a data row. */
  private triggers(
    table: string,
    row: Row,
    inserting: boolean,
    before?: Row,
  ): void {
    const entity = this.tableOf('entities').get(table) as Row;
    // The rollup guard, ahead of the computed fields as on the platform: a
    // written value is ignored, with no error.
    for (const field of this.fieldsOf(table)) {
      if (field.ctype !== 'rollup') continue;
      const column = String(field.field_name);
      row[column] = before?.[column] ?? emptyAggregate(field.format);
    }
    // Runs row by row, before the row is stored: like a BEFORE ROW trigger,
    // it sees the rows stored earlier in the statement, never later ones.
    const lookup = (t: string, id: unknown) => this.tableOf(t).get(String(id));
    for (const c of (entity.computed_fields as Row[]) ?? []) {
      row[String(c.name)] = evaluate(c.jsonlogic, row, lookup);
    }
    for (const field of this.fieldsOf(table)) {
      if (field.format === 'file') this.storeFile(table, row, field, before);
    }
    const now = this.now();
    if (inserting && !row.created_at) row.created_at = now;
    row.updated_at = inserting && row.updated_at ? row.updated_at : now;
  }

  /** A file field's value as common.file_blobs stores it. */
  private storeFile(table: string, row: Row, field: Row, before?: Row): void {
    const column = String(field.field_name);
    const key = `${table}.${row[this.defOf(table).key]}.${column}`;
    const value = row[column];
    const empty = (v: unknown) =>
      v === null ||
      v === undefined ||
      v === '' ||
      (typeof v === 'object' && Object.keys(v as object).length === 0);
    if (empty(value)) {
      if (!before || column in row) this.blobs.delete(key);
      row[column] = {};
      return;
    }
    const file = value as Row;
    if (typeof file.content === 'string') {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(file.content) || file.content.length % 4) {
        throw fail(400, '22023', `invalid base64 in ${column}`);
      }
      const bytes = new Uint8Array(Buffer.from(file.content, 'base64'));
      const previous = this.blobs.get(key);
      this.blobs.set(key, bytes);
      this.undo?.push(() => {
        if (previous) this.blobs.set(key, previous);
        else this.blobs.delete(key);
      });
      const { content: _content, ...meta } = file;
      row[column] = {
        ...meta,
        size: bytes.length,
        sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
        entity: table,
        id: row[this.defOf(table).key],
        field: column,
      };
      return;
    }
    const place = ({ entity: _e, id: _i, field: _f, ...rest }: Row) => rest;
    const stored = before?.[column] as Row | undefined;
    if (stored && Bun.deepEquals(place(file), place(stored))) {
      row[column] = stored;
      return;
    }
    throw fail(
      400,
      '90294',
      `File field ${column} of ${table} is written without its content`,
    );
  }

  /** End-of-statement checks: foreign keys, NOT NULL parents, rules. */
  private checkRow(table: string, row: Row): void {
    const def = this.defs.get(table);
    if (!def || !this.tableOf(table).has(String(row[def.key]))) return;
    for (const fk of def.foreign ?? []) {
      const value = row[fk.column];
      if (value === null || value === undefined || value === '') continue;
      if (!this.tableOf(fk.table).has(String(value))) {
        throw this.foreignKeyError(table, fk.column, value, fk.table);
      }
    }
    if (table === 'fields') {
      const [ref, filter] = String(row.reference_table ?? '').split(':');
      if (ref && !this.defs.has(ref)) {
        throw this.foreignKeyError(table, 'reference_table', ref, 'entities');
      }
      // A multi-reference's <junction>:<field> names no filter.
      if (filter && (row.format === 'reference' || row.format === 'parent')) {
        const named = this.tableOf('fields').get(`${ref}.${filter}`);
        if (named?.format !== 'boolean' && named?.format !== 'filter') {
          throw fail(
            400,
            '91101',
            `\${field} of \${table} is no boolean or filter field`,
            null,
            JSON.stringify({ table: ref, field: filter }),
          );
        }
      }
    }
    if (!def.data) return;
    for (const field of this.fieldsOf(table)) {
      if (field.format !== 'reference' && field.format !== 'parent') continue;
      const column = String(field.field_name);
      const value = row[column];
      if (value === null || value === undefined) {
        if (field.format === 'parent') {
          throw fail(
            400,
            '23502',
            `null value in column "${column}" of relation "${table}" violates not-null constraint`,
          );
        }
        continue;
      }
      const target = String(field.reference_table).split(':')[0];
      if (!this.holds(target, value)) {
        throw this.foreignKeyError(table, column, value, target);
      }
    }
    const entity = this.tableOf('entities').get(table) as Row;
    for (const rule of (entity.validation_rules as Row[]) ?? []) {
      if (!evaluate(rule.jsonlogic, row)) {
        throw fail(
          400,
          'P0001',
          String(rule.message ?? `validation rule ${rule.name} failed`),
        );
      }
    }
  }

  private foreignKeyError(
    table: string,
    column: string,
    value: unknown,
    target: string,
  ): HttpError {
    return fail(
      409,
      '23503',
      `insert or update on table "${table}" violates foreign key constraint "${table}_${column}_fkey"`,
      `Key (${column})=(${value}) is not present in table "${target}".`,
    );
  }

  private checkUnique(table: string, row: Row): void {
    const def = this.defOf(table);
    for (const column of def.unique ?? []) {
      const value = row[column];
      if (value === null || value === undefined || value === '') continue;
      for (const other of this.tableOf(table).values()) {
        if (
          other !== row &&
          other[def.key] !== row[def.key] &&
          other[column] === value
        ) {
          throw fail(
            409,
            '23505',
            `duplicate key value violates unique constraint "${table}_${column}_key"`,
            `Key (${column})=(${value}) already exists.`,
          );
        }
      }
    }
  }

  // -------------------------------------------------------------- utils

  private define(table: string, def: TableDef): void {
    this.defs.set(table, def);
    this.store.set(table, new Map());
  }

  private defOf(table: string): TableDef {
    const def = this.defs.get(table);
    if (!def) throw new Error(`fake: no table ${table}`);
    return def;
  }

  private tableOf(table: string): Map<string, Row> {
    let map = this.store.get(table);
    if (!map) {
      map = new Map();
      this.store.set(table, map);
    }
    return map;
  }

  private fieldsOf(table: string): Row[] {
    return [...this.tableOf('fields').values()].filter(
      (f) => f.table_name === table,
    );
  }

  /**
   * A table, then the entities it is based on (id_type is_a / has_a): a record
   * of a based entity shows its bases' fields too. The fake keeps such a
   * record whole in the based entity's own table; it does not list it under
   * the base, as the platform does.
   */
  private chainOf(table: string): string[] {
    const chain = [table];
    for (;;) {
      const entity = this.tableOf('entities').get(chain[chain.length - 1]);
      const base =
        entity && (entity.id_type === 'is_a' || entity.id_type === 'has_a')
          ? entity.id_refentity
          : undefined;
      if (typeof base !== 'string' || !base || chain.includes(base)) break;
      chain.push(base);
    }
    return chain;
  }

  /**
   * Whether `table` has a record `key`: its own, or one of an is_a entity
   * based on it, which the platform lists under the base as well.
   */
  private holds(table: string, key: unknown): boolean {
    if (this.tableOf(table).has(String(key))) return true;
    for (const entity of this.tableOf('entities').values()) {
      const name = String(entity.table_name);
      if (
        entity.id_type === 'is_a' &&
        name !== table &&
        this.chainOf(name).includes(table) &&
        this.tableOf(name).has(String(key))
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * A data table only has the columns of its fields and its order column
   * (PostgREST's 42703 / PGRST204). A filter field is a computed column: it
   * is read, never written. A multi-reference has no column.
   */
  private checkColumns(
    table: string,
    columns: string[],
    mode: 'read' | 'write',
  ): void {
    if (!this.defOf(table).data) return;
    const fields = new Map<string, Row>();
    const known = new Set<string>();
    for (const level of this.chainOf(table)) {
      for (const f of this.fieldsOf(level)) {
        fields.set(String(f.field_name), f);
        known.add(String(f.field_name));
      }
      const order = this.tableOf('entities').get(level)?.order_column;
      if (typeof order === 'string' && order) known.add(order);
    }
    for (const column of columns) {
      const format = fields.get(column)?.format;
      if (column !== '*' && format === 'multi-reference' && mode === 'read') {
        throw fail(400, '42703', `column ${table}.${column} does not exist`);
      }
      if (
        column !== '*' &&
        (!known.has(column) ||
          format === 'multi-reference' ||
          (format === 'filter' && mode === 'write'))
      ) {
        throw fail(
          400,
          'PGRST204',
          `Could not find the '${column}' column of '${table}' in the schema cache`,
        );
      }
    }
  }

  /** The rules of a data table's key, from its entity and its family's root. */
  private keyRules(
    table: string,
  ): { idType: string; kind: string; prefix: string; digits: number } | undefined {
    const entities = this.tableOf('entities');
    const entity = entities.get(table);
    if (!entity) return undefined;
    const chain = this.chainOf(table);
    const root = entities.get(chain[chain.length - 1]) ?? entity;
    const idType = String(entity.id_type ?? 'auto_increment');
    return {
      idType,
      kind:
        idType === 'is_a' || idType === 'has_a'
          ? String(root.id_type)
          : idType,
      prefix: String(entity.type_prefix ?? ''),
      digits: Number(root.type_digits ?? 0) || 0,
    };
  }

  /**
   * The platform's key triggers: a Typed Number table numbers a row without
   * a key from its counter; a supplied Typed Id or Typed Number must carry the
   * table's prefix (90237), a Typed Number the table's digits (90287). The
   * fake keeps an is_a record at its own table only, so its own prefix is
   * the one it carries. An order column without a value gets MAX + 10.
   */
  private assignKey(table: string, row: Row): void {
    const rules = this.keyRules(table);
    const key = this.defOf(table).key;
    const order = this.tableOf('entities').get(table)?.order_column;
    if (typeof order === 'string' && order && !row[order]) {
      let max = 0;
      for (const other of this.tableOf(table).values()) {
        max = Math.max(max, Number(other[order] ?? 0));
      }
      row[order] = max ? max + 10 : 10;
    }
    if (!rules || rules.idType === 'has_a') return;
    const id = row[key];
    const refuse = (code: string, message: string) =>
      fail(400, code, message, null, JSON.stringify({ id, table }));
    if (rules.kind === 'typenumber') {
      if (id === undefined || id === null) {
        const next = this.sequences.get(table) ?? 1;
        this.sequences.set(table, next + 1);
        row[key] = `${rules.prefix}-${String(next).padStart(rules.digits, '0')}`;
        return;
      }
      const match = TYPENUMBER.exec(String(id));
      if (!match || match[1] !== rules.prefix) {
        throw refuse('90237', `Id ${id} does not carry the prefix ${rules.prefix} of ${table}`);
      }
      const spelled = `${match[1]}-${BigInt(match[2]).toString().padStart(rules.digits, '0')}`;
      if (spelled !== id) {
        throw refuse('90287', `Id ${id} is written ${spelled} in ${table}`);
      }
      return;
    }
    if (
      rules.kind === 'typeid' &&
      rules.prefix &&
      typeof id === 'string' &&
      id.length > 27 &&
      id.slice(0, -27) !== rules.prefix
    ) {
      throw refuse('90237', `Id ${id} does not carry the prefix ${rules.prefix} of ${table}`);
    }
  }

  private filtersOf(params: URLSearchParams): Filter[] {
    const out: Filter[] = [];
    for (const [column, raw] of params) {
      if (RESERVED.has(column)) continue;
      const dot = raw.indexOf('.');
      const op = raw.slice(0, dot);
      const value = raw.slice(dot + 1);
      out.push({
        column,
        op,
        value,
        list: op === 'in' ? parseList(value) : undefined,
      });
    }
    return out;
  }

  private matches(row: Row, filter: Filter): boolean {
    const v = row[filter.column];
    switch (filter.op) {
      case 'eq':
        return v !== null && v !== undefined && v === coerce(v, filter.value);
      case 'neq':
        return v !== coerce(v, filter.value);
      case 'in':
        return (filter.list ?? []).some((x) => v === coerce(v, x));
      case 'gt':
        return compare(v, coerce(v, filter.value)) > 0 && v != null;
      case 'gte':
        return compare(v, coerce(v, filter.value)) >= 0 && v != null;
      case 'lt':
        return compare(v, coerce(v, filter.value)) < 0 && v != null;
      case 'lte':
        return compare(v, coerce(v, filter.value)) <= 0 && v != null;
      case 'is':
        return filter.value === 'null'
          ? v === null || v === undefined
          : v === (filter.value === 'true');
      case 'like': {
        // PostgREST's like: `*` for %, and a backslash escapes _ and %.
        let pattern = '';
        const text = filter.value;
        for (let i = 0; i < text.length; i++) {
          const c = text[i];
          if (c === '\\' && i + 1 < text.length) {
            pattern += text[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          } else if (c === '*' || c === '%') pattern += '.*';
          else if (c === '_') pattern += '.';
          else pattern += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }
        return typeof v === 'string' && new RegExp(`^${pattern}$`, 's').test(v);
      }
      default:
        throw new Error(`fake: unsupported operator ${filter.op}`);
    }
  }

  private sort(rows: Row[], column: string, direction?: string): void {
    const sign = direction === 'desc' ? -1 : 1;
    rows.sort((a, b) => sign * compare(a[column], b[column]));
  }

  private project(table: string, row: Row, select: string[] | undefined): Row {
    if (!select || select.includes('*')) return row;
    const filters = new Map(
      this.defOf(table).data
        ? this.chainOf(table).flatMap((level) =>
            this.fieldsOf(level)
              .filter((f) => f.format === 'filter')
              .map((f) => [String(f.field_name), f] as const),
          )
        : [],
    );
    const out: Row = {};
    for (const c of select) {
      const filter = filters.get(c);
      out[c] = filter
        ? Boolean(evaluate((filter.filter as Row)?.filter, row))
        : (row[c] ?? null);
    }
    return out;
  }

  /** The table's keys ascending, when they are all numbers; cached. */
  private sortedKeys(table: string): number[] | undefined {
    const cached = this.sorted.get(table);
    if (cached) return cached;
    const def = this.defOf(table);
    const keys: number[] = [];
    for (const row of this.tableOf(table).values()) {
      const key = row[def.key];
      if (typeof key !== 'number') return undefined;
      keys.push(key);
    }
    keys.sort((a, b) => a - b);
    this.sorted.set(table, keys);
    return keys;
  }

  private now(): string {
    return new Date(Date.UTC(2026, 0, 1) + this.tick++ * 1000).toISOString();
  }
}

/** Integer bounds on the key from gt/gte/lt/lte filters, when both exist. */
function keyRange(
  filters: Filter[],
  key: string,
): { low: number; high: number } | undefined {
  let low: number | undefined;
  let high: number | undefined;
  for (const f of filters) {
    if (f.column !== key) continue;
    const v = Number(f.value);
    if (f.op === 'gt') low = Math.max(low ?? -Infinity, Math.floor(v) + 1);
    if (f.op === 'gte') low = Math.max(low ?? -Infinity, Math.ceil(v));
    if (f.op === 'lt') high = Math.min(high ?? Infinity, Math.ceil(v) - 1);
    if (f.op === 'lte') high = Math.min(high ?? Infinity, Math.floor(v));
  }
  return low === undefined || high === undefined ? undefined : { low, high };
}

function lowerBound(keys: number[], value: number): number {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound(keys: number[], value: number): number {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Route fetch to the fakes by hostname (looked up per request, so fakes
 * added later are found); returns the restore function. Anything else is an
 * error, so a test never reaches the network.
 */
export function installFakes(fakes: readonly FakePostgrest[]): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const fake = fakes.find((f) => f.host === url.hostname);
    if (!fake) throw new Error(`unexpected fetch to ${url}`);
    if (init?.signal?.aborted) throw init.signal.reason;
    return fake.handle(url, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}
