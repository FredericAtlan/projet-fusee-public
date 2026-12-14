"""Campagne Monte Carlo LHS : vent (amplitude + direction), f1 ±20 %, Schmucker–Stark, Miles & pinces.

Échantillonnage par Hypercube Latin (LHS, scipy.stats.qmc) sur 11 incertitudes physiques :
  1. Vent traversier au sol (amplitude [0, 14] m/s) et azimut [0, 2*pi] par rapport à la tour ;
  2. Rafale 1-cosinus à Max-Q [5, 22] m/s ;
  3. Dispersion poussée [0.96, 1.04] et excentrement poussée au sol [0.02, 0.12] m ;
  4. Enveloppe de décollement Schmucker–Stark [0, 1] ;
  5. Préfacteur expérimental NASA de Miles [2.25, 4.50] (nominal 2.83) ;
  6. Asynchronisme de libération de la pince critique [0, 35] ms et précharges DGS [0.5, 1.5] ;
  7. Dispersion de pente modale IMU [0.75, 1.25] et de fréquence 1er mode souple f1 [0.80, 1.20].

Note sur la provenance des constantes du mini-modèle de dégagement de tour :
  Les grandeurs géométriques et aérodynamiques de la tour (hauteur 22 m, écart nominal 3,50 m,
  surface en plan 28 m², C_dn effectif 0,72*1,15, bras de levier CP +1,5 m, coiffe +10,5 m,
  déformée coiffe 0,018, et cloche gaussienne de sillage +18 % centrée à h/L = 0,45) sont des
  HYPOTHÈSES GÉNÉRIQUES de dimensionnement et non des données issues d'une soufflerie spécifique.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, replace
import json
import math
from pathlib import Path

import numpy as np
from scipy.integrate import solve_ivp
from scipy.stats import qmc

from launchsim.contracts import EngineThermoTable, TVCGainsContract
from launchsim.physics.coupled_flex import (
    BiquadNotchFilter,
    CoupledFlexibleRocket,
    FlexibleVehicleParams,
    simulate_closed_loop_gust,
)
from launchsim.physics.ema_tvc import EMAActuator5thOrder, EMAParams
from launchsim.physics.pad_release import HoldDownPadParams, PadHoldDownSystem
from launchsim.physics.propulsion_0d import (
    LiquidEngine0DModel,
    NozzleGeometry,
    separation_pressure_ratio,
    solve_supersonic_mach,
)

# Constantes du mini-modèle de tour (toutes explicitement identifiées comme hypothèses génériques)
PAD_A_PLANFORM_M2 = 28.0        # hypothèse générique (L ~ 19 m, D ~ 1,6 m)
PAD_ETA_FINITE_CYL = 0.72       # Jorgensen (NASA TR R-474), cylindre fini L/D ~ 12
PAD_CDN_CROSSFLOW = 1.15        # ordre de grandeur cylindre subcritique/supercritique (hypothèse)
PAD_CP_ABOVE_CG_M = 1.5         # hypothèse générique
PAD_NOSE_ABOVE_CG_M = 10.5      # hypothèse générique (L = 19 m, z_CG = 8,5 m)
PAD_BASE_BELOW_CG_M = 8.5       # hypothèse générique (cohérent avec HoldDownPadParams.z_cg_above_pad_m)
PAD_PHI_NOSE = 0.018            # hypothèse générique (déformée 1er mode au sommet coiffe)
PAD_WAKE_BUMP_AMP = 0.18        # hypothèse générique (cloche synthétique, non issue de Capone et al.)
PAD_WAKE_BUMP_CENTER = 0.45     # hypothèse générique
PAD_WAKE_BUMP_WIDTH = 0.35      # hypothèse générique


@dataclass(frozen=True)
class MonteCarloBounds:
    """Bornes d'incertitude physiques pour la campagne Monte Carlo."""

    wind_pad_m_s: tuple[float, float] = (0.0, 14.0)           # Module vent au sol [m/s] (hypothèse)
    wind_azimuth_rad: tuple[float, float] = (0.0, 2.0 * math.pi)  # Direction vent [0, 2*pi] (0 = vers la tour)
    gust_maxq_m_s: tuple[float, float] = (5.0, 22.0)          # Rafale 1-cosinus à Max-Q [m/s] (hypothèse)
    thrust_scale: tuple[float, float] = (0.96, 1.04)          # Dispersion poussée moteur [-]
    thrust_offset_m: tuple[float, float] = (0.02, 0.12)       # Excentrement poussée au sol [m] (hypothèse)
    sep_blend: tuple[float, float] = (0.0, 1.0)               # 0 = Stark (bas), 1 = Schmucker (haut)
    miles_prefactor: tuple[float, float] = (2.25, 4.50)       # Plage expérimentale NASA du préfacteur de Miles
    pin_jitter_ms: tuple[float, float] = (0.0, 35.0)          # Retard asymétrique pince critique [ms]
    dgs_preload_scale: tuple[float, float] = (0.5, 1.5)       # Dispersion précharge statique [-]
    psi_imu_scale: tuple[float, float] = (0.75, 1.25)         # Incertitude pente modale IMU [-]
    freq_mode1_scale: tuple[float, float] = (0.80, 1.20)      # Dispersion ±20 % sur f1 (3,6 Hz nominal)


