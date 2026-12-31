function audioExportWav(chunks, frames, sampleRate, creator) {
  const bytes = frames * 4;
  const encoder = new TextEncoder();
  const fields = [
    ["IART", creator],
    ["ICOP", `CC BY 4.0 — ${creator} — https://creativecommons.org/licenses/by/4.0/`],
    ["ICMT", `Created with Prime Melodies by Yoav Vollansky. Recording by ${creator}, licensed CC BY 4.0. See app sample notices for third-party credits.`],
  ];
  const info = fields.map(([id, value]) => [id, encoder.encode(value + "\0")]);
  const listBytes = 4 + info.reduce((n, [, value]) => n + 8 + value.length + (value.length % 2), 0);
  const header = new ArrayBuffer(44), view = new DataView(header);
  const four = (v, at, value) => { for (let i = 0; i < 4; i++) v.setUint8(at + i, value.charCodeAt(i)); };
  four(view, 0, "RIFF"); view.setUint32(4, 36 + bytes + 8 + listBytes, true); four(view, 8, "WAVE");
  four(view, 12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 2, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true); view.setUint16(34, 16, true); four(view, 36, "data"); view.setUint32(40, bytes, true);
  const list = new Uint8Array(8 + listBytes), lv = new DataView(list.buffer);
  four(lv, 0, "LIST"); lv.setUint32(4, listBytes, true); four(lv, 8, "INFO");
  let at = 12;
  for (const [id, value] of info) {
    four(lv, at, id); lv.setUint32(at + 4, value.length, true);
    list.set(value, at + 8); at += 8 + value.length + (value.length % 2);
  }
  return new Blob([header, ...chunks, list], { type: "audio/wav" });
}
