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
    const factory = () => ({
        findMany: async () => [{id: "example-id"}, {id: "older-id"}],
        deleteMany: async args => { received = args; return 0; },
    });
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
    assert.deepEqual(received.where[3], {field: "id", operator: "eq", value: "older-id"});
    assert.equal(args.where[1].operator, "ne");

    const otherModel = {...args, model: "user"};
    await adapter.deleteMany(otherModel);
    assert.deepEqual(received, otherModel);
});

test("Convex adapter cleans older verification rows without an unsupported date range", async () => {
    const backendRequire = createRequire(path.join(__dirname, "../../../packages/convex/package.json"));
    const clientDir = path.dirname(backendRequire.resolve("@convex-dev/better-auth"));
    const adapterModule = path.join(clientDir, "adapter.js");
    const {convexAdapter} = await import(pathToFileURL(adapterModule).href);
    const {paginate} = await import(pathToFileURL(path.join(clientDir, "adapter-utils.js")).href);
    const {default: schema} = await import(pathToFileURL(path.join(clientDir, "../component/schema.js")).href);
    const {withConvexVerificationCompatibility} = loadTypeScript("../../packages/convex/authAdapterCompatibility.ts", {});
    const docs = Array.from({length: 250}, (_, i) => ({
        _id: `old-${i}`, identifier: "same", value: "example", createdAt: 500, updatedAt: 500, expiresAt: 2000,
    }));
    docs.push(
        {_id: "current", identifier: "same", value: "example", createdAt: 1000, updatedAt: 1000, expiresAt: 2000},
        {_id: "newer", identifier: "same", value: "example", createdAt: 1500, updatedAt: 1500, expiresAt: 2000},
        {_id: "other", identifier: "other", value: "example", createdAt: 500, updatedAt: 500, expiresAt: 2000},
    );
    const matches = (doc, where) => where.every(clause => {
        if (!clause.operator || clause.operator === "eq") return doc[clause.field] === clause.value;
        if (clause.operator === "not_in") return !clause.value.includes(doc[clause.field]);
        if (clause.operator === "lte") return doc[clause.field] <= clause.value;
        throw new Error("Unexpected test filter");
    });
    const ctx = {
        runQuery: async (_fn, args) => {
            const matching = docs.filter(doc => matches(doc, args.where));
            const start = Number(args.paginationOpts.cursor ?? 0);
            const end = Math.min(start + args.paginationOpts.numItems, matching.length);
            return {page: matching.slice(start, end), isDone: end === matching.length, continueCursor: String(end)};
        },
        runMutation: async (_fn, args) => {
            const where = args.input.where;
            if (where.some(clause => clause.field === "_id" && clause.operator === "ne")) {
                throw new Error("Convex rejects ne on _id");
            }
            if (where.some(clause => clause.field === "createdAt" && clause.operator === "lte")
                && !where.some(clause => clause.field === "_id" && clause.operator === "eq")) {
                throw new Error("Convex cannot apply createdAt range to the identifier index");
            }
            const db = {
                normalizeId: (_table, id) => id,
                get: async (_table, id) => docs.find(doc => doc._id === id) ?? null,
            };
            const result = await paginate({db}, schema, {}, {...args.input, paginationOpts: args.paginationOpts});
            for (const doc of result.page) docs.splice(docs.findIndex(item => item._id === doc._id), 1);
            return {count: result.page.length, isDone: result.isDone, continueCursor: result.continueCursor};
        },
    };
    const api = {adapter: {findMany: "findMany", deleteMany: "deleteMany"}};
    const adapter = withConvexVerificationCompatibility(convexAdapter(ctx, api))({});
    const deleted = await adapter.deleteMany({model: "verification", where: [
        {field: "identifier", operator: "eq", value: "same"},
        {field: "id", operator: "ne", value: "current"},
        {field: "createdAt", operator: "lte", value: new Date(1000)},
    ]});
    assert.equal(deleted, 250);
    assert.deepEqual(docs.map(doc => doc._id).sort(), ["current", "newer", "other"]);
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
    db.verification.push({
        ...db.verification[0],
        id: "older-verification",
        createdAt: new Date(db.verification[0].createdAt.getTime() - 1000),
    });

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