@dataclass(frozen=True)
class MissionLimits:
    """Critères d'acceptation mission (hypothèses génériques inspirées micro-lanceur / VEGA)."""

    tower_height_m: float = 22.0          # hypothèse générique [m]
    tower_nominal_gap_m: float = 3.50     # hypothèse générique [m] (tour placée en y = +3,50 m)
    min_tower_clearance_m: float = 1.00   # marge minimale exigée [m] (hypothèse)
    max_q_alpha_kpa_deg: float = 150.0    # hypothèse générique (ordre de grandeur lanceur) [kPa·deg]
    max_tvc_deg: float = 7.5              # marge avant butée mécanique ±8° [deg]
    max_closed_loop_re: float = 0.0       # stabilité asymptotique Re(lambda) < 0 [s^-1]


@dataclass(frozen=True)
class SampleInput:
    run_id: int
    wind_pad_m_s: float
    wind_azimuth_rad: float
    gust_maxq_m_s: float
    thrust_scale: float
    thrust_offset_m: float
    sep_blend: float
    miles_prefactor: float
    pin_jitter_ms: float
    dgs_preload_scale: float
    psi_imu_scale: float
    freq_mode1_scale: float

    @property
    def wind_toward_tower_m_s(self) -> float:
        """Composante signée du vent soufflant vers la tour (+ = vers la tour, - = s'éloigne)."""
        return self.wind_pad_m_s * math.cos(self.wind_azimuth_rad)


@dataclass(frozen=True)
class SampleResult:
    run_id: int
    wind_pad_m_s: float
    wind_azimuth_rad: float
    wind_toward_tower_m_s: float
    gust_maxq_m_s: float
    thrust_scale: float
    thrust_offset_m: float
    sep_blend: float
    miles_prefactor: float
    pin_jitter_ms: float
    dgs_preload_scale: float
    psi_imu_scale: float
    freq_mode1_scale: float
    min_tower_clearance_m: float
    liftoff_pitch_rate_deg_s: float
    peak_side_load_kn: float
    t_full_flow_s: float
    peak_q_alpha_kpa_deg: float
    peak_beta_deg: float
    peak_iq_a: float
    peak_theta_deg: float
    worst_closed_loop_pole_re: float
    worst_oscillatory_pole_re: float
    slosh_zeta_pct: float
    passed_all: bool


def generate_lhs_samples(
    n_samples: int,
    seed: int = 2026,
    bounds: MonteCarloBounds | None = None,
) -> list[SampleInput]:
    """Génère n_samples tirages par Hypercube Latin reproductible."""
    b = bounds or MonteCarloBounds()
    dim_bounds = [
        b.wind_pad_m_s,
        b.wind_azimuth_rad,
        b.gust_maxq_m_s,
        b.thrust_scale,
        b.thrust_offset_m,
        b.sep_blend,
        b.miles_prefactor,
        b.pin_jitter_ms,
        b.dgs_preload_scale,
        b.psi_imu_scale,
        b.freq_mode1_scale,
    ]
    sampler = qmc.LatinHypercube(d=len(dim_bounds), seed=seed)
    unit = sampler.random(n=n_samples)
    l_bounds = [lo for lo, _ in dim_bounds]
    u_bounds = [hi for _, hi in dim_bounds]
    scaled = qmc.scale(unit, l_bounds, u_bounds)

    return [
        SampleInput(
            run_id=i,
            wind_pad_m_s=float(row[0]),
            wind_azimuth_rad=float(row[1]),
            gust_maxq_m_s=float(row[2]),
            thrust_scale=float(row[3]),
            thrust_offset_m=float(row[4]),
            sep_blend=float(row[5]),
            miles_prefactor=float(row[6]),
            pin_jitter_ms=float(row[7]),
            dgs_preload_scale=float(row[8]),
            psi_imu_scale=float(row[9]),
            freq_mode1_scale=float(row[10]),
        )
        for i, row in enumerate(scaled)
    ]


