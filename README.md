# Civic Grid Watch

Reproducible open climate, solar radiation, and UK National Grid carbon-intensity ETL, cross-verification CLI, Cloudflare Worker API, and static dashboard.

## Data Sources (Public, No-Auth)
- **UK National Grid Carbon Intensity API**: `https://api.carbonintensity.org.uk/intensity` & `/generation`
- **Open-Meteo Forecast API**: `https://api.open-meteo.com/v1/forecast` (`temperature_2m`, `shortwave_radiation`)

## Quickstart (Python 3.12)
```bash
python3 -m unittest discover -s tests -v
python3 -m civic_grid_watch.cli --lat 51.5074 --lon -0.1278
```

## Live Cloudflare Worker API
- `GET /health`
- `GET /v1/grid/uk`
- `GET /v1/solar?lat=51.5074&lon=-0.1278`
