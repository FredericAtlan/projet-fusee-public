import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FALCON9_ASCENT_PARAMS, DEFAULT_GENERIQUE_ASCENT_PARAMS } from '../src/artifacts_builder.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const node = (id: string) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data/artifacts', `${id}.json`), 'utf-8'));
const EN = fs.readFileSync(path.join(ROOT, 'apps/shared/artifacts_i18n.ts'), 'utf-8');

describe('Artefacts de référence (data/artifacts) : ils suivent le code', () => {
  it.each([
    ['param-ascent-f9-ref', DEFAULT_FALCON9_ASCENT_PARAMS],
    ['param-ascent-gen-ref', DEFAULT_GENERIQUE_ASCENT_PARAMS],
  ])('%s : les gains enregistrés sont les gains par défaut, et les libellés FR/EN les disent', (id, defaults) => {
    const n = node(id);
    expect([n.params.kp, n.params.kd]).toEqual([defaults.kp, defaults.kd]);
    const gains = `(kp=${defaults.kp}, kd=${defaults.kd})`;
    expect(n.label).toContain(gains);
    const enLine = EN.split('\n').find((l) => l.includes(`'${id}'`)) ?? '';
    expect(enLine).toContain(gains);
    expect(n.metrics.compliant).toBe(true);
  });
});
