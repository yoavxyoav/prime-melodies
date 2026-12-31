"""Authenticated CloudFront origin for the hosted studio's per-user Primus keys."""
import base64
from functools import lru_cache
from http.cookies import SimpleCookie
import json
import os
import re
from urllib import error, parse, request

import boto3

from primus_service import configured, health, run_turn, validate_turn


@lru_cache(maxsize=1)
def userinfo_endpoint():
    pool = os.environ["USER_POOL_ID"]
    issuer = f"https://cognito-idp.us-east-1.amazonaws.com/{pool}"
    with request.urlopen(issuer + "/.well-known/openid-configuration", timeout=5) as response:
        metadata = json.load(response)
    endpoint = metadata["userinfo_endpoint"]
    if metadata["issuer"] != issuer or not endpoint.startswith("https://"):
        raise ValueError("Cannot verify studio sign-in.")
    return endpoint


def user_parameter(event):
    prefix = "CognitoIdentityServiceProvider." + os.environ["CLIENT_ID"] + "."
    cookies = SimpleCookie()
    for cookie in event.get("cookies", []):
        cookies.load(cookie)
    user = cookies.get(prefix + "LastAuthUser")
    if not user:
        raise PermissionError()
    token = cookies.get(prefix + parse.unquote(user.value) + ".accessToken") or cookies.get(prefix + user.value + ".accessToken")
    if not token:
        raise PermissionError()
    req = request.Request(userinfo_endpoint(), headers={"Authorization": "Bearer " + token.value})
    try:
        with request.urlopen(req, timeout=6) as response:
            subject = json.load(response).get("sub")
    except error.HTTPError as exc:
        if exc.code in (400, 401, 403):
            raise PermissionError() from None
        raise
    if not isinstance(subject, str) or not re.fullmatch(r"[a-fA-F0-9-]{36}", subject):
        raise PermissionError()
    return os.environ["PARAMETER_PREFIX"] + "/" + subject


def reply(status, payload):
    return {"statusCode": status, "headers": {"Content-Type": "application/json", "Cache-Control": "private, no-store"},
            "body": json.dumps(payload)}


def handler(event, context):
    path = event.get("rawPath")
    method = event["requestContext"]["http"]["method"]
    if (method, path) not in {("GET", "/api/ai-health"), ("POST", "/api/ai-connection"), ("POST", "/api/ai-command")}:
        return reply(404, {"error": "Unknown endpoint."})
    try:
        if method == "POST":
            headers = event.get("headers", {})
            if headers.get("sec-fetch-site") != "same-origin" or not headers.get("content-type", "").startswith("application/json"):
                return reply(403, {"error": "Open Primus in the signed-in studio."})
            body = event.get("body") or ""
            if event.get("isBase64Encoded"):
                body = base64.b64decode(body, validate=True)
            if not 0 < len(body) <= (2048 if path.endswith("connection") else 250000):
                return reply(400, {"error": "Invalid request size."})
            data = json.loads(body)
        name = user_parameter(event)
        store = boto3.client("ssm")
        try:
            key = store.get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"]
            settings = {"key": key, "provider": "api_key"}
        except store.exceptions.ParameterNotFound:
            settings = {}
        if path.endswith("health"):
            return reply(200, health(settings))
        if path.endswith("connection"):
            updated = configured(settings, data)
            if updated.get("key") and settings.get("key") != updated["key"]:
                store.put_parameter(Name=name, Value=updated["key"], Type="SecureString", Overwrite=True)
            elif settings and not updated.get("key"):
                try:
                    store.delete_parameter(Name=name)
                except store.exceptions.ParameterNotFound:
                    pass
            return reply(200, health(updated))
        return reply(200, run_turn(validate_turn(data), settings, None, lambda message: None))
    except PermissionError:
        return reply(401, {"error": "Sign in to the studio again."})
    except ValueError as exc:
        return reply(400, {"error": str(exc) or "Invalid request."})
    except (KeyError, TypeError):
        return reply(400, {"error": "Invalid request."})
    except Exception:
        # Provider errors may include credential metadata. Keep these out of responses and logs.
        return reply(502, {"error": "The hosted Primus service could not finish the request."})
