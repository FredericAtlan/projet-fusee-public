"""Socle N2 : fichier véhicule unique (`VehicleSpec`) et adaptateurs vers chaque module.

Avant ce module, chaque brique portait ses propres valeurs : 18,5 t et 260 kN (solver), 18,5 t et 245 kN
(pas de tir), 21,2 t et 220 kN (flexion à Max-Q), portance linéaire stable (solver) contre CP devant le CG
(flexion). Ici, une seule source : `data/vehicle/generique.json`, et des adaptateurs qui en dérivent
la configuration de chaque module :

- `engine_curves()`       : poussée et débit tirés du modèle moteur 0D (transitoire et régime établi) ;
- `aero_normal()`         : effort normal de Jorgensen (0 à 180°) et position du centre de poussée ;
- `aero_linear()`         : pente dC_N/dα et bras du CP à petite incidence, dérivés de Jorgensen ;
- `to_6dof_config()`      : configuration du propagateur 6-DOF ;
- `to_pad_params()`       : paramètres de la table de lancement ;
- `to_flex_params(t)`     : paramètres du modèle souple au temps de vol t (masse, poussée, aéro cohérents).

Toutes les grandeurs du fichier sont des hypothèses génériques (voir son champ `statut`).
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field, replace
from functools import lru_cache
from pathlib import Path

import numpy as np

from launchsim.physics.aero_pad import jorgensen_normal_and_moment

G0 = 9.80665
P_SL = 101_325.0
DEFAULT_SPEC_PATH = Path(__file__).resolve().parents[2] / "data" / "vehicle" / "generique.json"
DEFAULT_THERMO_PATH = Path(__file__).resolve().parents[2] / "data" / "manual" / "engine_tables.json"


@dataclass(frozen=True)
class EngineCurves:
    """Courbes moteur issues du modèle 0D : transitoire d'allumage au sol et régime établi."""

    t_s: np.ndarray                # temps depuis l'ordre d'allumage [s]
    thrust_sl_n: np.ndarray        # poussée au niveau de la mer pendant le transitoire [N]
    mdot_kg_s: np.ndarray          # débit tuyère pendant le transitoire [kg/s]
    thrust_sl_ss_n: float          # poussée de régime au niveau de la mer [N]
    mdot_ss_kg_s: float            # débit de régime [kg/s]
    area_exit_m2: float            # section de sortie [m²]
    r_exit_m: float                # rayon de sortie [m]
    pc_ss_pa: float                # pression chambre de régime [Pa]

    @property
    def thrust_vac_ss_n(self) -> float:
        return self.thrust_sl_ss_n + P_SL * self.area_exit_m2

    def thrust_ss(self, p_amb_pa: float) -> float:
        """Poussée de régime à la pression ambiante p (tuyère amorcée) : F = F_vide − p·A_e."""
        return max(self.thrust_vac_ss_n - p_amb_pa * self.area_exit_m2, 0.0)

    def isp_ss(self, p_amb_pa: float) -> float:
        return self.thrust_ss(p_amb_pa) / (self.mdot_ss_kg_s * G0)

    def thrust_startup(self, t: float) -> float:
        """Poussée au sol pendant le transitoire (interpolée), puis régime établi."""
        if t <= self.t_s[0]:
            return 0.0
        if t >= self.t_s[-1]:
            return self.thrust_sl_ss_n
        return float(np.interp(t, self.t_s, self.thrust_sl_n))

    def time_to_fraction(self, fraction: float) -> float:
        """Premier instant où la poussée au sol atteint `fraction` × régime."""
        target = fraction * self.thrust_sl_ss_n
        idx = np.nonzero(self.thrust_sl_n >= target)[0]
        if idx.size == 0:
            return float(self.t_s[-1])
        i = int(idx[0])
        if i == 0:
            return float(self.t_s[0])
        t0, t1 = self.t_s[i - 1], self.t_s[i]
        f0, f1 = self.thrust_sl_n[i - 1], self.thrust_sl_n[i]
        return float(t0 + (target - f0) * (t1 - t0) / max(f1 - f0, 1e-9))


