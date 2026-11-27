import test from "node:test";
import assert from "node:assert/strict";
import {getEligibleNewsletterAddress} from "../../packages/convex/lib/newsletterRecipient.ts";

test("brak zgody lub potwierdzonego konta blokuje wysyłkę", () => {
    const user = {email: "a@example.test", emailVerified: true, name: "A"};
    assert.equal(getEligibleNewsletterAddress(null, user), null);
    assert.equal(getEligibleNewsletterAddress({emailNewsletterEnabled: false}, user), null);
    assert.equal(getEligibleNewsletterAddress({emailNewsletterEnabled: true}, null), null);
    assert.equal(getEligibleNewsletterAddress({emailNewsletterEnabled: true}, {...user, emailVerified: false}), null);
});

test("wysyłka korzysta z aktualnego zweryfikowanego adresu", () => {
    const result = getEligibleNewsletterAddress({emailNewsletterEnabled: true}, {email: " NEW@example.test ", emailVerified: true, name: " Użytkownik "});
    assert.deepEqual(result, {email: "new@example.test", name: "Użytkownik"});
});
