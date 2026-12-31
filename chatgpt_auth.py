"""Local OAuth connection for ChatGPT plan usage. Tokens stay server-side."""
from pathlib import Path
from urllib import request, parse
import base64
import hashlib
import hmac
import json
import os
import secrets
import tempfile
import threading
import time
import uuid

RESOURCE = "https://api.openai.com/v1"
AUTH = "https://auth.openai.com/api/accounts"
JWKS = "https://auth.openai.com/.well-known/jwks.json"
DATA_DIR = Path(os.environ.get("PRIME_AI_DATA_DIR", Path.home() / "Library/Application Support/Prime Melodies"))
SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"


def unbase(value):
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def verify_id_token(token, client_id, nonce):
    """Verify OpenAI RS256 signature and identity claims with its fixed JWKS."""
    header64, body64, signature64 = token.split(".")
    header = json.loads(unbase(header64))
    if header.get("alg") != "RS256" or not isinstance(header.get("kid"), str):
        raise ValueError("Unsupported identity signature.")
    with request.urlopen(JWKS, timeout=10) as response:
        keys = json.load(response)["keys"]
    key = next((k for k in keys if k.get("kid") == header["kid"] and k.get("kty") == "RSA"
                and k.get("alg") == "RS256" and k.get("use") == "sig"), None)
    if not key:
        raise ValueError("Identity signing key was not found.")
    n, e = int.from_bytes(unbase(key["n"]), "big"), int.from_bytes(unbase(key["e"]), "big")
    size = (n.bit_length() + 7) // 8
    signature = unbase(signature64)
    if len(signature) != size or int.from_bytes(signature, "big") >= n:
        raise ValueError("Invalid identity signature.")
    decoded = pow(int.from_bytes(signature, "big"), e, n).to_bytes(size, "big")
    digest = bytes.fromhex("3031300d060960864801650304020105000420") + hashlib.sha256(
        f"{header64}.{body64}".encode("ascii")).digest()
    expected = b"\x00\x01" + b"\xff" * (size - len(digest) - 3) + b"\x00" + digest
    if not hmac.compare_digest(decoded, expected):
        raise ValueError("Invalid identity signature.")
    claims = json.loads(unbase(body64))
    audience = claims.get("aud")
    if (claims.get("iss") != "https://auth.openai.com" or
            (audience != client_id if isinstance(audience, str) else client_id not in (audience or [])) or
            not isinstance(claims.get("exp"), (int, float)) or claims["exp"] < time.time() - 60 or
            not isinstance(claims.get("iat"), (int, float)) or claims["iat"] > time.time() + 60 or
            not hmac.compare_digest(str(claims.get("nonce", "")), nonce) or
            not isinstance(claims.get("sub"), str) or not claims["sub"]):
        raise ValueError("Identity claims did not match this sign-in.")
    return claims


def save(profile, filename="chatgpt.json"):
    DATA_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(DATA_DIR, 0o700)
    target = DATA_DIR / filename
    fd, temp = tempfile.mkstemp(dir=DATA_DIR, prefix=".chatgpt-")
    try:
        with os.fdopen(fd, "w") as out:
            json.dump(profile, out)
        os.chmod(temp, 0o600)
        os.replace(temp, target)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def load(filename="chatgpt.json"):
    try:
        with (DATA_DIR / filename).open() as source:
            return json.load(source)
    except (FileNotFoundError, ValueError, OSError):
        return {}


def token_request(fields):
    req = request.Request(AUTH + "/oauth/token", data=parse.urlencode(fields).encode(),
                          headers={"Content-Type": "application/x-www-form-urlencoded"})
    with request.urlopen(req, timeout=20) as response:
        return json.load(response)


