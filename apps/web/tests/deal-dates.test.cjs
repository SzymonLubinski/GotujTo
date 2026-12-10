const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {spawnSync} = require("node:child_process");
const ts = require("typescript");

function compile(relativePath) {
  const source = fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
  return ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
}
const dateCode = compile("lib/dealDates.ts");
const dateFunctions = {};
new Function("exports", dateCode)(dateFunctions);
const {dealCalendarDay, dealDateRange} = dateFunctions;
const schema = {};
new Function("require", "exports", compile("lib/schemas/deals.ts"))(name => {
  if (name === "../dealDates") return dateFunctions;
  if (name === "@gotujto/shared/data/stableData") return {stores: ["Lidl", "Biedronka"]};
  return require(name);
}, schema);

test("oferta jednodniowa kończy się o następnej północy w Warszawie", () => {
  assert.deepEqual(dealDateRange("2026-02-01T00:00", "2026-02-01T00:00"), {
    startsAt: Date.parse("2026-01-31T23:00:00Z"),
    endsAt: Date.parse("2026-02-01T23:00:00Z"),
  });
});

test("prawidłowo rozlicza wiosenną i jesienną zmianę czasu", () => {
  assert.deepEqual(dealDateRange("2026-03-28T00:00", "2026-03-29T00:00"), {
    startsAt: Date.parse("2026-03-27T23:00:00Z"),
    endsAt: Date.parse("2026-03-29T22:00:00Z"),
  });
  assert.deepEqual(dealDateRange("2026-10-24T00:00", "2026-10-25T00:00"), {
    startsAt: Date.parse("2026-10-23T22:00:00Z"),
    endsAt: Date.parse("2026-10-25T23:00:00Z"),
  });
});

test("wyznacza te same znaczniki niezależnie od strefy serwera", () => {
  const script = `const out={}; new Function('exports', ${JSON.stringify(dateCode)})(out); process.stdout.write(JSON.stringify(out.dealDateRange('2026-03-28T00:00', '2026-03-29T00:00')))`;
  const results = ["UTC", "America/Los_Angeles", "Europe/Warsaw"].map(zone => {
    const child = spawnSync(process.execPath, ["-e", script], {encoding: "utf8", env: {TZ: zone}});
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  });
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[1], results[2]);
});

test("walidacja akceptuje ten sam dzień i odrzuca błędne lub odwrócone daty", () => {
  const makeDeal = (startsAt, endsAt) => ({productId: "product", store: "Lidl", startsAt, endsAt});
  assert.equal(schema.dealSchema.safeParse(makeDeal("2026-12-10T00:00", "2026-12-10T00:00")).success, true);
  assert.equal(schema.dealSchema.safeParse(makeDeal("2026-12-11T00:00", "2026-12-10T00:00")).success, false);
  assert.equal(schema.dealSchema.safeParse(makeDeal("2026-02-29T00:00", "2026-03-01T00:00")).success, false);
  assert.equal(dealCalendarDay("2026-12-10T25:00"), null);
});
