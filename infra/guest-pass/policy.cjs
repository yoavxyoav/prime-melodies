const { createPrivateKey, createPublicKey, sign, verify } = require("node:crypto");

const guestPath = "/guest/";
const invitePath = "/invite/";
const keyIdPattern = /^[A-Z0-9]{8,32}$/;
const cloudFrontBase64 = /^[A-Za-z0-9_~-]+$/;

function encode(bytes) {
  return bytes.toString("base64").replaceAll("+", "-").replaceAll("=", "_").replaceAll("/", "~");
}

function decode(value) {
  return Buffer.from(value.replaceAll("-", "+").replaceAll("_", "=").replaceAll("~", "/"), "base64");
}

function createInvitation(origin, expiresAt, keyId, privateKeyPem) {
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.pathname !== "/" || base.search || base.hash || base.username || base.password || !keyIdPattern.test(keyId)) {
    throw new Error("Use an HTTPS site origin and the CloudFront public key ID.");
  }
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000) || expiresAt >= 253402300800) {
    throw new Error("Set a deadline in the future.");
  }
  const privateKey = createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== "rsa" || privateKey.asymmetricKeyDetails.modulusLength !== 2048) {
    throw new Error("Use the RSA 2048 private key that matches the configured CloudFront public key.");
  }

  const policy = Buffer.from(JSON.stringify({ Statement: [{
    Resource: `${base.origin}${guestPath}*`,
    Condition: { DateLessThan: { "AWS:EpochTime": expiresAt } },
  }] }));
  const fragment = new URLSearchParams({
    policy: encode(policy),
    signature: encode(sign("sha256", policy, privateKey)),
    keyId,
  });
  return `${base.origin}${invitePath}#${fragment}`;
}

function verifyInvitation(invitation, origin, config, now) {
  const { policy, signature, keyId } = invitation || {};
  if (typeof policy !== "string" || policy.length > 2048 || !cloudFrontBase64.test(policy) ||
      typeof signature !== "string" || signature.length !== 344 || !cloudFrontBase64.test(signature) ||
      typeof keyId !== "string" || keyId !== config.keyId || !keyIdPattern.test(keyId)) return null;

  const bytes = decode(policy);
  if (!verify("sha256", bytes, createPublicKey(config.publicKey), decode(signature))) return null;

  const statements = JSON.parse(bytes.toString("utf8")).Statement;
  if (!Array.isArray(statements) || statements.length !== 1) return null;
  const { Resource, Condition } = statements[0];
  const expiresAt = Condition?.DateLessThan?.["AWS:EpochTime"];
  if (Resource !== `${origin}${guestPath}*` || !Number.isSafeInteger(expiresAt) || expiresAt >= 253402300800 ||
      Object.keys(Condition).length !== 1) return null;
  if (expiresAt <= now) return { expired: true };
  return { policy, signature, keyId, expiresAt };
}

module.exports = { createInvitation, verifyInvitation, guestPath, invitePath };