def _eval_nozzle_dispersion(
    t_arr: np.ndarray,
    pc_nom: np.ndarray,
    tc_nom: np.ndarray,
    thrust_scale: float,
    sep_blend: float,
    nozzle: NozzleGeometry,
    p_amb: float = 101_325.0,
    gamma: float = 1.15,
    r_gas: float = 385.0,
) -> tuple[float, float, np.ndarray]:
    """Évalue x_sep(t) et le pic de side-load pour un mélange Schmucker–Stark dispersé."""
    mach = solve_supersonic_mach(nozzle.area_ratio, gamma)
    isen_t = 1.0 + 0.5 * (gamma - 1.0) * mach**2
    p_crit_ratio = (2.0 / (gamma + 1.0)) ** (gamma / (gamma - 1.0))

    p_sch = separation_pressure_ratio(mach, pc_pa=60e5, p_amb=p_amb, criterion="schmucker")
    p_stk = separation_pressure_ratio(mach, pc_pa=60e5, p_amb=p_amb, criterion="stark")
    p_sep_ratio = (1.0 - sep_blend) * p_stk + sep_blend * p_sch
    p_sep_crit = p_amb * p_sep_ratio

    x_sep_hist = np.zeros_like(t_arr)
    peak_side = 0.0
    t_full = float(t_arr[-1])
    full_found = False

    w1 = 2.0 * math.pi * 14.5
    a_t = nozzle.area_throat
    choke = math.sqrt(gamma) * (2.0 / (gamma + 1.0)) ** ((gamma + 1.0) / (2.0 * (gamma - 1.0)))

    for i in range(t_arr.size):
        pc = float(pc_nom[i]) * thrust_scale
        tc = float(tc_nom[i])
        if pc <= p_amb / p_crit_ratio:
            x_sep_hist[i] = 0.0
            continue
        p_wall = pc * np.power(isen_t, -gamma / (gamma - 1.0))
        idx_arr = np.where(p_wall < p_sep_crit)[0]
        if idx_arr.size == 0:
            x_sep_hist[i] = nozzle.length
            if not full_found:
                t_full = float(t_arr[i])
                full_found = True
            continue

        idx = int(idx_arr[0])
        x_sep_hist[i] = float(nozzle.x[idx])
        if idx > 1:
            dp_dx = abs(float(p_wall[idx] - p_wall[idx - 1])) / max(
                float(nozzle.x[idx] - nozzle.x[idx - 1]), 1e-4
            )
            r_sep = float(nozzle.r[idx])
            delta_p = max(p_amb - float(p_wall[idx]), 0.0)
            grad_f = float(np.clip((dp_dx * nozzle.length) / max(pc, 1e5), 0.1, 2.5))
            amp_fss = 0.08 * delta_p * (2.0 * r_sep * 0.14 * nozzle.length) * grad_f
            mdot = pc * a_t * choke / math.sqrt(max(r_gas * tc, 1.0))
            t_eff = tc / float(isen_t[idx])
            v_eff = float(mach[idx]) * math.sqrt(max(gamma * r_gas * t_eff, 1.0))
            thrust_est = max(nozzle.divergence_factor * mdot * v_eff, 1e4)
            npr = pc / p_amb
            gauss = math.exp(-0.5 * ((npr - 28.0) / 4.5) ** 2)
            t_i = float(t_arr[i])
            side_env = amp_fss * abs(0.72 * math.sin(w1 * t_i) + 0.28 * math.sin(1.618 * w1 * t_i + 0.9))
            side_rss = 0.032 * thrust_est * gauss
            peak_side = max(peak_side, side_env + side_rss)

    return peak_side * 1e-3, t_full, x_sep_hist


