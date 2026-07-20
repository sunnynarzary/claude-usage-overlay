// Generates the app icon: a coral disc with a gauge ring + needle notch.
// Emits assets/icon.png (256x256, used for tray/window) and assets/icon.ico
// (256px PNG-in-ICO, used by electron-builder for the installer & exe).
'use strict';
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

function crc32(buf) {
  if (!crc32.table) {
    crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crc32.table[n] = c;
    }
  }
  let crc = -1;
  for (const b of buf) crc = (crc >>> 8) ^ crc32.table[(crc ^ b) & 0xff];
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makePng(size) {
  const scale = size / 32;
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const R = size / 2 - Math.max(1, Math.round(scale));
  const CORAL = [217, 119, 87]; // #d97757
  const DARK = [26, 26, 25];    // #1a1a19
  const ringOuter = 9 * scale;
  const ringInner = 6.5 * scale;
  const notchWidth = 2 * scale;

  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      const alpha = Math.max(0, Math.min(1, R + 0.5 - dist));
      let [r, g, b] = CORAL;
      if (dist < ringOuter && dist > ringInner) [r, g, b] = DARK;
      if (dist <= ringInner && Math.abs(x - y) < notchWidth && x > cx) [r, g, b] = DARK;
      const o = rowStart + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = Math.round(alpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngToIco(png) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // count
  const entry = Buffer.alloc(16);
  entry[0] = 0; // width 256
  entry[1] = 0; // height 256
  entry[2] = 0; // color count
  entry[3] = 0; // reserved
  entry.writeUInt16LE(1, 4);  // planes
  entry.writeUInt16LE(32, 6); // bit count
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(22, 12); // offset (6 + 16)
  return Buffer.concat([header, entry, png]);
}

const assets = path.join(__dirname, 'assets');
fs.mkdirSync(assets, { recursive: true });

const png256 = makePng(256);
fs.writeFileSync(path.join(assets, 'icon.png'), png256);
fs.writeFileSync(path.join(assets, 'icon.ico'), pngToIco(png256));
console.log('wrote assets/icon.png (256) and assets/icon.ico');
