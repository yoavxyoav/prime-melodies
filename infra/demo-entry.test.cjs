const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const assets = ["/try/index.html", "/try/demo.js", "/try/demo.css", "/try/wav-encoder.js"];
const template = readFileSync(join(__dirname, "demo-entry.js.tftpl"), "utf8");
const route = runInNewContext(template.replace("${client_id}", "test").replace("${public_assets}", JSON.stringify(assets)) + "\nhandler", { atob });
function request(uri, cookies = {}, querystring = {}) {
  return route({ request: { uri, cookies, querystring } });
}
function cookiesWith(token) {
  return {
    "CognitoIdentityServiceProvider.test.LastAuthUser": { value: "listener" },
    "CognitoIdentityServiceProvider.test.listener.idToken": { value: token },
  };
}
// Fixtures only exercise the navigation hint. The studio validates its own cookies.
const tokenWithExpiry = exp => "header." + Buffer.from(JSON.stringify({ exp })).toString("base64url") + ".signature";

test("signed-out and expired sessions enter the free synth", () => {
  for (const uri of ["/", "/try", "/try/"]) {
    for (const cookies of [{}, cookiesWith(""), cookiesWith("invalid"), cookiesWith(tokenWithExpiry(1))]) {
      assert.equal(request(uri, cookies).uri, "/index.html");
    }
  }
});

test("returning listeners go through the protected studio with their link parameters", () => {
  const cookies = cookiesWith(tokenWithExpiry(Date.now() / 1000 + 600));
  const response = request("/", cookies, { view: { value: "walzer" } });
  assert.equal(response.statusCode, 302);
  assert.equal(response.headers.location.value, "/index.html?view=walzer");
  assert.equal(response.headers["cache-control"].value, "private, no-store");
  assert.equal(request("/try/", cookies).uri, "/index.html");
});

test("the public origin only receives exact demo filenames", () => {
  for (const uri of assets) assert.equal(request(uri).uri, uri.slice(4));
  for (const uri of ["/try/another.html", "/index.html", "/try/firmwares/voice.wasm"]) {
    assert.equal(request(uri).statusCode, 404);
  }
});
