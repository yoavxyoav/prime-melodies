// Live mixer capture. Clips stay in this browser; only the authenticated site
// offers file export. The master is a reference recording, not a playback stem.
(function () {
  const DB = "prime-melodies-arrangement";
  const STORE = "clips";
  const MAX_TAKE = 120;
  const COLORS = ["#e9a85b", "#78b9e9", "#c7a0e7", "#89c88d", "#e58292", "#e4c86d"];
  const format = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  function wavBlob(buffer) {
    const channels = Math.min(2, buffer.numberOfChannels), frames = buffer.length;
    const bytes = new ArrayBuffer(44 + frames * channels * 2), view = new DataView(bytes);
    const word = (at, value) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)); };
    word(0, "RIFF"); view.setUint32(4, bytes.byteLength - 8, true); word(8, "WAVE"); word(12, "fmt ");
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
    view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
    word(36, "data"); view.setUint32(40, frames * channels * 2, true);
    const data = Array.from({ length: channels }, (_, i) => buffer.getChannelData(i));
    let at = 44;
    for (let frame = 0; frame < frames; frame++) for (const channel of data) {
      const sample = Math.max(-1, Math.min(1, channel[frame]));
      view.setInt16(at, sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767), true); at += 2;
    }
    return new Blob([bytes], { type: "audio/wav" });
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

  function create({ root, context, taps, channels, names, isGuest, exportAllowed, requestExportAccess, heard, onPlay, onStop, isPlaying, output }) {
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
        ? "Export WAV clips with their arrows. Stems are captured before channel pan and shared effects; Master has the finished mix."
        : "Export is available to signed-in users on the main site.");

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
          if (canExport || requestExportAccess) {
            const exportButton = document.createElement("button"); exportButton.type = "button";
            exportButton.textContent = "↓"; exportButton.title = `Export ${names[ch]} take ${clip.take}`;
            if (!canExport) {
              exportButton.classList.add("studio-only");
              exportButton.title = "Sign in to export this clip";
            }
            exportButton.addEventListener("click", async () => {
              if (!canExport) { requestExportAccess(); return; }
              try { clip.buffer ||= await context.decodeAudioData(await clip.blob.arrayBuffer()); }
              catch { setMessage("This browser cannot decode the recording for WAV export."); return; }
              const url = URL.createObjectURL(wavBlob(clip.buffer)), link = document.createElement("a");
              link.href = url; link.download = `prime-${ch}-take-${clip.take}-at-${Math.round(clip.at * 1000)}ms.wav`;
              link.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
              if (!playback) clip.buffer = null;
            });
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
            if (event.target.closest("button") || recording || playback) return;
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
      playButton.disabled = !clips.some(c => c.channel !== "master") || !!recording || loadingPlayback;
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
        if (e.target !== track || recording || playback) return;
        cursor = Math.max(0, e.offsetX / scale()); drawHead();
      });
      row.append(label, track); rows.append(row); laneEls.set(ch, { row, track });
    }

    async function startRecording() {
      if (recording || playback) return;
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
      if (recording || playback || loadingPlayback) return;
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
          source.connect(output);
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
    recordButton.addEventListener("click", () => {
      if (recording) { stopRecording(); return; }
      if (playback) stopPlayback();
      if (!isPlaying()) onPlay();
      startRecording();
    });
    function togglePlayback() {
      if (loadingPlayback) { stopPlayback(); setMessage("Arrangement playback canceled"); return; }
      return playback ? stopPlayback() : startPlayback();
    }
    playButton.addEventListener("click", togglePlayback);
    stopButton.addEventListener("click", () => { if (recording) stopRecording(); stopPlayback(); if (isPlaying()) onStop(); });
    root.querySelector(".arr-clear").addEventListener("click", async () => {
      if (recording || playback || !clips.length || !window.confirm("Delete every recorded clip in this browser?")) return;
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
    return { updateMix, onTransportStop: stopRecording, stopPlayback, togglePlayback, active: () => !!recording };
  }
  window.PrimeArrangement = { create };
})();
