import {PDFDocument} from "pdf-lib";

export const MAX_LEAFLET_PAGES = 1000;
export const LEAFLET_BATCH_SIZE = 10;

/** Count pages without changing the PDF sent to the model. */
export async function getLeafletPdfPageCount(bytes: Uint8Array) {
  const source = await PDFDocument.load(bytes, {updateMetadata: false});
  const pageCount = source.getPageCount();
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > MAX_LEAFLET_PAGES) {
    throw new Error("Nieprawidłowa lub zbyt duża liczba stron PDF.");
  }
  return pageCount;
}

/** Copy original PDF pages without rasterizing or recompressing images. */
export async function makeLeafletPdfBatch(bytes: Uint8Array, startPage: number) {
  const source = await PDFDocument.load(bytes, {updateMetadata: false});
  const pageCount = source.getPageCount();
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > MAX_LEAFLET_PAGES ||
      !Number.isInteger(startPage) || startPage < 0 || startPage >= pageCount) {
    throw new Error("Nieprawidłowa liczba stron lub zakres PDF.");
  }
  const endPage = Math.min(startPage + LEAFLET_BATCH_SIZE, pageCount);
  const batch = await PDFDocument.create();
  const pages = await batch.copyPages(source, Array.from({length: endPage - startPage}, (_, i) => startPage + i));
  pages.forEach(page => batch.addPage(page));
  return {data: await batch.save(), pageCount, startPage, endPage};
}
