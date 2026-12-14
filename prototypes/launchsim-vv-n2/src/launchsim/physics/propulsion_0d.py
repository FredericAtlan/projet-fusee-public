"""Propulsion liquide 0D/1D instationnaire, décollement de tuyère et side-loads.

Références scientifiques implémentées :
1. Seymour, Martin, Nguyen & Greene (NASA MSFC, 2003, NTRS 20050217133) :
   5+1 ODE couplées (continuité chambre, énergie interne, inertance des conduites
   ox/fuel, inertie arbre turbopompe, bilan fraction massique oxydant Y_ox).
2. Gordon & McBride (NASA RP-1311, 1994) :
   Thermochimie (T_ad, gamma, R_gas, c*) interpolée en spline bicubique C^2.
3. Schmucker (1973 / NASA TM-77396), Stark (DLR, AIAA 2005-3940 / 2006-5208),
   Summerfield (1954) & Kalt-Badal (1965) :
   Critères de pression pariétale au décollement naissant dans un divergent Rao.
4. Östlund (KTH/Volvo, 2004) & Dumnov (AIAA 96-3220) :
   Side-loads en régime FSS (mode azimutal m=1) et pic impulsionnel FSS -> RSS.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

import numpy as np
from scipy.integrate import solve_ivp

from launchsim.contracts import EngineThermoTable, smooth_clamp

SeparationCriterion = Literal["schmucker", "stark", "nominal_mid", "summerfield", "kalt_badal"]


def _soft_pos(x: float, eps: float = 1e-2) -> float:
    """Approximation C^inf de max(x, 0) = 0.5 * (x + sqrt(x^2 + eps^2))."""
    return 0.5 * (x + math.sqrt(x * x + eps * eps))


def _soft_max(x: float, floor: float, eps: float = 1e-2) -> float:
    """Approximation C^inf de max(x, floor)."""
    return floor + _soft_pos(x - floor, eps)


def _soft_abs(x: float, eps: float = 1e-3) -> float:
    """Approximation C^inf de |x|."""
    return math.sqrt(x * x + eps * eps)


def _smooth_step(x: float, x0: float, width: float) -> float:
    """Transition sigmoïde C^inf entre 0 et 1 centrée en x0."""
    z = (x - x0) / max(width, 1e-9)
    z = max(-40.0, min(40.0, z))
    return 1.0 / (1.0 + math.exp(-z))


@dataclass
class NozzleGeometry:
    """Contour axisymétrique 1D d'une tuyère en cloche (profil parabolique Rao)."""

    r_throat: float = 0.082        # Rayon au col [m] (A_t ~ 0.02112 m^2)
    expansion_ratio: float = 16.0  # A_e / A_t [-]
    length: float = 1.05           # Longueur col -> lèvre de sortie [m]
    theta_n_deg: float = 30.0      # Demi-angle initial après col [deg]
    theta_e_deg: float = 8.0       # Demi-angle en sortie [deg]
    n_stations: int = 80           # Discrétisation axiale 1D

    x: np.ndarray = field(init=False)
    r: np.ndarray = field(init=False)
    area_ratio: np.ndarray = field(init=False)

    def __post_init__(self) -> None:
        r_e = self.r_throat * math.sqrt(self.expansion_ratio)
        s = np.linspace(0.0, 1.0, self.n_stations)
        t_n = math.tan(math.radians(self.theta_n_deg))
        t_e = math.tan(math.radians(self.theta_e_deg))
        denom = max(t_n - t_e, 1e-4)
        x_ctrl = float(np.clip((r_e - self.r_throat - t_e * self.length) / denom, 0.15 * self.length, 0.65 * self.length))
        r_ctrl = self.r_throat + t_n * x_ctrl

        self.x = 2.0 * (1.0 - s) * s * x_ctrl + (s**2) * self.length
        self.r = ((1.0 - s) ** 2) * self.r_throat + 2.0 * (1.0 - s) * s * r_ctrl + (s**2) * r_e
        self.area_ratio = (self.r / self.r_throat) ** 2

    @property
    def area_throat(self) -> float:
        return math.pi * self.r_throat**2

    @property
    def area_exit(self) -> float:
        return self.area_throat * self.expansion_ratio

    @property
    def divergence_factor(self) -> float:
        """Facteur de perte de divergence moyen pour tuyère en cloche."""
        alpha_eff = 0.5 * math.radians(self.theta_n_deg + self.theta_e_deg)
        return 0.5 * (1.0 + math.cos(alpha_eff))


