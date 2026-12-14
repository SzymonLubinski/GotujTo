const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletNormalization.ts"), "utf8");
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
const exportsObject = {};
new Function("exports", code)(exportsObject);
const {normalizeLeafletOffers} = exportsObject;

test("oferta bez osobnego terminu dostaje daty całej gazetki", () => {
  const [offer] = normalizeLeafletOffers([{startsAt: null, endsAt: null, hasOwnDate: false, promotionDescription: "Super cena"}], "2026-12-01", "2026-12-07");
  assert.equal(offer.startsAt, "2026-12-01");
  assert.equal(offer.endsAt, "2026-12-07");
  assert.equal(offer.promotionDescription, "Super cena");
  assert.match(offer.warnings[0], /pierwszej strony/);
  assert.equal("regularPrice" in offer, false);
});

test("osobne terminy pozostają bez zmian, a brak końca przejmuje koniec gazetki", () => {
  const offers = normalizeLeafletOffers([
    {startsAt: "2026-12-03", endsAt: "2026-12-04", hasOwnDate: true},
    {startsAt: null, endsAt: null, hasOwnDate: true},
    {startsAt: "2026-12-03", endsAt: null, hasOwnDate: false},
  ], "2026-12-01", "2026-12-07");
  assert.deepEqual(offers.map(({startsAt, endsAt}) => [startsAt, endsAt]), [["2026-12-03", "2026-12-04"], [null, null], ["2026-12-03", "2026-12-07"]]);
});

test("oferta od wskazanego dnia kończy się z gazetką, także przez granicę roku", () => {
  const [offer] = normalizeLeafletOffers([{startsAt: "2026-12-31", endsAt: null, hasOwnDate: true, warnings: ["istniejące"]}], "2026-12-28", "2027-01-03");
  assert.equal(offer.startsAt, "2026-12-31");
  assert.equal(offer.endsAt, "2027-01-03");
  assert.equal(offer.hasOwnDate, true);
  assert.deepEqual(offer.warnings, ["istniejące", "Datę końca przejęto z pierwszej strony gazetki – sprawdź jej poprawność."]);
});

test("brak końca gazetki lub początek po jej końcu pozostawia termin do uzupełnienia", () => {
  for (const [start, leafletEnd] of [["2026-12-08", "2026-12-07"], ["2026-12-02", null], ["2026-12-02", "2026-02-30"], ["2026-02-30", "2026-12-07"]]) {
    const [offer] = normalizeLeafletOffers([{startsAt: start, endsAt: null, hasOwnDate: true}], "2026-12-01", leafletEnd);
    assert.equal(offer.startsAt, start);
    assert.equal(offer.endsAt, null);
  }
});

test("koniec gazetki wystarcza do uzupełnienia oferty, gdy początek gazetki jest nieznany", () => {
  const [offer] = normalizeLeafletOffers([{startsAt: "2026-12-14", endsAt: null, hasOwnDate: true}], null, "2026-12-16");
  assert.equal(offer.endsAt, "2026-12-16");
});

test("niepoprawne i odwrócone daty gazetki nie są dziedziczone", () => {
  for (const dates of [[null, "2026-12-07"], ["2026-02-30", "2026-03-07"], ["2026-12-08", "2026-12-01"]]) {
    const [offer] = normalizeLeafletOffers([{startsAt: null, endsAt: null, hasOwnDate: false}], ...dates);
    assert.equal(offer.startsAt, null);
    assert.equal(offer.endsAt, null);
  }
});
