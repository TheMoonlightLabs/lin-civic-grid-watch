"""Unit tests for civic_grid_watch."""

import unittest

from civic_grid_watch.sources import (
    DataSourceError,
    GridIntensityRecord,
    fetch_open_meteo_solar,
    fetch_uk_carbon_intensity,
    fetch_uk_generation_mix,
)
from civic_grid_watch.verify import (
    compute_generation_summary,
    cross_verify_intensity,
    deterministic_hash,
)


class TestSources(unittest.TestCase):
    def test_fetch_uk_carbon_intensity_ok(self):
        def fake_fetch(_url):
            return {
                "data": [
                    {
                        "from": "2026-12-26T14:30Z",
                        "to": "2026-12-26T15:00Z",
                        "intensity": {"forecast": 37, "actual": 41, "index": "low"},
                    }
                ]
            }

        rec = fetch_uk_carbon_intensity(fetcher=fake_fetch)
        self.assertEqual(rec.forecast_gco2_kwh, 37)
        self.assertEqual(rec.actual_gco2_kwh, 41)
        self.assertEqual(rec.index_label, "low")

    def test_fetch_uk_carbon_intensity_missing_data_raises(self):
        with self.assertRaises(DataSourceError):
            fetch_uk_carbon_intensity(fetcher=lambda _u: {"data": []})

    def test_fetch_uk_generation_mix_ok(self):
        def fake_fetch(_url):
            return {
                "data": {
                    "generationmix": [
                        {"fuel": "wind", "perc": 45.2},
                        {"fuel": "nuclear", "perc": 15.0},
                        {"fuel": "gas", "perc": 25.0},
                        {"fuel": "solar", "perc": 5.0},
                        {"fuel": "biomass", "perc": 9.8},
                    ]
                }
            }

        mix = fetch_uk_generation_mix(fetcher=fake_fetch)
        self.assertAlmostEqual(mix["wind"], 45.2)
        summary = compute_generation_summary(mix)
        self.assertAlmostEqual(summary["total_pct"], 100.0)
        self.assertAlmostEqual(summary["renewable_pct"], 60.0)
        self.assertAlmostEqual(summary["zero_carbon_pct"], 65.2)
        self.assertAlmostEqual(summary["fossil_pct"], 25.0)

    def test_fetch_open_meteo_bounds(self):
        with self.assertRaises(ValueError):
            fetch_open_meteo_solar(lat=95.0, lon=0.0, fetcher=lambda _u: {})
        with self.assertRaises(ValueError):
            fetch_open_meteo_solar(lat=0.0, lon=200.0, fetcher=lambda _u: {})


class TestVerify(unittest.TestCase):
    def test_cross_verify_verified(self):
        rec = GridIntensityRecord("a", "b", 40, 44, "low")
        summary = {"total_pct": 100.0, "renewable_pct": 55.0, "zero_carbon_pct": 70.0, "fossil_pct": 20.0}
        res = cross_verify_intensity(rec, summary, solar_wm2=250.0)
        self.assertEqual(res["status"], "verified")
        self.assertEqual(res["forecast_vs_actual_delta"], 4)
        self.assertEqual(res["flags"], [])

    def test_cross_verify_flags_divergence_and_sum(self):
        rec = GridIntensityRecord("a", "b", 40, 120, "moderate")
        summary = {"total_pct": 90.0, "renewable_pct": 40.0, "zero_carbon_pct": 50.0, "fossil_pct": 40.0}
        res = cross_verify_intensity(rec, summary, solar_wm2=100.0)
        self.assertEqual(res["status"], "flagged")
        self.assertIn("large_forecast_divergence", res["flags"])
        self.assertIn("generation_mix_sum_anomaly", res["flags"])

    def test_deterministic_hash_stable(self):
        a = {"x": 1, "y": [2, 3]}
        b = {"y": [2, 3], "x": 1}
        self.assertEqual(deterministic_hash(a), deterministic_hash(b))


if __name__ == "__main__":
    unittest.main()
