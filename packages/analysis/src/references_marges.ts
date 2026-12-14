/**
 * Référence INDÉPENDANTE de l'extraction des marges (fiche 64) : la boucle fermée (plante couplée à 5 degrés de liberté, actionneur d'ordre 5, coupe-bande continu, loi PD
 * sur la mesure du capteur) est intégrée en TEMPS par RK4, avec un gain multiplicatif k et un retard pur τ, puis on regarde si les oscillations croissent ou décroissent.
 * Elle utilise les fonctions de la plante (CoupledFlexibleRocket.accelerations, EmaActuator5thOrder.rhs, BiquadNotchFilter) mais NI linearizePlant15, NI les marges.
 * Les modules du noyau sont injectés par l'appelant pour que ce fichier n'importe rien.
 */
export interface LoopPieces {
  accelerations: (q: Float64Array, qd: Float64Array, beta: number, betaDdot: number, out: Float64Array) => void;
  imu: (q: Float64Array, qd: Float64Array) => [number, number];
  emaRhs: (x: Float64Array, betaCmd: number, out: Float64Array) => number;
  notch: (z1: number, z2: number, u: number, outDz: Float64Array) => number;
}

/** Simule la boucle fermée pendant tEnd secondes ; renvoie les mesures |θ_capteur| échantillonnées (pour juger de la croissance). */
export function simulateLoop(p: LoopPieces, kp: number, kd: number, k: number, delayS: number, tEnd: number, dt: number, theta0 = 1e-4, etaInit: readonly [number, number] = [0, 0]): { t: number[]; amp: number[]; flex: number[] } {
  // états : q(5) qd(5) ema(5) z(2)
  const n = 17;
  let x = new Float64Array(n);
  x[1] = theta0; // tangage initial
  x[3] = etaInit[0]; // excitation initiale du mode de flexion 1
  x[4] = etaInit[1]; // et/ou du mode de flexion 2 (un mode instable non excité resterait invisible dans la durée de l'essai)
  const nDelay = Math.max(0, Math.round(delayS / dt));
  const buf = new Float64Array(nDelay + 1);
  const qdd = new Float64Array(5);
  const emaOut = new Float64Array(5);
  const nz = new Float64Array(2);
  const deriv = (xs: Float64Array, betaCmd: number): Float64Array => {
    const d = new Float64Array(n);
    const q = xs.subarray(0, 5);
    const qd = xs.subarray(5, 10);
    const ema = xs.subarray(10, 15);
    const betaDdot = p.emaRhs(ema, betaCmd, emaOut);
    p.accelerations(q, qd, ema[0]!, betaDdot, qdd);
    for (let i = 0; i < 5; i += 1) {
      d[i] = qd[i]!;
      d[5 + i] = qdd[i]!;
      d[10 + i] = emaOut[i]!;
    }
    return d;
  };
  const command = (xs: Float64Array): { cmd: number; dz: [number, number] } => {
    const [th, qg] = p.imu(xs.subarray(0, 5), xs.subarray(5, 10));
    const u = k * (kp * th + kd * qg);
    const y = p.notch(xs[15]!, xs[16]!, u, nz);
    return { cmd: y, dz: [nz[0]!, nz[1]!] };
  };
  const flexPart = (xs: Float64Array) => Math.abs(p.imu(xs.subarray(0, 5), xs.subarray(5, 10))[0] - xs[1]!);
  const out = { t: [0], amp: [Math.abs(p.imu(x.subarray(0, 5), x.subarray(5, 10))[0])], flex: [flexPart(x)] };
  const steps = Math.round(tEnd / dt);
  let ptr = 0;
  for (let s = 0; s < steps; s += 1) {
    // consigne retardée : la valeur calculée il y a nDelay pas
    const c = command(x);
    buf[ptr] = c.cmd;
    const delayed = nDelay === 0 ? c.cmd : buf[(ptr - nDelay + buf.length) % buf.length]!;
    ptr = (ptr + 1) % buf.length;
    const f1 = (xs: Float64Array): Float64Array => { const d = deriv(xs, delayed); const cc = command(xs); d[15] = cc.dz[0]; d[16] = cc.dz[1]; return d; };
    const k1 = f1(x);
    const x2 = x.map((v, i) => v + 0.5 * dt * k1[i]!);
    const k2 = f1(x2);
    const x3 = x.map((v, i) => v + 0.5 * dt * k2[i]!);
    const k3 = f1(x3);
    const x4 = x.map((v, i) => v + dt * k3[i]!);
    const k4 = f1(x4);
    x = x.map((v, i) => v + (dt / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!));
    if ((s + 1) % 20 === 0) {
      out.t.push((s + 1) * dt);
      out.amp.push(Math.abs(p.imu(x.subarray(0, 5), x.subarray(5, 10))[0]));
      out.flex.push(flexPart(x));
    }
  }
  return out;
}

/** Facteur de croissance de l'enveloppe entre deux fenêtres : max sur le dernier quart / max sur le troisième quart. > 1 : instable. */
export function growthRatio(amp: readonly number[]): number {
  const n = amp.length;
  const w = Math.floor(n / 4);
  const a = Math.max(...amp.slice(n - 2 * w, n - w));
  const b = Math.max(...amp.slice(n - w));
  return b / Math.max(a, 1e-300);
}

/** Pente (s⁻¹) du logarithme de l'enveloppe sur la seconde moitié de l'enregistrement, par régression sur les maxima de fenêtres glissantes d'une seconde. */
export function envelopeSlope(t: readonly number[], amp: readonly number[], windowS = 1.0): number {
  const pts: { x: number; y: number }[] = [];
  const t0 = t[t.length - 1]! / 2;
  let i = 0;
  while (i < t.length && t[i]! < t0) i += 1;
  while (i < t.length) {
    let mx = 0;
    const tw = t[i]!;
    let j = i;
    while (j < t.length && t[j]! < tw + windowS) { mx = Math.max(mx, amp[j]!); j += 1; }
    if (mx > 0) pts.push({ x: tw + windowS / 2, y: Math.log(mx) });
    i = j;
  }
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p.x, 0) / n;
  const my = pts.reduce((a, p) => a + p.y, 0) / n;
  const sxy = pts.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0);
  const sxx = pts.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  return sxy / sxx;
}