@dataclass
class EngineParams:
    """Paramètres calibrés d'un moteur LOX/LCH4 (~70 bar, ~240 kN au sol, MR ~ 3.35)."""

    v_chamber: float = 0.035         # Volume de chambre [m^3] (L* ~ 1.66 m)
    nozzle: NozzleGeometry = field(default_factory=NozzleGeometry)

    # Conduites d'alimentation (inertance A/L et résistance vannes ouvertes)
    a_over_l_ox: float = 0.0025      # Inertance A_ox / L_ox [m]
    a_over_l_fuel: float = 0.0016    # Inertance A_fuel / L_fuel [m]
    r_hyd_ox_open: float = 2.05e6    # Résistance hydraulique vannes ouvertes [m^-4]
    r_hyd_fuel_open: float = 8.55e6  # Résistance hydraulique vannes ouvertes [m^-4]
    p_tank_ox: float = 4.0e5         # Pression réservoir LOX [Pa]
    p_tank_fuel: float = 4.0e5       # Pression réservoir LCH4 [Pa]

    # Turbopompe (dP_pump = k_p * omega^2 ; turbine à caractéristique Euler décroissante)
    i_shaft: float = 0.38            # Inertie polaire arbre [kg*m^2]
    omega_nom: float = 2600.0        # Vitesse nominale [rad/s] (~24 800 RPM)
    omega_runaway: float = 5200.0    # Vitesse d'emballement turbine [rad/s]
    k_pump_ox: float = 1.35          # [Pa / (rad/s)^2]
    k_pump_fuel: float = 1.35        # [Pa / (rad/s)^2]
    eta_pump: float = 0.72           # Rendement hydraulique pompes [-]
    k_turb_pc: float = 2.25e-4       # Gain couple turbine [N*m/Pa]
    b_shaft: float = 0.004           # Frottement visqueux arbre [N*m*s/rad]
    tau_starter_peak: float = 750.0  # Couple pyrodémarreur [N*m]
    t_starter_end: float = 0.90      # Fin du pyrodémarreur [s]

    # Séquence d'ouverture vannes et allumage (C^inf régularisée)
    t_valve_ox_start: float = 0.05
    t_valve_ox_dur: float = 0.45
    t_valve_fuel_start: float = 0.12
    t_valve_fuel_dur: float = 0.45
    t_ign_start: float = 0.18
    t_ign_tau: float = 0.10
    q_wall_frac: float = 0.03        # Pertes thermiques paroi chambre (3 %)

    # Paramètres side-loads
    side_load_freq_hz: float = 14.5  # Fréquence dominante mode m=1 (FSS)
    fss_rss_npr_center: float = 28.0 # Rapport Pc/Pa médian de transition FSS -> RSS
    fss_rss_npr_width: float = 4.5   # Largeur de bande de transition


def _smooth_ramp_c2(t: float, t0: float, dur: float, v_min: float = 2e-3) -> float:
    """Polynôme quintique C^2 (smoothstep d'ordre 5) entre v_min et 1.0."""
    if t <= t0:
        return v_min
    if t >= t0 + dur:
        return 1.0
    xi = (t - t0) / dur
    s5 = xi * xi * xi * (xi * (xi * 6.0 - 15.0) + 10.0)
    return v_min + (1.0 - v_min) * s5


