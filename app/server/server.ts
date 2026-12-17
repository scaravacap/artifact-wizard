import { createApp, lakebase, server } from '@databricks/appkit';
import * as chats from './lib/chats.js';
import { registerWizard } from './wizard.js';

createApp({
  plugins: [server(), lakebase()],
  async onPluginsReady(appkit) {
    const db: chats.Db = appkit.lakebase;
    // El service principal crea el esquema `wizard` (y por eso es su dueno) antes de aceptar trafico.
    await chats.initSchema(db);
    appkit.server.extend((app) => {
      registerWizard(app, appkit as never, db);
    });
  },
}).catch((err) => {
  console.error('[server] no pudo iniciar', err);
  process.exit(1);
});
