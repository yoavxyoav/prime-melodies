// Optional Web Audio Modules 2 effect slots. The host SDK is fetched only when a user loads a module.
const HOST_SDK = "https://www.webaudiomodules.com/sdk/2.0.0-alpha.6/src/initializeWamHost.js";
const hostGroups = new WeakMap();

function hostGroup(context) {
  if (!hostGroups.has(context)) {
    hostGroups.set(context, import(HOST_SDK).then(async ({ default: initializeWamHost }) => {
      const [id] = await initializeWamHost(context);
      return id;
    }).catch(error => { hostGroups.delete(context); throw error; }));
  }
  return hostGroups.get(context);
}

export function moduleUrl(value, base = location.href) {
  const url = new URL(value.trim(), base);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.origin === new URL(base).origin))
    throw new Error("Use an HTTPS module URL or a module hosted with Prime Melodies.");
  if (!url.pathname.endsWith(".js")) throw new Error("Enter the module's index.js URL.");
  return url.href;
}

export async function loadModule(rawUrl) {
  const { default: Module } = await import(moduleUrl(rawUrl));
  if (typeof Module !== "function" || Module.isWebAudioModuleConstructor !== true)
    throw new Error("Choose a WAM 2 module.");
  return Module;
}

export class WamEffectSlot {
  constructor(context) {
    this.context = context;
    this.input = context.createGain();
    this.output = context.createGain();
    this.dry = context.createGain();
    this.wet = context.createGain();
    this.wet.gain.value = 0;
    this.input.connect(this.dry).connect(this.output);
    this.wet.connect(this.output);
    this.token = 0;
    this.plugin = null;
    this.gui = null;
    this.url = "";
  }

  async load(rawUrl, savedState = "", withGui = true) {
    const url = moduleUrl(rawUrl);
    const token = ++this.token;
    const group = await hostGroup(this.context);
    const Module = await loadModule(url);
    if (token !== this.token) return null;
    const plugin = await Module.createInstance(group, this.context);
    const node = plugin.audioNode;
    if (!node || typeof node.connect !== "function" || node.numberOfInputs < 1 || node.numberOfOutputs < 1) {
      node?.destroy?.();
      throw new Error("Choose an effect WAM with audio input and output, not an instrument-only WAM.");
    }
    if (token !== this.token) { node.destroy?.(); return null; }
    if (savedState && typeof node.setState === "function") {
      try { await node.setState(JSON.parse(savedState)); } catch (error) { console.warn("WAM state could not be restored", error); }
    }
    if (token !== this.token) { node.destroy?.(); return null; }
    let gui = null;
    try { if (withGui) gui = await plugin.createGui?.(); } catch (error) { console.warn("WAM GUI could not load", error); }
    if (token !== this.token) { if (gui) plugin.destroyGui?.(gui); node.destroy?.(); return null; }
    this.remove();
    this.plugin = plugin;
    this.gui = gui;
    this.url = url;
    this.input.connect(node);
    node.connect(this.wet);
    const now = this.context.currentTime;
    this.wet.gain.setTargetAtTime(1, now, 0.015);
    this.dry.gain.setTargetAtTime(0, now, 0.015);
    return { plugin, gui, url };
  }

  setBypass(bypass) {
    const wet = this.plugin && !bypass ? 1 : 0;
    this.wet.gain.setTargetAtTime(wet, this.context.currentTime, 0.01);
    this.dry.gain.setTargetAtTime(1 - wet, this.context.currentTime, 0.01);
  }

  async saveState() {
    const state = await this.plugin?.audioNode?.getState?.();
    if (state === undefined) return "";
    const json = JSON.stringify(state);
    return json && json.length <= 100000 ? json : "";
  }

  remove() {
    ++this.token;
    const old = this.plugin, gui = this.gui;
    this.plugin = null; this.gui = null; this.url = "";
    const now = this.context.currentTime;
    this.wet.gain.setTargetAtTime(0, now, 0.015);
    this.dry.gain.setTargetAtTime(1, now, 0.015);
    if (old) {
      try { this.input.disconnect(old.audioNode); old.audioNode.disconnect(this.wet); } catch { /* already detached */ }
      if (gui) { gui.remove(); old.destroyGui?.(gui); }
      old.audioNode.destroy?.();
    }
  }
}