def compute_throat_mdot(
    pc_pa: float,
    t_chamber_k: float,
    gamma: float,
    r_gas: float,
    p_amb: float,
    area_throat: float,
) -> float:
    """Débit massique isentropique au col, régularisé C^2 autour du seuil d'amorçage."""
    p_crit_ratio = (2.0 / (gamma + 1.0)) ** (gamma / (gamma - 1.0))
    rt_safe = _soft_max(r_gas * t_chamber_k, 100.0, eps=1.0)
    pc_safe = _soft_max(pc_pa, p_amb, eps=250.0)

    # Pression de sortie effective bornée doucement au-dessus de p_crit_ratio * pc_safe
    pr_raw = p_amb / pc_safe
    pr_eff = smooth_clamp(pr_raw, p_crit_ratio, 1.0, eps=0.015)

    # Formule de Saint-Venant exacte sur [p_crit_ratio, 1.0] (se raccorde C^1 au débit bloqué)
    term = _soft_pos(1.0 - pr_eff ** ((gamma - 1.0) / gamma), eps=1e-5)
    mdot_sv = (
        pc_safe
        * area_throat
        * math.sqrt(2.0 * gamma / ((gamma - 1.0) * rt_safe))
        * (pr_eff ** (1.0 / gamma))
        * math.sqrt(term)
    )
    # Atténuation douce à 0 quand pc_pa <= p_amb (évite tout flux parasite à t=0)
    gate = _smooth_step(pc_pa - p_amb, 400.0, 200.0)
    return gate * mdot_sv


def solve_supersonic_mach(area_ratio: np.ndarray, gamma: float) -> np.ndarray:
    """Résout la branche supersonique (M >= 1) de la relation Aire-Mach par Newton-Raphson."""
    g1 = gamma + 1.0
    gm1 = gamma - 1.0
    exp_p = g1 / (2.0 * gm1)
    coeff = (2.0 / g1) ** exp_p

    eps = np.maximum(area_ratio, 1.0)
    M = 1.0 + np.sqrt(np.maximum(eps - 1.0, 0.0)) * 1.65
    M = np.where(eps <= 1.0 + 1e-9, 1.0, M)

    for _ in range(18):
        term = 1.0 + 0.5 * gm1 * M * M
        f = (coeff / M) * (term**exp_p) - eps
        df = (coeff * term ** (exp_p - 1.0)) * ((exp_p * gm1 * M) / M - term / (M * M))
        step = np.where(eps <= 1.0 + 1e-9, 0.0, f / np.where(np.abs(df) > 1e-12, df, 1e-12))
        M = np.maximum(1.0 + 1e-6, M - step)
        if np.max(np.abs(step)) < 1e-10:
            break
    return np.where(eps <= 1.0 + 1e-9, 1.0, M)


def separation_pressure_ratio(
    mach: np.ndarray,
    pc_pa: float,
    p_amb: float,
    criterion: SeparationCriterion = "nominal_mid",
) -> np.ndarray:
    """Retourne le rapport critique p_sep / p_a selon le critère choisi."""
    npr = max(pc_pa / max(p_amb, 1.0), 1.01)
    m_safe = np.maximum(mach, 1.05)

    schmucker = np.power(np.maximum(1.88 * m_safe - 1.0, 0.15), -0.64)
    stark = np.minimum(math.pi / (3.0 * m_safe), 0.95)
    summerfield = np.full_like(m_safe, 0.35)
    kalt_badal = np.full_like(m_safe, (2.0 / 3.0) * (npr ** (-0.2)))

    if criterion == "schmucker":
        return schmucker
    if criterion == "stark":
        return stark
    if criterion == "summerfield":
        return summerfield
    if criterion == "kalt_badal":
        return kalt_badal
    return 0.5 * (schmucker + stark)


@dataclass
class NozzleFlowState:
    """Profil 1D complet de la tuyère et bilan d'efforts à un instant donné."""

    mach_profile: np.ndarray
    p_wall_ideal: np.ndarray
    p_wall_actual: np.ndarray
    t_static: np.ndarray
    x_sep_schmucker: float
    x_sep_stark: float
    x_sep_active: float
    separated: bool
    thrust_axial_n: float
    side_load_fss_n: float
    side_load_rss_pulse_n: float
    side_load_total_n: float
    mdot_nozzle: float


