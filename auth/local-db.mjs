import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';

const migrations = ['0000_library', '0001_google_auth', '0002_email_auth'];

// The local preview uses SQLite to exercise the same statements as Cloudflare D1.
export async function localDatabase(path) {
  const database = new DatabaseSync(path);
  database.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY NOT NULL)`);
  const applied = database.prepare('SELECT name FROM local_migrations WHERE name = ?');
  const record = database.prepare('INSERT INTO local_migrations (name) VALUES (?)');
  function transaction(callback) {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
  for (const name of migrations) {
    if (applied.get(name)) continue;
    const schema = await readFile(new URL(`../drizzle/${name}.sql`, import.meta.url), 'utf8');
    transaction(() => {
      database.exec(schema);
      record.run(name);
    });
  }

  function prepare(query) {
    return {
      bind(...parameters) {
        const statement = database.prepare(query);
        const execute = () => {
          // all() reads RETURNING results and SELECTs, and safely executes statements without rows.
          const results = statement.all(...parameters);
          const { changes } = database.prepare('SELECT changes() AS changes').get();
          return { results, meta: { changes } };
        };
        return {
          first: async () => statement.get(...parameters) ?? null,
          run: async () => execute(),
          execute,
        };
      },
    };
  }
  return {
    prepare,
    batch: async statements => transaction(() => statements.map(statement => statement.execute())),
    close: () => database.close(),
  };
}
