import { build402Response, verifySignedApiKey, verifyX402Payment } from "./paygate.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, PAYMENT-SIGNATURE, X-PAYMENT",
};

const ZERO_CARBON = new Set(["wind", "solar", "hydro", "nuclear"]);
const RENEWABLE = new Set(["wind", "solar", "hydro", "biomass"]);
const FOSSIL = new Set(["gas", "coal", "oil"]);

const DEFAULT_PAY_TO = "0x000000000000000000000000000000000000dEaD";
const DEFAULT_NETWORK = "eip155:84532";
const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const BATCH_PRICE_ATOMIC = "2000"; // $0.002 USDC

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

async function fetchJson(url) {
  const resp = await fetch(url, {
    headers: { "User-Agent": "civic-grid-watch-worker/0.2.0" },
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
    intensity_gco2_kwh: { forecast, actual, index: entry.intensity?.index ?? "unknown" },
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

async function fetchSolarPoint(lat, lon) {
  const apiUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=temperature_2m,shortwave_radiation`;
  const data = await fetchJson(apiUrl);
  if (!data?.current) {
    throw new Error("Missing current weather in Open-Meteo response");
  }
  return {
    latitude: data.latitude,
    longitude: data.longitude,
    time: data.current.time,
    temperature_2m_c: data.current.temperature_2m,
    shortwave_radiation_wm2: data.current.shortwave_radiation,
  };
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

  const point = await fetchSolarPoint(lat, lon);
  return jsonResponse({ ok: true, schema: "civic-grid-watch/v1", ...point });
}

async function handleBatchSolar(request, env = {}) {
  const url = new URL(request.url);
  const payTo = env.X402_PAY_TO || DEFAULT_PAY_TO;
  const network = env.X402_NETWORK || DEFAULT_NETWORK;
  const asset = env.X402_ASSET || BASE_SEPOLIA_USDC;
  const requirements = {
    scheme: "exact",
    network,
    amount: BATCH_PRICE_ATOMIC,
    asset,
    payTo,
    maxTimeoutSeconds: 60,
    resource: url.toString(),
    description: "Batch solar irradiance lookup (up to 10 coordinates)",
  };

  // Rail A: Stripe signed edge API key
  let rail = null;
  const auth = request.headers.get("Authorization");
  const apiKey = auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : request.headers.get("X-API-Key");
  if (apiKey && env.PAYGATE_API_KEY_SECRET) {
    const verified = await verifySignedApiKey(apiKey, env.PAYGATE_API_KEY_SECRET);
    if (verified.ok) rail = "stripe";
  }

  // Rail B: x402 HTTP-402 micropayment
  if (!rail) {
    const x402 = await verifyX402Payment({ request, env, requirements });
    if (!x402.present) {
      return build402Response({ resource: url.toString(), description: requirements.description, payTo, network, amountAtomic: BATCH_PRICE_ATOMIC, asset });
    }
    if (!x402.ok) {
      return build402Response({ resource: url.toString(), description: requirements.description, payTo, network, amountAtomic: BATCH_PRICE_ATOMIC, asset, error: x402.error });
    }
    rail = "x402";
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const locations = body?.locations;
  if (!Array.isArray(locations) || locations.length === 0 || locations.length > 10) {
    return jsonResponse({ ok: false, error: "Provide 1..10 locations in { locations: [{ lat, lon, label? }] }" }, 400);
  }

  for (const loc of locations) {
    const lat = Number(loc?.lat);
    const lon = Number(loc?.lon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      return jsonResponse({ ok: false, error: "Invalid lat/lon bounds in locations array" }, 400);
    }
  }

  const results = await Promise.all(
    locations.map(async (loc) => {
      const point = await fetchSolarPoint(Number(loc.lat), Number(loc.lon));
      return { ...(loc.label ? { label: String(loc.label).slice(0, 64) } : {}), ...point };
    })
  );

  return jsonResponse({ ok: true, schema: "civic-grid-watch/v1", count: results.length, results }, 200, { "X-Paygate-Rail": rail });
}

export default {
  async fetch(request, env = {}) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    try {
      if (request.method === "GET" && url.pathname === "/.well-known/x402") {
        return jsonResponse({
          x402Version: 2,
          service: "civic-grid-watch-api",
          version: "0.2.0",
          facilitator: env.X402_FACILITATOR_URL || "https://x402.org/facilitator",
          network: env.X402_NETWORK || DEFAULT_NETWORK,
          payTo: env.X402_PAY_TO || DEFAULT_PAY_TO,
          endpoints: [
            { method: "POST", path: "/v1/batch/solar", priceUsd: "0.002", usdcAtomic: BATCH_PRICE_ATOMIC, description: "Batch solar lookup (up to 10 coordinates)" },
          ],
        });
      }

      if (request.method === "POST" && url.pathname === "/v1/batch/solar") {
        return await handleBatchSolar(request, env);
      }

      if (request.method !== "GET") {
        return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
      }

      if (url.pathname === "/" || url.pathname === "") {
        return jsonResponse({
          ok: true,
          service: "civic-grid-watch-api",
          version: "0.2.0",
          endpoints: [
            "/health",
            "/v1/grid/uk (free)",
            "/v1/solar?lat=51.5074&lon=-0.1278 (free)",
            "/.well-known/x402",
            "POST /v1/batch/solar ($0.002 USDC via x402 or Bearer API key)",
          ],
        });
      }
      if (url.pathname === "/health") {
        return jsonResponse({ ok: true, service: "civic-grid-watch-api", version: "0.2.0" });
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
