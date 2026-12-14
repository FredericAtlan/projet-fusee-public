/* Retour complet d'un premier étage « à la Falcon 9 », de la séparation à la barge. Modèle plan, Terre ronde
 * NON tournante (approximation), atmosphère exponentielle, attitude dynamique (un angle).
 *
 * Repère inertiel centré Terre (X, Y). Position angulaire α = atan2(Y, X) ; le site de lancement est en α0 = 90°
 * et l'aval (downrange) va dans le sens horaire : s = R (α0 − α).
 * Repère local en un point : e_r (vers le haut), e_d = (sin α, −cos α) (vers l'aval, comme « x » du modèle plan).
 * Attitude : ψ = angle inertiel de l'axe nez (CCW depuis +X). Inclinaison locale θ = α − ψ (positive vers l'aval),
 * même convention que plan.js. Cardan δ (convention plan.js) : poussée inertielle à l'angle ψ − δ, et
 *   ψ̈ = (T l sin δ + couple RCS / ailerons) / I,   I = m L² / 12.
 * Équations du centre de masse : r̈ = −μ r / |r|³ + (T + D + F_ailerons) / m ; ṁ = −débit.
 *
 * Phases : montee (nez en avant) → retournement (gaz froid) → attente (moteurs en avant) → rentree (3 moteurs)
 *          → descente (ailerons à grille) → atterrissage (1 moteur) → fin.
 * Valeurs : ordres de grandeur publics ou hypothèses, signalées comme telles (connaissances/27 et 28).
 * Navigateur : window.Retour ; Node : module.exports. */
