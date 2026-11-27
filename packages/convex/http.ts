import {httpRouter} from "convex/server";
import {httpAction} from "./_generated/server";

import {authComponent, createAuth} from "./auth";
import {internal} from "./_generated/api";
import {getUnsubscribeResponse, postUnsubscribeResponse} from "./lib/newsletterUnsubscribe";

const http = httpRouter();

// Expo Web is a client-side app on a different origin than the Convex site.
// Better Auth must therefore answer the browser's CORS preflight requests.
authComponent.registerRoutes(http, createAuth, {cors: true});

// Samo otwarcie linku nie wypisuje: systemy pocztowe mogą otwierać go automatycznie.
http.route({
    path: "/newsletter/unsubscribe",
    method: "GET",
    handler: httpAction(async (_ctx, request) => getUnsubscribeResponse(request)),
});

http.route({
    path: "/newsletter/unsubscribe",
    method: "POST",
    handler: httpAction(async (ctx, request) => postUnsubscribeResponse(
        request,
        token => ctx.runMutation(internal.notifications.unsubscribeWithToken, {token}),
    )),
});

export default http;
