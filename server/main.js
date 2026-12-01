// Точка входа сервиса синхронизации (docs/sync-plan.md §7.2).
//
//   KLUCHIKI_SYNC_PORT  порт, по умолчанию 8787
//   KLUCHIKI_SYNC_DIR   каталог блобов; systemd ставит /var/lib/kluchiki-sync
//   KLUCHIKI_SYNC_LOG   файл журнала; без него журнал идёт в stdout (journald)
//
// Слушает только loopback: наружу сервис закрыт обратным прокси.

import os from 'node:os';
import path from 'node:path';

import { createSyncServer } from './app.js';

const HOST = '127.0.0.1';
const port = Number(process.env.KLUCHIKI_SYNC_PORT ?? 8787);
const dir =
  process.env.KLUCHIKI_SYNC_DIR ?? path.join(os.tmpdir(), 'kluchiki-sync');
const logFile = process.env.KLUCHIKI_SYNC_LOG || null;

const server = createSyncServer({ dir, logFile });

await server.ensureReady();
server.listen(port, HOST, () => {
  console.log(`kluchiki-sync: слушает ${HOST}:${port}, данные ${dir}`);
});

function shutdown() {
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
