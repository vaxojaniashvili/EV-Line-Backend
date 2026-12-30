import { createApp } from './app.ts';
import { config, isLocal, isProduction } from './config.ts';
import { closeDb } from './db/client.ts';
import { seedDemo } from './db/seed-data.ts';
import { startLive } from './lib/live.ts';
import { cleanSessions } from './lib/session.ts';
import { collectAllRents } from './modules/driver/rent.ts';

if (!isProduction && !isLocal(config.DATABASE_URL)) {
  console.warn('WARNING: this is a remote database, but the protections of NODE_ENV=production are off.');
}

if (!config.DATABASE_URL || config.SEED_DEMO) await seedDemo();

const server = createApp().listen(config.PORT, (error) => {
  if (error) throw error;
  console.log(`EV Line API: http://localhost:${config.PORT}/v1`);
});

server.requestTimeout = 130_000;
server.headersTimeout = 15_000;

const stopLive = startLive(server);

const clean = () => cleanSessions().catch((error) => console.error('Old sessions were not deleted', error));
void clean();
setInterval(clean, 60 * 60 * 1000).unref();

const collect = () => collectAllRents().catch((error) => console.error('Rents were not collected', error));
void collect();
setInterval(collect, 60 * 60 * 1000).unref();

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  stopLive();
  server.close(() => void closeDb().then(() => process.exit(0)));
  server.closeIdleConnections();
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
