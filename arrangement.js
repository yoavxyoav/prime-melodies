// Live mixer capture. Clips stay in this browser; only the authenticated site
// offers file export. The master is a reference recording, not a playback stem.
(function () {
  const DB = "prime-melodies-arrangement";
  const STORE = "clips";
  const MAX_TAKE = 120;
  const COLORS = ["#e9a85b", "#78b9e9", "#c7a0e7", "#89c88d", "#e58292", "#e4c86d"];
  const format = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  function download(blob, filename) {
    const url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url; link.download = filename;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  function summarize(buffer) {
    const bins = Math.min(2048, Math.max(128, Math.ceil(buffer.duration * 12)));
    const wave = new Float32Array(bins);
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    let peak = 0;
    for (let x = 0; x < bins; x++) {
      const from = Math.floor(x * buffer.length / bins), to = Math.max(from + 1, Math.floor((x + 1) * buffer.length / bins));
      for (let i = from; i < to; i++)
        for (const channel of channels) wave[x] = Math.max(wave[x], Math.abs(channel[i]));
      peak = Math.max(peak, wave[x]);
    }
    return { wave, peak };
  }

  function database(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function savedClips(name) {
    const db = await database(name);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const request = tx.objectStore(STORE).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      tx.oncomplete = () => db.close();
    });
  }
  async function saveClip(name, clip, remove = false) {
    const db = await database(name);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE)[remove ? "delete" : "put"](remove ? clip.id : clip);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  function create({ root, context, taps, channels, names, isGuest, exportAllowed, requestExportAccess, heard,
    onPlay, onStop, isPlaying, inputs, output, masterTap, exportLimit = 300, isGlobalExporting = () => false,
    setBounceChannel = () => {}, setMonitorMuted = () => {} }) {
    const rows = root.querySelector(".arr-rows");
    const ruler = root.querySelector(".arr-ruler");
    const recordButton = root.querySelector(".arr-record");
    const playButton = root.querySelector(".arr-play");
    const stopButton = root.querySelector(".arr-stop");
    const status = root.querySelector(".arr-status");
    const head = root.querySelector(".arr-head");
    const canExport = !!exportAllowed;
    const dbName = isGuest ? DB + "-guest" : DB;
    const colorKey = dbName + "-colors";
    let clips = [], takes = [], recording = null, playback = null, loadingPlayback = false, playbackGeneration = 0, cursor = 0, raf = 0;
    let bouncing = false, bounceGeneration = 0, cancelRender = null, exportModuleReady = false;
    const bounceButton = root.querySelector(".arr-bounce-open");
    const bouncePanel = root.querySelector(".arr-bounce");
    const bounceFrom = root.querySelector(".arr-bounce-from");
    const bounceTo = root.querySelector(".arr-bounce-to");
    const bounceTarget = root.querySelector(".arr-bounce-target");
    const bounceStage = root.querySelector(".arr-bounce-stage");
    const bounceStemsField = root.querySelector(".arr-bounce-stems-field");
    const bounceStems = root.querySelector(".arr-bounce-stems");
    const bounceCreator = root.querySelector(".arr-bounce-creator");
    const bounceLicense = root.querySelector(".arr-bounce-license");
    const bounceStart = root.querySelector(".arr-bounce-start");
    const bounceCancel = root.querySelector(".arr-bounce-cancel");
    bounceButton.hidden = !canExport;
    if (canExport) {
      for (const ch of channels) {
        const option = document.createElement("option");
        option.value = ch; option.textContent = names[ch]; bounceTarget.append(option);
      }
    }
    recordButton.disabled = true;
    const laneOrder = [...channels, "master"];
    const laneEls = new Map();
    const colors = new Map();
    try {
      const saved = JSON.parse(localStorage.getItem(colorKey) || "{}");
      for (const ch of laneOrder) if (/^#[0-9a-f]{6}$/i.test(saved[ch])) colors.set(ch, saved[ch]);
    } catch { /* use the default colors when storage is unavailable */ }
    const colorFor = ch => colors.get(ch) || COLORS[laneOrder.indexOf(ch) % COLORS.length];
    root.querySelector(".arr-export-note").textContent =
      `Takes last up to ${MAX_TAKE / 60} minutes and stay in this browser. Space plays or pauses while this view has focus. ` + (canExport
        ? "Bounce a chosen range as a master, a track, or a ZIP of tracks and master. Recorded stems already contain channel inserts and EQ."
        : "Arrangement export is available to signed-in users on the main site.");

    function length() { return Math.max(0, ...clips.map(c => c.at + c.duration)); }
    function widthSeconds() { return Math.max(16, Math.ceil((length() + 4) / 4) * 4); }
    function scale() { return Math.max(48, Math.min(160, root.clientWidth / 14)); }
    function setMessage(message) { status.textContent = message; }
    function drawHead() {
      const left = cursor * scale();
      head.style.left = `${left}px`;
      root.querySelector(".arr-time").textContent = format(cursor);
      const scroller = root.querySelector(".arr-scroll");
      if ((recording || playback) && left > scroller.scrollLeft + scroller.clientWidth - 32)
        scroller.scrollLeft = Math.max(0, left - scroller.clientWidth + 80);
    }
    function tick() {
      if (recording) {
        cursor = recording.at + Math.min(MAX_TAKE, context.currentTime - recording.started);
        if (context.currentTime - recording.started >= MAX_TAKE) stopRecording();
      } else if (playback) {
        cursor = Math.max(playback.at, Math.min(playback.end, playback.at + context.currentTime - playback.started));
        if (cursor >= playback.end) stopPlayback();
      }
      drawHead();
      raf = requestAnimationFrame(tick);
    }
    function drawWave(canvas, wave, color) {
      const w = Math.max(1, Math.round(canvas.clientWidth)), h = 42;
      canvas.width = w; canvas.height = h;
      const g = canvas.getContext("2d");
      g.fillStyle = "#101820"; g.fillRect(0, 0, w, h);
      g.fillStyle = color;
      for (let x = 0; x < w; x++) {
        const from = Math.floor(x * wave.length / w), to = Math.max(from + 1, Math.floor((x + 1) * wave.length / w));
        let peak = 0;
        for (let i = from; i < to; i++) peak = Math.max(peak, wave[i]);
        const size = Math.max(1, Math.min(h, peak * h));
        g.fillRect(x, (h - size) / 2, 1, size);
      }
    }
    function render() {
      const px = scale(), total = widthSeconds(), width = total * px;
      ruler.style.width = `${width}px`;
      ruler.replaceChildren();
      for (let t = 0; t <= total; t += 2) {
        const mark = document.createElement("span"); mark.textContent = format(t); mark.style.left = `${t * px}px`; ruler.append(mark);
      }
      for (const ch of laneOrder) {
        const { track } = laneEls.get(ch);
        track.style.width = `${width}px`;
        track.replaceChildren();
        for (const clip of clips.filter(c => c.channel === ch)) {
          const el = document.createElement("div"); el.className = "arr-clip";
          el.style.left = `${clip.at * px}px`; el.style.width = `${Math.max(42, clip.duration * px)}px`;
          el.style.borderColor = colorFor(ch);
          el.title = `${names[ch]} · ${format(clip.at)}–${format(clip.at + clip.duration)}`;
          const label = document.createElement("span"); label.textContent = `Take ${clip.take}`;
          const canvas = document.createElement("canvas");
          const actions = document.createElement("span"); actions.className = "arr-clip-actions";
          if (canExport) {
            const exportButton = document.createElement("button"); exportButton.type = "button";
            exportButton.textContent = "↓"; exportButton.title = `Set bounce range for ${names[ch]} take ${clip.take}`;
            exportButton.addEventListener("click", () => showBounce(ch, clip.at, clip.at + clip.duration));
            actions.append(exportButton);
          }
          const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "×";
          remove.title = `Delete ${names[ch]} take ${clip.take}`;
          remove.addEventListener("click", async () => {
            if (recording || playback) return;
            clips = clips.filter(c => c !== clip); render();
            try { await saveClip(dbName, clip, true); } catch { setMessage("Clip deleted here, but browser storage could not be updated."); }
          });
          actions.append(remove); el.append(label, canvas, actions); track.append(el);
          el.addEventListener("pointerdown", event => {
            if (event.target.closest("button") || recording || playback || bouncing) return;
            const initial = clip.at, x = event.clientX;
            el.setPointerCapture(event.pointerId);
            el.onpointermove = move => {
              clip.at = Math.max(0, initial + Math.round((move.clientX - x) / px * 4) / 4);
              el.style.left = `${clip.at * px}px`;
              drawHead();
            };
            el.onpointerup = async () => {
              el.onpointermove = el.onpointerup = null;
              if (clip.at !== initial) {
                try { await saveClip(dbName, { ...clip, buffer: undefined }); }
                catch { setMessage("Clip moved here, but browser storage could not be updated."); }
                render();
              }
            };
          });
          if (clip.wave) requestAnimationFrame(() => drawWave(canvas, clip.wave, colorFor(ch)));
        }
      }
      drawHead();
      playButton.disabled = !clips.some(c => c.channel !== "master") || !!recording || loadingPlayback || bouncing;
      bounceStart.disabled = bouncing || !clips.some(c => c.channel !== "master");
    }
    for (const ch of laneOrder) {
      const row = document.createElement("div"); row.className = "arr-row";
      const label = document.createElement("strong");
      const title = document.createElement("span"); title.textContent = names[ch]; title.title = names[ch];
      const color = document.createElement("input"); color.type = "color"; color.value = colorFor(ch);
      color.setAttribute("aria-label", `${names[ch]} color`); color.title = `${names[ch]} color`;
      color.addEventListener("input", () => {
        colors.set(ch, color.value);
        try { localStorage.setItem(colorKey, JSON.stringify(Object.fromEntries(colors))); }
        catch { setMessage("Color changed here, but could not be saved in this browser."); }
        render();
      });
      label.append(title, color);
      const track = document.createElement("div"); track.className = "arr-track";
      track.addEventListener("click", e => {
        if (e.target !== track || recording || playback || bouncing) return;
        cursor = Math.max(0, e.offsetX / scale()); drawHead();
      });
      row.append(label, track); rows.append(row); laneEls.set(ch, { row, track });
    }

    async function startRecording() {
      if (recording || playback || bouncing) return;
      if (!window.MediaRecorder || !context.createMediaStreamDestination) {
        setMessage("This browser does not support multitrack recording."); return;
      }
      const mime = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", ""].find(type => !type || MediaRecorder.isTypeSupported?.(type));
      const at = length(), started = context.currentTime, take = Math.max(0, ...takes) + 1;
      const tracks = [];
      try {
        for (const ch of laneOrder) {
          const tap = taps[ch]; if (!tap) continue;
          const gain = context.createGain(); gain.gain.value = ch === "master" || heard(ch) ? 1 : 0;
          const dest = context.createMediaStreamDestination(); tap.connect(gain).connect(dest);
          const recorder = new MediaRecorder(dest.stream, mime ? { mimeType: mime, audioBitsPerSecond: 64000 } : { audioBitsPerSecond: 64000 });
          const chunks = []; recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
          tracks.push({ ch, tap, gain, dest, recorder, chunks });
        }
        if (!tracks.length) throw new Error("No mixer channels are ready.");
        for (const track of tracks) track.recorder.start(1000);
        recording = { tracks, at, started, take };
        recordButton.setAttribute("aria-pressed", "true"); recordButton.textContent = "■ Stop recording";
        setMessage(`Recording take ${take} · up to ${MAX_TAKE / 60} minutes`);
      } catch (error) {
        for (const track of tracks) { if (track.recorder.state !== "inactive") track.recorder.stop(); track.tap.disconnect(track.gain); track.gain.disconnect(); track.dest.stream.getTracks().forEach(t => t.stop()); }
        setMessage(`Recording could not start: ${error.message}`);
      }
    }
    function updateMix(heard) {
      if (!recording) return;
      for (const track of recording.tracks) if (track.ch !== "master")
        track.gain.gain.setTargetAtTime(heard(track.ch) ? 1 : 0, context.currentTime, 0.008);
    }
    async function stopRecording() {
      const session = recording; if (!session) return;
      recording = null;
      recordButton.setAttribute("aria-pressed", "false"); recordButton.textContent = "● Record";
      const duration = Math.min(MAX_TAKE, Math.max(0, context.currentTime - session.started));
      setMessage("Saving take…");
      const results = await Promise.all(session.tracks.map(track => new Promise(resolve => {
        track.recorder.onstop = () => {
          track.tap.disconnect(track.gain); track.gain.disconnect(); track.dest.stream.getTracks().forEach(t => t.stop());
          resolve({ channel: track.ch, blob: new Blob(track.chunks, { type: track.recorder.mimeType || "audio/webm" }) });
        };
        if (track.recorder.state === "inactive") track.recorder.onstop(); else track.recorder.stop();
      })));
      if (duration < 0.1) { setMessage("Take was too short to save."); return; }
      for (const result of results) {
        if (!result.blob.size) continue;
        const clip = { id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`, channel: result.channel,
          take: session.take, at: session.at, duration, blob: result.blob };
        try {
          const buffer = await context.decodeAudioData(await result.blob.arrayBuffer());
          const summary = summarize(buffer);
          clip.wave = summary.wave;
          if (summary.peak < 0.0005) continue;
        }
        catch { /* Keep the original audio if this browser cannot decode its recorder format. */ }
        clips.push(clip);
        try { await saveClip(dbName, clip); }
        catch { setMessage("Recorded here, but browser storage is full. Keep this tab open."); }
      }
      takes.push(session.take); cursor = session.at + duration; render();
      if (!status.textContent.includes("storage is full")) setMessage(`Take ${session.take} saved · ${format(duration)} · ${clips.filter(c => c.take === session.take).length} active channels`);
    }
    async function startPlayback() {
      if (recording || playback || loadingPlayback || bouncing) return;
      if (!clips.some(c => c.channel !== "master")) { setMessage("Record a mixer track before playing the arrangement."); return; }
      loadingPlayback = true; playButton.disabled = true;
      const generation = ++playbackGeneration;
      const sources = [];
      try {
        onStop();
        await context.resume();
        if (generation !== playbackGeneration) return;
        const at = cursor >= length() ? 0 : cursor;
        const prepared = [];
        for (const clip of clips) {
          if (clip.channel === "master" || clip.at + clip.duration <= at) continue;
          if (!clip.buffer) {
            try { clip.buffer = await context.decodeAudioData(await clip.blob.arrayBuffer()); }
            catch { continue; }
          }
          if (generation !== playbackGeneration) return;
          if (at - clip.at >= clip.buffer.duration) continue;
          prepared.push(clip);
        }
        if (!prepared.length) {
          for (const clip of clips) clip.buffer = null;
          setMessage("No playable clips at this position."); return;
        }
        const started = context.currentTime + 0.06;
        for (const clip of prepared) {
          const source = context.createBufferSource(); source.buffer = clip.buffer;
          source.connect(inputs?.[clip.channel] || output);
          const offset = Math.max(0, at - clip.at);
          source.start(started + Math.max(0, clip.at - at), offset);
          sources.push(source);
        }
        playback = { sources, at, started, end: length() };
        playButton.textContent = "Pause arrangement"; setMessage("Playing arrangement");
      } catch (error) {
        for (const source of sources) { try { source.stop(); } catch { /* not started */ } source.disconnect(); }
        for (const clip of clips) clip.buffer = null;
        setMessage(`Arrangement playback unavailable: ${error.message}`);
      }
      finally {
        if (!playback) for (const clip of clips) clip.buffer = null;
        loadingPlayback = false;
        playButton.disabled = !clips.some(c => c.channel !== "master") || !!recording;
      }
    }
    function stopPlayback() {
      playbackGeneration++;
      if (!playback) return;
      for (const source of playback.sources) { try { source.stop(); } catch { /* already ended */ } source.disconnect(); }
      for (const clip of clips) clip.buffer = null;
      playback = null; playButton.textContent = "Play arrangement"; setMessage("Arrangement paused");
    }
    function showBounce(target = "master", from = 0, to = Math.min(length(), exportLimit)) {
      if (!canExport) { requestExportAccess?.(); return; }
      bouncePanel.hidden = false;
      bounceButton.setAttribute("aria-expanded", "true");
      bounceTarget.value = target;
      updateBounceOptions();
      bounceFrom.value = String(Math.round(from * 100) / 100);
      bounceTo.value = String(Math.round(Math.max(from + 0.25, to) * 100) / 100);
      bounceFrom.focus();
    }
    function updateBounceOptions() {
      bounceStemsField.hidden = bounceTarget.value !== "all" || bounceStage.value !== "post";
    }
    async function decodeClip(clip) {
      if (!clip.buffer) clip.buffer = await context.decodeAudioData(await clip.blob.arrayBuffer());
      return clip.buffer;
    }
    async function waitForMixerQuiet(generation) {
      // The live effects graph is shared by successive solo bounces. Let any
      // earlier transport or stem tail finish before starting another pass.
      const silent = context.createGain(); silent.gain.value = 0;
      masterTap.connect(silent).connect(context.destination);
      const samples = new Float32Array(masterTap.fftSize);
      const began = performance.now();
      let quietSince = 0;
      try {
        for (;;) {
          if (generation !== bounceGeneration) throw Error("Bounce cancelled.");
          masterTap.getFloatTimeDomainData(samples);
          let peak = 0;
          for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
          const now = performance.now();
          if (peak < 0.0001) quietSince ||= now;
          else quietSince = 0;
          if (now - began >= 500 && quietSince && now - quietSince >= 500) return;
          if (now - began > 15000) throw Error("Mixer effects are still sounding. Stop them before bouncing isolated stems.");
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      } finally { masterTap.disconnect(silent); silent.disconnect(); }
    }
    async function renderPre(selected, from, to, generation) {
      const rate = context.sampleRate;
      const frames = Math.round((to - from) * rate);
      const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!Offline) throw Error("This browser does not support offline audio rendering.");
      const offline = new Offline(2, frames, rate);
      for (const clip of clips) {
        if (clip.channel === "master" || (selected !== "master" && clip.channel !== selected)) continue;
        const buffer = await decodeClip(clip);
        if (generation !== bounceGeneration) throw Error("Bounce cancelled.");
        const start = Math.max(from, clip.at), end = Math.min(to, clip.at + Math.min(clip.duration, buffer.duration));
        if (end <= start) continue;
        const source = offline.createBufferSource(); source.buffer = buffer; source.connect(offline.destination);
        source.start(start - from, start - clip.at, end - start);
      }
      return offline.startRendering();
    }
    async function renderPost(selected, from, to, creator, generation) {
      if (!masterTap || !context.audioWorklet || typeof AudioWorkletNode === "undefined")
        throw Error("This browser cannot bounce the mixer effects (AudioWorklet unavailable).");
      if (!exportModuleReady) {
        await context.audioWorklet.addModule(new URL("./export-recorder.js", document.baseURI));
        exportModuleReady = true;
      }
      if (generation !== bounceGeneration) throw Error("Bounce cancelled.");
      const prepared = [];
      for (const clip of clips) {
        if (clip.channel === "master" || (selected !== "master" && clip.channel !== selected) || clip.at >= to) continue;
        const buffer = await decodeClip(clip);
        if (generation !== bounceGeneration) throw Error("Bounce cancelled.");
        prepared.push({ clip, buffer });
      }
      setBounceChannel(selected === "master" ? null : selected);
      await waitForMixerQuiet(generation);
      const started = context.currentTime + 0.5, rate = context.sampleRate;
      const sources = [];
      const silent = context.createGain(); silent.gain.value = 0;
      const node = new AudioWorkletNode(context, "prime-export-recorder", {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
        processorOptions: { seconds: to - from, startFrame: Math.round((started + from) * rate) },
      });
      return new Promise((resolve, reject) => {
        let finished = false, watchdog = null;
        const chunks = [];
        let frames = 0;
        const cleanup = () => {
          if (finished) return false;
          finished = true; clearTimeout(watchdog); cancelRender = null;
          node.port.onmessage = null;
          try { masterTap.disconnect(node); } catch { /* not connected yet */ }
          node.disconnect(); silent.disconnect();
          for (const source of sources) { try { source.stop(); } catch { /* already ended */ } source.disconnect(); }
          return true;
        };
        cancelRender = () => { if (cleanup()) reject(Error("Bounce cancelled.")); };
        node.port.onmessage = ({ data }) => {
          if (data.type === "chunk") { chunks.push(data.data); frames += data.data.byteLength / 4; return; }
          if (data.type === "done" && cleanup()) resolve(audioExportWav(chunks, frames, rate, creator));
        };
        try {
          for (const { clip, buffer } of prepared) {
            const source = context.createBufferSource(); source.buffer = buffer;
            const input = inputs?.[clip.channel];
            if (!input) throw Error(`Mixer input unavailable for ${names[clip.channel]}.`);
            source.connect(input);
            source.start(started + clip.at, 0, Math.min(clip.duration, buffer.duration));
            sources.push(source);
          }
          if (generation !== bounceGeneration) throw Error("Bounce cancelled.");
          masterTap.connect(node); node.connect(silent).connect(context.destination);
          watchdog = setTimeout(() => { if (cleanup()) reject(Error("Mixer bounce timed out.")); }, (to + 8) * 1000);
        } catch (error) { if (cleanup()) reject(error); }
      });
    }
    async function startBounce() {
      if (!canExport || bouncing) return;
      if (isGlobalExporting()) { setMessage("Finish the synth bounce first."); return; }
      const from = Number(bounceFrom.value), to = Number(bounceTo.value);
      const target = bounceTarget.value, stage = bounceStage.value;
      const stemsMode = bounceStems.value;
      const creator = bounceCreator.value.trim().replace(/\s+/g, " ");
      if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from || to - from > exportLimit || from > length() || to > length() + 30) {
        setMessage(`Choose a range within the arrangement, up to ${exportLimit} seconds plus 30 seconds of effect tail.`); return;
      }
      if (!creator) { setMessage("Enter a creator name for attribution."); bounceCreator.focus(); return; }
      if (!bounceLicense.checked) { setMessage("Agree to CC BY 4.0 before bouncing."); bounceLicense.focus(); return; }
      if (recording) { setMessage("Stop the current recording before bouncing."); return; }
      const activeChannels = channels.filter(ch => clips.some(c => c.channel === ch && c.at < to &&
        (stage === "post" ? true : c.at + c.duration > from)));
      if (!activeChannels.length) {
        setMessage("There are no track clips in this range."); return;
      }
      if (target !== "master" && target !== "all" && !channels.includes(target)) { setMessage("Choose a track or master mix."); return; }
      if (target !== "master" && target !== "all" && !activeChannels.includes(target)) {
        setMessage("The selected track has no clips in this range."); return;
      }
      const stemChannels = stage === "post" && stemsMode === "recorded"
        ? activeChannels.filter(ch => clips.some(c => c.channel === ch && c.at + c.duration > from))
        : activeChannels;
      const targets = target === "all" ? ["master", ...stemChannels] : [target];
      const generation = ++bounceGeneration;
      bouncing = true; bounceStart.disabled = true; bounceCancel.hidden = false; playButton.disabled = true;
      stopPlayback(); onStop();
      const files = [];
      try {
        await context.resume();
        if (stage === "post") setMonitorMuted(true);
        for (let i = 0; i < targets.length; i++) {
          if (generation !== bounceGeneration) throw Error("Bounce cancelled.");
          const selected = targets[i];
          const selectedStage = stage === "post" && target === "all" && selected !== "master" && stemsMode === "recorded" ? "pre" : stage;
          setMessage(`Bouncing ${i + 1}/${targets.length}: ${names[selected] || "Master"} (${selectedStage} mixer)…`);
          let blob;
          if (selectedStage === "pre") {
            const buffer = await renderPre(selected, from, to, generation);
            if (generation !== bounceGeneration) throw Error("Bounce cancelled.");
            blob = audioBufferExportWav(buffer, creator);
          } else blob = await renderPost(selected, from, to, creator, generation);
          if (generation !== bounceGeneration) throw Error("Bounce cancelled.");
          files.push({ name: `prime-${selected}-${selectedStage}-${Math.round(from * 1000)}-${Math.round(to * 1000)}ms.wav`, blob });
        }
        if (files.length === 1) download(files[0].blob, files[0].name);
        else {
          const zip = await audioExportZip(files);
          if (generation !== bounceGeneration) throw Error("Bounce cancelled.");
          download(zip, `prime-arrangement-${stage}-${Math.round(from * 1000)}-${Math.round(to * 1000)}ms.zip`);
        }
        setMessage(`Bounced ${files.length} WAV${files.length === 1 ? "" : "s"} · ${creator} · CC BY 4.0.`);
      } catch (error) {
        setMessage(error.message || "Bounce failed.");
      } finally {
        setBounceChannel(null); setMonitorMuted(false);
        for (const clip of clips) clip.buffer = null;
        bouncing = false; bounceStart.disabled = false; bounceCancel.hidden = true; render();
      }
    }
    bounceButton.addEventListener("click", () => {
      if (!canExport) { requestExportAccess?.(); return; }
      if (bouncePanel.hidden) showBounce();
      else { bouncePanel.hidden = true; bounceButton.setAttribute("aria-expanded", "false"); }
    });
    bounceStart.addEventListener("click", startBounce);
    bounceTarget.addEventListener("change", updateBounceOptions);
    bounceStage.addEventListener("change", updateBounceOptions);
    bounceCancel.addEventListener("click", () => { bounceGeneration++; cancelRender?.(); });
    recordButton.addEventListener("click", () => {
      if (recording) { stopRecording(); return; }
      if (bouncing) return;
      if (playback) stopPlayback();
      if (!isPlaying()) onPlay();
      startRecording();
    });
    function togglePlayback() {
      if (bouncing) return;
      if (loadingPlayback) { stopPlayback(); setMessage("Arrangement playback canceled"); return; }
      return playback ? stopPlayback() : startPlayback();
    }
    playButton.addEventListener("click", togglePlayback);
    stopButton.addEventListener("click", () => { if (bouncing) { bounceGeneration++; cancelRender?.(); return; } if (recording) stopRecording(); stopPlayback(); if (isPlaying()) onStop(); });
    root.querySelector(".arr-clear").addEventListener("click", async () => {
      if (recording || playback || bouncing || !clips.length || !window.confirm("Delete every recorded clip in this browser?")) return;
      for (const clip of clips) try { await saveClip(dbName, clip, true); } catch { /* refresh may restore it */ }
      clips = []; takes = []; cursor = 0; render(); setMessage("Arrangement cleared.");
    });
    root.querySelector(".arr-scroll").addEventListener("click", e => {
      if (e.target !== ruler || recording || playback) return;
      cursor = Math.max(0, e.offsetX / scale()); drawHead();
    });
    new ResizeObserver(() => { if (!root.hidden) render(); }).observe(root);
    savedClips(dbName).then(async saved => {
      clips = saved.sort((a, b) => a.at - b.at);
      takes = [...new Set(clips.map(c => c.take))];
      render(); if (clips.length) setMessage(`${takes.length} saved take${takes.length === 1 ? "" : "s"} loaded`);
    }).catch(() => setMessage("Browser storage unavailable; recordings will last until this tab closes."))
      .finally(() => { recordButton.disabled = false; });
    render(); raf = requestAnimationFrame(tick);
    return { updateMix, onTransportStop: stopRecording, stopPlayback, togglePlayback, active: () => !!recording, bouncing: () => bouncing };
  }
  window.PrimeArrangement = { create };
})();
