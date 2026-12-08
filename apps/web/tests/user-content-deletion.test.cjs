const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(relative, imports = {}) {
    const source = fs.readFileSync(path.join(__dirname, "../../../", relative), "utf8");
    const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
    const result = {};
    new Function("require", "exports", code)(name => imports[name] ?? require(name), result);
    return result;
}
const define = value => value;
const dashboard = load("packages/convex/userDashboard.ts", {
    "./_generated/server": {mutation: define, query: define, internalMutation: define},
    "./auth": {authComponent: {getAuthUser: async ctx => ctx.user}},
    "../shared/data/stableData": load("packages/shared/data/stableData.ts"),
    "./lib/requireAdmin": {requireAdmin: () => {}},
    "./_generated/api": {internal: {indexNow: {submitUrls: "index"}}},
    "../shared/data/legal": {TERMS_VERSION: "test"},
});

function context(userId, documents) {
    const rows = new Map(Object.entries(documents).map(([table, docs]) => [table, [...docs]]));
    rows.set("termsAcceptances", [{_id: "terms", userId, termsVersion: "test"}]);
    const removedFiles = [];
    const ctx = {
        user: {_id: userId},
        db: {
            get: async id => [...rows.values()].flat().find(item => item._id === id) ?? null,
            delete: async id => { for (const list of rows.values()) { const index = list.findIndex(item => item._id === id); if (index >= 0) list.splice(index, 1); } },
            insert: async (table, doc) => { if (!rows.has(table)) rows.set(table, []); rows.get(table).push({...doc, _id: `new-${table}`}); },
            query: table => ({withIndex: (_index, build) => {
                const filters = [];
                const builder = {eq: (field, value) => {filters.push([field, value]); return builder;}};
                build(builder);
                const matching = () => (rows.get(table) ?? []).filter(item => filters.every(([key, value]) => item[key] === value));
                return {collect: async () => matching(), unique: async () => matching()[0] ?? null};
            }}),
        },
        storage: {delete: async id => {removedFiles.push(id);}},
        scheduler: {runAfter: async () => {}},
    };
    return {ctx, rows, removedFiles};
}

test("only the author can delete a submission or its published recipe", async () => {
    const submission = {_id: "submission", authorId: "owner", reviewedRecipeId: "recipe", recipeData: {images: ["image"]}};
    const recipe = {_id: "recipe", authorUserId: "owner", images: ["image"]};
    const other = context("other", {recipeSubmissions: [submission], recipes: [recipe]});
    await assert.rejects(() => dashboard.deleteRecipeSubmission.handler(other.ctx, {submissionId: "submission"}));
    assert.equal(other.rows.get("recipes").length, 1);

    const own = context("owner", {recipeSubmissions: [submission], recipes: [recipe], comments: [{_id: "comment", recipeId: "recipe"}], favoriteRecipes: [{_id: "favorite", recipeId: "recipe"}], commentReports: [{_id: "report", targetType: "recipe", commentId: "comment"}]});
    await dashboard.deleteRecipeSubmission.handler(own.ctx, {submissionId: "submission"});
    for (const table of ["recipes", "recipeSubmissions", "comments", "favoriteRecipes", "commentReports"]) assert.equal(own.rows.get(table).length, 0);
    assert.deepEqual(own.removedFiles, ["image"]);
});

test("deleting an approved blog removes its publication and related records", async () => {
    const own = context("owner", {
        blogSubmissions: [{_id: "submission", authorId: "owner", reviewedBlogId: "blog", images: ["image"]}],
        blog: [{_id: "blog", authorUserId: "owner", images: ["image"]}],
        blogComments: [{_id: "comment", blogId: "blog"}],
        blogFavorites: [{_id: "favorite", blogId: "blog"}],
        commentReports: [{_id: "report", targetType: "blog", commentId: "comment"}],
    });
    await dashboard.deleteBlogSubmission.handler(own.ctx, {submissionId: "submission"});
    for (const table of ["blog", "blogSubmissions", "blogComments", "blogFavorites", "commentReports"]) assert.equal(own.rows.get(table).length, 0);
    assert.deepEqual(own.removedFiles, ["image"]);
});

test("a submission cannot be used to delete another author's publication", async () => {
    const own = context("owner", {
        recipeSubmissions: [{_id: "submission", authorId: "owner", reviewedRecipeId: "recipe", recipeData: {images: []}}],
        recipes: [{_id: "recipe", authorUserId: "other", images: []}],
    });
    await assert.rejects(() => dashboard.deleteRecipeSubmission.handler(own.ctx, {submissionId: "submission"}));
    assert.equal(own.rows.get("recipes").length, 1);
    assert.equal(own.rows.get("recipeSubmissions").length, 1);
});
