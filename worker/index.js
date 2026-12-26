const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const ZERO_CARBON = new Set(["wind", "solar", "hydro", "nuclear"]);
const RENEWABLE = new Set(["wind", "solar", "hydro", "biomass"]);
const FOSSIL = new Set(["gas", "coal", "oil"]);

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

async function fetchJson(url) {
  const resp = await fetch(url, {
    headers: { "User-Agent": "civic-grid-watch-worker/0.1.0" },
  });
  if (!resp.ok) {
    throw new Error(`Upstream HTTP ${resp.status} from ${url}`);
  }
  return resp.json();
}

async function handleUkGrid() {
  const [intensityRes, genRes] = await Promise.all([
    fetchJson("https://api.carbonintensity.org.uk/intensity"),
    fetchJson("https://api.carbonintensity.org.uk/generation"),
  ]);

  const entry = intensityRes?.data?.[0];
  const mixList = genRes?.data?.generationmix;
  if (!entry || !Array.isArray(mixList)) {
    return jsonResponse({ ok: false, error: "Invalid upstream grid payload" }, 502);
  }

  const mix = {};
  let total = 0;
  let renewable = 0;
  let zeroCarbon = 0;
  let fossil = 0;

  for (const item of mixList) {
    const fuel = String(item.fuel || "").toLowerCase();
    const perc = Number(item.perc || 0);
    if (!fuel || Number.isNaN(perc)) continue;
    mix[fuel] = perc;
    total += perc;
    if (RENEWABLE.has(fuel)) renewable += perc;
    if (ZERO_CARBON.has(fuel)) zeroCarbon += perc;
    if (FOSSIL.has(fuel)) fossil += perc;
  }

  const forecast = entry.intensity?.forecast ?? null;
  const actual = entry.intensity?.actual ?? null;
  const delta = typeof forecast === "number" && typeof actual === "number" ? actual - forecast : null;
  const flags = [];
  if (delta !== null && Math.abs(delta) > 50) flags.push("large_forecast_divergence");
  if (total < 98 || total > 102) flags.push("generation_mix_sum_anomaly");

  return jsonResponse({
    ok: true,
    schema: "civic-grid-watch/v1",
    period: { from: entry.from, to: entry.to },
    intensity_gco2_kwh: {
      forecast,
      actual,
      index: entry.intensity?.index ?? "unknown",
    },
    generation_mix_pct: mix,
    generation_summary: {
      total_pct: Number(total.toFixed(2)),
      renewable_pct: Number(renewable.toFixed(2)),
      zero_carbon_pct: Number(zeroCarbon.toFixed(2)),
      fossil_pct: Number(fossil.toFixed(2)),
    },
    verification: {
      forecast_vs_actual_delta: delta,
      status: flags.length === 0 ? "verified" : "flagged",
      flags,
    },
  });
}

async function handleSolar(url) {
  const latStr = url.searchParams.get("lat") ?? "51.5074";
  const lonStr = url.searchParams.get("lon") ?? "-0.1278";
  const lat = Number(latStr);
  const lon = Number(lonStr);

  if (
    latStr.trim() === "" ||
    lonStr.trim() === "" ||
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    !Number.isFinite(lon) ||
    lon < -180 ||
    lon > 180
  ) {
    return jsonResponse({ ok: false, error: "Invalid lat/lon bounds (lat: -90..90, lon: -180..180)" }, 400);
  }

  const apiUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=temperature_2m,shortwave_radiation`;
  const data = await fetchJson(apiUrl);
  if (!data?.current) {
    return jsonResponse({ ok: false, error: "Missing current weather in Open-Meteo response" }, 502);
  }

  return jsonResponse({
    ok: true,
    schema: "civic-grid-watch/v1",
    latitude: data.latitude,
    longitude: data.longitude,
    time: data.current.time,
    temperature_2m_c: data.current.temperature_2m,
    shortwave_radiation_wm2: data.current.shortwave_radiation,
  });
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== "GET") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }

    const url = new URL(request.url);
    try {
      if (url.pathname === "/" || url.pathname === "") {
        return jsonResponse({
          ok: true,
          service: "civic-grid-watch-api",
          version: "0.1.0",
          endpoints: ["/health", "/v1/grid/uk", "/v1/solar?lat=51.5074&lon=-0.1278"],
        });
      }
      if (url.pathname === "/health") {
        return jsonResponse({ ok: true, service: "civic-grid-watch-api", version: "0.1.0" });
      }
      if (url.pathname === "/v1/grid/uk") {
        return await handleUkGrid();
      }
      if (url.pathname === "/v1/solar") {
        return await handleSolar(url);
      }
      return jsonResponse({ ok: false, error: "Not found" }, 404);
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || "Upstream error" }, 502);
    }
  },
};
