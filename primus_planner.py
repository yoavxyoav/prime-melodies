"""Interpret a Primus turn, then plan changes for only the relevant controls."""
from urllib import request
import json

from chatgpt_auth import RESOURCE

NEXT_PROMPTS = {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 2}
NEXT_GUIDE = (" Suggest one or two short next prompts the user can send verbatim, based on their goal, "
              "this screen, and your reply. Offer distinct, feasible next steps. Each is one sentence.")
PLAN_SCHEMA = {"type": "object", "properties": {
    "kind": {"type": "string", "enum": ["answer", "proposal"]},
    "interpretation": {"type": "string"},
    "summary": {"type": "string"},
    "next_prompts": NEXT_PROMPTS,
    "changes": {"type": "array", "items": {"type": "object", "properties": {
        "id": {"type": "string"}, "value": {"type": "string"}, "reason": {"type": "string"}},
        "required": ["id", "value", "reason"], "additionalProperties": False}}},
    "required": ["kind", "interpretation", "summary", "changes", "next_prompts"], "additionalProperties": False}

GENERATOR_IDS = {"mathEnabled", "beat", "beatEu", "bass", "prPowerMode", "plugOn", "strPlay",
                 "walPlay", "cp", "wave", "wave2", "wave3", "gm", "drums"}


