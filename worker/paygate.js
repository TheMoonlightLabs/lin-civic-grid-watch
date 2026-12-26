/**
 * Minimal dual-rail payment helper (x402 v2/v1 + Stripe signed edge API key)
 * Adapted from TheMoonlightLabs/paygate-402 (zero dependencies, Web Crypto API).
 */

const enc = new TextEncoder();
const MAX_HEADER_BYTES = 16384;

export function encodeBase64Json(obj) {
  const bytes = enc.encode(JSON.stringify(obj));
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function decodeBase64Json(b64) {
  if (typeof b64 !== "string" || !b64.length || b64.length > Math.ceil((MAX_HEADER_BYTES * 4) / 3) + 4) {
    return { ok: false, error: "invalid_or_oversized_header" };
  }
  try {
    const binary = atob(b64.trim());
    if (binary.length > MAX_HEADER_BYTES) return { ok: false, error: "payload_too_large" };
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "invalid_json" };
    return { ok: true, data };
  } catch {
    return { ok: false, error: "malformed_base64_or_json" };
  }
}

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

async function hmacSha256(secret, msg) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, enc.encode(msg));
}

export async function verifySignedApiKey(apiKey, signingSecret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!apiKey || !signingSecret || !apiKey.startsWith("pg_live_")) return { ok: false };
  const dot = apiKey.indexOf(".");
  if (dot === -1) return { ok: false };
  const prefixAndPayload = apiKey.slice(0, dot);
  const sigB64 = apiKey.slice(dot + 1);
  const expected = toBase64Url(new Uint8Array(await hmacSha256(signingSecret, prefixAndPayload)));
  if (!timingSafeEqualStr(sigB64, expected)) return { ok: false };
  try {
    const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(prefixAndPayload.slice("pg_live_".length))));
    if (claims.exp && nowSec > claims.exp) return { ok: false };
    return { ok: true, claims };
  } catch {
    return { ok: false };
  }
}

export function build402Response({ resource, description, payTo, network, amountAtomic, asset, error = null }) {
  const payload = {
    x402Version: 2,
    resource: { url: resource, description, mimeType: "application/json" },
    accepts: [{ scheme: "exact", network, amount: amountAtomic, asset, payTo, maxTimeoutSeconds: 60, resource, description }],
    ...(error ? { error } : {}),
  };
  return new Response(
    JSON.stringify({ error: "payment_required", message: "Pay via x402 PAYMENT-SIGNATURE header or Bearer API key.", x402: payload }, null, 2),
    {
      status: 402,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "PAYMENT-REQUIRED": encodeBase64Json(payload),
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function verifyX402Payment({ request, env, requirements, fetchImpl = fetch }) {
  const raw = request.headers.get("PAYMENT-SIGNATURE") || request.headers.get("X-PAYMENT");
  if (!raw) return { present: false };
  const decoded = decodeBase64Json(raw);
  if (!decoded.ok || typeof decoded.data.scheme !== "string" || !decoded.data.payload) {
    return { present: true, ok: false, error: decoded.error || "missing_payment_fields" };
  }
  const facilitator = (env?.X402_FACILITATOR_URL || "https://x402.org/facilitator").replace(/\/+$/, "");
  const vRes = await fetchImpl(`${facilitator}/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ x402Version: decoded.data.x402Version || 2, paymentPayload: decoded.data, paymentRequirements: requirements }),
  });
  if (!vRes.ok) return { present: true, ok: false, error: `facilitator_http_${vRes.status}` };
  const vJson = await vRes.json();
  if (!vJson?.isValid) return { present: true, ok: false, error: vJson?.invalidReason || "invalid_payment" };
  return { present: true, ok: true, payer: vJson.payer || null, payload: decoded.data };
}
