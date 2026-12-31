const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");
const { createInvitation } = require("./policy.cjs");
const { createHandler } = require("./edge.js");

const host = "guest.example.com";
const origin = `https://${host}`;
const keyId = "KEXAMPLE123";
const expiresAt = Math.floor(Date.now() / 1000) + 1800;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = privateKey.export({ format: "pem", type: "pkcs8" });
const config = { keyId, publicKey: publicKey.export({ format: "pem", type: "spki" }) };
const inviteUrl = new URL(createInvitation(origin, expiresAt, keyId, key));
const grant = Object.fromEntries(new URLSearchParams(inviteUrl.hash.slice(1)));

function cloudFrontEvent(request, eventType = "viewer-request") {
  return { Records: [{ cf: { config: { eventType }, request } }] };
}

function claim(handler, data = grant, destination = host) {
  return handler(cloudFrontEvent({
    uri: "/invite/",
    method: "POST",
    headers: { host: [{ value: destination }], origin: [{ value: `https://${destination}` }] },
    body: { data: Buffer.from(JSON.stringify(data)).toString("base64"), encoding: "base64" },
  }));
}

test("valid links set session cookies on the guest route with the original deadline", async () => {
  assert.equal(inviteUrl.pathname, "/invite/");
  assert.equal(inviteUrl.search, "");
  const first = await claim(createHandler(config, () => (expiresAt - 1800) * 1000));
  const reopened = await claim(createHandler(config, () => (expiresAt - 1200) * 1000));
  assert.equal(first.status, "200");
  assert.deepEqual(JSON.parse(first.body), { expiresAt });
  assert.deepEqual(JSON.parse(reopened.body), { expiresAt });
  const firstCookies = first.headers["set-cookie"].map(cookie => cookie.value);
  assert.equal(firstCookies.length, 4);
  assert.ok(firstCookies.every(cookie => cookie.includes("Path=/guest/; Max-Age=1800; Secure; HttpOnly; SameSite=Lax")));
  assert.ok(reopened.headers["set-cookie"].every(cookie => cookie.value.includes("Max-Age=1200;")));
  assert.ok(firstCookies.some(cookie => cookie.startsWith("CloudFront-Hash-Algorithm=SHA256;")));
});

test("expired, altered, and other-host links issue no credentials", async () => {
  const expired = await claim(createHandler(config, () => expiresAt * 1000));
  const handler = createHandler(config, () => (expiresAt - 1000) * 1000);
  const altered = await claim(handler, { ...grant, signature: "A".repeat(344) });
  const otherHost = await claim(handler, grant, "other.example.com");
  for (const [response, status] of [[expired, "410"], [altered, "403"], [otherHost, "403"]]) {
    assert.equal(response.status, status);
    assert.equal(response.headers["set-cookie"], undefined);
  }
});

test("the edge origin handler reuses the existing synth and asset paths", async () => {
  const handler = createHandler(config);
  for (const [from, to] of [["/guest/", "/index.html"], ["/guest/gm/violin.json", "/gm/violin.json"],
    ["/guest/firmwares/bar-rock/bar-rock.wasm", "/firmwares/bar-rock/bar-rock.wasm"]]) {
    const response = await handler(cloudFrontEvent({ uri: from, method: "GET" }, "origin-request"));
    assert.equal(response.uri, to);
  }
  const invalid = await handler(cloudFrontEvent({ uri: "/index.html", method: "GET" }, "origin-request"));
  assert.equal(invalid.status, "404");
});

test("the browser removes the link fragment before claiming it and opens the guest app", async () => {
  const script = readFileSync(join(__dirname, "invite.js"), "utf8");
  let cleared = false;
  let next;
  const values = new Map();
  const status = { textContent: "" };
  await runInNewContext(script, {
    URLSearchParams,
    document: { getElementById: () => status },
    location: { hash: inviteUrl.hash, pathname: "/invite/", replace: path => { next = path; } },
    history: { replaceState: (_data, _title, path) => { cleared = path === "/invite/"; } },
    localStorage: { setItem: (key, value) => values.set(key, value) },
    fetch: async (path, options) => {
      assert.equal(cleared, true);
      assert.equal(path, "/invite/");
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), grant);
      return { ok: true, json: async () => ({ expiresAt }) };
    },
  });
  assert.equal(next, "/guest/");
  assert.equal(values.get("prime-melodies-guest:deadline"), String(expiresAt));
});
