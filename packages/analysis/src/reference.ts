import { tr } from '@projetfusee/specs';
/**
 * Outils headless de comparaison de trajectoires et d'enveloppes de référence (S1–S5 et NASA).
 * Zéro dépendance DOM ou Node.js.
 */

export interface CsvTable {
  readonly headers: readonly string[];
  readonly rows: readonly Record<string, number>[];
}

/** Parse un CSV numérique simple (en-tête + lignes flottantes). */
export function parseNumericCsv(text: string): CsvTable {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    throw new Error(tr('CSV invalide : au moins 2 lignes attendues (en-tête + données)', 'Invalid CSV: at least 2 lines expected (header + data)'));
  }
  const headers = lines[0]!.split(',').map((h) => h.trim());
  const rows: Record<string, number>[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const parts = lines[i]!.split(',');
    const rec: Record<string, number> = {};
    for (let j = 0; j < headers.length; j += 1) {
      rec[headers[j]!] = Number(parts[j]);
    }
    rows.push(rec);
  }
  return { headers, rows };
}

export interface SeriesErrorStats {
  readonly maxAbsError: number;
  readonly maxRelError: number;
  readonly worstTimeS: number;
}

export function computeSeriesError(
  times: readonly number[],
  simulated: readonly number[],
  reference: readonly number[],
  relFloor = 1.0,
): SeriesErrorStats {
  if (simulated.length !== reference.length || simulated.length !== times.length) {
    throw new Error(tr('Tailles de séries incohérentes pour comparaison', 'Inconsistent series sizes for comparison'));
  }
  let maxAbs = 0.0;
  let maxRel = 0.0;
  let worstT = 0.0;
  for (let i = 0; i < simulated.length; i += 1) {
    const err = Math.abs(simulated[i]! - reference[i]!);
    const rel = err / Math.max(Math.abs(reference[i]!), relFloor);
    if (err > maxAbs) {
      maxAbs = err;
      worstT = times[i]!;
    }
    if (rel > maxRel) {
      maxRel = rel;
    }
  }
  return { maxAbsError: maxAbs, maxRelError: maxRel, worstTimeS: worstT };
}

export interface NasaEnvelopePoint {
  readonly t_s: number;
  readonly [key: string]:
    | number
    | { readonly mean: number; readonly min: number; readonly max: number; readonly spread: number };
}

export interface NasaEnvelopeFile {
  readonly case_id: string;
  readonly title: string;
  readonly source?: { readonly tools_present?: readonly string[]; readonly archive_sha256?: string; readonly url?: string };
  readonly max_consensus_spread_over_trajectory: Record<string, number>;
  readonly envelope_series: readonly NasaEnvelopePoint[];
}

export interface EnvelopeCheckResult {
  readonly maxAbsVsMean: number;
  readonly maxExcessOutsideEnvelope: number;
  readonly worstTimeS: number;
}

/**
 * Compare une série simulée contre une enveloppe multi-simulateurs NASA [min, max] et sa moyenne.
 */
export function checkSeriesAgainstNasaEnvelope(
  simulated: readonly number[],
  envelope: readonly NasaEnvelopePoint[],
  field: string,
): EnvelopeCheckResult {
  if (simulated.length !== envelope.length) {
    throw new Error(tr(`Longueur simulée (${simulated.length}) != enveloppe NASA (${envelope.length})`, `Simulated length (${simulated.length}) != NASA envelope (${envelope.length})`));
  }
  let maxAbsMean = 0.0;
  let maxExcess = 0.0;
  let worstT = 0.0;
  for (let i = 0; i < simulated.length; i += 1) {
    const pt = envelope[i]!;
    const band = pt[field];
    if (!band || typeof band === 'number') {
      throw new Error(tr(`Champ '${field}' absent de l'enveloppe NASA à t=${pt.t_s}`, `Field '${field}' missing from the NASA envelope at t=${pt.t_s}`));
    }
    const v = simulated[i]!;
    const absMean = Math.abs(v - band.mean);
    const excess = v < band.min ? band.min - v : v > band.max ? v - band.max : 0.0;
    if (absMean > maxAbsMean) {
      maxAbsMean = absMean;
      worstT = pt.t_s;
    }
    if (excess > maxExcess) {
      maxExcess = excess;
    }
  }
  return {
    maxAbsVsMean: maxAbsMean,
    maxExcessOutsideEnvelope: maxExcess,
    worstTimeS: worstT,
  };
}
