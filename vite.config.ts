import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';

function tripDataSyncPlugin(): Plugin {
  const dataFilePath = path.resolve(__dirname, 'trip-data.json');

  return {
    name: 'trip-data-sync-plugin',
    configureServer(server) {
      server.middlewares.use('/api/trip-data', (req, res) => {
        if (req.method === 'GET') {
          try {
            if (fs.existsSync(dataFilePath)) {
              const raw = fs.readFileSync(dataFilePath, 'utf-8');
              const parsed = JSON.parse(raw);
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ exists: true, ...parsed }));
            } else {
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ exists: false }));
            }
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String(err) }));
          }
          return;
        }

        if (req.method === 'POST') {
          let body = '';
          req.on('data', chunk => {
            body += chunk.toString();
          });
          req.on('end', () => {
            try {
              const parsed = JSON.parse(body);
              const payload = {
                ...parsed,
                updatedAt: Date.now(),
              };
              fs.writeFileSync(dataFilePath, JSON.stringify(payload, null, 2), 'utf-8');
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: true, updatedAt: payload.updatedAt }));
            } catch (err) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: String(err) }));
            }
          });
          return;
        }

        res.statusCode = 405;
        res.end('Method Not Allowed');
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tripDataSyncPlugin()],
});
