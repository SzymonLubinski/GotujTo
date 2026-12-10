const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const {renderToStaticMarkup} = require("react-dom/server");
const ts = require("typescript");

function compile(file) {
  const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  return ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true}}).outputText;
}
function load(file, imports) {
  const output = {};
  new Function("require", "exports", compile(file))(name => name in imports ? imports[name] : require(name), output);
  return output;
}

test("formularz zwija uzupełnione oferty, a niekompletne pokazuje i zlicza", () => {
  const dates = load("lib/dealDates.ts", {});
  const stores = ["Lidl", "Biedronka"];
  const schema = load("lib/schemas/deals.ts", {"../dealDates": dates, "@gotujto/shared/data/stableData": {stores}});
  const deals = [
    {productId: "one", store: "Lidl", startsAt: "2026-12-10T00:00", endsAt: "2026-12-10T00:00"},
    {productId: "", store: "Lidl", startsAt: "2026-12-10T00:00", endsAt: "2026-12-11T00:00"},
    {productId: "three", store: "Lidl", startsAt: "2026-12-10T00:00", endsAt: ""},
  ];
  const form = {control: {}, formState: {isSubmitting: false}, handleSubmit: () => () => {}, getValues: () => deals};
  const div = ({children, ...props}) => { delete props.size; return React.createElement("div", props, children); };
  const button = ({children, ...props}) => React.createElement("button", props, children);
  const inputs = {InputController: () => null};
  const uiFields = {Field: div, FieldError: div, FieldGroup: div, FieldLabel: div};
  const formModule = load("components/web/deals-form/DealsForm.tsx", {
    "react-hook-form": {useForm: () => form, useWatch: () => deals, useFieldArray: () => ({fields: deals.map((_, i) => ({id: String(i)})), append() {}, remove() {}, replace() {}}), FormProvider: ({children}) => children, Controller: () => null, useFormContext: () => form},
    "@hookform/resolvers/zod": {zodResolver: () => () => {}},
    "lucide-react": {ChevronDown: () => null, Plus: () => null, Trash2: () => null},
    "@/lib/schemas/deals": schema,
    "@/components/controllers": inputs,
    "@/components/ui/button": {Button: button},
    "@/components/ui/card": {Card: div, CardContent: div, CardDescription: div, CardHeader: div},
    "@/components/ui/field": uiFields,
    "@/components/ui/input": {Input: () => null},
    "@/components/controllers/ProductInputController": {__esModule: true, default: () => null},
    "@/app/actions": {addDealsAction() {}, rememberLeafletProductAction() {}},
    "./LeafletImport": {__esModule: true, default: () => null},
    "@gotujto/shared/data/stableData": {stores},
  });
  const html = renderToStaticMarkup(React.createElement(formModule.default));
  assert.match(html, /Produkty wymagające uwagi:.*?2/);
  assert.equal((html.match(/aria-expanded="false"/g) || []).length, 1);
  assert.equal((html.match(/aria-expanded="true"/g) || []).length, 2);
  assert.match(html, /id="deal-details-0" hidden=""/);
  assert.doesNotMatch(html, /id="deal-details-1" hidden=/);
});