def _eval_pad_tower_clearance(
    sample: SampleInput,
    limits: MissionLimits,
    gains: TVCGainsContract,
    t_grid: np.ndarray,
    engine=None,
    pad_params: HoldDownPadParams | None = None,
    release_fraction: float = 0.9,
    out: dict | None = None,
) -> tuple[float, float, np.ndarray, np.ndarray]:
    """Simule table (pénalité N2) + vent signé vers la tour + TVC jusqu'à z = 22 m.

    Convention géométrique signée :
      - La tour se trouve à y = +limits.tower_nominal_gap_m (+3,50 m).
      - theta > 0 incline le nez vers +y (vers la tour).
      - Un vent `wind_toward_tower_m_s > 0` pousse le lanceur vers +y (réduit la marge).
      - Un braquage `beta_tvc > 0` exerce une poussée latérale `+T*sin(beta_tvc)` à la base
        (`z = -7 m` sous le CG), créant un moment de rappel `-7*T*sin(beta_tvc)` (cohérence force/moment).
    """
    base_dgs = np.array([8_000.0, -8_000.0, 2_000.0, -2_000.0]) * sample.dgs_preload_scale
    # Socle N2 : si `engine` (courbes du moteur 0D) est fourni, la poussée suit le transitoire réel du moteur et
    # la table lâche quand la poussée atteint `release_fraction` du régime ; sinon rampe v6 et lâcher à 2,000 s.
    t_rel_base = engine.time_to_fraction(release_fraction) if engine is not None else 2.000
    t_lag = t_rel_base + sample.pin_jitter_ms * 1e-3
    p = replace(
        pad_params or HoldDownPadParams(),
        dgs_cryo_preload_n=tuple(float(v) for v in base_dgs),
        release_times_s=(t_rel_base, t_rel_base, t_lag, t_rel_base),
        thrust_offset_m=sample.thrust_offset_m,
    )
    pad = PadHoldDownSystem(p)
    g0 = 9.80665
    w_twang = 2.0 * math.pi * p.f_twang_hz
    thrust_max = 245_000.0 * sample.thrust_scale

    rho0 = 1.225
    c_dn_eff = PAD_ETA_FINITE_CYL * PAD_CDN_CROSSFLOW
    w_signed = sample.wind_toward_tower_m_s
    f_wind_nominal = 0.5 * rho0 * w_signed * abs(w_signed) * c_dn_eff * PAD_A_PLANFORM_M2

    def _thrust(t: float) -> float:
        if engine is not None:
            return sample.thrust_scale * engine.thrust_startup(t)
        if t <= 0.05:
            return 0.0
        if t >= 1.60:
            return thrust_max
        xi = (t - 0.05) / 1.55
        return thrust_max * (xi * xi * (3.0 - 2.0 * xi))

    pad_g = gains.pad
    peak_beta = [0.0]

    def rhs(t: float, y: np.ndarray) -> np.ndarray:
        z_up, y_lat, theta, eta, zd, yd, thd, etad = y
        thrust = _thrust(t)
        reac = pad.compute_pad_reactions(t, z_up, zd, y_lat, yd, theta, thd, eta, etad)

        released_all = float(reac["n_clamped"]) < 0.5
        if released_all:
            if pad_g is None:   # v6 : gains Max-Q aussi au pas de tir
                beta_tvc = float(
                    np.clip(gains.kp * theta + gains.kd * thd, -math.radians(6.0), math.radians(6.0))
                )
            else:               # gains par phase : PD + dérive (la consigne d'inclinaison écarte de la tour)
                lim = math.radians(pad_g.theta_ref_max_deg)
                th_ref = float(np.clip(-(pad_g.ky * y_lat + pad_g.kyd * yd), -lim, lim))
                beta_tvc = float(np.clip(pad_g.kp * (theta - th_ref) + pad_g.kd * thd,
                                         -math.radians(6.0), math.radians(6.0)))
            peak_beta[0] = max(peak_beta[0], abs(math.degrees(beta_tvc)))
        else:
            beta_tvc = 0.0

        # Cloche synthétique de sillage de tour (hypothèse générique)
        h_norm = float(np.clip(z_up / limits.tower_height_m, 0.0, 1.5))
        if h_norm < 1.0:
            wake_factor = 1.0 + PAD_WAKE_BUMP_AMP * math.exp(
                -((h_norm - PAD_WAKE_BUMP_CENTER) / PAD_WAKE_BUMP_WIDTH) ** 2
            )
        else:
            wake_factor = 1.0

        f_wind = f_wind_nominal * wake_factor
        m_wind = PAD_CP_ABOVE_CG_M * f_wind

        # Force et moment TVC cohérents en signe : beta_tvc > 0 pousse la base en +y et redresse theta < 0
        f_z_th = thrust * math.cos(theta + beta_tvc)
        f_y_th = thrust * math.sin(theta + beta_tvc)
        m_tvc = -7.0 * thrust * math.sin(beta_tvc)
        m_twang_exc = thrust * p.thrust_offset_m

        z_dd = (f_z_th + float(reac["f_z"]) - p.mass_kg * g0) / p.mass_kg
        y_dd = (f_y_th + f_wind + float(reac["f_y"])) / p.mass_kg
        th_dd = (m_twang_exc + m_wind + m_tvc + float(reac["m_theta"])) / p.i_yy_kg_m2
        eta_dd = (
            float(reac["q_eta"])
            + p.psi_base_twang * (m_twang_exc + m_tvc)
            - 2.0 * p.zeta_twang * w_twang * etad
            - (w_twang**2) * eta
        )
        return np.array([zd, yd, thd, etad, z_dd, y_dd, th_dd, eta_dd], dtype=float)

    z_eq = -(p.mass_kg * g0) / (p.n_posts * p.k_axial_post)
    y0 = np.array([z_eq, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], dtype=float)

    events = sorted({t for t in p.release_times_s if t_grid[0] < t < t_grid[-1]})
    segments = [float(t_grid[0]), *events, float(t_grid[-1])]
    y_curr = y0.copy()
    t_out_list, y_out_list = [], []

    for a, b in zip(segments[:-1], segments[1:]):
        mask = (t_grid >= a - 1e-12) & (t_grid <= b + 1e-12)
        t_seg = np.unique(np.concatenate([[a], t_grid[mask], [b]]))
        sol = solve_ivp(rhs, (a, b), y_curr, method="Radau", t_eval=t_seg, rtol=1e-5, atol=1e-7)
        if not sol.success:
            raise RuntimeError(f"Pad MC Radau failure: {sol.message}")
        y_curr = sol.y[:, -1].copy()
        t_out_list.append(sol.t)
        y_out_list.append(sol.y)

    t_cat = np.concatenate(t_out_list)
    y_cat = np.concatenate(y_out_list, axis=1)
    _, uniq_idx = np.unique(t_cat, return_index=True)
    t_u = t_cat[uniq_idx]
    z_u = np.interp(t_grid, t_u, y_cat[0, uniq_idx])
    y_u = np.interp(t_grid, t_u, y_cat[1, uniq_idx])
    th_u = np.interp(t_grid, t_u, y_cat[2, uniq_idx])
    eta_u = np.interp(t_grid, t_u, y_cat[3, uniq_idx])
    thd_u = np.interp(t_grid, t_u, y_cat[6, uniq_idx])

    # Excursion signée vers la tour (y = +3,50 m) : enveloppe entre coiffe (+10,5 m) et base (-8,5 m)
    y_nose_toward_tower = y_u + PAD_NOSE_ABOVE_CG_M * np.sin(th_u) + PAD_PHI_NOSE * eta_u
    y_base_toward_tower = y_u - PAD_BASE_BELOW_CG_M * np.sin(th_u) + p.phi_base_twang * eta_u
    y_skin_toward_tower = np.maximum(y_nose_toward_tower, y_base_toward_tower)
    clearance_m = limits.tower_nominal_gap_m - y_skin_toward_tower

    in_tower = (t_grid >= t_rel_base) & (z_u <= limits.tower_height_m)
    min_clearance = float(np.min(clearance_m[in_tower])) if np.any(in_tower) else float(np.min(clearance_m))
    idx_lo = int(np.argmin(np.abs(t_grid - (t_lag + 0.05))))
    liftoff_pitch_rate = float(math.degrees(thd_u[idx_lo]))

    if out is not None:
        out["peak_beta_pad_deg"] = peak_beta[0]
        out["t_release_s"] = t_rel_base
        out["z_end_m"] = float(z_u[-1])
    return min_clearance, liftoff_pitch_rate, z_u, clearance_m


