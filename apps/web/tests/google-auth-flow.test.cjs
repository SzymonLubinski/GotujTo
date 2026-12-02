const assert = require("node:assert/strict");
const {randomBytes} = require("node:crypto");
const fs = require("node:fs");
const {createRequire} = require("node:module");
const path = require("node:path");
const test = require("node:test");
const {pathToFileURL} = require("node:url");
const ts = require("typescript");
const next = require("next/server");

// Load the real route handlers with an in-memory auth server in place of Convex.
function loadTypeScript(relativePath, imports) {
    const source = fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
    const js = ts.transpileModule(source, {compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
    }}).outputText;
    const exports = {};
    new Function("require", "exports", js)(id => imports[id] ?? require(id), exports);
    return exports;
}

test("verification cleanup converts only the unsupported id inequality", async () => {
    const {withConvexVerificationCompatibility} = loadTypeScript("../../packages/convex/authAdapterCompatibility.ts", {});
    let received;
    const factory = () => ({deleteMany: async args => { received = args; return 0; }});
    const adapter = withConvexVerificationCompatibility(factory)({});
    const args = {model: "verification", where: [
        {field: "identifier", operator: "eq", value: "example"},
        {field: "id", operator: "ne", value: "example-id"},
        {field: "createdAt", operator: "lte", value: 123},
    ]};
    await adapter.deleteMany(args);
    assert.deepEqual(received.where[1], {field: "id", operator: "not_in", value: ["example-id"]});
    assert.deepEqual(received.where[0], args.where[0]);
    assert.deepEqual(received.where[2], args.where[2]);
    assert.equal(args.where[1].operator, "ne");

    const otherModel = {...args, model: "user"};
    await adapter.deleteMany(otherModel);
    assert.deepEqual(received, otherModel);
});

test("Google session is exchanged only for the browser that started login", async () => {
    // The backend and web use different package versions; exercise the backend ones.
    const backendRequire = createRequire(path.join(__dirname, "../../../packages/convex/package.json"));
    const backendImport = name => import(pathToFileURL(backendRequire.resolve(name)).href);
    const {betterAuth} = await backendImport("better-auth");
    const {memoryAdapter} = await backendImport("better-auth/adapters/memory");
    const {crossDomain} = await backendImport("@convex-dev/better-auth/plugins");
    const db = {user: [], account: [], session: [], verification: []};
    const {withConvexVerificationCompatibility} = loadTypeScript("../../packages/convex/authAdapterCompatibility.ts", {});
    const memoryFactory = memoryAdapter(db);
    let compatibleFilters = 0;
    const convexLikeFactory = options => {
        const adapter = memoryFactory(options);
        // The Convex adapter uses an as-is transaction on the same adapter object.
        adapter.transaction = callback => callback(adapter);
        const originalDeleteMany = adapter.deleteMany.bind(adapter);
        adapter.deleteMany = args => {
            if (args.model === "verification") {
                for (const clause of args.where) {
                    if (clause.field === "id" && clause.operator === "ne") {
                        throw new Error("Convex does not support ne on _id");
                    }
                    if (clause.field === "id" && clause.operator === "not_in") compatibleFilters++;
                }
            }
            return originalDeleteMany(args);
        };
        return adapter;
    };
    const auth = betterAuth({
        baseURL: "http://convex.test",
        secret: randomBytes(32).toString("hex"),
        database: withConvexVerificationCompatibility(convexLikeFactory),
        trustedOrigins: ["http://web.test"],
        socialProviders: {google: {
            clientId: "example-client",
            clientSecret: "example-secret",
            redirectURI: "http://convex.test/api/auth/callback/google",
        }},
        plugins: [crossDomain({siteUrl: "http://web.test"})],
        logger: {disabled: true},
    });
    const provider = (await auth.$context).socialProviders.find(item => item.id === "google");
    provider.validateAuthorizationCode = async () => ({accessToken: "example"});
    provider.getUserInfo = async () => ({
        user: {id: "example", name: "Example", email: "example@example.test", emailVerified: true},
        data: {sub: "example"},
    });

    const flowLib = loadTypeScript("lib/google-auth-flow.ts", {});
    const intent = loadTypeScript("app/api/google-auth/intent/route.ts", {
        "next/server": next, "@/lib/google-auth-flow": flowLib,
    });
    let exchanges = 0;
    const proxy = {handler: {POST: async request => {
        exchanges++;
        const headers = new Headers(request.headers);
        headers.set("x-forwarded-host", "web.test");
        headers.set("x-forwarded-proto", "http");
        headers.set("x-better-auth-forwarded-host", "web.test");
        headers.set("x-better-auth-forwarded-proto", "http");
        return auth.handler(new Request("http://convex.test" + new URL(request.url).pathname, {
            method: "POST", headers, body: await request.text(),
        }));
    }}};
    const callback = loadTypeScript("app/auth/google/callback/route.ts", {
        "next/server": next, "@/lib/google-auth-flow": flowLib, "@/lib/auth-server": proxy,
    });

    const intentResponse = intent.POST(new next.NextRequest("http://web.test/api/google-auth/intent", {
        method: "POST", headers: {origin: "http://web.test"},
    }));
    const {flow} = await intentResponse.json();
    const flowCookie = intentResponse.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const start = await auth.handler(new Request("http://convex.test/api/auth/sign-in/social", {
        method: "POST",
        headers: {"content-type": "application/json", origin: "http://web.test"},
        body: JSON.stringify({provider: "google", callbackURL: "/auth/google/callback?flow=" + flow, disableRedirect: true}),
    }));
    const state = new URL((await start.json()).url).searchParams.get("state");
    const googleResponse = await auth.handler(new Request(
        "http://convex.test/api/auth/callback/google?code=example&state=" + encodeURIComponent(state),
    ));
    const redirect = googleResponse.headers.get("location");

    const wrongBrowser = await callback.GET(new next.NextRequest(redirect));
    assert.equal(new URL(wrongBrowser.headers.get("location")).pathname, "/login");
    assert.equal(exchanges, 0);

    const success = await callback.GET(new next.NextRequest(redirect, {headers: {cookie: flowCookie}}));
    assert.equal(new URL(success.headers.get("location")).pathname, "/profile");
    const sessionCookies = success.headers.getSetCookie().filter(value => value.includes("session_token="));
    assert.ok(sessionCookies.length > 0);
    const session = await auth.handler(new Request("http://convex.test/api/auth/get-session", {
        headers: {cookie: sessionCookies.map(value => value.split(";")[0]).join("; ")},
    }));
    assert.ok((await session.json()).user);
    assert.equal(db.verification.length, 0);
    assert.ok(compatibleFilters > 0);

    const replay = await callback.GET(new next.NextRequest(redirect, {headers: {cookie: flowCookie}}));
    assert.equal(new URL(replay.headers.get("location")).pathname, "/login");
    const crossOrigin = intent.POST(new next.NextRequest("http://web.test/api/google-auth/intent", {
        method: "POST", headers: {origin: "http://other.test"},
    }));
    assert.equal(crossOrigin.status, 403);
});
