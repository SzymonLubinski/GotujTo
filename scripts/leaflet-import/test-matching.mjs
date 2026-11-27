import test from "node:test";
import assert from "node:assert/strict";
import {
  filterIgnoredLeafletOffers,
  findRememberedAliasMatches,
  normalizeLeafletNameVariant,
  refreshLeafletOfferMatches,
} from "../../packages/convex/lib/leafletProductMatch.ts";
import {retryGemini503} from "../../packages/convex/lib/leafletRetry.ts";

test("comma variants match but numeric values remain distinct", () => {
  assert.equal(normalizeLeafletNameVariant("Banany, luzem"), "banany luzem");
  assert.notEqual(normalizeLeafletNameVariant("Mleko 1,5%"), normalizeLeafletNameVariant("Mleko 15%"));
  const rules = [{normalizedName: "banany, luzem", productId: "banana"}];
  assert.equal(findRememberedAliasMatches(["banany luzem"], rules)[0].matchType, "variant");
  const remaining = filterIgnoredLeafletOffers(
    [{productName: "Banany luzem"}, {productName: "Mleko 15%"}],
    new Set(["banany, luzem", "mleko 1,5%"]),
  );
  assert.deepEqual(remaining.offers.map(item => item.productName), ["Mleko 15%"]);
});

test("conflicting variants are not guessed; exact match wins", () => {
  const rules = [
    {normalizedName: "banany, luzem", productId: "first"},
    {normalizedName: "banany luzem", productId: "second"},
  ];
  assert.equal(findRememberedAliasMatches(["banany, luzem"], rules)[0].productId, "first");
  assert.deepEqual(findRememberedAliasMatches(["banany,luzem"], rules), []);
});

test("rule changes refresh visible results and restore original AI suggestions", () => {
  const offers = [{
    productName: "Banany luzem", matchSource: "ai", matchedProductId: "fruit",
    matchedProductName: "Owoc", aiMatchedProductId: "fruit", aiMatchedProductName: "Owoc",
  }];
  const rules = [{normalizedName: "banany, luzem", productId: "banana", productName: "Banan"}];
  const updated = refreshLeafletOfferMatches(offers, rules);
  assert.equal(updated[0].matchedProductId, "banana");
  assert.equal(updated[0].matchSource, "rememberedVariant");
  const restored = refreshLeafletOfferMatches(updated, []);
  assert.equal(restored[0].matchedProductId, "fruit");
  assert.equal(restored[0].matchSource, "ai");
  const legacy = refreshLeafletOfferMatches([{productName: "Banan", matchSource: "remembered", matchedProductId: "old"}], []);
  assert.equal(legacy[0].matchedProductId, null);
});

test("503 retries the full request with a limit; other errors stop", async () => {
  const calls = [];
  const waits = [];
  const response = await retryGemini503(async attempt => {
    calls.push(attempt);
    return {status: attempt < 2 ? 503 : 200};
  }, async delay => { waits.push(delay); });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [0, 1, 2]);
  assert.deepEqual(waits, [2000, 5000]);
  let calls429 = 0;
  await retryGemini503(async () => { calls429++; return {status: 429}; }, async () => { throw new Error("unexpected retry"); });
  assert.equal(calls429, 1);
  let calls503 = 0;
  const failure = await retryGemini503(async () => { calls503++; return {status: 503}; }, async () => {});
  assert.equal(calls503, 4);
  assert.equal(failure.status, 503);
});
