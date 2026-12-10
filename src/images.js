'use strict';

/**
 * Checks uploaded images and removes their hidden metadata.
 *
 * Phone photos carry EXIF data that can include the GPS position where the photo was
 * taken (often someone's home). Photos resized in the browser lose it anyway; this
 * also cleans files uploaded without JavaScript. JPEG keeps only its orientation so
 * the photo still shows the right way up.
 */

const TYPES = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/** Detects the real format from the file's first bytes (never trust the filename). */
function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Reads the EXIF orientation (1-8) from an APP1 segment body, or 0 if absent. */
function exifOrientation(seg) {
  try {
    if (seg.toString('latin1', 0, 6) !== 'Exif\0\0') return 0;
    const t = seg.subarray(6);
    const le = t.toString('latin1', 0, 2) === 'II';
    const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
    const u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
    const ifd = u32(4);
    const count = u16(ifd);
    for (let i = 0; i < count; i += 1) {
      const e = ifd + 2 + i * 12;
      if (u16(e) === 0x0112) {
        const v = u16(e + 8);
        return v >= 1 && v <= 8 ? v : 0;
      }
    }
  } catch {
    // malformed EXIF: treat as no orientation
  }
  return 0;
}

/** A minimal APP1 segment holding only the orientation tag. */
function orientationSegment(orientation) {
  const tiff = Buffer.alloc(26);
  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4); // IFD0 offset
  tiff.writeUInt16BE(1, 8); // one entry
  tiff.writeUInt16BE(0x0112, 10); // Orientation
  tiff.writeUInt16BE(3, 12); // SHORT
  tiff.writeUInt32BE(1, 14); // count
  tiff.writeUInt16BE(orientation, 18);
  tiff.writeUInt32BE(0, 22); // no next IFD
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

function cleanJpeg(buf) {
  const out = [buf.subarray(0, 2)]; // SOI
  let orientation = 0;
  let pos = 2;
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff) throw new Error('bad jpeg');
    const marker = buf[pos + 1];
    if (marker === 0xff) { pos += 1; continue; } // fill byte
    if (marker === 0xda) { // start of scan: the rest is image data
      if (orientation > 1) out.push(orientationSegment(orientation));
      out.push(buf.subarray(pos));
      return Buffer.concat(out);
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { out.push(buf.subarray(pos, pos + 2)); pos += 2; continue; }
    const len = buf.readUInt16BE(pos + 2);
    if (len < 2 || pos + 2 + len > buf.length) throw new Error('bad jpeg');
    const seg = buf.subarray(pos, pos + 2 + len);
    const body = buf.subarray(pos + 4, pos + 2 + len);
    if (marker === 0xe1) {
      orientation = orientation || exifOrientation(body); // APP1: EXIF / XMP, dropped
    } else if (marker === 0xed || marker === 0xfe || (marker >= 0xe3 && marker <= 0xef)) {
      // APP13 (Photoshop/IPTC), comments and other app data: dropped
    } else {
      out.push(seg); // APP0 (JFIF), APP2 (colour profile), tables, frame headers
    }
    pos += 2 + len;
  }
  throw new Error('bad jpeg');
}

function cleanPng(buf) {
  const out = [buf.subarray(0, 8)];
  let pos = 8;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const end = pos + 12 + len;
    if (end > buf.length) throw new Error('bad png');
    if (!['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'].includes(type)) out.push(buf.subarray(pos, end));
    pos = end;
    if (type === 'IEND') return Buffer.concat(out);
  }
  throw new Error('bad png');
}

function cleanWebp(buf) {
  const chunks = [];
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const type = buf.toString('latin1', pos, pos + 4);
    const len = buf.readUInt32LE(pos + 4);
    const end = pos + 8 + len + (len % 2);
    if (pos + 8 + len > buf.length) throw new Error('bad webp');
    if (type !== 'EXIF' && type !== 'XMP ') chunks.push(Buffer.from(buf.subarray(pos, Math.min(end, buf.length))));
    pos = end;
  }
  for (const c of chunks) {
    if (c.toString('latin1', 0, 4) === 'VP8X') c[8] &= ~(0x08 | 0x04); // clear the EXIF and XMP flags
  }
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

/** Returns { ext, type, data } with metadata removed, or null if it isn't a supported image. */
function prepareImage(buf) {
  const ext = sniff(buf);
  if (!ext) return null;
  try {
    const data = ext === 'jpg' ? cleanJpeg(buf) : ext === 'png' ? cleanPng(buf) : cleanWebp(buf);
    return { ext, type: TYPES[ext], data };
  } catch {
    return null;
  }
}

module.exports = { prepareImage, sniff, TYPES, _internals: { exifOrientation, orientationSegment } };
