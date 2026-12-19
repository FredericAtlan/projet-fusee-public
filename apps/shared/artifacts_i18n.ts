import { getLang, tr, type ArtifactNode, type ArtifactStatus } from '@projetfusee/specs';

/** Libellé affichable (majuscules) d'un statut d'artefact ; la valeur stockée reste l'identifiant anglais. */
export function statusLabel(status: ArtifactStatus | string): string {
  switch (status) {
    case 'verified': return tr('VÉRIFIÉ', 'VERIFIED');
    case 'pass': return tr('RÉUSSI', 'PASS');
    case 'warn': return tr('ALERTE', 'WARNING');
    case 'fail': return tr('ÉCHEC', 'FAIL');
    case 'draft': return tr('BROUILLON', 'DRAFT');
    default: return String(status ?? '').toUpperCase();
  }
}

/** Textes anglais des artefacts de référence embarqués (data/artifacts/*.json), indexés par id. Rendu uniquement. */
interface ArtifactTextEn { label?: string; originNote?: string; description?: string }

const EN: Record<string, ArtifactTextEn> = {
  'batch-f9-enveloppe-ref': { label: 'Falcon 9 hoverslam envelope (x0 offset × horizontal wind)', originNote: 'Headless 6×3 grid × 3 laws (54 flights)' },
  'batch-maxq-d1-ref': { label: 'PD sweep (kp × kd) at Max-Q, N2, with distributed aero loads D1', originNote: 'Headless 5×4-point sweep (17 states, D1=true)' },
  'param-ascent-f9-ref': { label: 'Falcon 9 Ascent — Calibrated nominal (kp=3, kd=2.5)', originNote: 'Bench default gains (Falcon 9); margins computed by the bench, worst of the simulated trajectory points. The batch-maxq-d1-ref sweep (micro-launcher) is not the source of these values' },
  'param-ascent-gen-ref': { label: 'Generic N2 — Calibrated ascent, Max-Q D1 (kp=1.3, kd=0.65)', originNote: 'Bench default gains (micro-launcher); margins computed by the bench, worst flight point' },
  'param-landing-convex-ref': { label: 'Falcon 9 Landing — Convex, free final time t_f*', originNote: 'Convex law evaluated in batch-f9-enveloppe-ref (lands up to 225 m offset with no wind; 13/18 grid cases with winds; 5/5 full returns)' },
  'param-landing-spring-ref': { label: 'Falcon 9 Landing — Closed form (ZEM/ZEV + spring)', originNote: 'Closed-form law evaluated in batch-f9-enveloppe-ref' },
  'run-f9-ascent-ref': { label: 'Reference run — 6-DOF ascent LC-39A → MECO', originNote: 'Run executed in study-f9-mission-complete with param-ascent-f9-ref' },
  'run-f9-fullreturn-ref': { label: 'Reference run — Full return, 582 km (180° flip + barge)', originNote: 'Run executed in study-f9-mission-complete with param-landing-convex-ref' },
  'study-f9-mission-complete': {
    label: 'Falcon 9 Block 5 — Full mission (Ascent + Barge return)',
    originNote: 'Reference case study (6-DOF ascent LC-39A -> MECO + 180° return + hoverslam)',
    description: 'Full Falcon 9 Block 5 study: 6-DOF launch up to MECO (83 km), then first-stage return to the barge (582 km) with retropropulsive shielding, transonic grid-fin loss, and a comparison of the 3 landing laws.',
  },
  'study-generique-maxq-d1': {
    label: 'Generic micro-launcher N2 — Aeroservoelastic Max-Q study (D1 + Notch)',
    originNote: 'Reference N2/N3 case study (6-section distributed aero loads D1, 5th-order EMA, 3.6 Hz notch)',
    description: 'Aeroservoelastic study of the generic 18.5 t micro-launcher at Max-Q: PD synthesis + biquad notch on 17 coupled states with distributed aero loads D1 and C4 validation (margins ↔ time domain).',
  },
  'veh-falcon9-b5': { originNote: 'data/vehicles/falcon9.json (official spacex.com + internal hypotheses)', label: 'Falcon 9 Block 5 (549 t)' },
  'veh-generique-n2': { label: 'Generic launcher N2 (18.5 t)', originNote: 'data/vehicles/generique.json + Python 0D table' },
};

/** Version affichable d'un artefact de référence : textes anglais si la langue est 'en' (les données ne sont pas modifiées). */
export function localizeArtifact(n: ArtifactNode): ArtifactNode {
  if (getLang() !== 'en') return n;
  const t = EN[n.id];
  if (!t) return n;
  const out: any = { ...n };
  if (t.label !== undefined) out.label = t.label;
  if (t.originNote !== undefined) out.provenance = { ...n.provenance, originNote: t.originNote };
  if (t.description !== undefined && (n as any).study) out.study = { ...(n as any).study, description: t.description };
  return out as ArtifactNode;
}
