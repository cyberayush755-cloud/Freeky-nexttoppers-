import 'dotenv/config';
import path from 'node:path';
import express from 'express';
import { createApiApp } from './src/server/app.ts';
import { startAutoSyncScheduler, stopAutoSyncScheduler } from './src/server/autoSync.ts';
import { db } from './src/server/db.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = createApiApp();

  // --- Vite / Static Frontend Serving ---

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`FREEKY STUDY server listening on http://0.0.0.0:${PORT}`);
    startAutoSyncScheduler();
  });

  const gracefulShutdown = () => {
    stopAutoSyncScheduler();
    try {
      db.close();
    } catch {
      // Ignore close errors during shutdown
    }
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', gracefulShutdown);
  process.once('SIGTERM', gracefulShutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
