import test from "node:test";
import assert from "node:assert/strict";
import {runPushDeviceOperation} from "../../apps/mobile/src/lib/pushDeviceSync.ts";

test("odłączenie urządzenia czeka na wcześniejszą rejestrację", async () => {
    const events = [];
    let release;
    const wait = new Promise(resolve => {release = resolve;});
    const first = runPushDeviceOperation(async () => {events.push("start"); await wait; events.push("registered");});
    const second = runPushDeviceOperation(async () => {events.push("detached");});
    await Promise.resolve();
    assert.deepEqual(events, ["start"]);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(events, ["start", "registered", "detached"]);
});

test("błąd poprzedniej operacji nie blokuje kolejnej", async () => {
    await assert.rejects(runPushDeviceOperation(async () => {throw new Error("network");}));
    assert.equal(await runPushDeviceOperation(async () => "ok"), "ok");
});
