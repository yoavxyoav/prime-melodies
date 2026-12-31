const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { verifyInvitation, guestPath, invitePath } = require("./policy.cjs");

const script = readFileSync(join(__dirname, "invite.js"), "utf8");
const page = readFileSync(join(__dirname, "invite.html"), "utf8").replace("{{script}}", () => script);
const scriptHash = createHash("sha256").update(script).digest("base64");

function reply(status, body, type = "application/json; charset=utf-8") {
  return {
    status: String(status),
    headers: {
      "content-type": [{ value: type }],
      "cache-control": [{ value: "no-store" }],
      "referrer-policy": [{ value: "no-referrer" }],
      "x-content-type-options": [{ value: "nosniff" }],
      "content-security-policy": [{ value: `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'` }],
    },
    body,
  };
}

function forwardGuestAsset(request) {
  if (!request.uri.startsWith(guestPath)) return reply(404, "{}");
  const asset = request.uri.slice(guestPath.length);
  // Only map clean asset paths inside the guest route to the private site origin.
  let decoded;
  try { decoded = decodeURIComponent(asset); } catch { return reply(404, "{}"); }
  if (decoded.includes("\\") || decoded.startsWith("/") || decoded.split("/").some(part => part === "." || part === "..")) {
    return reply(404, "{}");
  }
  request.uri = `/${asset || "index.html"}`;
  return request;
}

function createHandler(config, clock = Date.now) {
  return async event => {
    const { config: { eventType }, request } = event.Records[0].cf;
    if (eventType === "origin-request") return forwardGuestAsset(request);
    if (request.uri !== invitePath) return reply(404, "{}");
    if (request.method === "GET" || request.method === "HEAD") {
      return reply(200, request.method === "HEAD" ? "" : page, "text/html; charset=utf-8");
    }
    if (request.method !== "POST") return reply(405, "{}");

    const host = request.headers.host?.[0]?.value;
    if (!host || request.headers.origin?.[0]?.value !== `https://${host}` ||
        !request.body || request.body.inputTruncated || request.body.data.length > 8192) return reply(400, "{}");

    let grant;
    const now = Math.floor(clock() / 1000);
    try {
      const payload = Buffer.from(request.body.data, request.body.encoding === "base64" ? "base64" : "utf8");
      grant = verifyInvitation(JSON.parse(payload.toString("utf8")), `https://${host}`, config, now);
    } catch {
      return reply(400, "{}");
    }
    if (!grant) return reply(403, "{}");
    if (grant.expired) return reply(410, "{}");

    const response = reply(200, JSON.stringify({ expiresAt: grant.expiresAt }));
    const attributes = `Path=${guestPath}; Max-Age=${grant.expiresAt - now}; Secure; HttpOnly; SameSite=Lax`;
    response.headers["set-cookie"] = Object.entries({
      "CloudFront-Policy": grant.policy,
      "CloudFront-Signature": grant.signature,
      "CloudFront-Key-Pair-Id": grant.keyId,
      "CloudFront-Hash-Algorithm": "SHA256",
    }).map(([name, value]) => ({ value: `${name}=${value}; ${attributes}` }));
    return response;
  };
}

module.exports.createHandler = createHandler;
module.exports.handler = event => createHandler(require("./config.json"))(event);
