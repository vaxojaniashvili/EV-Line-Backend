import { createApp } from './app.ts';
import { config } from './config.ts';
import { closeDb } from './db/client.ts';
import { seedDemo } from './db/seed-data.ts';
import { startLive } from './lib/live.ts';

// Demo accounts have known passwords, so a real database gets them only when asked.
if (!config.DATABASE_URL || config.SEED_DEMO) await seedDemo();

const server = createApp().listen(config.PORT, (error) => {
  if (error) throw error;
  console.log(`EV Line API: http://localhost:${config.PORT}/v1`);
});

const stopLive = startLive(server);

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
