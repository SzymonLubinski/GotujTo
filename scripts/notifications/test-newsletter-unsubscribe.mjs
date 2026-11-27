import test from "node:test";
import assert from "node:assert/strict";
import {getUnsubscribeResponse, postUnsubscribeResponse} from "../../packages/convex/lib/newsletterUnsubscribe.ts";

test("otwarcie linku pokazuje formularz bez wypisywania", async () => {
    const response = getUnsubscribeResponse(new Request("https://example.test/newsletter/unsubscribe?token=sample"));
    assert.match(await response.text(), /<form method="post">/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
});

test("potwierdzenie POST wypisuje tylko dla prawidłowego identyfikatora", async () => {
    let calls = 0;
    const unsubscribe = async value => { calls++; return value === "sample"; };
    const result = await postUnsubscribeResponse(new Request("https://example.test/newsletter/unsubscribe?token=sample", {method: "POST"}), unsubscribe);
    assert.equal(calls, 1);
    assert.match(await result.text(), /Nie będziesz już otrzymywać/);
    const missing = await postUnsubscribeResponse(new Request("https://example.test/newsletter/unsubscribe", {method: "POST"}), unsubscribe);
    assert.equal(calls, 1);
    assert.match(await missing.text(), /nieprawidłowy/);
});
