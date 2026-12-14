const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../lib/cloud/leafletR2.ts"), "utf8");
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const commands = [];
let clientConfig;
class S3Client { constructor(config) { clientConfig = config; } }
class PutObjectCommand { constructor(input) { this.input = input; this.kind = "put"; } }
class GetObjectCommand { constructor(input) { this.input = input; this.kind = "get"; } }
class DeleteObjectCommand { constructor(input) { this.input = input; this.kind = "delete"; } }
const modules = {
  "server-only": {},
  "node:crypto": {randomUUID: () => "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"},
  "@aws-sdk/client-s3": {S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand},
  "@aws-sdk/s3-request-presigner": {getSignedUrl: async (_client, command, options) => { commands.push({command, options}); return `https://example.r2.cloudflarestorage.com/${command.input.Key}`; }},
  "@gotujto/convex/lib/leafletLimits": {MAX_LEAFLET_BYTES: 45 * 1024 * 1024},
};
const helper = {};
new Function("require", "exports", "process", code)(name => {
  if (!(name in modules)) throw new Error("Nieoczekiwany import");
  return modules[name];
}, helper, {env: {R2_BUCKET_NAME: "bucket"}});

test("przygotowuje podpisane operacje tylko dla gazetki w R2", async () => {
  commands.length = 0;
  const result = await helper.prepareLeafletR2("gazetka.pdf", 40 * 1024 * 1024);
  assert.equal(result.r2File.key, "leaflets/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pdf");
  assert.equal(clientConfig.requestChecksumCalculation, "WHEN_REQUIRED");
  assert.deepEqual(commands.map(entry => entry.command.kind).sort(), ["delete", "get", "put"]);
  const put = commands.find(entry => entry.command.kind === "put");
  assert.equal(put.command.input.ContentLength, 40 * 1024 * 1024);
  assert.equal(put.command.input.ContentType, "application/pdf");
  assert.equal(put.options.expiresIn, 600);
  assert.ok(commands.every(entry => entry.command.input.Bucket === "bucket"));
});

test("nie podpisuje plików spoza katalogu gazetek ani zbyt dużych PDF-ów", async () => {
  await assert.rejects(() => helper.signLeafletR2("avatars/example.png"));
  await assert.rejects(() => helper.prepareLeafletR2("gazetka.pdf", 45 * 1024 * 1024 + 1));
  await assert.rejects(() => helper.prepareLeafletR2("gazetka.jpg", 1));
});
