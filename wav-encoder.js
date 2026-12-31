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

function audioBufferExportWav(buffer, creator) {
  const frames = buffer.length;
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1));
  const pcm = new Int16Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, left[i] || 0));
    const r = Math.max(-1, Math.min(1, right[i] || 0));
    pcm[i * 2] = l < 0 ? Math.round(l * 32768) : Math.round(l * 32767);
    pcm[i * 2 + 1] = r < 0 ? Math.round(r * 32768) : Math.round(r * 32767);
  }
  return audioExportWav([pcm.buffer], frames, buffer.sampleRate, creator);
}

async function audioExportZip(entries) {
  const enc = new TextEncoder(), parts = [], central = [];
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  let offset = 0;
  for (const { name, blob } of entries) {
    const filename = enc.encode(name);
    let crc = 0xffffffff;
    const reader = blob.stream().getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const byte of value) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = new ArrayBuffer(30 + filename.length), h = new DataView(local);
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint32(14, crc, true); h.setUint32(18, blob.size, true); h.setUint32(22, blob.size, true);
    h.setUint16(26, filename.length, true); new Uint8Array(local, 30).set(filename);
    parts.push(local, blob);
    const record = new ArrayBuffer(46 + filename.length), c = new DataView(record);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true); c.setUint32(16, crc, true);
    c.setUint32(20, blob.size, true); c.setUint32(24, blob.size, true);
    c.setUint16(28, filename.length, true); c.setUint32(42, offset, true);
    new Uint8Array(record, 46).set(filename); central.push(record);
    offset += local.byteLength + blob.size;
  }
  const directorySize = central.reduce((sum, record) => sum + record.byteLength, 0);
  const end = new ArrayBuffer(22), e = new DataView(end);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true); e.setUint32(12, directorySize, true);
  e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}
