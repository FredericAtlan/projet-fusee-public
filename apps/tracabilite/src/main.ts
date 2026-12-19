import { tr, getLang, validateArtifactGraph, type ArtifactKind, type ArtifactNode } from '@projetfusee/specs';
import {
  downloadArtifactsJson,
  importArtifactsFromText,
  loadArtifacts,
} from '../../shared/artifacts_client.js';
import { statusLabel } from '../../shared/artifacts_i18n.js';
import { mountHeaderMusicPlayer } from '../../shared/music_player.js';

mountHeaderMusicPlayer();

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const KIND_COLOR: Record<ArtifactKind, string> = {
  vehicle: '#a78bfa',
  study_case: '#f472b6',
  batch_campaign: '#38bdf8',
  param_set: '#34d399',
  sim_run: '#fbbf24',
};

const KIND_LABEL: Record<ArtifactKind, string> = {
  vehicle: tr('VÉHICULE', 'VEHICLE'),
  study_case: tr('CAS D’ÉTUDE', 'CASE STUDY'),
  batch_campaign: tr('BATCH', 'BATCH'),
  param_set: tr('PARAMÈTRES', 'PARAMETERS'),
  sim_run: tr('RUN SIMU', 'SIM RUN'),
};

const STATUS_CLASS: Record<string, string> = {
  verified: 'ok',
  pass: 'ok',
  warn: 'warn',
  fail: 'err',
  draft: '',
};

let nodes: ArtifactNode[] = [];
let selectedId: string | null = null;
let lineageOnly = false;
/** Les paramètres d'URL (?focus=, ?lineageOnly=1) ne s'appliquent qu'au premier chargement, pas à « Actualiser ». */
let urlParamsApplied = false;

function escapeHtml(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

function selectNode(n: ArtifactNode): void {
  selectedId = n.id;
  renderDag();
  renderInspector(n);
  // Après le nouveau rendu, le focus clavier reste sur le nœud choisi.
  document.querySelector<SVGGElement>(`.dag-node[data-id="${CSS.escape(n.id)}"]`)?.focus();
}

function collectLineage(targetId: string): Set<string> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const related = new Set<string>([targetId]);

  // Ancêtres
  const upQueue = [targetId];
  while (upQueue.length > 0) {
    const cur = byId.get(upQueue.pop()!);
    if (!cur) continue;
    for (const pid of cur.parentIds) {
      if (!related.has(pid)) {
        related.add(pid);
        upQueue.push(pid);
      }
    }
  }

  // Descendants
  const downQueue = [targetId];
  while (downQueue.length > 0) {
    const cid = downQueue.pop()!;
    for (const n of nodes) {
      if (n.parentIds.includes(cid) && !related.has(n.id)) {
        related.add(n.id);
        downQueue.push(n.id);
      }
    }
  }

  return related;
}

