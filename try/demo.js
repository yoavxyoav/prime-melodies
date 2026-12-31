(() => {
  const $ = id => document.getElementById(id);
  const scales = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], pentaMin: [0, 3, 5, 7, 10] };
  const names = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
  const controls = ["wave", "scale", "tempo", "start"];
  const settings = () => ({ wave: $("wave").value, scale: $("scale").value, tempo: +$("tempo").value, start: +$("start").value });
  try {
    const saved = JSON.parse(localStorage.getItem("prime-melodies:free"));
    if (saved) {
      for (const id of controls) {
        const input = $(id);
        const value = saved[id];
        if (input.options ? [...input.options].some(opt => opt.value === String(value))
                          : Number.isInteger(value) && value >= +input.min && value <= +input.max) input.value = value;
      }
    }
  } catch { /* The free synth also works without storage. */ }

  function nextPrime(n) {
    for (let candidate = n + 1; ; candidate++) {
      let prime = true;
      for (let d = 2; d * d <= candidate; d++) {
        if (candidate % d === 0) { prime = false; break; }
      }
      if (prime) return candidate;
    }
  }
  const pitch = (prime, scale) => scale[(prime - 1) % scale.length];
  function voice(context, prime, patch, time) {
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    const duration = 0.9 * 60 / patch.tempo;
    oscillator.type = patch.wave;
    oscillator.frequency.value = 261.63 * 2 ** (pitch(prime, scales[patch.scale]) / 12);
    envelope.gain.setValueAtTime(0, time);
    envelope.gain.linearRampToValueAtTime(0.16, time + 0.008);
    envelope.gain.exponentialRampToValueAtTime(0.001, time + duration);
    oscillator.connect(envelope).connect(context.destination);
    oscillator.start(time);
    oscillator.stop(time + duration);
  }

  let audio, timer, playing = false, current;
  function display(first) {
    const steps = document.createDocumentFragment();
    for (let i = 0, prime = first; i < 8; i++, prime = nextPrime(prime)) {
      const cell = document.createElement("div"), note = document.createElement("strong");
      cell.className = playing && i === 0 ? "step active" : "step";
      note.textContent = names[pitch(prime, scales[$("scale").value])];
      cell.append(String(prime), note);
      steps.append(cell);
    }
    $("steps").replaceChildren(steps);
    $("rate").value = $("tempo").value;
  }
  function tick() {
    const patch = settings();
    voice(audio, current, patch, audio.currentTime);
    display(current);
    current = nextPrime(current);
    timer = setTimeout(tick, 60000 / patch.tempo);
  }
  function stop() {
    clearTimeout(timer);
    playing = false;
    $("play").textContent = "▶ Play";
    $("play").setAttribute("aria-pressed", "false");
    if (audio) { void audio.close(); audio = null; }
    display(+$("start").value);
  }
  $("play").onclick = async () => {
    if (playing) { stop(); return; }
    try {
      playing = true;
      audio = new AudioContext();
      const starting = audio;
      await starting.resume();
      if (audio !== starting) return;
      $("play").textContent = "■ Stop";
      $("play").setAttribute("aria-pressed", "true");
      current = +$("start").value;
      tick();
    } catch { stop(); $("status").textContent = "Playback could not start. Press Play to try again."; }
  };
  window.addEventListener("pagehide", stop);
  for (const id of controls) {
    $(id).oninput = () => {
      if (id === "start") current = +$("start").value;
      if (!playing || id === "start") display(+$("start").value);
      $("rate").value = $("tempo").value;
      try { localStorage.setItem("prime-melodies:free", JSON.stringify(settings())); } catch {}
    };
  }
  display(+$("start").value);

  const studio = new URL("/index.html", location.origin);
  studio.search = location.search;
  studio.searchParams.set("fromFree", "1");
  $("studio").href = studio.href;
  $("studio").onclick = () => {
    const shared = /^#(?:z|p=?)[A-Za-z0-9_-]+$/.test(location.hash);
    const patch = { ...settings(), source: "primes", mode: "mod", octaves: 1 };
    const hash = shared ? location.hash : "#p" + btoa(JSON.stringify(patch)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    try { sessionStorage.setItem("prime-melodies:resume-free", hash); } catch {}
  };

  $("export").onsubmit = async event => {
    event.preventDefault();
    const seconds = +$("seconds").value, creator = $("creator").value.trim();
    if (!creator || !$("license").checked || !Number.isInteger(seconds) || seconds < 1 || seconds > 30) {
      $("status").textContent = "Enter a credit, choose 1–30 seconds and agree to the recording license.";
      return;
    }
    const button = $("export").querySelector("button");
    button.disabled = true;
    try {
      const sampleRate = 44100, frames = seconds * sampleRate;
      const render = new OfflineAudioContext(2, frames, sampleRate);
      const patch = settings(), interval = 60 / patch.tempo;
      for (let time = 0, prime = patch.start; time < seconds; time += interval, prime = nextPrime(prime)) {
        voice(render, prime, patch, time);
      }
      const samples = await render.startRendering();
      const pcm = new Int16Array(frames * 2);
      for (let channel = 0; channel < 2; channel++) {
        const data = samples.getChannelData(channel);
        for (let i = 0; i < frames; i++) pcm[i * 2 + channel] = Math.round(data[i] * 32767);
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(audioExportWav([pcm], frames, sampleRate, creator));
      link.download = "prime-melodies-cc-by-4.0.wav";
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      $("status").textContent = "WAV exported with your recording credit.";
    } catch { $("status").textContent = "Could not export the recording. Try again."; }
    finally { button.disabled = false; }
  };
})();