(function (racine) {
  'use strict';
  const G0 = 9.80665, MU = 3.986004418e14, RT = 6371000, DEG = Math.PI / 180, A0 = 90 * DEG;

  function parametresParDefaut() {
    return {
      // --- séparation (MECO) : hypothèses dans l'ordre de grandeur d'une mission vers la barge
      hMeco: 68000, vMeco: 2250, gammaMeco: 33,   // altitude [m], vitesse [m/s], pente de la trajectoire [°]
      // --- étage
      masseSeche: 25600,   // [kg] (ordre de grandeur public 22 à 26 t)
      ergols: 16000,       // ergols restants à la séparation [kg] (hypothèse)
      L: 41, lMoteur: 15, diametre: 3.66,
      TslMoteur: 845000, TvacMoteur: 914000, ispVac: 311,   // un moteur (ordres de grandeur publics)
      ralenti: 0.57,
      cardanMax: 5,        // [°] (hypothèse)
      // --- gaz froid et ailerons à grille (hypothèses)
      forceRCS: 600,       // poussée d'un propulseur à gaz froid [N] ; deux propulseurs, bras de levier 18 m
      bras: 18,
      tRetournement: 7,    // début du retournement après la séparation [s]
      ailerons: true,      // ailerons à grille déployés après le retournement
      cAilerons: 0.04,     // efficacité latérale : a_max = cAilerons · q · A / m
      kAilerons: 0.1,      // pulsation du suivi de la trajectoire de référence par les ailerons [rad/s]
      cCoupleAilerons: 8,  // couple max des ailerons = cCoupleAilerons · q [N·m par Pa]
      // --- rallumage de rentrée
      rentree: true,
      hRentree: 60000,     // début, en descendant [m] (hypothèse)
      vFinRentree: 1500,   // fin quand la vitesse passe sous cette valeur [m/s] (hypothèse)
      moteursRentree: 3,
      // --- atterrissage (mêmes lois que plan.js)
      hAllumageMax: 10000, machAllumageMax: 1.5,   // fenêtre d'allumage final (hypothèse)
      zBascule: 150, avanceLaterale: 2,             // fin du freinage haut [m] ; marge de la ZEM/ZEV [s]
      couloir: 0.5, estimation: true, guidageLateral: true, wLat: 0.45, zetaLat: 0.9,
      inclinaisonMax: 12, inclinaisonMaxHaut: 35, zRedressement: 100, wn: 2, zeta: 0.8,
      // --- conditions et erreurs
      vent: 0,             // vent horizontal uniforme sous 15 km [m/s] (hypothèse)
      erreurCd: 0,         // traînée réelle = traînée supposée × (1 + erreurCd)
      erreurMasse: 0, erreurPoussee: 0,
      // --- critères de pose
      demiBarge: 25, vContactMax: 3, vLatMax: 2, inclContactMax: 5,   // critères de pose (hypothèses)
      dt: 0.01, tMax: 900,
      sBarge: null,        // aval de la barge [m] ; null = point de chute du vol nominal (calculé)
      ref: null            // trajectoire de référence (calculée avec la barge)
    };
  }

  const borne = (x, a, b) => Math.max(a, Math.min(b, x));
  const enroule = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  function densite(h) { return 1.225 * Math.exp(-Math.max(h, 0) / 7200); }
  function son(h) {
    if (h < 11000) return 340.3 - 0.0041 * h;
    return 295 + 0.0012 * borne(h - 20000, 0, 27000);
  }
  // Coefficient de traînée axial, moteurs en avant (HYPOTHÈSE : corps émoussé — base, jambes repliées, ailerons
  // à grille — plus traînant en supersonique qu'un fuselage lisse ; pic transsonique).
  function cd(M) {
    if (M < 0.8) return 1.0;
    if (M < 1.2) return 1.0 + (M - 0.8) / 0.4 * 0.6;
    if (M < 3) return 1.6 - (M - 1.2) / 1.8 * 0.25;
    return 1.35 - Math.min(M - 3, 3) / 3 * 0.05;
  }

  function simuler(P) {
    const dt = P.dt, A = Math.PI * P.diametre * P.diametre / 4, dmMoteur = P.TvacMoteur / (P.ispVac * G0);
    const mVraie0 = (P.masseSeche + P.ergols) * (1 + P.erreurMasse);
    const refNom = P.sBarge === null || P.sBarge === undefined ? reference(P) : null;
    const sBarge = refNom ? refNom.sChute : P.sBarge;
    const traj = P.ref ?? (refNom ? refNom.ref : null);
    // état initial
    const g0 = P.gammaMeco * DEG;
    let X = 0, Y = RT + P.hMeco;
    let VX = P.vMeco * Math.cos(g0), VY = P.vMeco * Math.sin(g0);   // à α0 = 90°, e_d = (1, 0), e_r = (0, 1)
    let psi = Math.atan2(VY, VX), om = 0, m = mVraie0;
    let t = 0, phase = 'montee', f = 0, nMot = 0, delta = 0, phi = 0, kMasse = 1, couple = 0, aileronsActifs = false;
    let ergolsBrules = 0;
    const ev = { tRetournementFin: null, tRentreeDebut: null, tRentreeFin: null, tAllumage: null, hAllumage: null,
      vAllumage: null, hArret: null, tArret: null, panneErgols: false, qMax: 0, tQMax: 0, fluxMax: 0, ergolsAtterrissage: null };
    const noms = ['t', 's', 'h', 'x', 'vd', 'vr', 'v', 'mach', 'q', 'flux', 'psi', 'th', 'inc', 'f', 'n', 'delta', 'phi',
      'm', 'rcs', 'ail', 'Dd', 'Dr', 'sd', 'sr', 'kMasse', 'ph'];
    const out = {}; for (const k of noms) out[k] = [];

    function local(X_, Y_, VX_, VY_) {
      const r = Math.hypot(X_, Y_), al = Math.atan2(Y_, X_);
      const er = [Math.cos(al), Math.sin(al)], ed = [Math.sin(al), -Math.cos(al)];
      return { r, al, h: r - RT, er, ed, vr: VX_ * er[0] + VY_ * er[1], vd: VX_ * ed[0] + VY_ * ed[1] };
    }
    function aero(L_, VX_, VY_) {   // traînée (inertielle) avec vent horizontal sous 15 km
      const w = L_.h < 15000 ? P.vent : 0;
      const ax = VX_ - w * L_.ed[0], ay = VY_ - w * L_.ed[1], n = Math.hypot(ax, ay);
      const rho = densite(L_.h), M = n / son(L_.h);
      const k = -0.5 * rho * n * cd(M) * (1 + P.erreurCd) * A;
      return { Dx: k * ax, Dy: k * ay, q: 0.5 * rho * n * n, M, n, rho };
    }
    function poussee1(h) { return P.TvacMoteur - (P.TvacMoteur - P.TslMoteur) * densite(h) / 1.225; }

    function deriv(s, c) {
      const [x, y, vx, vy, ps, w, mm] = s;
      const L_ = local(x, y, vx, vy), a = aero(L_, vx, vy);
      const T = c.f * c.n * poussee1(L_.h) * (1 + P.erreurPoussee);
      const dir = ps - c.delta;
      const r3 = L_.r * L_.r * L_.r, I = mm * P.L * P.L / 12;
      const Fx = T * Math.cos(dir) + a.Dx + c.Fl * L_.ed[0], Fy = T * Math.sin(dir) + a.Dy + c.Fl * L_.ed[1];
      return [vx, vy, -MU * x / r3 + Fx / mm, -MU * y / r3 + Fy / mm, w,
        (T * P.lMoteur * Math.sin(c.delta) + c.couple) / I, -c.f * c.n * dmMoteur];
    }

    let Fl = 0, fin = false;
    for (let k = 0; t <= P.tMax && !fin; k++) {
      const L = local(X, Y, VX, VY), a = aero(L, VX, VY);
      const I = m * P.L * P.L / 12;
      const x = sBargeOffset(L.al), z = L.h;
      const psiPro = Math.atan2(VY, VX), psiRetro = enroule(psiPro + Math.PI);
      const tauRCS = 2 * P.forceRCS * P.bras;
      const reste = P.ergols * (1 + P.erreurMasse) - ergolsBrules;
      couple = 0; delta = 0; Fl = 0; f = 0; nMot = 0; aileronsActifs = false;
      const pd = (cible, tauMax, wn, ze) => borne(I * (-wn * wn * enroule(psi - cible) - 2 * ze * wn * om), -tauMax, tauMax);

      // ------------------------------------------------ automate de phases
      if (phase === 'montee' && t >= P.tRetournement) phase = 'retournement';
      if (phase === 'retournement' && Math.abs(enroule(psi - psiRetro)) < 3 * DEG && Math.abs(om) < 0.5 * DEG) {
        phase = 'attente'; ev.tRetournementFin = t;
      }
      if (phase === 'attente' && L.vr < 0 && z <= P.hRentree) {
        if (P.rentree) { phase = 'rentree'; ev.tRentreeDebut = t; } else phase = 'descente';
      }
      if (phase === 'rentree' && (a.n <= P.vFinRentree || reste <= 0)) { phase = 'descente'; ev.tRentreeFin = t; }

      // ------------------------------------------------ commandes selon la phase
      if (phase === 'montee') couple = pd(psiPro, tauRCS, 0.3, 1);
      else if (phase === 'retournement') {
        // rotation à vitesse limitée par le gaz froid : consigne de vitesse, couple saturé
        const err = enroule(psi - psiRetro);
        const wVoulu = -Math.sign(err) * Math.min(Math.sqrt(2 * 0.8 * tauRCS / I * Math.abs(err)), 6 * DEG);
        couple = borne(I * 2 * (wVoulu - om), -tauRCS, tauRCS);
      } else if (phase === 'attente') couple = pd(psiRetro, tauRCS, 0.3, 1);
      else if (phase === 'rentree') {
        nMot = P.moteursRentree; f = 1;
        const b = nMot * poussee1(z) * P.lMoteur / I;
        // ψ̈ = b sin δ : pour suivre la consigne rétrograde, sin δ = (−wn² e − 2ζ wn ω) / b
        delta = borne(Math.asin(borne((-P.wn * P.wn * enroule(psi - psiRetro) - 2 * P.zeta * P.wn * om) / b, -1, 1)),
          -P.cardanMax * DEG, P.cardanMax * DEG);
      } else if (phase === 'descente' || phase === 'atterrissage') {
        aileronsActifs = P.ailerons;
        // ailerons à grille : suivre la descente de référence (écart de position et de vitesse horizontales)
        if (phase === 'descente' && P.ailerons && P.guidageLateral && traj) {
          const r = interpRef(traj, z);
          if (r) {
            const aMax = P.cAilerons * a.q * A / m;
            Fl = m * borne(-P.kAilerons * P.kAilerons * (x - r.x) - 2 * 0.9 * P.kAilerons * (L.vd - r.vd), -aMax, aMax);
          }
        }
      }

      // ------------------------------------------------ atterrissage : mêmes lois que plan.js, dans le repère local
      if (phase === 'descente') {
        const n = out.t.length;
        const mEst = m / (1 + P.erreurMasse);
        const tgoE = 2 * Math.max(z, 0.1) / Math.max(-L.vr, 1);
        const aReq = Math.hypot((L.vr * L.vr) / (2 * Math.max(z, 0.1)) + G0, L.vd / Math.max(tgoE - 2, 1)) - G0;
        const Dr = a.Dx * L.er[0] + a.Dy * L.er[1];
        // Couloir prudent comme en 1D : plein gaz sans la traînée (elle s'efface en ralentissant), ralenti avec.
        const aMaxE = P.TslMoteur / mEst - G0, aMinE = (P.ralenti * P.TslMoteur + Math.abs(Dr)) / mEst - G0;
        // Fenêtre d'allumage (hypothèse, conforme au profil public) : quelques km, autour du transsonique ; plus haut
        // et plus vite, l'air freine mieux que le moteur.
        const fenetre = z < P.hAllumageMax && a.M < P.machAllumageMax;
        if (L.vr < 0 && fenetre && aReq >= aMinE + P.couloir * (aMaxE - aMinE)) {
          phase = 'atterrissage'; ev.tAllumage = t; ev.hAllumage = z; ev.vAllumage = L.vr; ev.ergolsAtterrissage = reste;
        } else if (n > 0 || true) couple = pd(psiRetro, tauRCS + P.cCoupleAilerons * a.q * (P.ailerons ? 1 : 0), 0.6, 1);
      }
      if (phase === 'atterrissage') {
        // correction de masse par l'accéléromètre
        const n = out.t.length;
        if (P.estimation && n > 0 && out.f[n - 1] > 0 && out.ph[n - 1] === 'atterrissage') {
          const fp = out.f[n - 1], dirp = out.th[n - 1] + out.delta[n - 1];
          const Tn = fp * poussee1(z);
          const att = Math.hypot(Tn * Math.sin(dirp) + out.Dd[n - 1], Tn * Math.cos(dirp) + out.Dr[n - 1]);
          const mes = Math.hypot(out.sd[n - 1], out.sr[n - 1]);
          const kVu = (att / mes) / (out.m[n - 1] / (1 + P.erreurMasse));
          if (isFinite(kVu)) kMasse += (kVu - kMasse) * Math.min(1, dt / 0.3);
        }
        const mEst = kMasse * m / (1 + P.erreurMasse);
        const Dd = a.Dx * L.ed[0] + a.Dy * L.ed[1], Dr = a.Dx * L.er[0] + a.Dy * L.er[1];
        const aZ = (L.vr * L.vr) / (2 * Math.max(z, 0.1));
        const T1 = poussee1(z);
        if (z > P.zBascule) {
          // Freinage proche du « gravity turn » (poussée presque opposée à la vitesse) : l'attitude à suivre varie
          // lentement, l'étage peut suivre.
          // horizontal : ZEM/ZEV sur le temps restant moins une marge (avanceLaterale) : arriver au-dessus de la
          // barge, vitesse horizontale nulle, quelques secondes avant le contact ; sans viser, on éteint vd.
          const tgo = 2 * Math.max(z, 0.1) / Math.max(-L.vr, 1);
          const T = Math.max(tgo - P.avanceLaterale, 1);
          const aX = P.guidageLateral ? -6 * x / (T * T) - 4 * L.vd / T : -L.vd / T;
          const Fz = mEst * (aZ + G0) - Dr;
          const iDispo = Fz >= T1 ? 0 : Math.acos(Math.max(Fz, 0) / T1);
          const iM = Math.min(P.inclinaisonMaxHaut * DEG, iDispo);
          phi = borne(Math.atan2(mEst * aX, Fz), -iM, iM);
          nMot = 1; f = borne((mEst * (aZ + G0) - Dr) / (T1 * Math.cos(phi)), P.ralenti, 1);
        } else {
          // Derniers mètres : comme plan.js, ressort amorti vers la barge, priorité à la verticale.
          const aX = -2 * P.zetaLat * P.wLat * L.vd - (P.guidageLateral ? P.wLat * P.wLat * x : 0);
          const Fx = mEst * aX, Fz = mEst * (aZ + G0) - Dr;
          const iMax = P.inclinaisonMax * DEG * borne(z / P.zRedressement, 0.25, 1);
          const iDispo = Fz >= T1 ? 0 : Math.acos(Math.max(Fz, 0) / T1);
          phi = borne(Math.atan2(Fx, Fz), -Math.min(iMax, iDispo), Math.min(iMax, iDispo));
          nMot = 1; f = borne(Fz / Math.cos(phi) / T1, P.ralenti, 1);
        }
        const th = enroule(L.al - psi);
        const b = f * T1 * P.lMoteur / (mEst * P.L * P.L / 12);
        // convention plan.js : θ̈ = −b sin δ  (θ = α − ψ)
        delta = borne((P.wn * P.wn * (th - phi) + 2 * P.zeta * P.wn * (-om)) / b, -P.cardanMax * DEG, P.cardanMax * DEG);
        if (L.vr >= 0) { phase = 'fin'; ev.hArret = z; ev.tArret = t; f = 0; nMot = 0; delta = 0; }
      }
      if (reste <= 0 && nMot > 0) { f = 0; nMot = 0; delta = 0; ev.panneErgols = true; if (phase === 'atterrissage') phase = 'fin'; }
      const ctrl = { f, n: nMot, delta, couple, Fl };

      // ------------------------------------------------ enregistrement
      const T = f * nMot * poussee1(z) * (1 + P.erreurPoussee), dirT = psi - delta;
      const Dd = a.Dx * L.ed[0] + a.Dy * L.ed[1], Dr = a.Dx * L.er[0] + a.Dy * L.er[1];
      const Td = T * (Math.cos(dirT) * L.ed[0] + Math.sin(dirT) * L.ed[1]), Tr = T * (Math.cos(dirT) * L.er[0] + Math.sin(dirT) * L.er[1]);
      const flux = 1.7415e-4 * Math.sqrt(a.rho / (P.diametre / 2)) * Math.pow(a.n, 3) / 1e3;   // kW/m², Sutton-Graves (indicatif)
      if (a.q > ev.qMax) { ev.qMax = a.q; ev.tQMax = t; }
      if (flux > ev.fluxMax) ev.fluxMax = flux;
      const inc = enroule(psi - psiPro);   // angle entre le nez et la vitesse : 0 = nez en avant, ±180° = moteurs en avant
      const ligne = [t, RT * (A0 - L.al), z, x, L.vd, L.vr, a.n, a.M, a.q, flux, psi, enroule(L.al - psi), inc, f, nMot, delta, phi,
        m, couple !== 0 && Math.abs(couple) > 1 && (phase === 'montee' || phase === 'retournement' || phase === 'attente') ? Math.sign(couple) : 0,
        aileronsActifs ? 1 : 0, Dd, Dr, (Td + Dd + Fl) / m, (Tr + Dr) / m, kMasse, phase];
      noms.forEach((nn, i) => out[nn].push(ligne[i]));
      if (z <= 0 && k > 0) break;

      // ------------------------------------------------ pas RK4
      const s = [X, Y, VX, VY, psi, om, m];
      const add = (u, v, c) => u.map((ui, i) => ui + c * v[i]);
      const k1 = deriv(s, ctrl), k2 = deriv(add(s, k1, dt / 2), ctrl), k3 = deriv(add(s, k2, dt / 2), ctrl), k4 = deriv(add(s, k3, dt), ctrl);
      const sN = s.map((si, i) => si + dt / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
      ergolsBrules += m - sN[6];
      const hN = Math.hypot(sN[0], sN[1]) - RT;
      if (hN <= 0) {                                 // contact : interpolation sur le pas
        const r = z / (z - hN);
        const sC = s.map((si, i) => si + r * (sN[i] - si));
        [X, Y, VX, VY, psi, om, m] = sC; t += r * dt;
        const Lc = local(X, Y, VX, VY);
        const l2 = ligne.slice(); l2[0] = t; l2[1] = RT * (A0 - Lc.al); l2[2] = 0; l2[3] = sBargeOffset(Lc.al);
        l2[4] = Lc.vd; l2[5] = Lc.vr; l2[10] = psi; l2[11] = enroule(Lc.al - psi); l2[17] = m;
        noms.forEach((nn, i) => out[nn].push(l2[i]));
        fin = true; break;
      }
      [X, Y, VX, VY, psi, om, m] = sN; t += dt;
    }
    function sBargeOffset(al) { return RT * (A0 - al) - sBarge; }

    const i = out.t.length - 1, auSol = out.h[i] <= 0, vC = out.vr[i];
    let issue;
    if (!auSol) issue = 'temps';
    else if (Math.abs(vC) > P.vContactMax)
      issue = ev.hArret !== null ? 'retombe' : ev.tAllumage === null ? 'sans_allumage' : ev.panneErgols ? 'panne' : 'ecrase';
    else if (Math.abs(out.x[i]) > P.demiBarge) issue = 'hors_barge';
    else if (Math.abs(out.th[i]) > P.inclContactMax * DEG || Math.abs(out.vd[i]) > P.vLatMax) issue = 'bascule';
    else issue = 'pose';
    out.resultat = {
      issue, vContact: vC, xContact: out.x[i], vxContact: out.vd[i], thContact: out.th[i] / DEG, sBarge, ...ev,
      apogee: Math.max(...out.h), ergolsRestants: P.ergols * (1 + P.erreurMasse) - ergolsBrules, tFin: out.t[i]
    };
    return out;
  }

  // Vol nominal (sans erreurs, sans vent, sans pilotage latéral) : son point de chute place la barge, comme le
  // ferait la préparation de mission, et sa descente sert de trajectoire de référence aux ailerons à grille.
  const cache = new Map();
  function reference(P) {
    const Q = Object.assign({}, P, { erreurMasse: 0, erreurPoussee: 0, erreurCd: 0, vent: 0, guidageLateral: false,
      sBarge: 0, ref: null, dt: 0.02 });
    const cle = JSON.stringify(Q);
    if (!cache.has(cle)) {
      const S = simuler(Q), sChute = S.s[S.s.length - 1];
      const iApo = S.h.indexOf(Math.max(...S.h));
      const ref = { h: [], x: [], vd: [] };
      for (let i = iApo; i < S.t.length; i += 5) {
        if (S.ph[i] === 'atterrissage' || S.ph[i] === 'fin') break;
        ref.h.push(S.h[i]); ref.x.push(S.s[i] - sChute); ref.vd.push(S.vd[i]);
      }
      cache.set(cle, { sChute, ref });
    }
    return cache.get(cle);
  }
  function pointDeChute(P) { return reference(P).sChute; }
  // interpolation sur une table d'altitudes décroissantes
  function interpRef(ref, h) {
    const H = ref.h; if (!H.length) return null;
    if (h >= H[0]) return { x: ref.x[0], vd: ref.vd[0] };
    let lo = 0, hi = H.length - 1;
    if (h <= H[hi]) return { x: ref.x[hi], vd: ref.vd[hi] };
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (H[mid] > h) lo = mid; else hi = mid; }
    const r = (H[lo] - h) / (H[lo] - H[hi]);
    return { x: ref.x[lo] + r * (ref.x[hi] - ref.x[lo]), vd: ref.vd[lo] + r * (ref.vd[hi] - ref.vd[lo]) };
  }

  const api = { G0, DEG, RT, parametresParDefaut, simuler, pointDeChute, densite, son, cd };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else racine.Retour = api;
})(typeof window !== 'undefined' ? window : globalThis);
