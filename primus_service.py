"""Connection selection and turn validation shared by local and hosted Primus."""
from urllib import request, error
import json
import re

from chatgpt_auth import RESOURCE
from primus_planner import plan_turn

API_MODEL = "gpt-6.1-terra"


def validate_key(value):
    if not isinstance(value, str) or not re.fullmatch(r"sk-[A-Za-z0-9_-]{12,500}", value):
        raise ValueError("Enter an OpenAI API key.")
    req = request.Request(RESOURCE + "/models/" + API_MODEL, headers={"Authorization": "Bearer " + value})
    try:
        with request.urlopen(req, timeout=15) as response:
            if json.load(response).get("id") != API_MODEL:
                raise ValueError("This key does not have access to the Primus model.")
    except error.HTTPError as exc:
        raise ValueError({401: "OpenAI rejected this API key.", 403: "This key needs access to the Primus model.",
                          404: "This project does not have access to the Primus model.",
                          429: "OpenAI rate-limited the key check. Try again shortly."}.get(exc.code, "OpenAI could not verify this key.")) from None


def health(settings, subscription=None):
    has_key = bool(settings.get("key"))
    has_plan = bool(subscription and subscription.available())
    provider = settings.get("provider", "subscription" if has_plan else None)
    available = (provider == "api_key" and has_key) or (provider == "subscription" and has_plan)
    return {"provider": provider if available else None, "available": available,
            "has_key": has_key, "has_plan": has_plan, "subscription_supported": subscription is not None,
            "account": subscription.profile.get("email", "") if has_plan else "",
            "error": subscription.error if subscription else ""}


def configured(settings, data, subscription=None):
    if not isinstance(data, dict):
        raise ValueError("Choose a connection method.")
    provider = data.get("provider")
    if provider == "api_key":
        if "key" in data:
            validate_key(data["key"])
            return {"key": data["key"], "provider": "api_key"}
        if not settings.get("key"):
            raise ValueError("Enter an API key first.")
    elif provider == "subscription":
        if not subscription or not subscription.available():
            raise ValueError("Connect your ChatGPT subscription first.")
    elif provider == "remove_key":
        return {"provider": None} if settings.get("provider") == "api_key" else {"provider": settings.get("provider")}
    else:
        raise ValueError("Choose a connection method.")
    return {**settings, "provider": provider}


def valid_change(change, catalog):
    if not isinstance(change, dict) or change.get("id") not in catalog:
        return False
    spec = catalog[change["id"]]
    value = change.get("value")
    if spec["type"] == "score":
        if not isinstance(value, str) or len(value) > 16000:
            return False
        try:
            score = json.loads(value)
        except ValueError:
            return False
        return (isinstance(score, dict) and score.get("mode") in ("add", "replace")
                and isinstance(score.get("tracks"), list) and 1 <= len(score["tracks"]) <= 8)
    if not isinstance(value, str) or len(value) > 100:
        return False
    if spec["type"] == "enum":
        return value in spec["options"]
    if spec["type"] == "pattern":
        return bool(re.fullmatch(r"[x.]{16}", value))
    if spec["type"] == "color":
        return bool(re.fullmatch(r"#[0-9a-fA-F]{6}", value))
    try:
        number = float(value)
        lo, hi, step = spec["min"], spec["max"], spec["step"]
        return number == number and lo <= number <= hi and abs((number - lo) / step - round((number - lo) / step)) < 1e-6
    except (ValueError, ZeroDivisionError, OverflowError):
        return False


