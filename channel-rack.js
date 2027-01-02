// Channel inserts and the browser-local catalog of WAMs the musician has loaded.
globalThis.PrimeChannelRack = (() => {
  const community = "https://www.webaudiomodules.com/community/plugins/";
  const seeds = [
    ["Delay", "Simple Delay", "burns-audio/delay"],
    ["Delay", "PingPongDelay", "wimmics/pingpongdelay/dist"],
    ["Reverb", "Microverb", "burns-audio/reverb"],
    ["Reverb", "Grey Hole", "wimmics/greyhole"],
    ["Dynamics", "DeathGate", "wimmics/deathgate"],
    ["EQ & filter", "Simple EQ", "burns-audio/simpleEQ"],
    ["EQ & filter", "SweetWah", "wimmics/sweetWah"],
    ["Drive", "Simple Distortion", "burns-audio/distortion"],
    ["Drive", "Big Muff", "wimmics/BigMuff"],
    ["Drive", "TS9 Overdrive", "wimmics/TS9_Overdrive"],
    ["Amp", "Vox Amp 30", "wimmics/GuitarAmpSim60s"],
    ["Modulation", "StonePhaser", "wimmics/stonephaser"],
    ["Modulation", "ThruZeroFlanger", "wimmics/ThruZeroFlanger"],
    ["Stereo", "Stereo Enhancer", "wimmics/StereoEnhancer"],
    ["Pitch", "DualPitchShifter", "wimmics/DualPitchShifter"],
  ].map(([group, name, path]) => ({ group, name, url: community + path + "/index.js" }));
  const libraryKey = "prime-channel-library-v1", sessionKey = "prime-channel-rack-v1";
  const $ = id => document.getElementById(id);
  const bound = (value, low, high, fallback) => Number.isFinite(value) ? Math.max(low, Math.min(high, value)) : fallback;
  const make = (tag, className) => Object.assign(document.createElement(tag), { className });
  function button(label, action) {
    const el = make("button", "hw");
    el.type = "button"; el.textContent = label; el.onclick = action;
    return el;
  }
  function cleanUrl(raw) {
    try {
      const url = new URL(raw, location.href);
      if (url.protocol !== "https:" && !(url.protocol === "http:" && url.origin === location.origin)) return "";
      return url.pathname.endsWith(".js") ? url.href : "";
    } catch { return ""; }
  }
  function create({ names, storage, freeSynth, ensureAudio, context, onEdit, eqBands, eqDefaults, eqTypes, applyEqBand, createEqEditor }) {
    names = { ...names, fx1: "FX 1 return", fx2: "FX 2 return" };
    const library = new Map(seeds.map(s => [s.url, s]));
    const remembered = new Map(), loading = new Map(), libraryErrors = new Map();
    const status = $("libraryStatus");
    let started = false, selected = "osc1", settings = {};
    // Several independently mixed Euclidean sends share one logical set of controls.
    const lanes = new Map();
    const get = ch => settings[ch] || {};
    const eqValues = ch => get(ch).eqParams || eqDefaults;
    const assignment = (ch, i) => get(ch).slots?.[i] || null;
    const write = (key, value) => {
      try { storage.setItem(key, value); }
      catch { status.textContent = "Browser storage is full or unavailable. Save a patch to keep these settings."; }
    };
    const read = key => { try { return storage.getItem(key) || ""; } catch { return ""; } };
    try {
      const records = JSON.parse(read(libraryKey) || "[]");
      for (const record of records) {
        if (!record?.url || cleanUrl(record.url) !== record.url) continue;
        const effect = library.get(record.url) || { url: record.url, name: String(record.name || record.url), group: "My effects" };
        remembered.set(effect.url, effect); library.set(effect.url, effect);
      }
    } catch { /* Start with the seed catalog when storage is unavailable. */ }
    function persist() {
      const value = Object.keys(settings).length ? JSON.stringify(settings) : "";
      onEdit(value);
      if (started) write(sessionKey, value);
    }
    function remember(effect) {
      library.set(effect.url, effect); remembered.set(effect.url, effect);
      drawLibrary(effect.url);
      write(libraryKey, JSON.stringify([...remembered.values()]));
    }
    function warm(url) {
      if (!loading.has(url)) {
        libraryErrors.delete(url);
        loading.set(url, import("./wam-effects.js").then(host => host.loadModule(url)).catch(error => {
          loading.delete(url); libraryErrors.set(url, error.message); throw error;
        }));
      }
      return loading.get(url);
    }
    async function audition(raw) {
      const url = cleanUrl(raw);
      if (!url) throw new Error("Enter an HTTPS WAM 2 index.js URL or a module hosted with this app.");
      ensureAudio();
      await context().resume();
      const { WamEffectSlot } = await import("./wam-effects.js");
      const probe = new WamEffectSlot(context());
      try {
        await warm(url);
        const { plugin } = await probe.load(url, "", false);
        const effect = library.get(url) || { group: "My effects", name: plugin.name || url, url };
        remember(effect);
        return effect;
      } finally { probe.remove(); }
    }
    function syncEq(ch) {
      const values = eqValues(ch);
      for (const lane of lanes.get(ch) || []) {
        lane.filters.forEach((node, i) => applyEqBand(node, eqBands[i][0], values, true));
      }
    }
    const waveTaps = new Map();
    function channelWaves() {
      const paths = lanes.get(selected);
      if (!paths) return [];
      if (!waveTaps.has(selected)) {
        const pre = context().createAnalyser(), post = context().createAnalyser();
        for (const lane of paths) {
          lane.joints[4].connect(pre);
          lane.output.connect(post);
        }
        waveTaps.set(selected, [pre, post]);
      }
      return waveTaps.get(selected);
    }
    function disconnectSlot(lane, i) {
      const previous = lane.slots[i];
      if (!previous) return;
      if (previous.host) {
        lane.joints[i].disconnect(previous.host.input);
        previous.host.output.disconnect(lane.joints[i + 1]);
        previous.host.remove();
        lane.joints[i].connect(lane.joints[i + 1]);
      }
      lane.slots[i] = null;
    }
    function syncSlot(ch, i, lane, primary) {
      const spec = assignment(ch, i), old = lane.slots[i];
      if (!spec || freeSynth || !remembered.has(spec.url)) { disconnectSlot(lane, i); return; }
      if (old && old.url === spec.url && old.state === spec.state) {
        old.host?.setBypass(spec.bypass); return;
      }
      disconnectSlot(lane, i);
      const live = { url: spec.url, state: spec.state, host: null, error: "" };
      lane.slots[i] = live;
      (async () => {
        try {
          const { WamEffectSlot } = await import("./wam-effects.js");
          if (lane.slots[i] !== live) return;
          const host = live.host = new WamEffectSlot(context());
          lane.joints[i].disconnect(lane.joints[i + 1]);
          lane.joints[i].connect(host.input); host.output.connect(lane.joints[i + 1]);
          const loaded = await host.load(spec.url, spec.state, primary);
          if (!loaded || lane.slots[i] !== live) return;
          host.setBypass(assignment(ch, i).bypass);
        } catch (error) {
          if (lane.slots[i] !== live) return;
          live.error = error.message || String(error);
        }
        if (selected === ch) drawSlots();
      })();
    }
    function syncChannel(ch) {
      syncEq(ch);
      (lanes.get(ch) || []).forEach((lane, n) => {
        for (let i = 0; i < 4; i++) syncSlot(ch, i, lane, n === 0);
      });
    }
    function input(ch, dest) {
      const ctx = context(), joints = Array.from({ length: 5 }, () => ctx.createGain());
      for (let i = 0; i < 4; i++) joints[i].connect(joints[i + 1]);
      let tail = joints[4];
      const filters = ch === "master" ? [] : eqBands.map(([key]) => {
        const f = ctx.createBiquadFilter();
        applyEqBand(f, key, eqValues(ch));
        tail.connect(f); tail = f;
        return f;
      });
      tail.connect(dest);
      if (!lanes.has(ch)) lanes.set(ch, []);
      const list = lanes.get(ch), lane = { joints, filters, output: tail, slots: [] };
      list.push(lane);
      for (let i = 0; i < 4; i++) syncSlot(ch, i, lane, list.length === 1);
      return joints[0];
    }
    function restore(raw) {
      settings = {};
      let parsed;
      try { parsed = JSON.parse(raw || "{}"); } catch { parsed = {}; }
      for (const ch of Object.keys(names)) {
        const value = parsed?.[ch];
        if (!value || typeof value !== "object") continue;
        const channel = settings[ch] = {};
        if (value.eqParams || Array.isArray(value.eq)) {
          const params = channel.eqParams = { ...eqDefaults };
          // Original racks stored three fixed-type bands in low / mid / high order.
          const legacy = { eqLow: value.eq?.[0], eqMid: value.eq?.[1], eqHigh: value.eq?.[2] };
          for (const [key] of eqBands) {
            const saved = value.eqParams || {};
            const type = saved[key + "Type"];
            if (eqTypes.some(([id]) => id === type)) params[key + "Type"] = type;
            params[key] = bound(saved[key] ?? legacy[key]?.gain, -18, 18, params[key]);
            params[key + "Freq"] = bound(saved[key + "Freq"] ?? legacy[key]?.hz, 20, 20000, params[key + "Freq"]);
            params[key + "Q"] = bound(saved[key + "Q"], .1, 18, params[key + "Q"]);
          }
        }
        if (Array.isArray(value.slots)) channel.slots = value.slots.slice(0, 4).map(s => {
          const url = typeof s?.url === "string" && cleanUrl(s.url);
          return url ? { url, bypass: s.bypass === true, state: typeof s.state === "string" ? s.state.slice(0, 100000) : "" } : null;
        });
      }
      for (const ch of lanes.keys()) syncChannel(ch);
      if (started) write(sessionKey, JSON.stringify(settings));
      drawEditor();
    }
    function setSlot(ch, i, spec) {
      const channel = settings[ch] ||= {};
      (channel.slots ||= [])[i] = spec;
      persist(); syncChannel(ch); drawEditor();
    }
    async function moveSlot(ch, from, to) {
      const slots = get(ch).slots, source = slots?.[from], dest = slots?.[to];
      if (!source || to < 0 || to > 3) return;
      await Promise.all([capture(ch, from), capture(ch, to)]);
      if (get(ch).slots !== slots || slots[from] !== source || slots[to] !== dest) return;
      slots[from] = dest || null;
      slots[to] = source;
      persist(); syncChannel(ch); drawEditor();
    }
    async function capture(ch, i) {
      const list = lanes.get(ch), live = list?.[0].slots[i], host = live?.host;
      const spec = assignment(ch, i);
      if (!host?.plugin || spec?.url !== host.url) return;
      const ticket = live.saveTicket = (live.saveTicket || 0) + 1;
      try {
        const state = await host.saveState();
        if (list[0].slots[i] !== live || assignment(ch, i) !== spec || live.saveTicket !== ticket || !state || state === spec.state) return;
        spec.state = live.state = state;
        persist();
        for (const lane of list.slice(1)) {
          const other = lane.slots[i];
          if (!other?.host?.plugin) { syncSlot(ch, i, lane, false); continue; }
          other.state = state;
          await other.host.plugin.audioNode.setState?.(JSON.parse(state));
        }
      } catch (error) { console.warn("Could not save insert settings", error); }
    }
    function captureAll() {
      return Promise.all([...lanes.keys()].flatMap(ch => [0, 1, 2, 3].map(i => capture(ch, i))));
    }

    const editor = make("div", "rack-editor"), picker = make("select", "");
    picker.setAttribute("aria-label", "Mixer channel");
    const channelLabel = make("label", "rack-controls"); channelLabel.append("Channel ", picker);
    picker.onchange = () => { selected = picker.value; drawEditor(); };
    const eqHeading = document.createElement("h3"); eqHeading.textContent = "Channel EQ";
    const eq = make("div", "eq-editor");
    const eqEditor = createEqEditor(eq, {
      prefix: "channel-", read: () => eqValues(selected), waves: channelWaves,
      write(key, value) {
        const channel = settings[selected] ||= {};
        (channel.eqParams ||= { ...eqDefaults })[key] = value;
        syncEq(selected); persist();
      },
    });
    const masterEq = button("Open master EQ", () => { $("channelDrawer").close(); $("eqOpen").click(); });
    const insertBox = make("section", ""), title = document.createElement("h3");
    title.textContent = "Inserts"; insertBox.append(title); insertBox.hidden = freeSynth;
    const rows = Array.from({length: 4}, (_, i) => {
      const row = make("div", "rack-slot"), controls = make("div", "rack-controls"), select = document.createElement("select");
      select.setAttribute("aria-label", "Insert " + (i + 1));
      const info = make("span", "wam-status"), gui = make("div", "wam-gui");
      info.setAttribute("role", "status");
      const bypass = button("Bypass", () => {
        const spec = assignment(selected, i);
        if (spec) setSlot(selected, i, { ...spec, bypass: !spec.bypass });
      });
      const edit = button("Edit", () => { gui.hidden = !gui.hidden; edit.setAttribute("aria-expanded", String(!gui.hidden)); });
      const retry = button("Load", async () => {
        const ch = selected, wanted = assignment(ch, i);
        if (!wanted) return;
        try {
          await audition(wanted.url);
          if (assignment(ch, i) !== wanted) return;
          (lanes.get(ch) || []).forEach(lane => disconnectSlot(lane, i));
          syncChannel(ch); drawEditor();
        } catch (error) { if (selected === ch) info.textContent = error.message; }
      });
      select.onchange = () => {
        const url = select.value;
        if (url) {
          const effect = library.get(url);
          if (!effect) return;
          // Choosing a catalog entry explicitly enables it for future app launches.
          if (!remembered.has(url)) remember(effect);
          ensureAudio(); void context().resume();
        }
        setSlot(selected, i, url ? { url, bypass: false, state: "" } : null);
      };
      gui.hidden = true;
      for (const event of ["input", "change", "pointerup", "keyup"]) gui.addEventListener(event, () => { const ch = selected; setTimeout(() => capture(ch, i), 0); }, true);
      const up = button("↑", () => moveSlot(selected, i, i - 1));
      const down = button("↓", () => moveSlot(selected, i, i + 1));
      up.setAttribute("aria-label", "Move insert " + (i + 1) + " earlier");
      down.setAttribute("aria-label", "Move insert " + (i + 1) + " later");
      controls.append(String(i + 1), select, bypass, edit, up, down, retry); row.append(controls, info, gui); insertBox.append(row);
      return { select, bypass, edit, up, down, retry, info, gui };
    });
    editor.append(channelLabel, eqHeading, eq, masterEq, insertBox);
    function options(select, empty, current) {
      const groups = new Map();
      select.replaceChildren();
      if (empty) select.add(new Option(empty, ""));
      for (const {group, name, url} of library.values()) {
        if (!groups.has(group)) {
          const el = document.createElement("optgroup"); el.label = group; groups.set(group, el); select.append(el);
        }
        const label = select === $("libraryEffect") && remembered.has(url) ? name + " · remembered" : name;
        groups.get(group).append(new Option(label, url));
      }
      if (current && !library.has(current)) select.add(new Option(current, current));
      if (current || empty) select.value = current || "";
    }
    function drawSlots() {
      rows.forEach(({select, bypass, edit, up, down, retry, info, gui}, i) => {
        const spec = assignment(selected, i), live = lanes.get(selected)?.[0].slots[i];
        const plugin = live?.host?.plugin, node = live?.host?.gui;
        const failed = (lanes.get(selected) || []).map(l => l.slots[i]?.error).find(Boolean);
        if (gui.firstChild !== (node || null)) { gui.replaceChildren(...(node ? [node] : [])); gui.hidden = true; }
        edit.hidden = !node; edit.setAttribute("aria-expanded", String(!gui.hidden));
        up.disabled = !spec || i === 0; down.disabled = !spec || i === 3;
        bypass.disabled = !spec; bypass.setAttribute("aria-pressed", String(!!spec?.bypass));
        retry.hidden = !spec || (!failed && remembered.has(spec.url));
        info.textContent = !spec ? "" : failed ? "Load failed · " + failed : !remembered.has(spec.url) ? "Load to trust this module on this device"
          : !plugin ? "Loading…" : spec.bypass ? "Bypassed" : "";
        select.value = spec?.url || "";
      });
    }
    function drawEditor() {
      picker.replaceChildren();
      for (const [key, label] of Object.entries(names)) {
        if (freeSynth && ["plug", "str", "wal"].includes(key)) continue;
        if (key.startsWith("fx") && !get(key).slots?.some(Boolean)) continue;
        picker.add(new Option(label, key));
      }
      if (![...picker.options].some(o => o.value === selected)) selected = "osc1";
      picker.value = selected;
      eq.hidden = eqHeading.hidden = selected === "master"; masterEq.hidden = selected !== "master";
      if (!eq.hidden) eqEditor.sync();
      rows.forEach((r, i) => options(r.select, "Empty", assignment(selected, i)?.url));
      drawSlots();
    }
    function drawLibrary(current = $("libraryEffect").value) {
      const lib = $("libraryEffect");
      options(lib, "", library.has(current) ? current : (remembered.keys().next().value || seeds[0].url));
      $("libraryForget").disabled = !remembered.has(lib.value);
    }
    async function loadLibrary(raw) {
      status.textContent = "Loading module…";
      try {
        const effect = await audition(raw);
        drawEditor();
        for (const ch of lanes.keys()) syncChannel(ch);
        status.textContent = effect.name + " is ready to insert.";
      } catch (error) { status.textContent = "Load failed · " + error.message; }
    }
    $("libraryLoad").onclick = () => loadLibrary($("libraryEffect").value);
    $("libraryAdd").onclick = () => loadLibrary($("libraryUrl").value.trim());
    $("libraryEffect").onchange = e => {
      const url = e.target.value; $("libraryForget").disabled = !remembered.has(url);
      status.textContent = libraryErrors.get(url) || (remembered.has(url) ? "Remembered on this device" : "");
    };
    $("libraryForget").onclick = () => {
      const url = $("libraryEffect").value;
      const used = Object.keys(names).filter(ch => get(ch).slots?.some(s => s?.url === url));
      if (used.length) { status.textContent = "Remove this insert from " + used.map(ch => names[ch]).join(", ") + " first."; return; }
      remembered.delete(url); loading.delete(url); libraryErrors.delete(url);
      if (!seeds.some(s => s.url === url)) library.delete(url);
      write(libraryKey, JSON.stringify([...remembered.values()])); drawLibrary(); drawEditor();
      status.textContent = "Forgotten on this device.";
    };
    $("rackPopup").append(editor);
    $("channelClose").onclick = () => $("channelDrawer").close();
    function start() {
      started = true;
      if (freeSynth) return;
      for (const url of remembered.keys()) warm(url).catch(error => { status.textContent = "Could not reload " + library.get(url).name + " · " + error.message; });
      if (Object.keys(settings).some(ch => get(ch).slots?.some(s => s && remembered.has(s.url)))) ensureAudio();
    }
    drawEditor();
    drawLibrary();
    return { input, outputs: ch => lanes.get(ch).map(lane => lane.output), restore, start, captureAll, lastSession: () => read(sessionKey),
      open(ch) { selected = ch; drawEditor(); $("channelDrawer").showModal(); },
      legacy(ch, raw, state) { const url = cleanUrl(raw); if (url) setSlot(ch, 0, { url, state, bypass: false }); },
    };
  }
  return { create };
})();
