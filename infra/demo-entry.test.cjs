const assert = require("node:assert/strict");
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { execFileSync } = require("node:child_process");
const { dirname, join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const assets = readFileSync(join(__dirname, "free-assets.txt"), "utf8").trim().split("\n").map(path => "/try/" + path);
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

test("the public build ships the studio panel and engine with only the listed assets", t => {
  const site = mkdtempSync(join(tmpdir(), "prime-free-build-"));
  t.after(() => rmSync(site, { recursive: true, force: true }));
  for (const uri of assets) {
    const filename = uri.slice("/try/".length);
    mkdirSync(dirname(join(site, filename)), { recursive: true });
    copyFileSync(join(__dirname, "..", filename), join(site, filename));
  }
  copyFileSync(join(__dirname, "..", "channel-rack.js"), join(site, "channel-rack.js"));
  execFileSync("python3", [join(__dirname, "build-free.py"), site]);
  const full = readFileSync(join(site, "index.html"), "utf8");
  const free = readFileSync(join(site, "try/index.html"), "utf8");
  assert.ok(free.includes('<base href="/try/" data-free-synth>'));
  const rack = readFileSync(join(site, "channel-rack.js"), "utf8");
  assert.equal(free.replace('\n<base href="/try/" data-free-synth>', "").replace("<script>" + rack + "</script>", '<script src="./channel-rack.js"></script>'), full);
  for (const uri of assets) assert.ok(existsSync(join(site, uri)), uri);
  for (const dir of ["strudel", "firmwares", "walzer/engine"]) {
    assert.ok(!existsSync(join(site, "try", dir)));
  }
});