def evaluate_nozzle_1d(
    pc_pa: float,
    t_chamber_k: float,
    gamma: float,
    r_gas: float,
    p_amb: float,
    nozzle: NozzleGeometry,
    t_sim: float = 0.0,
    criterion: SeparationCriterion = "nominal_mid",
    params: EngineParams | None = None,
) -> NozzleFlowState:
    """Calcule l'écoulement 1D, le décollement Schmucker-Stark, la poussée et les side-loads."""
    params = params or EngineParams(nozzle=nozzle)
    a_t = nozzle.area_throat
    mdot = compute_throat_mdot(pc_pa, t_chamber_k, gamma, r_gas, p_amb, a_t)
    p_crit_ratio = (2.0 / (gamma + 1.0)) ** (gamma / (gamma - 1.0))

    mach = solve_supersonic_mach(nozzle.area_ratio, gamma)
    isen_t = 1.0 + 0.5 * (gamma - 1.0) * mach**2
    p_wall_ideal = pc_pa * np.power(isen_t, -gamma / (gamma - 1.0))
    t_static = t_chamber_k / isen_t

    def _locate_sep(crit: SeparationCriterion) -> tuple[int, float]:
        if pc_pa <= p_amb / p_crit_ratio:
            return 0, 0.0
        p_sep_crit = p_amb * separation_pressure_ratio(mach, pc_pa, p_amb, crit)
        idx_arr = np.where(p_wall_ideal < p_sep_crit)[0]
        if idx_arr.size == 0:
            return nozzle.n_stations - 1, float(nozzle.length)
        idx = int(idx_arr[0])
        return idx, float(nozzle.x[idx])

    _, x_sep_sch = _locate_sep("schmucker")
    _, x_sep_stk = _locate_sep("stark")
    idx_sep, x_sep_act = _locate_sep(criterion)
    separated = idx_sep < (nozzle.n_stations - 1)

    p_wall_actual = p_wall_ideal.copy()
    if separated:
        if pc_pa <= p_amb / p_crit_ratio:
            p_wall_actual[:] = p_amb
        else:
            p_recomp = 0.96 * p_amb
            tail = np.linspace(0.0, 1.0, nozzle.n_stations - idx_sep)
            p_wall_actual[idx_sep:] = p_wall_ideal[idx_sep] + (p_recomp - p_wall_ideal[idx_sep]) * (
                1.0 - np.exp(-5.0 * tail)
            )

    if pc_pa <= p_amb * 1.0001:
        thrust = 0.0
    elif pc_pa <= p_amb / p_crit_ratio:
        thrust = max(mdot * math.sqrt(max(gamma * r_gas * t_chamber_k, 1.0)) * 0.5, 0.0)
    else:
        m_eff = float(mach[idx_sep])
        t_eff = float(t_static[idx_sep])
        v_eff = m_eff * math.sqrt(max(gamma * r_gas * t_eff, 1.0))
        a_eff = math.pi * float(nozzle.r[idx_sep]) ** 2
        p_eff = float(p_wall_ideal[idx_sep])
        if separated:
            d_area = np.diff(math.pi * nozzle.r[idx_sep:] ** 2)
            p_mid = 0.5 * (p_wall_actual[idx_sep:-1] + p_wall_actual[idx_sep + 1 :])
            f_sep_zone = float(np.sum((p_mid - p_amb) * d_area))
        else:
            f_sep_zone = 0.0
        thrust = nozzle.divergence_factor * mdot * v_eff + (p_eff - p_amb) * a_eff + f_sep_zone

    side_fss = 0.0
    side_rss = 0.0
    if separated and pc_pa > p_amb / p_crit_ratio and idx_sep > 1:
        dp_dx = abs(float(p_wall_ideal[idx_sep] - p_wall_ideal[idx_sep - 1])) / max(
            float(nozzle.x[idx_sep] - nozzle.x[idx_sep - 1]), 1e-4
        )
        r_sep = float(nozzle.r[idx_sep])
        delta_p_shock = max(p_amb - float(p_wall_ideal[idx_sep]), 0.0)
        grad_factor = float(np.clip((dp_dx * nozzle.length) / max(pc_pa, 1e5), 0.1, 2.5))
        amp_fss = 0.08 * delta_p_shock * (2.0 * r_sep * 0.14 * nozzle.length) * grad_factor
        w1 = 2.0 * math.pi * params.side_load_freq_hz
        side_fss = amp_fss * (0.72 * math.sin(w1 * t_sim) + 0.28 * math.sin(1.618 * w1 * t_sim + 0.9))

        npr = pc_pa / max(p_amb, 1.0)
        gauss = math.exp(-0.5 * ((npr - params.fss_rss_npr_center) / params.fss_rss_npr_width) ** 2)
        side_rss = 0.032 * max(thrust, 1e4) * gauss * math.sin(0.5 * w1 * t_sim + 0.4)

    return NozzleFlowState(
        mach_profile=mach,
        p_wall_ideal=p_wall_ideal,
        p_wall_actual=p_wall_actual,
        t_static=t_static,
        x_sep_schmucker=x_sep_sch,
        x_sep_stark=x_sep_stk,
        x_sep_active=x_sep_act,
        separated=separated,
        thrust_axial_n=max(thrust, 0.0),
        side_load_fss_n=side_fss,
        side_load_rss_pulse_n=side_rss,
        side_load_total_n=side_fss + side_rss,
        mdot_nozzle=mdot,
    )


