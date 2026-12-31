const { readFileSync } = require("node:fs");
const { createInvitation } = require("./policy.cjs");

const [site, keyId, keyFile, duration = "30"] = process.argv.slice(2);
const minutes = Number(duration);
if (!site || !keyId || !keyFile || !Number.isSafeInteger(minutes) || minutes < 1) {
  console.error("Usage: node infra/guest-pass/issue.cjs SITE_URL KEY_ID PRIVATE_KEY_PEM [MINUTES]");
  process.exitCode = 1;
} else {
  try {
    const expiresAt = Math.floor(Date.now() / 1000) + minutes * 60;
    console.log(createInvitation(site, expiresAt, keyId, readFileSync(keyFile)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
