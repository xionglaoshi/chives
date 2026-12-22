import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { WorkbenchBackup } from './settings/workbench-backup.js';
import { CHIVES_SERVER_HOST } from './index.js';

// Remove the installation-only value before backup helpers or hosts can inherit it.
const machineSeed=process.env.CHIVES_MACHINE_SEED;
delete process.env.CHIVES_MACHINE_SEED;
const config = loadConfig();
const restored = await new WorkbenchBackup(config).applyPending();
if(restored)console.log('workbench import:',restored.status);
// Isolated protocol probes need an idle queue. MarketSync remains independent.
const app = createApp({ config,...(machineSeed?{machineSeed}:{}),
  ...(process.env.CHIVES_TEST_MANUAL_TASKS==='1'?{startSchedulers:false}:{}) });

app.server.listen(config.port, CHIVES_SERVER_HOST, () => {
  console.log(`Chives listening on http://${CHIVES_SERVER_HOST}:${config.port}`);
  console.log(`harness=${config.harness} data=${config.dataDir}`);
});

let shuttingDown = false;
const shutdown = (signal: string): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Chives shutting down (${signal})`);
  const force = setTimeout(() => process.exit(1), 5000);
  force.unref();
  app.sse.closeAll();
  app.server.close(() => {
    void app
      .close()
      .catch((error: unknown) => {
        console.error('shutdown failed', error);
      })
      .finally(() => {
        clearTimeout(force);
        process.exit(0);
      });
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Only a supervised process has this dedicated pipe. EOF also arrives on a hard parent crash.
if(process.env.CHIVES_SUPERVISOR_PIPE==='1'){
  process.stdin.once('end',()=>shutdown('supervisor disconnected'));
  process.stdin.once('error',()=>shutdown('supervisor pipe failed'));
  process.stdin.resume();
}