def _eval_maxq_closed_loop(
    sample: SampleInput,
    gains: TVCGainsContract,
    flex_base: FlexibleVehicleParams | None = None,
) -> tuple[float, float, float, float, float, float, float, np.ndarray]:
    """Évalue |q*alpha|, |beta|, |i_q| et le pôle critique sous rafale Max-Q avec f1 dispersée.

    `flex_base` (socle N2) : paramètres dérivés du fichier véhicule au point de Max-Q ; None = valeurs v6.
    """
    base = flex_base or FlexibleVehicleParams()
    p_veh = replace(
        base,
        thrust_n=(220_000.0 if flex_base is None else base.thrust_n) * sample.thrust_scale,
        freq_modes_hz=(3.6 * sample.freq_mode1_scale, 10.2),
        psi_imu=(0.0020 * sample.psi_imu_scale, 0.0010 * sample.psi_imu_scale),
    )
    veh = CoupledFlexibleRocket(params=p_veh)
    # Dispersion expérimentale NASA du préfacteur de Miles [2,25 ; 4,50] (nominal 2,83)
    miles_ratio = sample.miles_prefactor / 2.83
    zeta_disp = veh.slosh.zeta_miles * miles_ratio
    object.__setattr__(veh.slosh, "zeta_miles", zeta_disp)

    ema = EMAActuator5thOrder(EMAParams())
    notch = BiquadNotchFilter(gains.notch_f0_hz, gains.notch_zeta_num, gains.notch_zeta_den)

    def _f(y: np.ndarray) -> np.ndarray:
        q, qd, xe, zn = y[0:5], y[5:10], y[10:15], y[15:17]
        th, qg = veh.imu_measurement(q, qd)
        u_pd = gains.kp * th + gains.kd * qg
        dzn, u_f = notch.rhs_and_output(zn, u_pd)
        dxe = ema.rhs(xe, beta_cmd_rad=u_f)
        qdd = veh.accelerations(q, qd, beta=float(xe[0]), beta_ddot=float(dxe[1]))
        return np.concatenate([qd, qdd, dxe, dzn])

    y0 = np.zeros(17, dtype=float)
    eps = 1e-6
    j_mat = np.zeros((17, 17), dtype=float)
    for j in range(17):
        dy = np.zeros(17, dtype=float)
        dy[j] = eps
        j_mat[:, j] = (_f(y0 + dy) - _f(y0 - dy)) / (2.0 * eps)
    eigs = np.linalg.eigvals(j_mat)
    nz_eigs = [float(ev.real) for ev in eigs if abs(ev) > 1e-3]
    worst_cl_re = max(nz_eigs)
    osc_eigs = [float(ev.real) for ev in eigs if abs(ev.imag) > 2.0]
    worst_osc_re = max(osc_eigs) if osc_eigs else worst_cl_re

    res = simulate_closed_loop_gust(
        veh,
        gains,
        use_notch=True,
        wind_gust_m_s=sample.gust_maxq_m_s,
        t_span=(0.0, 4.5),
        dt_out=0.01,
    )
    t = res["t"]
    gust_vec = np.where(
        (t >= 0.5) & (t <= 2.0),
        0.5 * sample.gust_maxq_m_s * (1.0 - np.cos(2.0 * np.pi * (t - 0.5) / 1.5)),
        0.0,
    )
    vz = np.gradient(res["z"], t)
    alpha_rad = np.radians(res["theta_deg"]) - (vz - gust_vec) / veh.p.v_air_m_s
    q_alpha_kpa_deg = (veh.p.q_dyn_pa * 1e-3) * np.abs(np.degrees(alpha_rad))

    return (
        float(np.max(q_alpha_kpa_deg)),
        float(np.max(np.abs(res["beta_deg"]))),
        float(np.max(np.abs(res["i_q"]))),
        float(np.max(np.abs(res["theta_deg"]))),
        worst_cl_re,
        worst_osc_re,
        zeta_disp * 100.0,
        q_alpha_kpa_deg,
    )