class Connection:
    def __init__(self):
        self.profile = load()
        self.pending = None
        self.error = ""
        self.lock = threading.Lock()

    def available(self):
        return ("chatgpt.tokens.use.direct" in self.profile.get("scopes", []) and
                bool(self.profile.get("refresh_token")))

    def start(self, port):
        if not self.profile.get("host_id"):
            self.profile["host_id"] = "urn:uuid:" + str(uuid.uuid4())
            save(self.profile)
        state, nonce, verifier = (secrets.token_urlsafe(32) for _ in range(3))
        redirect_uri = f"http://127.0.0.1:{port}/auth/callback"
        client_id = self.profile.get("client_id", "dynamic_agent_client")
        self.pending = {"state": state, "nonce": nonce, "verifier": verifier,
                        "client_id": client_id, "redirect_uri": redirect_uri, "started": time.time()}
        params = {"client_id": client_id, "ext_agent_host_id": self.profile["host_id"],
                  "response_type": "code", "redirect_uri": redirect_uri, "scope": SCOPES,
                  "resource": RESOURCE, "state": state, "nonce": nonce,
                  "code_challenge_method": "S256", "code_challenge": base64.urlsafe_b64encode(
                      hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")}
        if client_id == "dynamic_agent_client":
            params["agent_name_hint"] = "Prime Melodies"
        elif self.profile.get("id_token"):
            params["id_token_hint"] = self.profile["id_token"]
        self.error = ""
        return AUTH + "/authorize?" + parse.urlencode(params)

    def finish(self, query):
        pending, self.pending = self.pending, None
        if not pending or time.time() - pending["started"] > 600 or not hmac.compare_digest(
                query.get("state", [""])[0], pending["state"]):
            raise ValueError("Sign-in expired or failed its security check. Try again.")
        if query.get("error"):
            raise ValueError("ChatGPT sign-in was cancelled or permission was not granted.")
        client_id = query.get("client_id", [pending["client_id"]])[0]
        if (pending["client_id"] == "dynamic_agent_client" and client_id == "dynamic_agent_client") or (
                pending["client_id"] != "dynamic_agent_client" and client_id != pending["client_id"]):
            raise ValueError("ChatGPT did not return the expected app registration.")
        token = token_request({"grant_type": "authorization_code", "client_id": client_id,
                               "code": query["code"][0], "code_verifier": pending["verifier"],
                               "redirect_uri": pending["redirect_uri"], "resource": RESOURCE})
        claims = verify_id_token(token["id_token"], client_id, pending["nonce"])
        scopes = token.get("scope", "").split()
        if "chatgpt.tokens.use.direct" not in scopes or "resource.invoke" not in scopes:
            raise ValueError("ChatGPT plan usage was not granted. Allow it during sign-in.")
        if pending["client_id"] != "dynamic_agent_client" and claims["sub"] != self.profile.get("subject"):
            raise ValueError("The signed-in ChatGPT account differs from the saved account.")
        profile = {"host_id": self.profile["host_id"], "client_id": client_id,
                   "subject": claims["sub"], "email": claims.get("email", ""),
                   "id_token": token["id_token"], "access_token": token["access_token"],
                   "refresh_token": token["refresh_token"], "scopes": scopes,
                   "expires_at": time.time() + int(token["expires_in"])}
        save(profile)
        self.profile = profile
        self.error = ""

    def access_token(self):
        with self.lock:
            profile = self.profile
            if not self.available():
                raise ValueError("Connect your ChatGPT account first.")
            if time.time() > profile.get("expires_at", 0) - 90:
                token = token_request({"grant_type": "refresh_token", "client_id": profile["client_id"],
                                       "refresh_token": profile["refresh_token"], "resource": RESOURCE})
                if "chatgpt.tokens.use.direct" not in token.get("scope", "").split():
                    raise ValueError("ChatGPT plan usage is no longer enabled. Reconnect your account.")
                updated = {**profile, "access_token": token["access_token"],
                           "refresh_token": token["refresh_token"], "scopes": token["scope"].split(),
                           "expires_at": time.time() + int(token["expires_in"])}
                save(updated)
                self.profile = updated
            return self.profile["access_token"]
