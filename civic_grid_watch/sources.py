"""Public data source fetchers and normalizers for civic_grid_watch."""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any


CARBON_INTENSITY_BASE = "https://api.carbonintensity.org.uk"
OPEN_METEO_BASE = "https://api.open-meteo.com/v1/forecast"


class DataSourceError(RuntimeError):
    """Raised when an upstream public API fails or returns invalid data."""


def _fetch_json(url: str, timeout_s: float = 10.0) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "civic-grid-watch/0.1.0 (open-data-etl)"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            if resp.status != 200:
                raise DataSourceError(f"HTTP {resp.status} from {url}")
            raw = resp.read().decode("utf-8")
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise DataSourceError(f"Expected JSON object from {url}")
            return data
    except urllib.error.URLError as exc:
        raise DataSourceError(f"Network error fetching {url}: {exc}") from exc
    except json.JSONDecodeError as exc:
        raise DataSourceError(f"Invalid JSON from {url}: {exc}") from exc


@dataclass(frozen=True)
class GridIntensityRecord:
    period_from: str
    period_to: str
    forecast_gco2_kwh: int
    actual_gco2_kwh: int | None
    index_label: str


def fetch_uk_carbon_intensity(
    fetcher=_fetch_json,
) -> GridIntensityRecord:
    """Fetch current UK National Grid carbon intensity (gCO2/kWh)."""
    payload = fetcher(f"{CARBON_INTENSITY_BASE}/intensity")
    items = payload.get("data")
    if not isinstance(items, list) or not items:
        raise DataSourceError("Missing 'data' list in carbon intensity response")
    entry = items[0]
    intensity = entry.get("intensity", {})
    forecast = intensity.get("forecast")
    if not isinstance(forecast, (int, float)):
        raise DataSourceError("Missing numeric 'forecast' in carbon intensity")
    actual = intensity.get("actual")
    return GridIntensityRecord(
        period_from=str(entry.get("from", "")),
        period_to=str(entry.get("to", "")),
        forecast_gco2_kwh=int(forecast),
        actual_gco2_kwh=int(actual) if isinstance(actual, (int, float)) else None,
        index_label=str(intensity.get("index", "unknown")),
    )


def fetch_uk_generation_mix(
    fetcher=_fetch_json,
) -> dict[str, float]:
    """Fetch current UK National Grid generation mix percentages by fuel."""
    payload = fetcher(f"{CARBON_INTENSITY_BASE}/generation")
    data = payload.get("data")
    if not isinstance(data, dict):
        raise DataSourceError("Missing 'data' object in generation mix response")
    mix_list = data.get("generationmix")
    if not isinstance(mix_list, list) or not mix_list:
        raise DataSourceError("Missing 'generationmix' list")
    result: dict[str, float] = {}
    for item in mix_list:
        fuel = item.get("fuel")
        perc = item.get("perc")
        if isinstance(fuel, str) and isinstance(perc, (int, float)):
            result[fuel.lower()] = float(perc)
    if not result:
        raise DataSourceError("No valid fuel percentages in generationmix")
    return result


def fetch_open_meteo_solar(
    lat: float,
    lon: float,
    fetcher=_fetch_json,
) -> dict[str, Any]:
    """Fetch current temperature & shortwave solar radiation from Open-Meteo."""
    if not (-90.0 <= lat <= 90.0) or not (-180.0 <= lon <= 180.0):
        raise ValueError(f"Coordinates out of bounds: lat={lat}, lon={lon}")
    qs = urllib.parse.urlencode(
        {
            "latitude": f"{lat:.4f}",
            "longitude": f"{lon:.4f}",
            "current": "temperature_2m,shortwave_radiation",
        }
    )
    payload = fetcher(f"{OPEN_METEO_BASE}?{qs}")
    current = payload.get("current")
    if not isinstance(current, dict):
        raise DataSourceError("Missing 'current' object in Open-Meteo response")
    return {
        "latitude": float(payload.get("latitude", lat)),
        "longitude": float(payload.get("longitude", lon)),
        "time": str(current.get("time", "")),
        "temperature_2m_c": float(current["temperature_2m"]),
        "shortwave_radiation_wm2": float(current["shortwave_radiation"]),
    }