class LiquidEngine0DModel:
    """Système de 5+1 ODE couplées (Seymour et al., NASA MSFC 2003) à Jacobien C^2."""

    def __init__(
        self,
        thermo: EngineThermoTable,
        params: EngineParams | None = None,
        p_amb: float = 101_325.0,
        criterion: SeparationCriterion = "nominal_mid",
    ) -> None:
        self.thermo = thermo
        self.params = params or EngineParams()
        self.p_amb = p_amb
        self.criterion = criterion

    def initial_state(self, t_amb_k: float = 290.0) -> np.ndarray:
        """Condition initiale ambiante avant ouverture des vannes (chambre purgée)."""
        y_ox_0 = 0.77  # MR ~ 3.35 nominal
        _, gamma0, r_gas0, _ = self.thermo.query(self.p_amb, y_ox_0 / (1.0 - y_ox_0))
        rho0 = self.p_amb / (r_gas0 * t_amb_k)
        rho_u0 = self.p_amb / (gamma0 - 1.0)
        return np.array([rho0, rho_u0, 0.0, 0.0, 0.0, y_ox_0], dtype=float)

    def rhs(self, t: float, y: np.ndarray) -> np.ndarray:
        """Second membre dy/dt régularisé C^2 pour convergence rapide sous Radau / BDF."""
        rho_c, rho_u_c, mdot_ox, mdot_fuel, omega_tp, y_ox = y
        p = self.params

        rho_safe = _soft_max(rho_c, 0.05, eps=0.01)
        y_ox_safe = smooth_clamp(y_ox, 0.45, 0.90, eps=0.01)
        mr = y_ox_safe / (1.0 - y_ox_safe)

        _, gamma_est, _, _ = self.thermo.query(_soft_max(0.15 * rho_u_c, self.p_amb, eps=5e3), mr)
        pc_est = _soft_max((gamma_est - 1.0) * rho_u_c, 0.5 * self.p_amb, eps=5e3)
        t_ad, gamma, r_gas, _ = self.thermo.query(pc_est, mr)
        pc_pa = _soft_max((gamma - 1.0) * rho_u_c, 0.5 * self.p_amb, eps=5e3)
        t_c = _soft_max(pc_pa / (rho_safe * r_gas), 220.0, eps=5.0)
        cp = gamma * r_gas / (gamma - 1.0)

        # 1. Débit massique analytique C^2 au col
        mdot_noz = compute_throat_mdot(pc_pa, t_c, gamma, r_gas, self.p_amb, p.nozzle.area_throat)

        # 2. Pressions de refoulement pompes & ouverture vannes (C^2 quintique)
        v_ox = _smooth_ramp_c2(t, p.t_valve_ox_start, p.t_valve_ox_dur)
        v_fuel = _smooth_ramp_c2(t, p.t_valve_fuel_start, p.t_valve_fuel_dur)
        w_pos = _soft_pos(omega_tp, eps=2.0)
        p_pump_ox = p.p_tank_ox + p.k_pump_ox * (w_pos**2)
        p_pump_fuel = p.p_tank_fuel + p.k_pump_fuel * (w_pos**2)

        r_ox = p.r_hyd_ox_open / (v_ox**2)
        r_fuel = p.r_hyd_fuel_open / (v_fuel**2)

        # ODE 3 & 4 : Inertance de conduites (Seymour Eq. 3)
        d_mdot_ox = p.a_over_l_ox * (
            p_pump_ox - pc_pa - r_ox * mdot_ox * _soft_abs(mdot_ox, eps=0.05) / (2.0 * self.thermo.rho_ox)
        )
        d_mdot_fuel = p.a_over_l_fuel * (
            p_pump_fuel - pc_pa - r_fuel * mdot_fuel * _soft_abs(mdot_fuel, eps=0.05) / (2.0 * self.thermo.rho_fuel)
        )

        # ODE 5 : Dynamique arbre turbopompe (caractéristique Euler auto-stabilisante)
        tau_starter = p.tau_starter_peak * math.exp(-3.0 * (t / p.t_starter_end) ** 2)
        droop = _soft_pos(1.0 - w_pos / p.omega_runaway, eps=0.02)
        tau_turb = p.k_turb_pc * _soft_pos(pc_pa - self.p_amb, eps=2e3) * droop
        w_eff = _soft_max(w_pos, 50.0, eps=5.0)
        dp_ox = _soft_pos(p_pump_ox - p.p_tank_ox, eps=1e3)
        dp_fuel = _soft_pos(p_pump_fuel - p.p_tank_fuel, eps=1e3)
        mdot_in_ox = _soft_pos(mdot_ox, eps=0.02)
        mdot_in_fuel = _soft_pos(mdot_fuel, eps=0.02)
        p_hyd = (mdot_in_ox * dp_ox / self.thermo.rho_ox) + (mdot_in_fuel * dp_fuel / self.thermo.rho_fuel)
        tau_pump = p_hyd / (p.eta_pump * w_eff)
        d_omega_tp = (tau_starter + tau_turb - tau_pump - p.b_shaft * omega_tp) / p.i_shaft

        # ODE 1 : Continuité chambre (Seymour Eq. 1)
        mdot_in = mdot_in_ox + mdot_in_fuel
        d_rho_c = (mdot_in - mdot_noz) / p.v_chamber

        # ODE 2 : Énergie interne chambre (Seymour Eq. 2)
        ign_prog = _smooth_step(t, p.t_ign_start + 0.08, 0.04) * (
            1.0 - math.exp(-_soft_pos(t - p.t_ign_start, eps=0.01) / p.t_ign_tau)
        )
        t_eff_in = 290.0 + ign_prog * (t_ad - 290.0)
        h0_in_rate = mdot_in * cp * t_eff_in * (1.0 - p.q_wall_frac * ign_prog)
        h0_out_rate = mdot_noz * cp * t_c
        d_rho_u_c = (h0_in_rate - h0_out_rate) / p.v_chamber

        # ODE 6 (bilan OFR) : Fraction massique oxydant dans la chambre (Seymour Eq. 5)
        m_total_cv = _soft_max(rho_safe * p.v_chamber, 1e-3, eps=1e-4)
        d_y_ox = (mdot_in_ox - y_ox_safe * mdot_in) / m_total_cv

        return np.array([d_rho_c, d_rho_u_c, d_mdot_ox, d_mdot_fuel, d_omega_tp, d_y_ox], dtype=float)

    def simulate_startup(
        self,
        t_span: tuple[float, float] = (0.0, 3.0),
        dt_out: float = 0.01,
        method: str = "Radau",
        rtol: float = 1e-6,
        atol: float = 1e-8,
    ) -> dict[str, np.ndarray]:
        """Intègre le transitoire d'allumage sous solve_ivp(method='Radau')."""
        t_eval = np.arange(t_span[0], t_span[1] + 0.5 * dt_out, dt_out)
        sol = solve_ivp(
            fun=self.rhs,
            t_span=t_span,
            y0=self.initial_state(),
            method=method,
            t_eval=t_eval,
            rtol=rtol,
            atol=atol,
        )
        if not sol.success:
            raise RuntimeError(f"Échec solve_ivp({method}) : {sol.message}")

        n = sol.t.size
        pc_arr = np.zeros(n)
        tc_arr = np.zeros(n)
        thrust_arr = np.zeros(n)
        mdot_noz_arr = np.zeros(n)
        x_sep_arr = np.zeros(n)
        x_sep_sch_arr = np.zeros(n)
        x_sep_stk_arr = np.zeros(n)
        side_load_arr = np.zeros(n)
        mr_arr = np.zeros(n)

        for i in range(n):
            rho_c, rho_u_c, _, _, _, y_ox = sol.y[:, i]
            y_ox_s = smooth_clamp(y_ox, 0.45, 0.90, eps=0.01)
            mr = y_ox_s / (1.0 - y_ox_s)
            _, gamma_e, _, _ = self.thermo.query(max(0.15 * rho_u_c, self.p_amb), mr)
            pc_e = max((gamma_e - 1.0) * rho_u_c, 0.5 * self.p_amb)
            _, gamma, r_gas, _ = self.thermo.query(pc_e, mr)
            pc_pa = max((gamma - 1.0) * rho_u_c, 0.5 * self.p_amb)
            t_c = max(pc_pa / (max(rho_c, 0.05) * r_gas), 220.0)

            ns = evaluate_nozzle_1d(
                pc_pa=pc_pa,
                t_chamber_k=t_c,
                gamma=gamma,
                r_gas=r_gas,
                p_amb=self.p_amb,
                nozzle=self.params.nozzle,
                t_sim=float(sol.t[i]),
                criterion=self.criterion,
                params=self.params,
            )
            pc_arr[i] = pc_pa
            tc_arr[i] = t_c
            thrust_arr[i] = ns.thrust_axial_n
            mdot_noz_arr[i] = ns.mdot_nozzle
            x_sep_arr[i] = ns.x_sep_active
            x_sep_sch_arr[i] = ns.x_sep_schmucker
            x_sep_stk_arr[i] = ns.x_sep_stark
            side_load_arr[i] = ns.side_load_total_n
            mr_arr[i] = mr

        return {
            "t": sol.t,
            "rho_c": sol.y[0],
            "rho_u_c": sol.y[1],
            "mdot_ox": sol.y[2],
            "mdot_fuel": sol.y[3],
            "omega_tp": sol.y[4],
            "y_ox": sol.y[5],
            "mr": mr_arr,
            "pc_pa": pc_arr,
            "tc_k": tc_arr,
            "thrust_n": thrust_arr,
            "mdot_noz": mdot_noz_arr,
            "x_sep_m": x_sep_arr,
            "x_sep_schmucker_m": x_sep_sch_arr,
            "x_sep_stark_m": x_sep_stk_arr,
            "side_load_n": side_load_arr,
            "nfev": np.array([sol.nfev]),
        }


