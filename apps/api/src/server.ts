/** Long-running local server (development, or self-hosting on one machine). Vercel uses src/vercel.ts. */
import { createApplication } from './bootstrap';
import { loadConfig } from './config';

const config = loadConfig();
const { app, db, migrations } = await createApplication(config);

app.log.info(
  { database: config.databaseUrl ? 'postgres (DATABASE_URL)' : config.dataDir, timezone: config.timezone, applied: migrations.applied, email: config.mail.smtp ? `smtp (${config.mail.smtp.host}:${config.mail.smtp.port})` : config.mail.resendApiKey ? 'resend' : config.production ? 'disabled' : 'console' },
  'Database ready',
);

const shutdown = async () => {
  await app.close();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
