import {PDFDocument} from "pdf-lib";

export const LEAFLET_BATCH_SIZE = 10;
export const MAX_LEAFLET_PAGES = 1000;

/** Copy original PDF pages directly; no rasterization or image recompression. */
export async function makeLeafletPdfBatch(bytes: Uint8Array, startPage: number) {
  const source = await PDFDocument.load(bytes, {updateMetadata: false});
  const pageCount = source.getPageCount();
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > MAX_LEAFLET_PAGES) {
    throw new Error("Nieprawidłowa lub zbyt duża liczba stron PDF.");
  }
  if (!Number.isInteger(startPage) || startPage < 0 || startPage >= pageCount) {
    throw new Error("Nieprawidłowy zakres stron PDF.");
  }
  const endPage = Math.min(startPage + LEAFLET_BATCH_SIZE, pageCount);
  const batch = await PDFDocument.create();
  const indices = Array.from({length: endPage - startPage}, (_, index) => startPage + index);
  const copied = await batch.copyPages(source, indices);
  copied.forEach(page => batch.addPage(page));
  const data = await batch.save();
  return {data, pageCount, startPage, endPage};
}