def completion(token, model, name, schema, system, user, max_tokens, check_connection):
    payload = {"model": model, "store": False, "stream": True, "max_output_tokens": max_tokens,
               "input": [{"role": "system", "content": system},
                         {"role": "user", "content": json.dumps(user)}],
               "text": {"format": {"type": "json_schema", "name": name,
                                   "strict": True, "schema": schema}}}
    req = request.Request(RESOURCE + "/responses", data=json.dumps(payload).encode(),
                          headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    chunks, completed, usage = [], False, {}
    check_connection()
    with request.urlopen(req, timeout=100) as response:
        for raw in response:
            check_connection()
            if not raw.startswith(b"data: ") or raw[6:].strip() == b"[DONE]":
                continue
            event = json.loads(raw[6:])
            if event.get("type") == "response.output_text.delta":
                chunks.append(event.get("delta", ""))
            elif event.get("type") == "response.completed":
                completed = True
                usage = event.get("response", {}).get("usage", {}) or {}
            elif event.get("type") in ("response.failed", "response.incomplete", "error"):
                raise ValueError("Primus's model request did not complete.")
    if not completed:
        raise ValueError("Primus's model response ended early.")
    return json.loads("".join(chunks)), usage


def plan_turn(token, model, prompt, catalog, screen, history, progress, check_connection=lambda: None):
    groups = {}
    for item in catalog:
        group = item.get("group", "Other")
        groups.setdefault(group, [])
        if len(groups[group]) < 9:
            groups[group].append(item["label"])
    route_schema = {"type": "object", "properties": {
        "kind": {"type": "string", "enum": ["answer", "proposal"]},
        "interpretation": {"type": "string"},
        "summary": {"type": "string"},
        "next_prompts": NEXT_PROMPTS,
        "groups": {"type": "array", "items": {"type": "string", "enum": list(groups)}}},
        "required": ["kind", "interpretation", "summary", "groups", "next_prompts"], "additionalProperties": False}
    route_system = (
        "You are Primus, a helpful guide and sound designer inside Prime Melodies. "
        "Consecutive user messages without an assistant reply are one request in progress. "
        "Carry forward the original goal and use the latest correction when instructions conflict. "
        "Interpret the request before choosing controls. For a question about using the synth or current screen, "
        "return kind=answer, answer clearly in summary, and groups=[]. The screen details describe the visible UI; "
        "use the screen title, selected tabs and current settings when they answer the question. Use visible control names "
        "and the module’s instructions for concrete steps. For a how-to question, explain without making changes. "
        "Do not invent controls or claim to hear audio. For a request to change sound or rhythm, return kind=proposal, "
        "describe the sound goal in interpretation, and select every control group needed for a coordinated result. "
        "The math sequencer, drum machine, Euclidean percussion, bass, piano roll, firmware plugin, Strudel and Walzer "
        "can sound independently or together. Effects can shape any of them. To make drums only, include groups needed "
        "to enable percussion and turn off pitched generators. Abstract requests may need several groups. "
        "For a request to compose or arrange, you can write original Strudel patterns and Walzer tracks. Choose Strudel "
        "for interlocking loops, ostinatos and deliberately phrased cyclic parts; choose Walzer for named tracks, "
        "bar-by-bar changes, composed harmonies or a short arrangement. Choose these proactively when they better fit "
        "the request than number-generated pitches, even if the user does not name a module. Honor explicit choices, "
        "combine modules when warranted and explain your choice. Choose the math sequencer for mathematical generation. "
        "Help questions only need an answer. Only existing piano-roll parts or loaded firmware can be played. For visual requests about colors, skins or saved themes, select Synth appearance. "
        "Themes can be named and saved in Settings → Synth theme. Keep answers concise and practical." + NEXT_GUIDE
    )
    current_generators = {item["label"]: item.get("current") for item in catalog
                          if item["id"] in GENERATOR_IDS}
    progress("Reading your request and the controls on this screen…")
    route, first_usage = completion(token, model, "primus_interpretation", route_schema, route_system,
                                    {"request": prompt, "conversation": history, "screen": screen,
                                     "current_generators": current_generators, "control_groups": groups}, 1800, check_connection)
    if route["kind"] == "answer":
        return {"kind": "answer", "interpretation": route["interpretation"],
                "summary": route["summary"], "changes": [], "next_prompts": route["next_prompts"]}, first_usage
    selected_groups = set(route["groups"])
    if not selected_groups:
        raise ValueError("Primus could not identify the relevant controls. Try describing the sound differently.")
    selected = [item for item in catalog if item.get("group", "Other") in selected_groups
                or item["id"] in GENERATOR_IDS]
    plan_system = (
        "You are Primus, a sound designer for Prime Melodies. Make a concrete, musical plan using only the supplied "
        "controls. Return kind=proposal, the interpretation, a short summary, and up to 40 changes. Each change needs "
        "the exact listed id, value as a string, and a brief reason. Enum values must exactly match options; numbers "
        "must respect min, max and step. Compute relative requests from current values. Do not repeat unchanged values "
        "unless needed for a clear generator state. Combine generators for layered requests. For percussion only, "
        "disable mathEnabled and any currently active pitched sources, then enable beat and/or beatEu. For Euclidean "
        "rhythms, configure circle count, steps, hits, rotation, kit and voice; hits <= steps and rotation < steps. "
        "A beatRow:ID control is a 16-step drum row with x for a hit and . for a rest; use it for a specific custom loop, "
        "otherwise choose a beatPre preset. Filters, envelopes, modulation, sends and effects express abstract timbres. "
        "To author original music use strDraft or walDraft (select the requested module); existing material can also be played. "
        "Return each score as JSON encoded in the change's value string: mode (add or replace), bars (integer 1–64, "
        "Walzer song length when replacing), tracks (1–8 objects). Each track has name (unique lowercase identifier), "
        "voice, pattern (a string), gain (number above 0 up to 1). Write the actual musical events to fit the request. "
        "In pattern separate steps by spaces, use ~ for rests, lowercase pitches c1–b7 including sharps/flats, "
        "join simultaneous pitches with +, separate successive bars with | (max 16 bars, 32 steps per bar). "
        "Percussion tracks use x for a hit and ~ for a rest. Strudel pitched voices: sine triangle square sawtooth supersaw "
        "piano gm_vibraphone gm_epiano1 gm_flute; drums: kick snare hat openhat clap. Walzer pitched voices: sine "
        "triangle square sawtooth pad bass sub lead bell pluck; drums: kick snare hat. Use add to layer onto a draft; "
        "replace for a new piece or explicit rewrite. Adding Walzer tracks preserves the existing song length. "
        "Include strPlay/walPlay=on for a requested sounding arrangement, omit playback/power changes for draft-only or "
        "write-only requests. Silence unrelated generators only when needed for the requested result. "
        "Never reconstruct identifiable protected music; offer an original alternative. Do not generate JavaScript. "
        "Piano roll and firmware playback require existing content. If no change is possible, return kind=answer with "
        "changes=[] and explain in summary. For visual themes use the Synth appearance controls and six-digit "
        "#RRGGBB colors. Leave sound controls alone for appearance-only requests. Use themePreset to load a saved "
        "theme or stock colors; use themeSkin to change the underlying skin. Users save palettes in Settings." + NEXT_GUIDE
    )
    names = [name.split(" (")[0] for name in dict.fromkeys(route["groups"]) if name in groups]
    modules = ", ".join(names[:3])
    if len(names) > 3:
        modules += " and more"
    progress(f"Planning changes for {modules}…" if modules else "Planning the settings to change…")
    plan, second_usage = completion(token, model, "primus_changes", PLAN_SCHEMA, plan_system,
                                    {"request": prompt, "interpretation": route["interpretation"],
                                     "conversation": history, "controls": selected}, 4500, check_connection)
    usage = {"input_tokens": (first_usage.get("input_tokens") or 0) + (second_usage.get("input_tokens") or 0),
             "output_tokens": (first_usage.get("output_tokens") or 0) + (second_usage.get("output_tokens") or 0)}
    return plan, usage