if __name__ == "__main__":
    table_path = Path("data/generated/engine_tables.json")
    if not table_path.exists():
        table_path = Path("data/manual/engine_tables.json")
    thermo = EngineThermoTable.from_json(table_path)
    model = LiquidEngine0DModel(thermo=thermo)
    res = model.simulate_startup(t_span=(0.0, 3.0), dt_out=0.01, method="Radau")
    print(f"Radau converged in {int(res['nfev'][0])} RHS evals (C^2 smoothed)")
    print(f"Pc_final       = {res['pc_pa'][-1] * 1e-5:.2f} bar")
    print(f"Tc_final       = {res['tc_k'][-1]:.1f} K")
    print(f"MR_final       = {res['mr'][-1]:.3f}")
    print(f"Thrust_final   = {res['thrust_n'][-1] * 1e-3:.2f} kN")
    print(f"mdot_in / noz  = {res['mdot_ox'][-1] + res['mdot_fuel'][-1]:.2f} / {res['mdot_noz'][-1]:.2f} kg/s")
    print(f"x_sep_final    = {res['x_sep_m'][-1]:.3f} m / {model.params.nozzle.length:.3f} m")
    print(f"Peak side-load = {np.max(np.abs(res['side_load_n'])) * 1e-3:.2f} kN")
