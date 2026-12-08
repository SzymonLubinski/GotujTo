const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../../../packages/shared/data/auth-errors.ts"), "utf8");
const js = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
const exportsObject = {};
new Function("exports", js)(exportsObject);
const {getAuthErrorMessage} = exportsObject;

test("translates authentication errors from both code and message", () => {
    assert.equal(getAuthErrorMessage({code: "INVALID_EMAIL_OR_PASSWORD"}), "Nieprawidłowy adres e-mail lub hasło.");
    assert.equal(getAuthErrorMessage({message: "Invalid email or password"}), "Nieprawidłowy adres e-mail lub hasło.");
    assert.equal(getAuthErrorMessage({code: "EMAIL_NOT_VERIFIED"}), "Adres e-mail nie został jeszcze potwierdzony.");
    assert.equal(getAuthErrorMessage({status: 429}), "Zbyt wiele prób. Spróbuj ponownie później.");
});

test("uses the operation-specific Polish fallback for unknown errors", () => {
    assert.equal(getAuthErrorMessage({message: "Unknown error"}, "Nie udało się wysłać linku."), "Nie udało się wysłać linku.");
    assert.equal(getAuthErrorMessage({code: "constructor"}), "Nie udało się wykonać tej operacji. Spróbuj ponownie.");
});
