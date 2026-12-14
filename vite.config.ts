import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS_DIR = path.resolve(ROOT, 'data/artifacts');

/**
 * Micro-middleware Vite dev : expose les vrais fichiers JSON de `data/artifacts/`
 * en lecture/écriture sur `/api/artifacts`, partagés directement avec la CLI Node.
 */
function artifactsDiskApiPlugin(): Plugin {
  return {
    name: 'projetfusee-artifacts-disk-api',
    configureServer(server) {
      server.middlewares.use('/api/artifacts', (req, res, next) => {
        fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
        const urlPath = (req.url ?? '/').split('?')[0] ?? '/';

        if (req.method === 'GET' && (urlPath === '/' || urlPath === '')) {
          try {
            const files = fs.readdirSync(ARTIFACTS_DIR).filter((f) => f.endsWith('.json')).sort();
            const artifacts = files.map((f) =>
              JSON.parse(fs.readFileSync(path.join(ARTIFACTS_DIR, f), 'utf-8')),
            );
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ storage: 'disk', dir: 'data/artifacts', artifacts }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String(err) }));
          }
          return;
        }

        if (req.method === 'POST' && (urlPath === '/' || urlPath === '')) {
          let body = '';
          req.on('data', (chunk) => {
            body += String(chunk);
          });
          req.on('end', () => {
            try {
              const parsed = JSON.parse(body);
              const items = Array.isArray(parsed) ? parsed : [parsed];
              const savedIds: string[] = [];
              for (const item of items) {
                if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(item.id)) {
                  res.statusCode = 400;
                  res.end(JSON.stringify({ error: `ID d'artefact invalide : ${item?.id}` }));
                  return;
                }
                const target = path.join(ARTIFACTS_DIR, `${item.id}.json`);
                fs.writeFileSync(target, JSON.stringify(item, null, 2) + '\n', 'utf-8');
                savedIds.push(item.id);
              }
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ ok: true, storage: 'disk', savedIds }));
            } catch (err) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: String(err) }));
            }
          });
          return;
        }

        if (req.method === 'DELETE' && urlPath.length > 1) {
          const id = decodeURIComponent(urlPath.slice(1));
          if (!/^[a-zA-Z0-9._-]+$/.test(id)) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'ID invalide' }));
            return;
          }
          const target = path.join(ARTIFACTS_DIR, `${id}.json`);
          if (fs.existsSync(target)) {
            fs.unlinkSync(target);
          }
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: true, deletedId: id }));
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig({
  base: './',
  root: path.resolve(ROOT, 'apps'),
  plugins: [artifactsDiskApiPlugin()],
  resolve: {
    alias: {
      '@projetfusee/specs': path.resolve(ROOT, 'packages/specs/src/index.ts'),
      '@projetfusee/kernel': path.resolve(ROOT, 'packages/kernel/src/index.ts'),
      '@projetfusee/gnc': path.resolve(ROOT, 'packages/gnc/src/index.ts'),
      '@projetfusee/analysis': path.resolve(ROOT, 'packages/analysis/src/index.ts'),
      '@data': path.resolve(ROOT, 'data'),
      '@catalogue': path.resolve(ROOT, 'catalogue'),
    },
  },
  server: {
    fs: {
      allow: [ROOT],
    },
  },
  build: {
    outDir: path.resolve(ROOT, 'dist-web'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.resolve(ROOT, 'apps/index.html'),
        bibliotheque: path.resolve(ROOT, 'apps/bibliotheque.html'),
        etude: path.resolve(ROOT, 'apps/etude/index.html'),
        tracabilite: path.resolve(ROOT, 'apps/tracabilite/index.html'),
        regulateur: path.resolve(ROOT, 'apps/regulateur/index.html'),
        physiques: path.resolve(ROOT, 'apps/physiques/index.html'),
        verification: path.resolve(ROOT, 'apps/verification/index.html'),
        reglage: path.resolve(ROOT, 'apps/reglage/index.html'),
        cockpit3d: path.resolve(ROOT, 'apps/cockpit-3d/index.html'),
        mobile: path.resolve(ROOT, 'apps/mobile/index.html'),
      },
    },
  },
});
