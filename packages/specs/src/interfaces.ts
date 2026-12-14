import { tr } from './i18n.js';
import type {
  InterfaceAuditReport,
  InterfaceIssue,
  InterfacePort,
  SubsystemManifest,
} from './types.js';

/**
 * Auditeur automatique du graphe d'interfaces entre sous-systèmes physiques (Preuve n° 1 de la CI).
 *
 * Vérifie :
 * - aucune grandeur produite par deux sous-systèmes à la fois (DUPLICATE_PRODUCER) ;
 * - aucune entrée requise sans producteur (MISSING_PRODUCER) ;
 * - aucune sortie orpheline non consommée ni exposée en sortie externe (ORPHAN_OUTPUT) ;
 * - cohérence stricte des unités SI (UNIT_MISMATCH) et des repères (FRAME_MISMATCH).
 */
export function auditInterfaceGraph(
  manifests: readonly SubsystemManifest[],
  externalInputs: readonly InterfacePort[] = [],
  externalOutputs: readonly string[] = [],
): InterfaceAuditReport {
  const issues: InterfaceIssue[] = [];
  const producers = new Map<string, { owner: string; port: InterfacePort }>();
  const consumed = new Set<string>();
  const exposed = new Set<string>(externalOutputs);

  for (const ext of externalInputs) {
    if (producers.has(ext.signal)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_PRODUCER',
        signal: ext.signal,
        message: tr(`Signal externe '${ext.signal}' déclaré plusieurs fois.`, `External signal '${ext.signal}' declared multiple times.`),
      });
    } else {
      producers.set(ext.signal, { owner: '<external>', port: ext });
    }
  }

  for (const sub of manifests) {
    for (const out of sub.outputs) {
      const existing = producers.get(out.signal);
      if (existing) {
        issues.push({
          severity: 'error',
          code: 'DUPLICATE_PRODUCER',
          signal: out.signal,
          message: tr(`Signal '${out.signal}' produit à la fois par '${existing.owner}' et '${sub.id}'.`, `Signal '${out.signal}' produced by both '${existing.owner}' and '${sub.id}'.`),
        });
      } else {
        producers.set(out.signal, { owner: sub.id, port: out });
      }
    }
  }

  for (const sub of manifests) {
    for (const inp of sub.inputs) {
      consumed.add(inp.signal);
      const prod = producers.get(inp.signal);
      if (!prod) {
        if (inp.required !== false) {
          issues.push({
            severity: 'error',
            code: 'MISSING_PRODUCER',
            signal: inp.signal,
            message: tr(`Sous-système '${sub.id}' consomme '${inp.signal}', mais aucun producteur ne le fournit.`, `Subsystem '${sub.id}' consumes '${inp.signal}', but no producer provides it.`),
          });
        }
        continue;
      }
      if (prod.port.unit !== inp.unit) {
        issues.push({
          severity: 'error',
          code: 'UNIT_MISMATCH',
          signal: inp.signal,
          message: tr(`Unité incohérente sur '${inp.signal}' : '${prod.owner}' produit [${prod.port.unit}], '${sub.id}' attend [${inp.unit}].`, `Inconsistent unit on '${inp.signal}': '${prod.owner}' produces [${prod.port.unit}], '${sub.id}' expects [${inp.unit}].`),
        });
      }
      if (prod.port.frame !== inp.frame) {
        issues.push({
          severity: 'error',
          code: 'FRAME_MISMATCH',
          signal: inp.signal,
          message: tr(`Repère incohérent sur '${inp.signal}' : '${prod.owner}' produit (${prod.port.frame}), '${sub.id}' attend (${inp.frame}).`, `Inconsistent frame on '${inp.signal}': '${prod.owner}' produces (${prod.port.frame}), '${sub.id}' expects (${inp.frame}).`),
        });
      }
    }
  }

  for (const [signal, prod] of producers.entries()) {
    if (prod.owner === '<external>') continue;
    if (!consumed.has(signal) && !exposed.has(signal)) {
      issues.push({
        severity: 'error',
        code: 'ORPHAN_OUTPUT',
        signal,
        message: tr(`Sortie orpheline '${signal}' produite par '${prod.owner}' mais consommée par aucun sous-système ni exposée.`, `Orphan output '${signal}' produced by '${prod.owner}' but neither consumed by any subsystem nor exposed.`),
      });
    }
  }

  return {
    ok: issues.every((i) => i.severity !== 'error'),
    subsystemsCount: manifests.length,
    signalsCount: producers.size,
    issues,
  };
}
