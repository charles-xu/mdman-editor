/** Extract embedded images from PDF operator lists and encode them as PNG. */
import zlib from 'node:zlib';

function crcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}
const CRC = crcTable();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function expandGrayscale(width, height, data) {
  const out = Buffer.alloc(width * height);
  const rowBytes = Math.ceil(width / 8);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const byte = data[y * rowBytes + (x >> 3)] ?? 0;
      out[y * width + x] = (byte >> (7 - (x & 7))) & 1 ? 255 : 0;
    }
  }
  return out;
}

/** Encode PDF.js image data ({width,height,kind,data}) as a PNG buffer. */
export function encodePng(image) {
  const { width, height, kind } = image;
  const data = image.data;
  if (!width || !height || !data || !data.length) return null;
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  let colorType;
  let pixels;
  if (kind === 3 && bytes.length >= width * height * 4) {
    colorType = 6;
    pixels = bytes.subarray(0, width * height * 4);
  } else if ((kind === 2 || kind === 3) && bytes.length >= width * height * 3) {
    colorType = 2;
    pixels = bytes.subarray(0, width * height * 3);
  } else if (kind === 1 || bytes.length >= width * height) {
    colorType = 0;
    pixels = kind === 1 ? expandGrayscale(width, height, bytes) : bytes.subarray(0, width * height);
  } else {
    return null;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const target = y * (stride + 1);
    raw[target] = 0;
    pixels.copy(raw, target + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = colorType;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function multiply(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function bboxOf(ctm) {
  const points = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [
    ctm[0] * x + ctm[2] * y + ctm[4],
    ctm[1] * x + ctm[3] * y + ctm[5],
  ]);
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function operatorListHasImage(opList, ops) {
  if (!opList) return false;
  const imageOps = new Set([
    ops.paintImageMaskXObject,
    ops.paintImageMaskXObjectGroup,
    ops.paintImageXObject,
    ops.paintInlineImageXObject,
    ops.paintInlineImageXObjectGroup,
    ops.paintImageXObjectRepeat,
    ops.paintImageMaskXObjectRepeat,
    ops.paintSolidColorImageMask,
  ].filter(value => typeof value === 'number'));
  return opList.fnArray.some(fn => imageOps.has(fn));
}

function getPdfObject(page, objId) {
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 5000);
    try {
      page.objs.get(objId, data => finish(data || null));
    } catch {
      finish(null);
    }
  });
}

/** Walk a page's operator list and collect decodable image objects with placement. */
export async function extractPageImages(page, pdfjs, opList) {
  if (!opList) return [];
  const ops = pdfjs.OPS;
  const images = [];
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < opList.fnArray.length; i += 1) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === ops.save) {
      stack.push(ctm);
      continue;
    }
    if (fn === ops.restore) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      continue;
    }
    if (fn === ops.transform && Array.isArray(args) && args.length >= 6) {
      ctm = multiply(ctm, args);
      continue;
    }
    if (fn === ops.paintImageXObject && typeof args?.[0] === 'string') {
      const objId = args[0];
      const object = await getPdfObject(page, objId);
      const bbox = bboxOf(ctm);
      if (object && object.data && object.width >= 8 && object.height >= 8 && bbox.width > 0 && bbox.height > 0) {
        images.push({
          objId,
          width: object.width,
          height: object.height,
          kind: object.kind,
          data: Uint8Array.from(object.data),
          x: bbox.x,
          y: bbox.y,
          boxWidth: bbox.width,
          boxHeight: bbox.height,
        });
      }
    } else if (fn === ops.paintInlineImageXObject && args?.[0]?.data) {
      const object = args[0];
      const bbox = bboxOf(ctm);
      if (object.width >= 8 && object.height >= 8 && bbox.width > 0 && bbox.height > 0) {
        images.push({
          objId: null,
          width: object.width,
          height: object.height,
          kind: object.kind,
          data: Uint8Array.from(object.data),
          x: bbox.x,
          y: bbox.y,
          boxWidth: bbox.width,
          boxHeight: bbox.height,
        });
      }
    }
  }
  return images;
}
