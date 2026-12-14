/*
 * Fenêtre régulateur — modèle et analyses (prototype).
 *
 * Modèle SIMPLIFIÉ et ILLUSTRATIF du pilotage en tangage d'un lanceur pendant l'ascension :
 *   - écarts autour de la trajectoire nominale (θ = écart d'attitude, pas l'attitude absolue) ;
 *   - corps rigide aérodynamiquement instable (μα) piloté par la tuyère (μc) ;
 *   - un mode de flexion vu par la centrale inertielle (pente modale σ) ;
 *   - actionneur du 2e ordre avec butée et vitesse max ; retard pur ;
 *   - régulateur PID + filtre notch, gains programmés selon le temps de vol.
 * Pas de dérive latérale, pas de ballottement, pas de Tail-Wags-Dog.
 * Toutes les valeurs numériques sont des HYPOTHÈSES d'ordre de grandeur, non sourcées : ce n'est pas Falcon 9.
 *
 * Utilisable dans le navigateur (window.RegModele) et dans Node (module.exports) pour les tests.
 */
(function (racine) {
  'use strict';
  const DEG = Math.PI / 180;

  // ---------------------------------------------------------------- paramètres par défaut
  function parametresParDefaut() {
    const tp = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90];
    const P = {
      // Profil de vol nominal (hypothèses) : pression dynamique, vitesse, efficacité tuyère, fréquence de flexion.
      profil: {
        t: tp.slice(),
        q: [0, 1.5, 6, 13, 21, 28, 31, 27, 19, 11],          // kPa
        V: [0, 60, 140, 230, 320, 410, 490, 580, 680, 800],  // m/s
        muC: [3.0, 3.2, 3.5, 3.8, 4.2, 4.6, 5.1, 5.6, 6.2, 6.9], // s⁻² (couple tuyère / inertie)
        fFlex: [2.4, 2.5, 2.6, 2.7, 2.85, 3.0, 3.15, 3.3, 3.5, 3.7] // Hz
      },
      kAlpha: 0.06,          // μα = kAlpha · q  (s⁻² par kPa) : instabilité aérodynamique
      // « Fusée réelle » vs modèle nominal : facteurs d'écart (robustesse). Le régulateur ne les connaît pas.
      ecart: { muA: 1.0, muC: 1.0, fFlex: 1.0 },
      flex: { zeta: 0.01, gain: 0.06, sigma: 0.5 },  // amortissement, flexion statique par rad de tuyère, pente modale IMU
      act: { fa: 6.0, zeta: 0.7, deltaMax: 6.0, vitMax: 20.0, butee: true }, // Hz, -, deg, deg/s
      retard: { tau: 0.030 },                          // s
      notch: { on: true, suivi: true, f0: 3.0, zn: 0.02, zd: 0.5 },
      pid: {
        mode: 'programme',   // 'programme' (table selon t) ou 'fixe' (valeur de la table à tFixe)
        tFixe: 0,
        integrale: true,
        multKp: 1.0, multKd: 1.0, multKi: 1.0,
        table: { t: tp.slice(), kp: [], kd: [], ki: [] },
        conception: { wn: 2.0, zeta: 0.7, ratioKi: 0.1 }
      },
      consigne: { amp: 0.0, t0: 20 },                  // échelon d'écart d'attitude (deg)
      pert: {
        rafale: { on: true, amp: 15, t0: 55, duree: 3 },   // m/s, s, s (1-cosinus)
        turb: { on: false, sigma: 2.0, L: 300, graine: 7 }, // m/s, m
        desalign: 0.0,                                      // deg (excentrement de poussée équivalent)
        bruitImu: { on: false, sigma: 0.02 }               // deg
      },
      sim: { tFin: 90, dt: 0.002, pasEnregistrement: 10 }
    };
    concevoirGains(P);
    return P;
  }

  // ---------------------------------------------------------------- utilitaires
  function interp(xs, ys, x) {
    if (x <= xs[0]) return ys[0];
    const n = xs.length;
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 1;
    while (xs[i] < x) i++;
    const r = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
    return ys[i - 1] + r * (ys[i] - ys[i - 1]);
  }
  function clamp(x, a, b) { return x < a ? a : (x > b ? b : x); }
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function gauss(rng) {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // ---------------------------------------------------------------- point de vol
  // nominal : ce que le concepteur du régulateur connaît ; reel : la fusée simulée (avec écarts).
  function pointDeVol(P, t) {
    const pr = P.profil;
    const q = interp(pr.t, pr.q, t);
    const V = interp(pr.t, pr.V, t);
    const muAn = P.kAlpha * q;
    const muCn = interp(pr.t, pr.muC, t);
    const fn = interp(pr.t, pr.fFlex, t);
    return {
      t, q, V,
      nominal: { muA: muAn, muC: muCn, wf: 2 * Math.PI * fn },
      reel: { muA: muAn * P.ecart.muA, muC: muCn * P.ecart.muC, wf: 2 * Math.PI * fn * P.ecart.fFlex }
    };
  }

  // Gains par placement de pôles sur le corps rigide nominal : s² + μc Kd s + (μc Kp − μα) = s² + 2ζωn s + ωn².
  function concevoirGains(P) {
    const c = P.pid.conception, tb = P.pid.table;
    tb.kp = []; tb.kd = []; tb.ki = [];
    for (const t of tb.t) {
      const pv = pointDeVol(P, t).nominal;
      const kp = (c.wn * c.wn + pv.muA) / pv.muC;
      tb.kp.push(+kp.toFixed(3));
      tb.kd.push(+((2 * c.zeta * c.wn) / pv.muC).toFixed(3));
      tb.ki.push(+(c.ratioKi * kp * c.wn).toFixed(3));
    }
  }

  function gainsA(P, t) {
    const tb = P.pid.table, tt = P.pid.mode === 'fixe' ? P.pid.tFixe : t;
    return {
      kp: interp(tb.t, tb.kp, tt) * P.pid.multKp,
      kd: interp(tb.t, tb.kd, tt) * P.pid.multKd,
      ki: P.pid.integrale ? interp(tb.t, tb.ki, tt) * P.pid.multKi : 0
    };
  }

  function notchW0(P, pv) {
    return P.notch.suivi ? pv.nominal.wf : 2 * Math.PI * P.notch.f0;
  }

  // ---------------------------------------------------------------- vent
  function rafale(P, t) {
    const r = P.pert.rafale;
    if (!r.on || t < r.t0 || t > r.t0 + r.duree) return 0;
    return 0.5 * r.amp * (1 - Math.cos(2 * Math.PI * (t - r.t0) / r.duree));
  }

  // ---------------------------------------------------------------- simulation temporelle (non linéaire)
  // États : θ, ω, η, η̇, β, β̇, xi (intégrale), n1, n2 (notch).
  function simuler(P) {
    const dt = P.sim.dt, nPas = Math.round(P.sim.tFin / dt), pasE = P.sim.pasEnregistrement;
    const nRet = Math.max(0, Math.round(P.retard.tau / dt));
    const tampon = new Array(nRet).fill(0);
    const rng = mulberry32(P.pert.turb.graine | 0);
    const rngImu = mulberry32((P.pert.turb.graine | 0) + 101);
    const dMax = P.act.deltaMax * DEG, vMax = P.act.vitMax * DEG;
    const dOff = P.pert.desalign * DEG;
    let x = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    let cmdRl = 0, wTurb = 0, diverge = false, tDiv = null;
    const out = { t: [], theta: [], thetaRef: [], thetaM: [], beta: [], cmd: [], cmdSat: [], eta: [], vent: [],
      alphaW: [], q: [], qAlpha: [], c: [], un: [], ud: [], err: [], satur: [], omega: [] };
    let nSat = 0;

    for (let k = 0; k <= nPas; k++) {
      const t = k * dt;
      const pv = pointDeVol(P, t);
      const g = gainsA(P, t);
      const w0 = notchW0(P, pv);
      const thetaRef = (t >= P.consigne.t0 ? P.consigne.amp : 0) * DEG;

      // vent : rafale + turbulence (Gauss-Markov, graine fixe => reproductible)
      if (P.pert.turb.on) {
        const Vt = Math.max(20, pv.V);
        const a = Math.exp(-dt * Vt / P.pert.turb.L);
        wTurb = a * wTurb + P.pert.turb.sigma * Math.sqrt(1 - a * a) * gauss(rng);
      } else wTurb = 0;
      const vent = rafale(P, t) + wTurb;
      const alphaW = Math.atan2(vent, Math.max(20, pv.V));

      // mesure IMU
      const bruit = P.pert.bruitImu.on ? P.pert.bruitImu.sigma * DEG * gauss(rngImu) : 0;
      const thetaM = x[0] + P.flex.sigma * x[2] + bruit;
      const omegaM = x[1] + P.flex.sigma * x[3];
      const err = thetaRef - thetaM;
      const c = g.kp * err + g.ki * x[6] - g.kd * omegaM;
      const un = P.notch.on ? c + 2 * (P.notch.zn - P.notch.zd) * w0 * x[8] : c;

      // retard pur (tampon), butée, limiteur de vitesse
      let ud = un;
      if (nRet > 0) { tampon.push(un); ud = tampon.shift(); }
      const uSat = P.act.butee ? clamp(ud, -dMax, dMax) : ud;
      const dRl = clamp(uSat - cmdRl, -vMax * dt, vMax * dt);
      cmdRl += dRl;
      const sature = (P.act.butee && Math.abs(ud) > dMax) || Math.abs(uSat - cmdRl) > 1e-9;
      if (sature) nSat++;

      if (k % pasE === 0) {
        out.t.push(t); out.theta.push(x[0] / DEG); out.thetaRef.push(thetaRef / DEG); out.thetaM.push(thetaM / DEG);
        out.beta.push(x[4] / DEG); out.cmd.push(ud / DEG); out.cmdSat.push(cmdRl / DEG); out.eta.push(x[2] / DEG);
        out.vent.push(vent); out.alphaW.push(alphaW / DEG); out.q.push(pv.q);
        out.qAlpha.push(pv.q * Math.abs(x[0] + alphaW) / DEG); out.c.push(c / DEG); out.un.push(un / DEG);
        out.ud.push(ud / DEG); out.err.push(err / DEG); out.satur.push(sature ? 1 : 0); out.omega.push(x[1] / DEG);
      }
      if (Math.abs(x[0]) > 30 * DEG || !isFinite(x[0])) { diverge = true; tDiv = t; break; }
      if (k === nPas) break;

      // anti-emballement de l'intégrale : gelée quand la commande est saturée dans le sens de l'erreur
      const gelIntegrale = sature && Math.sign(err) === Math.sign(ud);
      const re = pv.reel, wa = 2 * Math.PI * P.act.fa, za = P.act.zeta, zf = P.flex.zeta, gf = P.flex.gain;
      const f = (s) => {
        const tm = s[0] + P.flex.sigma * s[2], om = s[1] + P.flex.sigma * s[3];
        const e = thetaRef - tm;
        const cc = g.kp * e + g.ki * s[6] - g.kd * om;
        return [
          s[1],
          re.muA * (s[0] + alphaW) + re.muC * (s[4] + dOff),
          s[3],
          -2 * zf * re.wf * s[3] - re.wf * re.wf * (s[2] - gf * s[4]),
          s[5],
          wa * wa * (cmdRl - s[4]) - 2 * za * wa * s[5],
          gelIntegrale ? 0 : e,
          P.notch.on ? s[8] : 0,
          P.notch.on ? (-w0 * w0 * s[7] - 2 * P.notch.zd * w0 * s[8] + cc) : 0
        ];
      };
      const k1 = f(x);
      const k2 = f(x.map((v, i) => v + 0.5 * dt * k1[i]));
      const k3 = f(x.map((v, i) => v + 0.5 * dt * k2[i]));
      const k4 = f(x.map((v, i) => v + dt * k3[i]));
      x = x.map((v, i) => v + dt / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
    }
    const absMax = (a) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    out.resume = {
      diverge, tDiv,
      thetaMax: absMax(out.theta), betaMax: absMax(out.beta), etaMax: absMax(out.eta),
      qAlphaMax: absMax(out.qAlpha), tauxSaturation: nSat / (nPas + 1)
    };
    return out;
  }

  // ---------------------------------------------------------------- modèle linéarisé (au point de vol t)
  // Butée et limiteur ignorés ; retard remplacé par un Padé d'ordre 2.
  function etatsLineaires(P) {
    const n = ['θ', 'ω', 'η', 'η̇', 'β', 'β̇'];
    if (P.pid.integrale) n.push('∫e');
    if (P.notch.on) n.push('notch₁', 'notch₂');
    if (P.retard.tau > 1e-6) n.push('retard₁', 'retard₂');
    return n;
  }

  function matriceBoucleFermee(P, t) {
    const noms = etatsLineaires(P), N = noms.length, ix = {};
    noms.forEach((s, i) => { ix[s] = i; });
    const pv = pointDeVol(P, t), re = pv.reel, g = gainsA(P, t), w0 = notchW0(P, pv);
    const wa = 2 * Math.PI * P.act.fa, za = P.act.zeta, zf = P.flex.zeta, gf = P.flex.gain, tau = P.retard.tau;
    const deriv = (s) => {
      const d = new Array(N).fill(0);
      const tm = s[0] + P.flex.sigma * s[2], om = s[1] + P.flex.sigma * s[3];
      const xi = P.pid.integrale ? s[ix['∫e']] : 0;
      const c = -g.kp * tm + g.ki * xi - g.kd * om;
      let un = c;
      if (P.notch.on) {
        const n1 = s[ix['notch₁']], n2 = s[ix['notch₂']];
        d[ix['notch₁']] = n2;
        d[ix['notch₂']] = -w0 * w0 * n1 - 2 * P.notch.zd * w0 * n2 + c;
        un = c + 2 * (P.notch.zn - P.notch.zd) * w0 * n2;
      }
      let u = un;
      if (tau > 1e-6) {
        const d1 = s[ix['retard₁']], d2 = s[ix['retard₂']];
        d[ix['retard₁']] = d2;
        d[ix['retard₂']] = -(12 / (tau * tau)) * d1 - (6 / tau) * d2 + un;
        u = un - (12 / tau) * d2;
      }
      d[0] = s[1];
      d[1] = re.muA * s[0] + re.muC * s[4];
      d[2] = s[3];
      d[3] = -2 * zf * re.wf * s[3] - re.wf * re.wf * (s[2] - gf * s[4]);
      d[4] = s[5];
      d[5] = wa * wa * (u - s[4]) - 2 * za * wa * s[5];
      if (P.pid.integrale) d[ix['∫e']] = -tm;
      return d;
    };
    const A = [];
    for (let i = 0; i < N; i++) A.push(new Array(N).fill(0));
    for (let j = 0; j < N; j++) {
      const e = new Array(N).fill(0); e[j] = 1;
      const col = deriv(e);
      for (let i = 0; i < N; i++) A[i][j] = col[i];
    }
    return { A, noms };
  }

  // ---------------------------------------------------------------- valeurs propres (équilibrage + Hessenberg + QR de Francis)
  function valeursPropres(Ain) {
    const n = Ain.length;
    const a = Ain.map((r) => r.slice());
    // équilibrage
    const RADIX = 2, sqrdx = RADIX * RADIX;
    let fini = false;
    while (!fini) {
      fini = true;
      for (let i = 0; i < n; i++) {
        let r = 0, c = 0;
        for (let j = 0; j < n; j++) if (j !== i) { c += Math.abs(a[j][i]); r += Math.abs(a[i][j]); }
        if (c !== 0 && r !== 0) {
          let g = r / RADIX, f = 1;
          const s = c + r;
          while (c < g) { f *= RADIX; c *= sqrdx; }
          g = r * RADIX;
          while (c > g) { f /= RADIX; c /= sqrdx; }
          if ((c + r) / f < 0.95 * s) {
            fini = false;
            g = 1 / f;
            for (let j = 0; j < n; j++) a[i][j] *= g;
            for (let j = 0; j < n; j++) a[j][i] *= f;
          }
        }
      }
    }
    // réduction de Hessenberg (élimination avec pivot)
    for (let m = 1; m < n - 1; m++) {
      let x = 0, i = m;
      for (let j = m; j < n; j++) if (Math.abs(a[j][m - 1]) > Math.abs(x)) { x = a[j][m - 1]; i = j; }
      if (i !== m) {
        for (let j = m - 1; j < n; j++) { const y = a[i][j]; a[i][j] = a[m][j]; a[m][j] = y; }
        for (let j = 0; j < n; j++) { const y = a[j][i]; a[j][i] = a[j][m]; a[j][m] = y; }
      }
      if (x !== 0) {
        for (i = m + 1; i < n; i++) {
          let y = a[i][m - 1];
          if (y !== 0) {
            y /= x; a[i][m - 1] = y;
            for (let j = m; j < n; j++) a[i][j] -= y * a[m][j];
            for (let j = 0; j < n; j++) a[j][m] += y * a[j][i];
          }
        }
      }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < i - 1; j++) a[i][j] = 0;
    // QR à double décalage (hqr)
    const wr = new Array(n).fill(0), wi = new Array(n).fill(0);
    let anorm = 0;
    for (let i = 0; i < n; i++) for (let j = Math.max(i - 1, 0); j < n; j++) anorm += Math.abs(a[i][j]);
    let nn = n - 1, t = 0;
    let p = 0, q = 0, r = 0, s = 0, w = 0, x = 0, y = 0, z = 0;
    while (nn >= 0) {
      let its = 0, l;
      do {
        for (l = nn; l >= 1; l--) {
          s = Math.abs(a[l - 1][l - 1]) + Math.abs(a[l][l]);
          if (s === 0) s = anorm;
          if (Math.abs(a[l][l - 1]) + s === s) { a[l][l - 1] = 0; break; }
        }
        x = a[nn][nn];
        if (l === nn) {
          wr[nn] = x + t; wi[nn] = 0; nn--;
        } else {
          y = a[nn - 1][nn - 1];
          w = a[nn][nn - 1] * a[nn - 1][nn];
          if (l === nn - 1) {
            p = 0.5 * (y - x);
            q = p * p + w;
            z = Math.sqrt(Math.abs(q));
            x += t;
            if (q >= 0) {
              z = p + (p >= 0 ? Math.abs(z) : -Math.abs(z));
              wr[nn - 1] = wr[nn] = x + z;
              if (z) wr[nn] = x - w / z;
              wi[nn - 1] = wi[nn] = 0;
            } else {
              wr[nn - 1] = wr[nn] = x + p;
              wi[nn - 1] = -(wi[nn] = z);
            }
            nn -= 2;
          } else {
            if (its === 60) throw new Error('valeursPropres : pas de convergence');
            if (its === 10 || its === 20) {
              t += x;
              for (let i = 0; i <= nn; i++) a[i][i] -= x;
              s = Math.abs(a[nn][nn - 1]) + Math.abs(a[nn - 1][nn - 2]);
              y = x = 0.75 * s;
              w = -0.4375 * s * s;
            }
            ++its;
            let m;
            for (m = nn - 2; m >= l; m--) {
              z = a[m][m];
              r = x - z;
              s = y - z;
              p = (r * s - w) / a[m + 1][m] + a[m][m + 1];
              q = a[m + 1][m + 1] - z - r - s;
              r = a[m + 2][m + 1];
              s = Math.abs(p) + Math.abs(q) + Math.abs(r);
              p /= s; q /= s; r /= s;
              if (m === l) break;
              const u = Math.abs(a[m][m - 1]) * (Math.abs(q) + Math.abs(r));
              const v = Math.abs(p) * (Math.abs(a[m - 1][m - 1]) + Math.abs(z) + Math.abs(a[m + 1][m + 1]));
              if (u + v === v) break;
            }
            for (let i = m + 2; i <= nn; i++) {
              a[i][i - 2] = 0;
              if (i !== m + 2) a[i][i - 3] = 0;
            }
            for (let k = m; k <= nn - 1; k++) {
              if (k !== m) {
                p = a[k][k - 1];
                q = a[k + 1][k - 1];
                r = 0;
                if (k !== nn - 1) r = a[k + 2][k - 1];
                if ((x = Math.abs(p) + Math.abs(q) + Math.abs(r)) !== 0) { p /= x; q /= x; r /= x; }
              }
              const sq = Math.sqrt(p * p + q * q + r * r);
              s = p >= 0 ? sq : -sq;
              if (s !== 0) {
                if (k === m) {
                  if (l !== m) a[k][k - 1] = -a[k][k - 1];
                } else a[k][k - 1] = -s * x;
                p += s;
                x = p / s; y = q / s; z = r / s;
                q /= p; r /= p;
                for (let j = k; j <= nn; j++) {
                  p = a[k][j] + q * a[k + 1][j];
                  if (k !== nn - 1) { p += r * a[k + 2][j]; a[k + 2][j] -= p * z; }
                  a[k + 1][j] -= p * y;
                  a[k][j] -= p * x;
                }
                const mmin = nn < k + 3 ? nn : k + 3;
                for (let i = l; i <= mmin; i++) {
                  p = x * a[i][k] + y * a[i][k + 1];
                  if (k !== nn - 1) { p += z * a[i][k + 2]; a[i][k + 2] -= p * r; }
                  a[i][k + 1] -= p * q;
                  a[i][k] -= p;
                }
              }
            }
          }
        }
      } while (l < nn - 1);
    }
    const res = [];
    for (let i = 0; i < n; i++) res.push({ re: wr[i], im: wi[i] });
    return res;
  }

  function poles(P, t) {
    const { A } = matriceBoucleFermee(P, t);
    return valeursPropres(A);
  }
  function stabilite(P, t) {
    const ps = poles(P, t);
    return { poles: ps, maxRe: ps.reduce((m, p) => Math.max(m, p.re), -Infinity) };
  }

  // ---------------------------------------------------------------- réponse fréquentielle de la boucle ouverte
  // Boucle coupée à l'entrée de l'actionneur ; retard exact e^{-jωτ}.
  function cdiv(a, b) { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; }
  function cmul(a, b) { return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]; }
  function cadd(a, b) { return [a[0] + b[0], a[1] + b[1]]; }
  function csub(a, b) { return [a[0] - b[0], a[1] - b[1]]; }

  function reponsePlante(P, t, w) {
    // x = [θ, ω, η, η̇, β, β̇], entrée u ; résout (jωI − A) x = B.
    const pv = pointDeVol(P, t), re = pv.reel;
    const wa = 2 * Math.PI * P.act.fa, za = P.act.zeta, zf = P.flex.zeta, gf = P.flex.gain;
    const A = [
      [0, 1, 0, 0, 0, 0],
      [re.muA, 0, 0, 0, re.muC, 0],
      [0, 0, 0, 1, 0, 0],
      [0, 0, -re.wf * re.wf, -2 * zf * re.wf, re.wf * re.wf * gf, 0],
      [0, 0, 0, 0, 0, 1],
      [0, 0, 0, 0, -wa * wa, -2 * za * wa]
    ];
    const B = [0, 0, 0, 0, 0, wa * wa];
    const n = 6;
    const M = [];
    for (let i = 0; i < n; i++) {
      M.push([]);
      for (let j = 0; j < n; j++) M[i].push([-A[i][j], i === j ? w : 0]);
      M[i].push([B[i], 0]);
    }
    for (let c = 0; c < n; c++) {
      let piv = c, best = 0;
      for (let i = c; i < n; i++) { const m = Math.hypot(M[i][c][0], M[i][c][1]); if (m > best) { best = m; piv = i; } }
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let i = c + 1; i < n; i++) {
        const fct = cdiv(M[i][c], M[c][c]);
        for (let j = c; j <= n; j++) M[i][j] = csub(M[i][j], cmul(fct, M[c][j]));
      }
    }
    const xs = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = M[i][n];
      for (let j = i + 1; j < n; j++) s = csub(s, cmul(M[i][j], xs[j]));
      xs[i] = cdiv(s, M[i][i]);
    }
    const sg = P.flex.sigma;
    return {
      theta: cadd(xs[0], [sg * xs[2][0], sg * xs[2][1]]),
      omega: cadd(xs[1], [sg * xs[3][0], sg * xs[3][1]])
    };
  }

  function boucleOuverte(P, t, w) {
    const pv = pointDeVol(P, t), g = gainsA(P, t), w0 = notchW0(P, pv);
    const G = reponsePlante(P, t, w);
    const C = cadd(cmul([g.kp, -g.ki / w], G.theta), cmul([g.kd, 0], G.omega));
    let L = C;
    if (P.notch.on) {
      const num = [w0 * w0 - w * w, 2 * P.notch.zn * w0 * w];
      const den = [w0 * w0 - w * w, 2 * P.notch.zd * w0 * w];
      L = cmul(L, cdiv(num, den));
    }
    const ph = -w * P.retard.tau;
    return cmul(L, [Math.cos(ph), Math.sin(ph)]);
  }

  function bode(P, t, wMin = 0.1, wMax = 200, n = 500) {
    const w = [], mag = [], phase = [];
    let prev = null, offset = 0;
    for (let i = 0; i < n; i++) {
      const wi = wMin * Math.pow(wMax / wMin, i / (n - 1));
      const L = boucleOuverte(P, t, wi);
      let ph = Math.atan2(L[1], L[0]) / DEG;
      if (prev !== null) {
        while (ph + offset - prev > 180) offset -= 360;
        while (ph + offset - prev < -180) offset += 360;
      }
      ph += offset; prev = ph;
      w.push(wi); mag.push(20 * Math.log10(Math.hypot(L[0], L[1]))); phase.push(ph);
    }
    // marges
    const margesGain = [], margesPhase = [];
    for (let i = 1; i < n; i++) {
      if ((mag[i - 1] > 0) !== (mag[i] > 0)) {
        const r = mag[i - 1] / (mag[i - 1] - mag[i]);
        const wc = w[i - 1] * Math.pow(w[i] / w[i - 1], r);
        const phc = phase[i - 1] + r * (phase[i] - phase[i - 1]);
        let pm = ((phc + 180) % 360 + 360) % 360; if (pm > 180) pm -= 360;
        margesPhase.push({ w: wc, f: wc / (2 * Math.PI), marge: pm, retardMs: pm > 0 ? (pm * DEG / wc) * 1000 : 0 });
      }
      const k0 = Math.floor((phase[i - 1] + 180) / 360), k1 = Math.floor((phase[i] + 180) / 360);
      if (k0 !== k1) {
        const cible = Math.max(k0, k1) * 360 - 180;
        const r = (cible - phase[i - 1]) / (phase[i] - phase[i - 1]);
        const wc = w[i - 1] * Math.pow(w[i] / w[i - 1], r);
        const mc = mag[i - 1] + r * (mag[i] - mag[i - 1]);
        margesGain.push({ w: wc, f: wc / (2 * Math.PI), margeDb: -mc });
      }
    }
    return { w, mag, phase, margesGain, margesPhase };
  }

  // ---------------------------------------------------------------- balayages
  function copie(P) { return JSON.parse(JSON.stringify(P)); }
  function fixer(P, chemin, valeur) {
    const parts = chemin.split('.');
    let o = P;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
    o[parts[parts.length - 1]] = valeur;
  }
  function lire(P, chemin) { return chemin.split('.').reduce((o, k) => o[k], P); }

  function balayage(P, t, chemin, valeurs) {
    return valeurs.map((v) => {
      const Q = copie(P); fixer(Q, chemin, v);
      const st = stabilite(Q, t);
      return { v, poles: st.poles, maxRe: st.maxRe };
    });
  }

  const api = {
    DEG, parametresParDefaut, concevoirGains, pointDeVol, gainsA, simuler, matriceBoucleFermee, etatsLineaires,
    valeursPropres, poles, stabilite, boucleOuverte, bode, balayage, copie, fixer, lire, interp
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else racine.RegModele = api;
})(typeof window !== 'undefined' ? window : this);