def run_monte_carlo_campaign(
    n_samples: int = 60,
    seed: int = 2026,
    engine_table_path: Path | str = "data/manual/engine_tables.json",
    gains_path: Path | str = "data/generated/tvc_gains.json",
    bounds: MonteCarloBounds | None = None,
    limits: MissionLimits | None = None,
    socle_n2: bool = True,
    vehicle=None,
) -> dict:
    """Exécute la campagne Monte Carlo LHS complète et retourne résultats, enveloppes et stats.

    socle_n2=True : véhicule unique (`data/vehicle/generique.json`), poussée du pas de tir tirée du transitoire
    du moteur 0D avec lâcher à 90 % du régime, et modèle souple pris au Max-Q de l'ascension N2 (masse,
    poussée, q, vitesse, aéro de Jorgensen linéarisée). socle_n2=False : comportement v6.
    """
    limits = limits or MissionLimits()
    engine = pad_params = flex_base = None
    n2_info: dict = {"socle_n2": socle_n2}
    if socle_n2:
        from launchsim.vehicle import load_default_vehicle
        from launchsim.core.solver import PROGRAMME_N2, find_maxq_point_n2

        vehicle = vehicle or load_default_vehicle()
        engine = vehicle.engine_curves()
        pad_params = vehicle.to_pad_params()
        mq = find_maxq_point_n2(vehicle, program=PROGRAMME_N2)
        flex_base = vehicle.to_flex_params(mq["t_s"], mq["p_amb_pa"], q_dyn_pa=mq["q_pa"], v_air_m_s=mq["v_m_s"],
                                           mass_kg=mq["masse_kg"], throttle=mq["poussee_frac"])
        c_na, arm = vehicle.aero_linear()
        n2_info.update({
            "vehicule": vehicle.nom, "poussee_sol_regime_n": engine.thrust_sl_ss_n, "debit_regime_kg_s": engine.mdot_ss_kg_s,
            "t_lacher_s": engine.time_to_fraction(vehicle.release_thrust_fraction), "max_q": mq,
            "flex_masse_kg": flex_base.m_fixed + flex_base.tank_liquid_mass_kg, "flex_poussee_n": flex_base.thrust_n,
            "c_na_par_rad": c_na, "cp_devant_cg_m": arm,
            "gains_pas_de_tir": None if TVCGainsContract.from_json(gains_path).pad is None else "par phase",
        })
    thermo = EngineThermoTable.from_json(engine_table_path)
    gains = TVCGainsContract.from_json(gains_path)
    samples = generate_lhs_samples(n_samples=n_samples, seed=seed, bounds=bounds)

    prop_model = LiquidEngine0DModel(thermo=thermo)
    nom_prop = prop_model.simulate_startup(t_span=(0.0, 2.4), dt_out=0.02, method="Radau")
    t_prop = nom_prop["t"]
    pc_nom = nom_prop["pc_pa"]
    tc_nom = nom_prop["tc_k"]

    # Socle N2 : à Max-Q, gains réglés sur l'ascension N2 s'ils existent (phases.vol_n2) ; sinon « controller » v6.
    gains_flight = gains
    if socle_n2 and gains.flight_n2 is not None:
        f = gains.flight_n2
        gains_flight = replace(gains, kp=f.kp, kd=f.kd, notch_f0_hz=f.notch_f0_hz,
                               notch_zeta_num=f.notch_zeta_num, notch_zeta_den=f.notch_zeta_den)
        n2_info["gains_vol"] = "vol_n2"
    t_pad = np.linspace(0.0, 6.0, 301) if engine is None else np.linspace(
        0.0, engine.time_to_fraction(vehicle.release_thrust_fraction) + 5.0, 401)
    z_grid = np.linspace(0.0, limits.tower_height_m, 111)
    t_maxq = np.arange(0.0, 4.5 + 0.005, 0.01)

    results: list[SampleResult] = []
    clearance_vs_z = np.zeros((n_samples, z_grid.size))
    q_alpha_traces = np.zeros((n_samples, t_maxq.size))
    x_sep_traces = np.zeros((n_samples, t_prop.size))

    for idx, s in enumerate(samples):
        peak_sl, t_full, x_sep_t = _eval_nozzle_dispersion(
            t_prop, pc_nom, tc_nom, s.thrust_scale, s.sep_blend, prop_model.params.nozzle
        )
        x_sep_traces[idx] = x_sep_t

        min_clr, lo_rate, z_u, clr_t = _eval_pad_tower_clearance(
            s, limits, gains, t_pad, engine=engine, pad_params=pad_params,
            release_fraction=vehicle.release_thrust_fraction if vehicle is not None else 0.9)
        post = t_pad >= (2.0 if engine is None else engine.time_to_fraction(vehicle.release_thrust_fraction))
        z_monotone = np.maximum.accumulate(np.maximum(z_u[post], 0.0))
        clearance_vs_z[idx] = np.interp(z_grid, z_monotone, clr_t[post])

        peak_qa, peak_beta, peak_iq, peak_th, worst_cl_re, worst_osc_re, zeta_pct, qa_trace = (
            _eval_maxq_closed_loop(s, gains_flight, flex_base)
        )
        q_alpha_traces[idx] = qa_trace[: t_maxq.size]

        passed = (
            min_clr >= limits.min_tower_clearance_m
            and peak_qa <= limits.max_q_alpha_kpa_deg
            and peak_beta <= limits.max_tvc_deg
            and worst_cl_re < limits.max_closed_loop_re
        )
        results.append(
            SampleResult(
                run_id=s.run_id,
                wind_pad_m_s=s.wind_pad_m_s,
                wind_azimuth_rad=s.wind_azimuth_rad,
                wind_toward_tower_m_s=s.wind_toward_tower_m_s,
                gust_maxq_m_s=s.gust_maxq_m_s,
                thrust_scale=s.thrust_scale,
                thrust_offset_m=s.thrust_offset_m,
                sep_blend=s.sep_blend,
                miles_prefactor=s.miles_prefactor,
                pin_jitter_ms=s.pin_jitter_ms,
                dgs_preload_scale=s.dgs_preload_scale,
                psi_imu_scale=s.psi_imu_scale,
                freq_mode1_scale=s.freq_mode1_scale,
                min_tower_clearance_m=min_clr,
                liftoff_pitch_rate_deg_s=lo_rate,
                peak_side_load_kn=peak_sl,
                t_full_flow_s=t_full,
                peak_q_alpha_kpa_deg=peak_qa,
                peak_beta_deg=peak_beta,
                peak_iq_a=peak_iq,
                peak_theta_deg=peak_th,
                worst_closed_loop_pole_re=worst_cl_re,
                worst_oscillatory_pole_re=worst_osc_re,
                slosh_zeta_pct=zeta_pct,
                passed_all=passed,
            )
        )

    def _stats(arr: np.ndarray) -> dict[str, float]:
        return {
            "min": round(float(np.min(arr)), 4),
            "p05": round(float(np.percentile(arr, 5)), 4),
            "p50": round(float(np.percentile(arr, 50)), 4),
            "p95": round(float(np.percentile(arr, 95)), 4),
            "p99": round(float(np.percentile(arr, 99)), 4),
            "max": round(float(np.max(arr)), 4),
            "mean": round(float(np.mean(arr)), 4),
            "std": round(float(np.std(arr)), 4),
        }

    w_arr = np.array([r.wind_toward_tower_m_s for r in results])
    c_arr = np.array([r.min_tower_clearance_m for r in results])
    corr_wind_clr = float(np.corrcoef(w_arr, c_arr)[0, 1]) if n_samples > 2 else 0.0

    summary = {
        "socle_n2": n2_info,
        "n_samples": n_samples,
        "seed": seed,
        "sampling": "LatinHypercube (11 dimensions, incluant f1 ±20 % et azimut vent)",
        "pass_rate_pct": round(100.0 * sum(r.passed_all for r in results) / n_samples, 2),
        "corr_wind_toward_tower_vs_clearance": round(corr_wind_clr, 4),
        "limits": asdict(limits),
        "metrics": {
            "min_tower_clearance_m": _stats(c_arr),
            "peak_q_alpha_kpa_deg": _stats(np.array([r.peak_q_alpha_kpa_deg for r in results])),
            "peak_beta_deg": _stats(np.array([r.peak_beta_deg for r in results])),
            "peak_side_load_kn": _stats(np.array([r.peak_side_load_kn for r in results])),
            "worst_closed_loop_pole_re": _stats(np.array([r.worst_closed_loop_pole_re for r in results])),
            "worst_oscillatory_pole_re": _stats(np.array([r.worst_oscillatory_pole_re for r in results])),
            "miles_prefactor": _stats(np.array([r.miles_prefactor for r in results])),
            "slosh_zeta_pct": _stats(np.array([r.slosh_zeta_pct for r in results])),
        },
    }

    return {
        "summary": summary,
        "results": results,
        "z_grid": z_grid,
        "clearance_vs_z": clearance_vs_z,
        "t_maxq": t_maxq,
        "q_alpha_traces": q_alpha_traces,
        "t_prop": t_prop,
        "x_sep_traces": x_sep_traces,
        "nozzle_length_m": prop_model.params.nozzle.length,
    }


