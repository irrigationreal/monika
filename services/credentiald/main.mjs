import { reconcile } from './migrate.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { decodeKey, openStore } from './store.mjs';
import { managementServer } from './server.mjs';

process.umask(0o077);
const command = process.argv[2] ?? 'serve';
const file = '/data/credentials.db';
if (command !== 'init' && !existsSync(file)) throw Error('Uninitialized credential store');
const store = openStore(file, decodeKey(readFileSync('/keys/root', 'utf8')), { initialize: command === 'init' });
try {
  switch (command) {
    case 'init': case 'verify': console.log('Verified records:', store.verify()); break;
    case 'reconcile': console.log('Matched records:', reconcile(store, '/legacy')); break;
    case 'migrate': console.log('Matched records:', reconcile(store, '/legacy', { importRecords: true })); break;
    case 'import': console.log('Imported records:', store.importLegacy('/legacy/secrets.json', decodeKey(readFileSync('/legacy/key', 'utf8')))); break;
    case 'serve': {
      const server = managementServer(store, readFileSync('/keys/management', 'utf8').trim(),
        existsSync('/keys/operations') ? readFileSync('/keys/operations', 'utf8').trim() : undefined);
      server.listen(7730, '0.0.0.0');
      process.once('SIGTERM', () => server.close(() => store.close()));
      break;
    }
    default: throw Error('Unknown command');
  }
} finally {
  if (command !== 'serve') store.close();
}
