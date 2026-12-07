// D1 on node:sqlite (Node >= 22.5). Applies EVERY file in migrations/ in order, so new migrations are always tested.
// Semantics that matter and are reproduced here:
//  - batch() is atomic (all or nothing), like D1.
//  - meta.changes INCLUDES rows changed by triggers (SQLite's changes() does not, so we use total_changes()).
//    The store checks inserts with ">= 1" because of this (references/14, incident 2).
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function createD1(migrationsDir = 'migrations') {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort()) sqlite.exec(readFileSync(join(migrationsDir, file), 'utf8'));
  const total = () => Number(sqlite.prepare('SELECT total_changes() AS n').get().n);
  const statement = (sql, values = []) => ({
    bind: (...args) => statement(sql, args),
    first: async column => {
      const row = sqlite.prepare(sql).get(...values) ?? null;
      return column && row ? row[column] : row;
    },
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...values), meta: {} }),
    run: async () => {
      const before = total();
      sqlite.prepare(sql).run(...values);
      return { success: true, results: [], meta: { changes: total() - before } };
    },
  });
  return {
    sqlite,
    prepare: sql => statement(sql),
    async batch(list) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const out = [];
        for (const item of list) out.push(await item.run());
        sqlite.exec('COMMIT');
        return out;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
}
