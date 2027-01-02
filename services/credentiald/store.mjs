import { kinds, validateConnection } from './operations.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function decodeKey(text) {
  const key = Buffer.from(text.trim(), 'base64');
  if (key.length !== 32 || key.toString('base64') !== text.trim()) throw Error('Invalid encryption key');
  return key;
}

function decrypt(key, record, aad) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'));
  if (aad) decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(record.ciphertext, 'base64')), decipher.final()]).toString();
}

function validate(id, entry) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || typeof entry.value !== 'string' ||
      typeof entry.enabled !== 'boolean' || typeof entry.name !== 'string' ||
      !Array.isArray(entry.tags) || !entry.tags.every(tag => typeof tag === 'string') ||
      !(entry.expires_at === null || (typeof entry.expires_at === 'string' && Number.isFinite(Date.parse(entry.expires_at))))) {
    throw Error('Invalid secret record');
  }
}

export function validAlias(alias) {
  return typeof alias === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(alias);
}

export function validGrant(entry) {
  return validAlias(entry?.alias) && typeof entry.description === 'string' && entry.description.length <= 512;
}

function available(entry) {
  return entry?.enabled === true && (entry.expires_at === null || Date.parse(entry.expires_at) > Date.now());
}

export function openStore(file, key, { initialize = false } = {}) {
  // The unique index does not contain plaintext aliases or share the encryption key.
  const indexKey = hkdfSync('sha256', key, '', 'credentiald general grant alias index', 32);
  const aliasKey = alias => createHmac('sha256', indexKey).update(alias).digest();
  const db = new DatabaseSync(file, { open: true, allowExtension: false, enableForeignKeyConstraints: true });
  db.exec('PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
  function seal(id, entry) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(id));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(entry)), cipher.final()]);
    return JSON.stringify({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function read(id) {
    const row = db.prepare('SELECT payload FROM secrets WHERE id=?').get(id);
    return row ? JSON.parse(decrypt(key, JSON.parse(row.payload), id)) : null;
  }
  function readGrant({ id, alias_key, payload }) {
    const entry = JSON.parse(decrypt(key, JSON.parse(payload), `grant:${id}`));
    if (!validGrant(entry) || !aliasKey(entry.alias).equals(alias_key)) throw Error('Invalid secret grant');
    return { id, alias: entry.alias, description: entry.description };
  }
  function grants() {
    return db.prepare('SELECT id,alias_key,payload FROM general_grants ORDER BY id').all().map(readGrant);
  }
  function version() { return db.prepare('PRAGMA user_version').get().user_version; }
  function verify() {
    if (version() !== 1 || db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
        read(':check') !== 'credentiald-v1' || db.prepare('PRAGMA foreign_key_check(general_grants)').get()) {
      throw Error('Invalid database');
    }
    for (const { id } of db.prepare("SELECT id FROM secrets WHERE id LIKE 'connection:%'").all()) {
      validateConnection(id.slice('connection:'.length), read(id));
    }
    const rows = db.prepare("SELECT id FROM secrets WHERE id <> ':check' AND id NOT LIKE 'connection:%'").all();
    for (const { id } of rows) validate(id, read(id));
    const ids = new Set(rows.map(row => row.id));
    for (const { id } of grants()) if (!ids.has(id)) throw Error('Invalid secret grant target');
    return rows.length;
  }
  try {
    if (initialize || version() === 0) transaction(() => {
      if (initialize) {
        db.exec(`CREATE TABLE secrets(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
          CREATE TABLE activity(sequence INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, operation TEXT NOT NULL, id TEXT NOT NULL);`);
        db.prepare('INSERT INTO secrets VALUES (?,?)').run(':check', seal(':check', 'credentiald-v1'));
      }
      if (version() === 0) db.exec(`
        CREATE TABLE general_grants(
          id TEXT NOT NULL PRIMARY KEY REFERENCES secrets(id) ON DELETE CASCADE,
          alias_key BLOB NOT NULL UNIQUE,
          payload TEXT NOT NULL
        );
        PRAGMA user_version=1;
      `);
      verify();
    });
    else verify();
  } catch (error) {
    db.close();
    throw error;
  }
  function audit(op, id) {
    db.prepare('INSERT INTO activity(operation,id) VALUES (?,?)').run(op, id);
  }
  function write(id, entry, op) {
    validate(id, entry);
    // REPLACE would delete the referenced row, cascading to its grant.
    db.prepare('INSERT INTO secrets VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(id, seal(id, entry));
    audit(op, id);
  }
  return {
    close: () => db.close(), verify,
    connections() {
      return kinds.flatMap(kind => {
        const entry = read(`connection:${kind}`);
        return entry ? [{ kind, identity: entry.identity, updatedAt: entry.updatedAt }] : [];
      });
    },
    history() {
      return db.prepare("SELECT at,operation,id FROM activity WHERE id LIKE 'connection:%' ORDER BY sequence DESC LIMIT 50").all();
    },
    configure(kind, entry) {
      if (!kinds.includes(kind)) throw Error('Unknown connection');
      const id = `connection:${kind}`;
      transaction(() => {
        if (entry === null) {
          db.prepare('DELETE FROM secrets WHERE id=?').run(id);
        } else {
          validateConnection(kind, entry);
          const payload = seal(id, { identity: entry.identity, value: entry.value, updatedAt: new Date().toISOString() });
          db.prepare('INSERT OR REPLACE INTO secrets VALUES (?,?)').run(id, payload);
        }
        audit(entry === null ? 'revoke' : 'enroll', id);
      });
    },
    use(kind, operation) {
      if (!kinds.includes(kind)) throw Error('Invalid kind');
      const id = `connection:${kind}`;
      const entry = read(id);
      if (!entry) throw Error('Not enrolled');
      audit(operation, id);
      return entry;
    },
    grants,
    checkoutHistory() {
      return db.prepare("SELECT at,id,operation FROM activity WHERE operation='checkout' ORDER BY sequence DESC LIMIT 50").all();
    },
    grant(id, entry) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !validGrant(entry)) throw Error('Invalid secret grant');
      return transaction(() => {
        if (!read(id)) return 'not_found';
        const { alias, description } = entry;
        const index = aliasKey(alias);
        if (db.prepare('SELECT 1 FROM general_grants WHERE alias_key=? AND id<>?').get(index, id)) return 'alias_in_use';
        db.prepare(`INSERT INTO general_grants VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET
          alias_key=excluded.alias_key, payload=excluded.payload`).run(id, index, seal(`grant:${id}`, { alias, description }));
        return null;
      });
    },
    revokeGrant(id) {
      db.prepare('DELETE FROM general_grants WHERE id=?').run(id);
    },
    availableGrants() {
      return grants().flatMap(({ id, alias, description }) => {
        const entry = read(id);
        return available(entry) ? [{ alias, description, expiresAt: entry.expires_at }] : [];
      });
    },
    checkout(alias) {
      if (!validAlias(alias)) throw Error('Invalid secret alias');
      return transaction(() => {
        const row = db.prepare('SELECT id,alias_key,payload FROM general_grants WHERE alias_key=?').get(aliasKey(alias));
        if (!row || readGrant(row).alias !== alias) return null;
        const entry = read(row.id);
        if (!available(entry)) return null;
        audit('checkout', row.id);
        return { value: entry.value };
      });
    },
    importLegacy(source, oldKey) {
      const data = JSON.parse(readFileSync(source, 'utf8'));
      if (data.version !== 1 || !data.records || typeof data.records !== 'object' || Array.isArray(data.records)) throw Error('Unknown legacy format');
      return transaction(() => {
        if (db.prepare('SELECT 1 FROM activity LIMIT 1').get() || verify()) throw Error('Destination is not pristine');
        for (const [id, record] of Object.entries(data.records)) {
          const { name, tags, expires_at, enabled, updated_at } = record;
          write(id, { name, tags, expires_at, enabled, updated_at, value: decrypt(oldKey, record) }, 'import');
        }
        audit('import-complete', '');
        return verify();
      });
    },
    put(id, { name, tags, expires_at, enabled, value }) {
      transaction(() => write(id, { name, tags, expires_at, enabled, value, updated_at: new Date().toISOString() }, 'put'));
    },
    disable(id) {
      return transaction(() => {
        const entry = read(id);
        if (!entry) return false;
        write(id, { ...entry, enabled: false }, 'disable');
        return true;
      });
    },
    delete(id) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error('Invalid ID');
      return transaction(() => {
        const { changes } = db.prepare('DELETE FROM secrets WHERE id=?').run(id);
        if (changes) audit('delete', id);
        return Boolean(changes);
      });
    },
    metadata(id) {
      const entry = read(id);
      if (!entry) return null;
      const { name, tags, expires_at, enabled, updated_at } = entry;
      return { id, name, tags, expires_at, enabled, updated_at };
    },
  };
}
