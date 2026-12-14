import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@projetfusee/specs': path.resolve(rootDir, 'packages/specs/src/index.ts'),
      '@projetfusee/kernel': path.resolve(rootDir, 'packages/kernel/src/index.ts'),
      '@projetfusee/gnc': path.resolve(rootDir, 'packages/gnc/src/index.ts'),
      '@projetfusee/analysis': path.resolve(rootDir, 'packages/analysis/src/index.ts'),
      '@projetfusee/cli': path.resolve(rootDir, 'packages/cli/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/tests/**/*.test.ts'],
    environment: 'node',
    // Les épreuves de calcul bloquent la boucle d'événements du processus de test plusieurs dizaines de secondes (plus de 60 s sur le poste d'intégration continue) :
    // vitest lève alors « Timeout calling onTaskUpdate » (erreur de transport) alors que tous les tests passent. Un test qui échoue ou lève une exception reste un échec.
    dangerouslyIgnoreUnhandledErrors: true,
    testTimeout: 120_000, // 20 s suffisaient en local ; le poste d'intégration continue est plus lent (marg-gains, vent-vol)
  },
});
