// Two live analyser waveforms form X and Y. Recent samples recede along the Z (time) axis.
// Projection is orthographic so the trace remains readable without WebGL or another audio path.
globalThis.PrimeScope3D = class Scope3D {
  constructor(canvas, sources, xSelect, ySelect) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.sources = sources;
    this.xSelect = xSelect;
    this.ySelect = ySelect;
    this.buffers = new WeakMap();
    this.active = false;
    this.visible = true;
    this.frame = 0;
    this.last = 0;
    this.yaw = Math.PI / 4;
    this.pitch = 0.5;
    this.zoom = 1.12;
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)");
    this.resize = this.resize.bind(this);
    this.tick = this.tick.bind(this);
    new ResizeObserver(this.resize).observe(canvas.parentElement);
    new IntersectionObserver(([entry]) => { this.visible = entry.isIntersecting; this.schedule(); }).observe(canvas);
    document.addEventListener("visibilitychange", () => this.schedule());
    for (const select of [xSelect, ySelect]) select.addEventListener("change", () => this.draw());
    const surface = canvas.parentElement;
    let drag = null;
    surface.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw: this.yaw, pitch: this.pitch };
      surface.setPointerCapture(event.pointerId);
      surface.classList.add("rotating");
      event.preventDefault();
    });
    surface.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      this.yaw = drag.yaw + (event.clientX - drag.x) * 0.008;
      this.pitch = Math.max(-1.2, Math.min(1.2, drag.pitch - (event.clientY - drag.y) * 0.008));
      this.draw();
    });
    const endDrag = () => { drag = null; surface.classList.remove("rotating"); };
    surface.addEventListener("pointerup", endDrag);
    surface.addEventListener("pointercancel", endDrag);
    surface.addEventListener("wheel", event => {
      event.preventDefault();
      this.zoom = Math.max(0.65, Math.min(3.5, this.zoom * Math.exp(-event.deltaY * 0.0015)));
      this.draw();
    }, { passive: false });
    document.getElementById("scopeZoomIn").addEventListener("click", () => {
      this.zoom = Math.min(3.5, this.zoom * 1.2); this.draw();
    });
    document.getElementById("scopeZoomOut").addEventListener("click", () => {
      this.zoom = Math.max(0.65, this.zoom / 1.2); this.draw();
    });
    surface.addEventListener("keydown", event => {
      if (!["+", "=", "-", "_"].includes(event.key)) return;
      event.preventDefault();
      this.zoom = Math.max(0.65, Math.min(3.5, this.zoom * (event.key === "+" || event.key === "=" ? 1.15 : 1 / 1.15)));
      this.draw();
    });
    surface.addEventListener("dblclick", () => { this.yaw = Math.PI / 4; this.pitch = 0.5; this.zoom = 1.12; this.draw(); });
    this.resize();
  }

  setActive(active) {
    this.active = active;
    this.draw();
    this.schedule();
  }

  resize() {
    const box = this.canvas.parentElement.getBoundingClientRect();
    this.width = Math.max(1, box.width);
    this.height = Math.max(1, box.height);
    this.ratio = Math.min(2, devicePixelRatio || 1);
    this.canvas.width = Math.round(this.width * this.ratio);
    this.canvas.height = Math.round(this.height * this.ratio);
    this.draw();
  }

  schedule() {
    if (this.active && this.visible && !document.hidden) {
      if (!this.frame) this.frame = requestAnimationFrame(this.tick);
    } else if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
  }

  tick(now) {
    this.frame = 0;
    if (now - this.last >= (this.reduced.matches ? 100 : 33)) {
      this.last = now;
      this.draw();
    }
    this.schedule();
  }

  data(analyser) {
    let buffer = this.buffers.get(analyser);
    if (!buffer || buffer.length !== analyser.fftSize) {
      buffer = new Float32Array(analyser.fftSize);
      this.buffers.set(analyser, buffer);
    }
    analyser.getFloatTimeDomainData(buffer);
    return buffer;
  }

  draw() {
    const g = this.ctx, w = this.width, h = this.height;
    if (!g || !w || !h) return;
    g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const sp = Math.sin(this.pitch), cp = Math.cos(this.pitch);
    const span = Math.abs(cy) + Math.abs(sy);
    const scale = Math.min((w - 52) / (span * 2 + .3), (h - 42) / ((span * Math.abs(sp) + Math.abs(cp) * .94) * 2 + .1)) * this.zoom;
    if (!(scale > 8)) return;
    const project = (x, y, z) => [w / 2 + (x * cy - y * sy) * scale,
      h / 2 - ((x * sy + y * cy) * sp + z * cp * .94) * scale];
    const line = (a, b) => { g.moveTo(...project(...a)); g.lineTo(...project(...b)); };

    // A restrained reference cube and center axes make depth and the two inputs legible.
    g.lineWidth = 1;
    g.strokeStyle = "rgba(151, 178, 213, .12)";
    g.beginPath();
    for (const z of [-1, 1]) {
      line([-1, -1, z], [1, -1, z]); line([1, -1, z], [1, 1, z]);
      line([1, 1, z], [-1, 1, z]); line([-1, 1, z], [-1, -1, z]);
    }
    for (const x of [-1, 1]) for (const y of [-1, 1]) line([x, y, -1], [x, y, 1]);
    g.stroke();
    g.strokeStyle = "rgba(151, 178, 213, .22)";
    g.beginPath();
    line([-1, 0, -1], [1, 0, -1]); line([0, -1, -1], [0, 1, -1]);
    line([0, 0, -1], [0, 0, 1]);
    g.stroke();
    g.font = "11px monospace";
    g.fillStyle = "#75d6df"; g.fillText("X", ...project(1.13, 0, -1));
    g.fillStyle = "#ca9de8"; g.fillText("Y", ...project(0, 1.13, -1));
    g.fillStyle = "#9eafc3"; g.fillText("TIME", ...project(0, 0, 1.15));

    if (!this.active) return;
    const taps = this.sources(), xNode = taps[this.xSelect.value], yNode = taps[this.ySelect.value];
    if (!xNode || !yNode) return;
    const xData = this.data(xNode), yData = xNode === yNode ? xData : this.data(yNode);
    const count = Math.min(768, xData.length - 128, yData.length - 128);
    if (count < 128) return;
    // Lock the window to a rising crossing in X so steady intervals do not jump across frames.
    let start = 0;
    for (let i = 1; i < 128; i++) {
      if (xData[i - 1] < 0 && xData[i] >= 0) { start = i; break; }
    }
    let peak = 0;
    for (let i = start; i < start + count; i++) peak = Math.max(peak, Math.abs(xData[i]), Math.abs(yData[i]));
    if (peak < .002) return;
    const gain = Math.min(16, .9 / peak);
    const point = i => project(
      Math.max(-1, Math.min(1, xData[start + i] * gain)),
      Math.max(-1, Math.min(1, yData[start + i] * gain)),
      1 - 2 * i / (count - 1));

    g.lineJoin = "round"; g.lineCap = "round";
    g.shadowColor = "#78caee"; g.shadowBlur = 10;
    g.lineWidth = 4; g.strokeStyle = "rgba(91, 177, 223, .2)";
    g.beginPath();
    for (let i = 0; i < count; i += 2) {
      const p = point(i);
      if (i) g.lineTo(...p); else g.moveTo(...p);
    }
    g.lineTo(...point(count - 1)); g.stroke();
    g.shadowBlur = 0;
    // Color follows time, from cyan at the far end to violet and warm pink at the near end.
    const colors = ["#6dd8e5", "#9cb9ff", "#ce9be9", "#ef9bbd"];
    const chunk = Math.ceil((count - 1) / 3);
    g.lineWidth = 1.8;
    for (let part = 0; part < 3; part++) {
      const first = part * chunk, last = Math.min(count - 1, (part + 1) * chunk);
      const a = point(first), b = point(last), gradient = g.createLinearGradient(...a, ...b);
      gradient.addColorStop(0, colors[part]); gradient.addColorStop(1, colors[part + 1]);
      g.strokeStyle = gradient; g.beginPath(); g.moveTo(...a);
      for (let i = first + 2; i <= last; i += 2) g.lineTo(...point(i));
      g.lineTo(...b); g.stroke();
    }
    const head = point(count - 1);
    g.fillStyle = "#ffe5ee"; g.shadowColor = "#ffb9d7"; g.shadowBlur = 13;
    g.beginPath(); g.arc(...head, 3.5, 0, 2 * Math.PI); g.fill();
    g.shadowBlur = 0;
  }
};