function renderDag(): void {
  const svg = document.getElementById('dag-svg') as unknown as SVGSVGElement;
  const check = validateArtifactGraph(nodes);
  const badge = el('dag-badge');
  badge.className = `badge ${check.ok ? 'ok' : 'err'}`;
  badge.textContent = check.ok
    ? tr(`DAG VALIDE (${check.nodeCount} nœuds, ${check.edgeCount} liens)`, `DAG VALID (${check.nodeCount} nodes, ${check.edgeCount} links)`)
    : tr(`DAG ERREUR (${check.issues.length})`, `DAG ERROR (${check.issues.length})`);
  badge.title = check.ok ? '' : check.issues.slice(0, 8).join('\n');

  const lineage = selectedId ? collectLineage(selectedId) : null;
  const visibleNodes = lineageOnly && lineage ? nodes.filter((n) => lineage.has(n.id)) : nodes;

  // Groupement par colonne (profondeur topologique)
  const cols = new Map<number, ArtifactNode[]>();
  let maxDepth = 0;
  for (const n of visibleNodes) {
    const d = check.depths[n.id] ?? 0;
    if (d > maxDepth) maxDepth = d;
    if (!cols.has(d)) cols.set(d, []);
    cols.get(d)!.push(n);
  }

  const colWidth = 275;
  const nodeW = 222;
  const nodeH = 74;
  const rowGap = 24;
  const padX = 36;
  const padY = 44;

  let maxRows = 1;
  for (const list of cols.values()) {
    list.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
    if (list.length > maxRows) maxRows = list.length;
  }

  const totalW = Math.max(960, (maxDepth + 1) * colWidth + padX * 2);
  const totalH = Math.max(540, maxRows * (nodeH + rowGap) + padY * 2);
  svg.setAttribute('width', '100%');
  svg.removeAttribute('height');
  svg.setAttribute('viewBox', `0 0 ${totalW} ${totalH}`);
  svg.setAttribute('preserveAspectRatio', 'xMinYMid meet');

  const pos = new Map<string, { x: number; y: number }>();
  for (let d = 0; d <= maxDepth; d += 1) {
    const list = cols.get(d) ?? [];
    const colH = list.length * nodeH + Math.max(0, list.length - 1) * rowGap;
    const startY = Math.max(padY, (totalH - colH) / 2);
    list.forEach((n, idx) => {
      pos.set(n.id, {
        x: padX + d * colWidth,
        y: startY + idx * (nodeH + rowGap),
      });
    });
  }

  const ns = 'http://www.w3.org/2000/svg';
  svg.innerHTML = '';

  // Defs flèche
  const defs = document.createElementNS(ns, 'defs');
  defs.innerHTML = `
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569" />
    </marker>
    <marker id="arrow-hl" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
    </marker>
  `;
  svg.appendChild(defs);

  // En-têtes de colonnes
  const colTitles = [tr('Véhicules', 'Vehicles'), tr('Cas d’études', 'Case studies'), tr('Précalculs Batch', 'Batch precomputations'), tr('Paramètres', 'Parameters'), tr('Révisions / Runs', 'Revisions / Runs')];
  for (let d = 0; d <= maxDepth; d += 1) {
    const txt = document.createElementNS(ns, 'text');
    txt.setAttribute('x', String(padX + d * colWidth + nodeW / 2));
    txt.setAttribute('y', '24');
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('fill', '#64748b');
    txt.setAttribute('font-size', '11');
    txt.setAttribute('font-family', 'monospace');
    txt.textContent = (colTitles[d] ?? tr(`Niveau ${d}`, `Level ${d}`)).toUpperCase();
    svg.appendChild(txt);
  }

  // Arêtes orientées (parent -> enfant)
  for (const child of visibleNodes) {
    const cPos = pos.get(child.id);
    if (!cPos) continue;
    for (const pid of child.parentIds) {
      const pPos = pos.get(pid);
      if (!pPos) continue;
      const x1 = pPos.x + nodeW;
      const y1 = pPos.y + nodeH / 2;
      const x2 = cPos.x;
      const y2 = cPos.y + nodeH / 2;
      const cx = (x1 + x2) / 2;
      const path = document.createElementNS(ns, 'path');
      const isHl = lineage !== null && lineage.has(child.id) && lineage.has(pid);
      const isDim = lineage !== null && !isHl;
      path.setAttribute('d', `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', isHl ? '#38bdf8' : '#475569');
      path.setAttribute('stroke-width', isHl ? '2.4' : '1.4');
      path.setAttribute('marker-end', isHl ? 'url(#arrow-hl)' : 'url(#arrow)');
      path.setAttribute('class', `dag-edge ${isHl ? 'hl' : ''} ${isDim ? 'dim' : ''}`);
      svg.appendChild(path);
    }
  }

  // Nœuds
  for (const n of visibleNodes) {
    const p = pos.get(n.id);
    if (!p) continue;
    const g = document.createElementNS(ns, 'g');
    const isSel = n.id === selectedId;
    const isDim = lineage !== null && !lineage.has(n.id);
    g.setAttribute('class', `dag-node ${isDim ? 'dim' : ''}`);
    g.setAttribute('transform', `translate(${p.x}, ${p.y})`);
    g.dataset.id = n.id;
    // Accessible au clavier : Tab pour parcourir, Entrée ou Espace pour sélectionner.
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', `${KIND_LABEL[n.kind]} · ${statusLabel(n.status)} · ${n.label} (${n.id})`);
    if (isSel) g.setAttribute('aria-pressed', 'true');
    const tip = document.createElementNS(ns, 'title');
    tip.textContent = `${n.label}\n${n.id}`;
    g.appendChild(tip);

    const accent = KIND_COLOR[n.kind];
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('width', String(nodeW));
    rect.setAttribute('height', String(nodeH));
    rect.setAttribute('rx', '8');
    rect.setAttribute('fill', isSel ? '#1a2d4a' : '#111a2c');
    rect.setAttribute('stroke', accent);
    rect.setAttribute('stroke-width', isSel ? '2.6' : '1.3');
    g.appendChild(rect);

    const bar = document.createElementNS(ns, 'rect');
    bar.setAttribute('width', '5');
    bar.setAttribute('height', String(nodeH));
    bar.setAttribute('rx', '2');
    bar.setAttribute('fill', accent);
    g.appendChild(bar);

    const tag = document.createElementNS(ns, 'text');
    tag.setAttribute('x', '13');
    tag.setAttribute('y', '17');
    tag.setAttribute('fill', accent);
    tag.setAttribute('font-size', '9.5');
    tag.setAttribute('font-family', 'monospace');
    tag.setAttribute('font-weight', '700');
    tag.textContent = `${KIND_LABEL[n.kind]} · ${statusLabel(n.status)}`;
    g.appendChild(tag);

    const title = document.createElementNS(ns, 'text');
    title.setAttribute('x', '13');
    title.setAttribute('y', '37');
    title.setAttribute('fill', '#e6edf7');
    title.setAttribute('font-size', '11.5');
    title.setAttribute('font-family', 'sans-serif');
    title.setAttribute('font-weight', '600');
    title.textContent = n.label.length > 30 ? `${n.label.slice(0, 29)}…` : n.label;
    g.appendChild(title);

    const sub = document.createElementNS(ns, 'text');
    sub.setAttribute('x', '13');
    sub.setAttribute('y', '56');
    sub.setAttribute('fill', '#8ea1be');
    sub.setAttribute('font-size', '9.5');
    sub.setAttribute('font-family', 'monospace');
    sub.textContent = n.id.length > 32 ? `${n.id.slice(0, 31)}…` : n.id;
    g.appendChild(sub);

    g.addEventListener('click', () => selectNode(n));
    g.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectNode(n);
      }
    });
    svg.appendChild(g);
  }
}

function renderInspector(n: ArtifactNode): void {
  el('ins-title').textContent = n.label;
  el('ins-badges').innerHTML =
    `<span class="badge">${KIND_LABEL[n.kind]}</span>` +
    `<span class="badge ${STATUS_CLASS[n.status] ?? ''}">${escapeHtml(statusLabel(n.status))}</span>` +
    `<span class="badge" title="${tr('Origine (createdBy)', 'Origin (createdBy)')}">${escapeHtml(n.provenance?.createdBy ?? '?')}</span>`;
  const created = new Date(n.provenance?.createdAtIso ?? '');
  const createdTxt = Number.isNaN(created.getTime()) ? tr('date inconnue', 'unknown date') : created.toLocaleString(getLang() === 'en' ? 'en-US' : 'fr-FR');
  el('ins-origin').textContent = `${n.provenance?.originNote ?? ''} — ${createdTxt}`;

  const actions = el('ins-actions');
  actions.innerHTML = '';
  if (n.kind === 'study_case') {
    const a = document.createElement('a');
    a.href = `../etude/index.html?study=${encodeURIComponent(n.id)}`;
    a.innerHTML = `<button class="primary">${tr("Rejouer ce cas d'étude (2a → 2d) →", 'Replay this case study (2a → 2d) →')}</button>`;
    actions.appendChild(a);
  }
  const paramIdToLoad =
    n.kind === 'param_set'
      ? n.id
      : n.kind === 'sim_run'
        ? n.parentIds.find((pid) => nodes.some((x) => x.id === pid && x.kind === 'param_set'))
        : undefined;
  const relatedStudyId =
    n.kind === 'study_case'
      ? n.id
      : n.parentIds.find((pid) => nodes.some((x) => x.id === pid && x.kind === 'study_case')) ??
        nodes.find((x) => x.kind === 'study_case' && x.vehicleId === n.vehicleId)?.id;

  if (paramIdToLoad) {
    const a = document.createElement('a');
    const qs = new URLSearchParams({ paramSet: paramIdToLoad, step: '2d' });
    if (relatedStudyId) qs.set('study', relatedStudyId);
    a.href = `../etude/index.html?${qs.toString()}`;
    a.innerHTML = `<button class="primary">${tr('Ouvrir en Simulation (2d) →', 'Open in Simulation (2d) →')}</button>`;
    actions.appendChild(a);
  }

  const metricRows = Object.entries(n.metrics ?? {}).map(
    ([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`,
  );
  if (n.parentIds.length > 0) {
    metricRows.unshift(`<tr><td>parentIds</td><td>${escapeHtml(n.parentIds.join(', '))}</td></tr>`);
  }
  if (metricRows.length === 0) {
    metricRows.push(`<tr><td colspan="2" class="muted">${tr('Aucune métrique', 'No metrics')}</td></tr>`);
  }
  el('ins-metrics').innerHTML = `<tbody>${metricRows.join('')}</tbody>`;
  el('ins-json').textContent = JSON.stringify(n, null, 2);
}

async function refresh(): Promise<void> {
  const loaded = await loadArtifacts();
  nodes = loaded.artifacts;
  el('storage-badge').textContent = loaded.storage === 'disk' ? tr('DISQUE data/artifacts/', 'DISK data/artifacts/') : 'LOCALSTORAGE';

  const qp = new URLSearchParams(window.location.search);
  const urlFocus = urlParamsApplied ? null : qp.get('focus');
  if (!urlParamsApplied && qp.get('lineageOnly') === '1') {
    lineageOnly = true;
    el<HTMLInputElement>('in-lineage-only').checked = true;
  }
  urlParamsApplied = true;
  if (urlFocus && nodes.some((n) => n.id === urlFocus)) {
    selectedId = urlFocus;
  } else if (!selectedId || !nodes.some((n) => n.id === selectedId)) {
    selectedId = nodes.find((n) => n.kind === 'study_case')?.id ?? nodes[0]?.id ?? null;
  }

  renderDag();
  const sel = nodes.find((n) => n.id === selectedId);
  if (sel) renderInspector(sel);
}

el<HTMLInputElement>('in-lineage-only').addEventListener('change', (ev) => {
  lineageOnly = (ev.target as HTMLInputElement).checked;
  renderDag();
});

el('btn-refresh').addEventListener('click', () => void refresh());
el('btn-export').addEventListener('click', () => downloadArtifactsJson(nodes));
el<HTMLInputElement>('in-import').addEventListener('change', async (ev) => {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const res = await importArtifactsFromText(await file.text());
    await refresh();
    window.alert(tr(`${res.count} artefact(s) importé(s).`, `${res.count} artifact(s) imported.`));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    window.alert(tr(`Import impossible\u00a0: ${msg}`, `Import failed: ${msg}`));
  } finally {
    // Permet de réimporter le même fichier après correction.
    input.value = '';
  }
});

void refresh();