def export_campaign_artifacts(campaign: dict, out_dir: Path | str) -> dict[str, Path]:
    """Exporte JSON, CSV et la figure 2x2 des enveloppes Monte Carlo."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import pandas as pd

    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)

    json_path = out / "mc_summary.json"
    csv_path = out / "mc_runs.csv"
    fig_path = out / "mc_envelopes.png"

    json_path.write_text(json.dumps(campaign["summary"], indent=2), encoding="utf-8")
    df = pd.DataFrame([asdict(r) for r in campaign["results"]])
    df.to_csv(csv_path, index=False)

    bg = "#050810"
    panel = "#0b1120"
    grid_c = "#1e293b"
    txt = "#f1f5f9"
    muted = "#94a3b8"
    cyan = "#38bdf8"
    emerald = "#34d399"
    amber = "#fbbf24"
    rose = "#fb7185"
    purple = "#a78bfa"

    plt.rcParams.update(
        {
            "figure.facecolor": bg,
            "axes.facecolor": panel,
            "axes.edgecolor": grid_c,
            "axes.labelcolor": muted,
            "text.color": txt,
            "xtick.color": muted,
            "ytick.color": muted,
            "grid.color": grid_c,
            "grid.linestyle": "--",
            "grid.linewidth": 0.6,
            "font.family": "DejaVu Sans",
        }
    )

    fig, axs = plt.subplots(2, 2, figsize=(13.5, 9.2), dpi=160)
    n_s = campaign["summary"]["n_samples"]
    pr = campaign["summary"]["pass_rate_pct"]
    lim = campaign["summary"]["limits"]

    fig.suptitle(
        f"LaunchSim — Campagne Monte Carlo (N = {n_s} LHS, f1 ±20 %, vent 360°) · Conformité : {pr:.1f} %",
        fontsize=13.5,
        fontweight="bold",
        color=txt,
        y=0.97,
    )

    # Panel 1: Tower Clearance Envelope
    ax = axs[0, 0]
    z_g = campaign["z_grid"]
    clr = campaign["clearance_vs_z"]
    for i in range(clr.shape[0]):
        ax.plot(clr[i], z_g, color=cyan, alpha=0.14, lw=0.8)
    p05 = np.percentile(clr, 5, axis=0)
    p50 = np.percentile(clr, 50, axis=0)
    p95 = np.percentile(clr, 95, axis=0)
    ax.fill_betweenx(z_g, p05, p95, color=cyan, alpha=0.22, label="Enveloppe P5–P95")
    ax.plot(p50, z_g, color=cyan, lw=2.0, label="Médiane P50")
    ax.plot(p05, z_g, color=amber, lw=1.4, ls="--", label="Borne sévère P5")
    ax.axvline(
        lim["min_tower_clearance_m"],
        color=amber,
        lw=1.3,
        ls=":",
        label=f"Marge cible ({lim['min_tower_clearance_m']:.1f} m)",
    )
    ax.axvline(0.0, color=rose, lw=1.8, label="Collision tour (0 m)")
    ax.set_title("1. Dégagement de tour (vent signé 360° + jitter pinces)", fontsize=10.5, fontweight="bold", pad=8)
    ax.set_xlabel("Marge latérale signée peau → tour [m]")
    ax.set_ylabel("Altitude au-dessus de la table z [m]")
    ax.set_xlim(-0.2, max(lim["tower_nominal_gap_m"] + 1.0, float(np.max(p95)) + 0.3))
    ax.set_ylim(0, lim["tower_height_m"])
    ax.grid(True)
    ax.legend(loc="lower right", fontsize=8, framealpha=0.75, facecolor=panel, edgecolor=grid_c)

    # Panel 2: Max-Q |q*alpha| Envelope
    ax = axs[0, 1]
    t_mq = campaign["t_maxq"]
    qa = campaign["q_alpha_traces"]
    for i in range(qa.shape[0]):
        ax.plot(t_mq, qa[i], color=purple, alpha=0.14, lw=0.8)
    qa50 = np.percentile(qa, 50, axis=0)
    qa95 = np.percentile(qa, 95, axis=0)
    qa99 = np.percentile(qa, 99, axis=0)
    ax.fill_between(t_mq, np.percentile(qa, 5, axis=0), qa95, color=purple, alpha=0.24, label="Enveloppe P5–P95")
    ax.plot(t_mq, qa50, color=purple, lw=2.0, label="Médiane P50")
    ax.plot(t_mq, qa99, color=amber, lw=1.4, ls="--", label="P99 (pic rafale)")
    ax.axhline(
        lim["max_q_alpha_kpa_deg"],
        color=rose,
        lw=1.6,
        ls=":",
        label=f"Limite structurale ({lim['max_q_alpha_kpa_deg']:.0f} kPa·deg)",
    )
    ax.set_title("2. Charge structurale |q·α| sous rafale Max-Q (1-cosinus)", fontsize=10.5, fontweight="bold", pad=8)
    ax.set_xlabel("Temps rafale Max-Q [s]")
    ax.set_ylabel("|q · α| [kPa·deg]")
    ax.set_ylim(0, max(lim["max_q_alpha_kpa_deg"] * 1.12, float(np.max(qa)) * 1.1))
    ax.grid(True)
    ax.legend(loc="upper right", fontsize=8, framealpha=0.75, facecolor=panel, edgecolor=grid_c)

    # Panel 3: Nozzle Separation Envelope (Schmucker–Stark)
    ax = axs[1, 0]
    t_p = campaign["t_prop"]
    xs = campaign["x_sep_traces"]
    l_noz = campaign["nozzle_length_m"]
    xs05 = np.percentile(xs, 5, axis=0)
    xs50 = np.percentile(xs, 50, axis=0)
    xs95 = np.percentile(xs, 95, axis=0)
    ax.fill_between(t_p, xs05, xs95, color=emerald, alpha=0.26, label="Enveloppe Schmucker–Stark (P5–P95)")
    ax.plot(t_p, xs50, color=emerald, lw=2.0, label="x_sep médian P50")
    ax.axhline(l_noz, color=cyan, lw=1.2, ls=":", label=f"Lèvre tuyère ({l_noz:.2f} m · écoulement collé)")
    ax.set_title("3. Migration du choc de décollement x_sep(t) à l'allumage", fontsize=10.5, fontweight="bold", pad=8)
    ax.set_xlabel("Temps séquence allumage [s]")
    ax.set_ylabel("Position axiale x_sep [m]")
    ax.set_ylim(-0.04, l_noz * 1.12)
    ax.grid(True)
    ax.legend(loc="lower right", fontsize=8, framealpha=0.75, facecolor=panel, edgecolor=grid_c)
    sl_stats = campaign["summary"]["metrics"]["peak_side_load_kn"]
    ax.text(
        0.03,
        0.88,
        f"Side-load crête : P50 = {sl_stats['p50']:.2f} kN | P95 = {sl_stats['p95']:.2f} kN",
        transform=ax.transAxes,
        fontsize=8.5,
        color=amber,
        bbox={"boxstyle": "round,pad=0.35", "facecolor": bg, "edgecolor": grid_c},
    )

    # Panel 4: Stability & TVC Margin Map (colored by Miles prefactor [2.25, 4.50])
    ax = axs[1, 1]
    re_vals = df["worst_closed_loop_pole_re"].to_numpy()
    beta_vals = df["peak_beta_deg"].to_numpy()
    miles_pref = df["miles_prefactor"].to_numpy()
    sc = ax.scatter(re_vals, beta_vals, c=miles_pref, cmap="viridis", s=46, edgecolors=bg, linewidths=0.6, alpha=0.92)
    ax.axvline(0.0, color=rose, lw=1.6, ls="--", label="Limite instabilité Re(λ) = 0")
    ax.axhline(
        lim["max_tvc_deg"],
        color=amber,
        lw=1.3,
        ls=":",
        label=f"Marge TVC ({lim['max_tvc_deg']:.1f}° / ±8°)",
    )
    ax.set_title("4. Marges GNC sur f1 ±20 % (couleur = préfacteur Miles)", fontsize=10.5, fontweight="bold", pad=8)
    ax.set_xlabel("Pôle boucle fermée le moins amorti Re(λ), tous |λ|>1e-3 [s⁻¹]")
    ax.set_ylabel("Pic de braquage TVC |β_max| [deg]")
    ax.set_xlim(min(float(np.min(re_vals)) - 0.02, -0.14), max(float(np.max(re_vals)) + 0.02, 0.02))
    ax.set_ylim(0, max(lim["max_tvc_deg"] * 1.1, float(np.max(beta_vals)) * 1.15))
    ax.grid(True)
    ax.legend(loc="upper left", fontsize=8, framealpha=0.75, facecolor=panel, edgecolor=grid_c)
    cbar = fig.colorbar(sc, ax=ax, pad=0.02)
    cbar.set_label("Préfacteur NASA de Miles [2,25 ; 4,50]", fontsize=8.5, color=muted)
    cbar.ax.yaxis.set_tick_params(color=muted)

    fig.tight_layout(rect=[0, 0.01, 1, 0.94])
    fig.savefig(fig_path, dpi=160, facecolor=bg)
    plt.close(fig)

    return {"json": json_path, "csv": csv_path, "figure": fig_path}
