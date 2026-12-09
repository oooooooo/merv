import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

// Everything a PDF says about itself, readable: object dictionaries sit in the
// file as they are, but PDF 1.5 keeps the page tree in a compressed object
// stream, so the streams have to be inflated and searched as well.
export function readPdf(pdf) {
  const buf = fs.readFileSync(pdf);
  let text = buf.toString('latin1');
  for (let i = buf.indexOf('stream'); i >= 0; i = buf.indexOf('stream', i)) {
    let start = i + 6;
    if (buf[start] === 13) start++;
    if (buf[start] === 10) start++;
    const end = buf.indexOf('endstream', start);
    if (end < 0) break;
    try {
      text += zlib.inflateSync(buf.subarray(start, end)).toString('latin1');
    } catch {}
    i = end + 9;
  }
  return text;
}

export function pageCount(pdf) {
  const counts = [...readPdf(pdf).matchAll(/\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(counts.length > 0, `could not read a page count from ${pdf}`);
  return Math.max(...counts);
}

// The width of the first page, in points. A4 is 595, B5 is 499.
export function pageWidth(pdf) {
  const box = readPdf(pdf).match(/\/MediaBox\s*\[\s*\S+\s+\S+\s+(\S+)/);
  assert.ok(box, `could not read a page size from ${pdf}`);
  return Number(box[1]);
}

// The size of every raster image the PDF embeds, as "23x7" strings.
export function imageSizes(pdf) {
  return [...readPdf(pdf).matchAll(/\/Subtype\s*\/Image\s*\/Width\s+(\d+)\s*\/Height\s+(\d+)/g)].map(
    (m) => `${m[1]}x${m[2]}`
  );
}

// A grayscale PNG of the given size, so the PDF can be searched for an image of
// exactly those dimensions -- the broken-image icon Chrome substitutes is 14x16.
export function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8 bits per sample
  // A row is a filter byte followed by one gray sample per pixel.
  const raw = Buffer.concat(
    Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width, 0x40)]))
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Where each page draws its raster images: for each page, its own box and the
// box around every image on it, or null on a page with none, each as
// { left, top, right, bottom } in points from the top left. The drawing
// commands sit in compressed content streams under nested transforms, so they
// are run through the mupdf vivliostyle itself depends on rather than read by
// hand.
export async function imageBounds(pdf) {
  const require = createRequire(import.meta.resolve('@vivliostyle/cli/package.json'));
  // As a URL: a path is read as one, and a "#" in it as the start of a fragment.
  const mupdf = await import(pathToFileURL(require.resolve('mupdf')).href);
  const edges = ([left, top, right, bottom]) => ({ left, top, right, bottom });
  const doc = mupdf.Document.openDocument(fs.readFileSync(pdf), 'application/pdf');
  return Array.from({ length: doc.countPages() }, (_, n) => {
    const page = doc.loadPage(n);
    let images = null;
    // An image fills the unit square under the transform it is drawn with.
    const add = (_image, ctm) => {
      const [left, top, right, bottom] = mupdf.Rect.transform([0, 0, 1, 1], ctm);
      images = images
        ? {
            left: Math.min(images.left, left),
            top: Math.min(images.top, top),
            right: Math.max(images.right, right),
            bottom: Math.max(images.bottom, bottom),
          }
        : { left, top, right, bottom };
    };
    page.run(new mupdf.Device({ fillImage: add, fillImageMask: add }), mupdf.Matrix.identity);
    return { page: edges(page.getBounds()), images };
  });
}
