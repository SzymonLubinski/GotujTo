import {PDFDocument} from "pdf-lib";

export const MAX_LEAFLET_PAGES = 1000;

/** Count pages without changing the PDF sent to the model. */
export async function getLeafletPdfPageCount(bytes: Uint8Array) {
  const source = await PDFDocument.load(bytes, {updateMetadata: false});
  const pageCount = source.getPageCount();
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > MAX_LEAFLET_PAGES) {
    throw new Error("Nieprawidłowa lub zbyt duża liczba stron PDF.");
  }
  return pageCount;
}