@lru_cache(maxsize=4)
def _engine_curves_cached(thermo_path: str, t_regime_s: float, dt_out: float) -> EngineCurves:
    from launchsim.contracts import EngineThermoTable
    from launchsim.physics.propulsion_0d import LiquidEngine0DModel

    thermo = EngineThermoTable.from_json(thermo_path)
    model = LiquidEngine0DModel(thermo=thermo)
    res = model.simulate_startup(t_span=(0.0, t_regime_s), dt_out=dt_out, method="Radau")
    noz = model.params.nozzle
    a_e = float(noz.area_exit)
    return EngineCurves(
        t_s=np.asarray(res["t"], dtype=float),
        thrust_sl_n=np.asarray(res["thrust_n"], dtype=float),
        mdot_kg_s=np.asarray(res["mdot_noz"], dtype=float),
        thrust_sl_ss_n=float(res["thrust_n"][-1]),
        mdot_ss_kg_s=float(res["mdot_noz"][-1]),
        area_exit_m2=a_e,
        r_exit_m=math.sqrt(a_e / math.pi),
        pc_ss_pa=float(res["pc_pa"][-1]),
    )


@dataclass(frozen=True)
class VehicleSpec:
    """Contrat véhicule unique (lu depuis JSON)."""

    nom: str
    m0_kg: float
    m_dry_kg: float
    i_full_body: tuple[float, float, float]
    i_dry_body: tuple[float, float, float]
    length_m: float
    diameter_m: float
    volume_m3: float
    planform_m2: float
    x_cg_from_nose_m: float
    x_planform_centroid_from_nose_m: float
    cd_0: float
    cd_trans_peak: float
    cm_q: float
    c_dn_crossflow: float
    eta_finite_cyl: float
    t_regime_s: float
    l_exit_from_cg_m: float
    release_thrust_fraction: float
    tower_height_m: float
    tower_gap_m: float
    maxq_q_dyn_pa: float
    maxq_v_air_m_s: float
    source_path: str = ""
    thermo_path: str = field(default=str(DEFAULT_THERMO_PATH))

    # ------------------------------------------------------------------ chargement
    @classmethod
    def from_json(cls, path: Path | str = DEFAULT_SPEC_PATH, thermo_path: Path | str = DEFAULT_THERMO_PATH) -> "VehicleSpec":
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        m, i, g, a, p = raw["masse"], raw["inertie"], raw["geometrie"], raw["aero"], raw["propulsion"]
        return cls(
            nom=str(raw["nom"]),
            m0_kg=float(m["m0_kg"]),
            m_dry_kg=float(m["m_seche_kg"]),
            i_full_body=tuple(float(v) for v in i["pleine_kg_m2"]),
            i_dry_body=tuple(float(v) for v in i["seche_kg_m2"]),
            length_m=float(g["longueur_m"]),
            diameter_m=float(g["diametre_m"]),
            volume_m3=float(g["volume_m3"]),
            planform_m2=float(g["surface_en_plan_m2"]),
            x_cg_from_nose_m=float(g["x_cg_depuis_nez_m"]),
            x_planform_centroid_from_nose_m=float(g["x_centroide_en_plan_depuis_nez_m"]),
            cd_0=float(a["cd_0"]),
            cd_trans_peak=float(a["cd_transsonique_pic"]),
            cm_q=float(a["cm_q"]),
            c_dn_crossflow=float(a["c_dn_travers"]),
            eta_finite_cyl=float(a["eta_cylindre_fini"]),
            t_regime_s=float(p["t_regime_s"]),
            l_exit_from_cg_m=float(p["l_sortie_tuyere_depuis_cg_m"]),
            release_thrust_fraction=float(p["lacher_pinces"]["fraction"]),
            tower_height_m=float(raw["pas_de_tir"]["hauteur_tour_m"]),
            tower_gap_m=float(raw["pas_de_tir"]["ecart_tour_m"]),
            maxq_q_dyn_pa=float(raw["max_q"]["pression_dynamique_pa"]),
            maxq_v_air_m_s=float(raw["max_q"]["vitesse_air_m_s"]),
            source_path=str(path),
            thermo_path=str(thermo_path),
        )

    # ------------------------------------------------------------------ géométrie et masse
    @property
    def s_ref_m2(self) -> float:
        return math.pi * (0.5 * self.diameter_m) ** 2

    @property
    def z_cg_above_base_m(self) -> float:
        return self.length_m - self.x_cg_from_nose_m

    def engine_curves(self, dt_out: float = 0.02) -> EngineCurves:
        return _engine_curves_cached(self.thermo_path, self.t_regime_s, dt_out)

    def mass_at(self, t_flight_s: float) -> float:
        """Masse après t secondes de vol au débit de régime (ergols épuisés : masse sèche)."""
        mdot = self.engine_curves().mdot_ss_kg_s
        return max(self.m0_kg - mdot * max(t_flight_s, 0.0), self.m_dry_kg)

    def inertia_at(self, mass_kg: float) -> np.ndarray:
        frac = float(np.clip((mass_kg - self.m_dry_kg) / max(self.m0_kg - self.m_dry_kg, 1e-9), 0.0, 1.0))
        return np.asarray(self.i_dry_body) + frac * (np.asarray(self.i_full_body) - np.asarray(self.i_dry_body))

    # ------------------------------------------------------------------ aérodynamique
    def aero_normal(self, alpha_total_rad: float) -> tuple[float, float]:
        """(C_N, bras du CP en avant du CG [m]) de Jorgensen pour une incidence totale dans [0, π]."""
        c_n, _, x_ac = jorgensen_normal_and_moment(
            alpha_rad=alpha_total_rad,
            area_ref=self.s_ref_m2,
            area_base=self.s_ref_m2,
            area_planform=self.planform_m2,
            volume=self.volume_m3,
            length=self.length_m,
            x_ref_len=self.diameter_m,
            x_moment_center=self.x_cg_from_nose_m,
            x_planform_centroid=self.x_planform_centroid_from_nose_m,
            c_dn=self.c_dn_crossflow,
            eta_finite_cyl=self.eta_finite_cyl,
        )
        return float(c_n), float(self.x_cg_from_nose_m - x_ac)

    def aero_linear(self, alpha_small_rad: float = 1e-5) -> tuple[float, float]:
        """(dC_N/dα [1/rad], bras du CP en avant du CG [m]) à petite incidence."""
        c_n, arm = self.aero_normal(alpha_small_rad)
        return c_n / alpha_small_rad, arm

    def cd_axial(self, mach: float) -> float:
        return self.cd_0 + self.cd_trans_peak * math.exp(-((mach - 1.05) / 0.25) ** 2)

    # ------------------------------------------------------------------ adaptateurs
    def to_6dof_config(self, **overrides):
        from launchsim.core.solver import Vehicle6DOFConfig

        c_na, arm = self.aero_linear()
        cfg = Vehicle6DOFConfig(
            mass_0=self.m0_kg,
            mass_dry=self.m_dry_kg,
            i_0_body=np.asarray(self.i_full_body, dtype=float),
            i_dry_body=np.asarray(self.i_dry_body, dtype=float),
            s_ref_m2=self.s_ref_m2,
            l_ref_m=self.diameter_m,
            cd_0=self.cd_0,
            c_na=c_na,
            cm_q=self.cm_q,
            x_cg_to_cp_m=arm,
            l_exit_m=self.l_exit_from_cg_m,
            r_exit_m=self.engine_curves().r_exit_m,
            aero_model="jorgensen",
            aero_normal_fn=self.aero_normal,
            cd_fn=self.cd_axial,
        )
        return replace(cfg, **overrides) if overrides else cfg

    def to_pad_params(self, **overrides):
        from launchsim.physics.pad_release import HoldDownPadParams

        p = HoldDownPadParams(
            mass_kg=self.m0_kg,
            i_yy_kg_m2=float(self.i_full_body[1]),
            z_cg_above_pad_m=self.z_cg_above_base_m,
        )
        return replace(p, **overrides) if overrides else p

    def to_flex_params(self, t_flight_s: float, p_amb_pa: float, q_dyn_pa: float | None = None,
                       v_air_m_s: float | None = None, mass_kg: float | None = None, throttle: float = 1.0,
                       **overrides):
        """Paramètres du modèle souple au temps de vol t : masse, inertie, poussée et aéro tirés du véhicule.

        La masse liquide ballottante (6 t dans la v6) est bornée par les ergols restants.
        """
        from launchsim.physics.coupled_flex import FlexibleVehicleParams

        base = FlexibleVehicleParams()
        mass = self.mass_at(t_flight_s) if mass_kg is None else mass_kg
        liquid = min(base.tank_liquid_mass_kg, max(mass - self.m_dry_kg, 0.0) * 0.5)
        c_na, arm = self.aero_linear()
        p = replace(
            base,
            m_fixed=mass - liquid,
            i_fixed=float(self.inertia_at(mass)[1]),
            thrust_n=throttle * self.engine_curves().thrust_ss(p_amb_pa),
            l_gimbal=self.l_exit_from_cg_m,
            tank_liquid_mass_kg=liquid,
            q_dyn_pa=self.maxq_q_dyn_pa if q_dyn_pa is None else q_dyn_pa,
            v_air_m_s=self.maxq_v_air_m_s if v_air_m_s is None else v_air_m_s,
            s_ref_m2=self.s_ref_m2,
            c_na_per_rad=c_na,
            x_cp_m=arm,
        )
        return replace(p, **overrides) if overrides else p


def load_default_vehicle() -> VehicleSpec:
    return VehicleSpec.from_json(DEFAULT_SPEC_PATH)
