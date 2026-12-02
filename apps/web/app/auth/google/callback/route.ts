import {NextRequest, NextResponse} from "next/server";

import {handler} from "@/lib/auth-server";
import {googleFlowCookie, matchesGoogleFlow} from "@/lib/google-auth-flow";

export async function GET(request: NextRequest) {
    const flow = request.nextUrl.searchParams.get("flow");
    const token = request.nextUrl.searchParams.get("ott");
    const expectedFlow = request.cookies.get(googleFlowCookie)?.value;
    let sessionCookies: string[] = [];

    if (matchesGoogleFlow(flow, expectedFlow) && token && token.length <= 512) {
        try {
            const verifyRequest = new NextRequest(new URL("/api/auth/cross-domain/one-time-token/verify", request.url), {
                method: "POST",
                headers: {"Content-Type": "application/json", "Origin": request.nextUrl.origin},
                body: JSON.stringify({token}),
            });
            const result = await handler.POST(verifyRequest);
            if (result.ok) sessionCookies = result.headers.getSetCookie();
        } catch {
            // Return to the login form without exposing the one-time token.
        }
    }

    const destination = sessionCookies.length > 0 ? "/profile" : "/login?authError=google";
    const response = NextResponse.redirect(new URL(destination, request.url), {status: 303});
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.cookies.set(googleFlowCookie, "", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 0,
    });
    for (const cookie of sessionCookies) response.headers.append("Set-Cookie", cookie);
    return response;
}
