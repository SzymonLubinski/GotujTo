import test from "node:test";
import assert from "node:assert/strict";
import {sendPushBatches} from "../../packages/convex/lib/pushDelivery.ts";

test("wysyła powiadomienia w porcjach nie większych niż 100", async () => {
    const sizes = [];
    const send = async (_url, options) => {
        const entries = JSON.parse(options.body);
        sizes.push(entries.length);
        return new Response(JSON.stringify({data: entries.map(() => ({status: "ok"}))}));
    };
    const result = await sendPushBatches(Array.from({length: 205}, (_, i) => `device-${i}`), {title: "test", body: "test"}, send);
    assert.deepEqual(sizes, [100, 100, 5]);
    assert.deepEqual(result, {accepted: 205, failed: 0});
});

test("liczy błędy poszczególnych powiadomień i żądań", async () => {
    let call = 0;
    const send = async () => ++call === 1
        ? new Response(JSON.stringify({data: [{status: "ok"}, {status: "error"}]}))
        : new Response(null, {status: 503});
    const result = await sendPushBatches(Array.from({length: 101}, (_, i) => `device-${i}`), {title: "test", body: "test"}, send);
    assert.deepEqual(result, {accepted: 1, failed: 100});
});
