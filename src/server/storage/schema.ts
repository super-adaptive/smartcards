/**
 * Database schema shared by the SQL backends. Documents are stored as JSON text so the same statements run on SQLite
 * and Postgres; `schemaPrefix` is empty for SQLite and `"<schema>".` for Postgres. Each backend keeps a
 * `schema_migrations(id, applied_at)` table and runs the migrations it has not applied yet, in order.
 */
export type Dialect = 'sqlite' | 'postgres';

export interface Migration {
  id: number;
  sql: (schemaPrefix: string, dialect: Dialect) => string;
}

export const MIGRATIONS: Migration[] = [
  {
    id: 1,
    sql: (p) => `
      CREATE TABLE ${p}boards (
        id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        state TEXT NOT NULL
      );
      CREATE TABLE ${p}changes (
        board_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        entry TEXT NOT NULL,
        PRIMARY KEY (board_id, seq)
      );
      CREATE TABLE ${p}snapshots (
        board_id TEXT NOT NULL,
        check_in_id TEXT NOT NULL,
        state TEXT NOT NULL,
        PRIMARY KEY (board_id, check_in_id)
      );
    `,
  },
  {
    id: 2,
    sql: (p) => `
      CREATE TABLE ${p}users (
        id TEXT PRIMARY KEY,
        issuer TEXT NOT NULL,
        subject TEXT NOT NULL,
        state TEXT NOT NULL,
        UNIQUE (issuer, subject)
      );
      CREATE TABLE ${p}sessions (
        hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX sessions_user_id ON ${p}sessions (user_id);
      CREATE TABLE ${p}tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL
      );
      CREATE INDEX tokens_user_id ON ${p}tokens (user_id);
      CREATE TABLE ${p}role_changes (
        seq INTEGER PRIMARY KEY,
        entry TEXT NOT NULL
      );
    `,
  },
  {
    id: 3,
    sql: (p) => `
      CREATE TABLE ${p}canvases (
        id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        state TEXT NOT NULL
      );
      CREATE TABLE ${p}canvas_changes (
        canvas_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        entry TEXT NOT NULL,
        PRIMARY KEY (canvas_id, seq)
      );
    `,
  },
  {
    id: 4,
    sql: (p) => `
      CREATE TABLE ${p}personal_views (
        owner_id TEXT NOT NULL,
        id TEXT NOT NULL,
        canvas_id TEXT NOT NULL,
        state TEXT NOT NULL,
        PRIMARY KEY (owner_id, id)
      );
      CREATE INDEX personal_views_owner_canvas ON ${p}personal_views (owner_id, canvas_id);
    `,
  },
  {
    id: 5,
    // Data from before e-mails were unique may hold duplicates: only the earliest account (createdAt, then id) is
    // indexed under an address, the others keep theirs in `state` with a NULL `email_lower`.
    sql: (p, dialect) => {
      const field = (row: string, name: string) =>
        dialect === 'sqlite' ? `json_extract(${row}.state, '$.${name}')` : `(${row}.state::jsonb->>'${name}')`;
      const key = (row: string) =>
        dialect === 'sqlite' ? `lower(trim(${field(row, 'email')}))` : `lower(btrim(${field(row, 'email')}))`;
      const me = `${p}users`;
      return `
      ALTER TABLE ${p}users ADD COLUMN email_lower TEXT;
      UPDATE ${p}users SET email_lower = ${key(me)}
        WHERE ${field(me, 'email')} IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM ${p}users o
          WHERE ${key('o')} = ${key(me)} AND o.id <> ${me}.id
            AND (${field('o', 'createdAt')} < ${field(me, 'createdAt')}
              OR (${field('o', 'createdAt')} = ${field(me, 'createdAt')} AND o.id < ${me}.id)));
      CREATE UNIQUE INDEX users_email_lower ON ${p}users (email_lower) WHERE email_lower IS NOT NULL;
    `;
    },
  },
  {
    id: 6,
    // The organisation log and the organisation's settings. The stage-2 role history is copied into the log once, in
    // order, as `legacy` events (R8); the old table stays where it is, unread.
    sql: (p, dialect) => {
      const sqlite = dialect === 'sqlite';
      const field = (name: string) => (sqlite ? `json_extract(entry, '$.${name}')` : `(entry::jsonb->>'${name}')`);
      const object = sqlite ? 'json_object' : 'jsonb_build_object';
      // A user id (`u-…`) wrote it as a person; `bootstrap`, `migration` and `sign-in` are the server's own writers.
      const actor =
        `CASE WHEN substr(${field('by')}, 1, 2) = 'u-' ` +
        `THEN ${object}('kind', 'person', 'personId', ${field('by')}) ` +
        `ELSE ${object}('kind', 'agent', 'agentId', ${field('by')}, 'initiative', 'self') END`;
      const legacy =
        `${object}('at', ${field('at')}, 'actor', ${actor}, ` +
        `'event', ${object}('type', 'legacy', 'userId', ${field('userId')}, 'change', ${field('change')}))`;
      return `
      CREATE TABLE ${p}org_log (
        seq INTEGER PRIMARY KEY,
        at TEXT NOT NULL,
        entry TEXT NOT NULL
      );
      CREATE TABLE ${p}org_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      INSERT INTO ${p}org_log (seq, at, entry)
        SELECT seq, ${field('at')}, ${sqlite ? legacy : `${legacy}::text`} FROM ${p}role_changes ORDER BY seq;
    `;
    },
  },
  {
    id: 7,
    // Tracker connections, one per board; `state` holds the whole record, its secret included (never sent out).
    sql: (p) => `
      CREATE TABLE ${p}tracker_connections (
        board_id TEXT PRIMARY KEY,
        state TEXT NOT NULL
      );
    `,
  },
  {
    id: 8,
    // Organisation board templates, one per id; `state` holds the whole record.
    sql: (p) => `
      CREATE TABLE ${p}board_templates (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL
      );
    `,
  },
];
