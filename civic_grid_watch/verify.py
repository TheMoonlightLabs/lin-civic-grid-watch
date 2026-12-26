"""Cross-verification and deterministic snapshot hashing."""

from __future__ import annotations

import hashlib
import json
from typing import Any

from .sources import GridIntensityRecord


ZERO_CARBON_FUELS = frozenset({"wind", "solar", "hydro", "nuclear"})
RENEWABLE_FUELS = frozenset({"wind", "solar", "hydro", "biomass"})


def compute_generation_summary(mix: dict[str, float]) -> dict[str, float]:
    """Compute renewable, zero-carbon, and fossil shares from generation mix."""
    total = sum(mix.values())
    renewable = sum(v for k, v in mix.items() if k in RENEWABLE_FUELS)
    zero_carbon = sum(v for k, v in mix.items() if k in ZERO_CARBON_FUELS)
    fossil = sum(v for k, v in mix.items() if k in {"gas", "coal", "oil"})
    return {
        "total_pct": round(total, 2),
        "renewable_pct": round(renewable, 2),
        "zero_carbon_pct": round(zero_carbon, 2),
        "fossil_pct": round(fossil, 2),
    }


def cross_verify_intensity(
    intensity: GridIntensityRecord,
    gen_summary: dict[str, float],
    solar_wm2: float | None = None,
) -> dict[str, Any]:
    """Cross-verify forecast vs actual intensity and generation mix consistency."""
    delta = None
    if intensity.actual_gco2_kwh is not None:
        delta = intensity.actual_gco2_kwh - intensity.forecast_gco2_kwh

    flags: list[str] = []
    if delta is not None and abs(delta) > 50:
        flags.append("large_forecast_divergence")
    if gen_summary["total_pct"] < 98.0 or gen_summary["total_pct"] > 102.0:
        flags.append("generation_mix_sum_anomaly")
    if solar_wm2 is not None and solar_wm2 > 400.0 and gen_summary["zero_carbon_pct"] < 15.0:
        flags.append("high_solar_low_zerocarbon_check")

    return {
        "forecast_vs_actual_delta": delta,
        "status": "verified" if not flags else "flagged",
        "flags": flags,
    }


def deterministic_hash(payload: dict[str, Any]) -> str:
    """Compute canonical SHA-256 hash of a snapshot dictionary."""
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()
