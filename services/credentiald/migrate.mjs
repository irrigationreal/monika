import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { decodeKey } from './store.mjs';

// Read only an offline copy. Never open the live Forum database from credentiald.
export function reconcile(store, source, { importRecords = false } = {}) {
  const forum = new DatabaseSync(`${source}/data.db`, { readOnly: true });
  try {
    if (forum.prepare('PRAGMA foreign_key_check(secrets)').get()) throw Error('Missing Forum secret owner');
    const rows = forum.prepare('SELECT id,owner_identity_id,name,tags_json,expires_at,enabled FROM secrets').all();
    if (importRecords && existsSync(`${source}/secrets.json`)) {
      store.importLegacy(`${source}/secrets.json`, decodeKey(readFileSync(`${source}/key`, 'utf8')));
    }
    if (rows.length !== store.verify()) throw Error('Custody and Forum counts differ');
    for (const row of rows) {
      const record = store.metadata(row.id);
      if (!record || !row.owner_identity_id || record.name !== row.name ||
          !isDeepStrictEqual(record.tags, JSON.parse(row.tags_json)) ||
          record.expires_at !== row.expires_at || record.enabled !== Boolean(row.enabled)) {
        throw Error('Custody and Forum metadata differ');
      }
    }
    return rows.length;
  } finally {
    forum.close();
  }
}