def validate_turn(data):
    prompt, items = data["prompt"], data["catalog"]
    screen, history = data.get("screen", {}), data.get("history", [])
    if (not isinstance(prompt, str) or not 0 < len(prompt.strip()) <= 1000 or
            not isinstance(items, list) or len(items) > 1200 or
            not isinstance(screen, dict) or len(str(screen)) > 10000 or
            not isinstance(history, list) or len(history) > 8 or
            any(not isinstance(turn, dict) or turn.get("role") not in ("user", "assistant") or
                not isinstance(turn.get("content"), str) or len(turn["content"]) > 1500 for turn in history)):
        raise ValueError()
    catalog = {}
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not isinstance(item.get("label"), str):
            raise ValueError()
        if item.get("type") == "enum":
            if not isinstance(item.get("options"), list) or not item["options"] or not all(isinstance(x, str) for x in item["options"]):
                raise ValueError()
        elif item.get("type") == "number":
            if not all(isinstance(item.get(k), (int, float)) for k in ("min", "max", "step")) or item["step"] <= 0:
                raise ValueError()
        elif item.get("type") == "score":
            if item["id"] not in ("strDraft", "walDraft") or not isinstance(item.get("current"), str):
                raise ValueError()
        elif item.get("type") == "pattern":
            if item.get("length") != 16 or not isinstance(item.get("current"), str):
                raise ValueError()
        elif item.get("type") == "color":
            if not re.fullmatch(r"#[0-9a-fA-F]{6}", item.get("current", "")):
                raise ValueError()
        else:
            raise ValueError()
        catalog[item["id"]] = item
    return prompt, items, screen, history, catalog


def checked_changes(plan, catalog):
    changes = plan["changes"]
    if not isinstance(changes, list) or len(changes) > 40 or not all(valid_change(c, catalog) for c in changes):
        raise ValueError("Primus returned an invalid control change.")
    if len({c["id"] for c in changes}) != len(changes):
        raise ValueError("Primus returned a control more than once.")
    if plan["kind"] == "answer" and changes:
        raise ValueError("An answer unexpectedly contained control changes.")
    changes = [change for change in changes if change["value"] != str(catalog[change["id"]]["current"])]
    return changes


def run_turn(turn, settings, subscription, progress, check_connection=lambda: None):
    prompt, items, screen, history, catalog = turn
    key_mode = settings.get("provider") == "api_key"
    progress("Connecting to OpenAI…" if key_mode else "Connecting to your ChatGPT model…")
    try:
        if key_mode:
            token, model = settings.get("key"), API_MODEL
            if not token:
                raise ValueError("Connect an OpenAI API key in Primus settings.")
        else:
            if not subscription or settings.get("provider", "subscription") != "subscription":
                raise ValueError("Choose a connection in Primus settings.")
            token = subscription.access_token()
            req = request.Request(RESOURCE + "/models", headers={"Authorization": "Bearer " + token})
            with request.urlopen(req, timeout=20) as response:
                models = json.load(response).get("models", [])
            model = next((m["slug"] for m in models if m.get("visibility") == "list" and m.get("slug")), None)
            if not model:
                raise ValueError("No model is available for this ChatGPT connection.")
        plan, usage = plan_turn(token, model, prompt, items, screen, history, progress, check_connection)
    except error.HTTPError as exc:
        if key_mode:
            message = {401: "OpenAI rejected the saved API key.", 403: "This key cannot use the requested model.",
                       429: "OpenAI reports an API quota or rate limit. Check the project’s billing and limits."}
        else:
            message = {401: "ChatGPT connection expired. Reconnect your account.", 403: "This ChatGPT account cannot use the selected model.",
                       429: "ChatGPT plan usage limit reached. Try again later."}
        raise ValueError(message.get(exc.code, "The model request failed.")) from None
    if plan["changes"]:
        progress("Checking the proposed settings against the synth’s controls…")
    changes = checked_changes(plan, catalog)
    cost = "$ unavailable (ChatGPT plan/credits)"
    if key_mode:
        # Standard uncached estimate for gpt-6.1-terra, USD per million text tokens.
        tokens_in, tokens_out = usage.get("input_tokens"), usage.get("output_tokens")
        cost = (f"≈ ${(tokens_in + 5 * tokens_out) / 1_000_000:.5f} (standard uncached rate)"
                if isinstance(tokens_in, int) and isinstance(tokens_out, int) else "See OpenAI API usage")
    return {**plan, "changes": changes, "next_prompts": plan["next_prompts"][:2],
            "usage": {**usage, "model": model, "cost": cost}}
