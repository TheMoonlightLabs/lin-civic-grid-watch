"""CLI for civic_grid_watch: fetch, cross-verify, and emit reproducible snapshots."""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from pathlib import Path

from .sources import (
    fetch_open_meteo_solar,
    fetch_uk_carbon_intensity,
    fetch_uk_generation_mix,
)
from .verify import (
    compute_generation_summary,
    cross_verify_intensity,
    deterministic_hash,
)


def build_snapshot(lat: float = 51.5074, lon: float = -0.1278) -> dict:
    intensity = fetch_uk_carbon_intensity()
    mix = fetch_uk_generation_mix()
    solar = fetch_open_meteo_solar(lat=lat, lon=lon)
    gen_summary = compute_generation_summary(mix)
    verification = cross_verify_intensity(
        intensity=intensity,
        gen_summary=gen_summary,
        solar_wm2=solar.get("shortwave_radiation_wm2"),
    )
    body = {
        "schema": "civic-grid-watch/v1",
        "grid_intensity": asdict(intensity),
        "generation_mix_pct": mix,
        "generation_summary": gen_summary,
        "solar_weather": solar,
        "verification": verification,
    }
    body["sha256"] = deterministic_hash(body)
    return body


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="civic-grid-watch",
        description="Fetch and cross-verify public grid carbon intensity and solar data.",
    )
    parser.add_argument("--lat", type=float, default=51.5074, help="Latitude (-90..90)")
    parser.add_argument("--lon", type=float, default=-0.1278, help="Longitude (-180..180)")
    parser.add_argument("--out", type=str, default="", help="Optional output JSON path")
    args = parser.parse_args(argv)

    snapshot = build_snapshot(lat=args.lat, lon=args.lon)
    rendered = json.dumps(snapshot, indent=2, sort_keys=True)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(rendered + "\n", encoding="utf-8")
    else:
        print(rendered)
    return 0


if __name__ == "__main__":
    sys.exit(main())
