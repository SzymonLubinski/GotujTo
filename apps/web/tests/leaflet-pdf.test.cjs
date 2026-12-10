const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {createRequire} = require("node:module");
const test = require("node:test");
const {deflateSync} = require("node:zlib");
const ts = require("typescript");

const convexRequire = createRequire(path.join(__dirname, "../../../packages/convex/package.json"));
const {PDFDocument, PDFName, PDFRawStream} = convexRequire("pdf-lib");
const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletPdf.ts"), "utf8");
const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const exported = {};
new Function("require", "exports", compiled)(convexRequire, exported);

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, payload) {
  const name = Buffer.from(type, "ascii");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(payload.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, payload])));
  return Buffer.concat([size, name, payload, crc]);
}
function png() {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4);
  header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0]))), pngChunk("IEND", Buffer.alloc(0))]);
}
function imageStreams(document) {
  return document.context.enumerateIndirectObjects().flatMap(([, object]) =>
    object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype"))?.toString() === "/Image"
      ? [Buffer.from(object.getContents()).toString("base64")] : []);
}

test("liczy strony całego PDF bez zmiany zawartości ani obrazów", async () => {
  const original = await PDFDocument.create();
  const picture = await original.embedPng(png());
  for (let index = 0; index < 23; index++) {
    const page = original.addPage([100 + index, 200]);
    page.drawImage(picture, {x: 0, y: 0, width: 20, height: 20});
  }
  const bytes = await original.save();
  const before = Buffer.from(bytes);
  const originalImages = imageStreams(await PDFDocument.load(bytes));
  assert.ok(originalImages.length > 0);
  assert.equal(await exported.getLeafletPdfPageCount(bytes), 23);
  assert.deepEqual(Buffer.from(bytes), before);
  assert.deepEqual(imageStreams(await PDFDocument.load(bytes)), originalImages);
  for (const [start, count] of [[0, 10], [10, 10], [20, 3]]) {
    const batch = await exported.makeLeafletPdfBatch(bytes, start);
    const fragment = await PDFDocument.load(batch.data);
    assert.equal(fragment.getPageCount(), count);
    assert.deepEqual(fragment.getPages().map(page => page.getWidth()), Array.from({length: count}, (_, i) => 100 + start + i));
    assert.deepEqual(imageStreams(fragment), originalImages);
  }
  await assert.rejects(() => exported.getLeafletPdfPageCount(new Uint8Array([0, 1, 2])));
});
