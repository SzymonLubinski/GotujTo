import {NextRequest, NextResponse} from "next/server";

import {googleFlowCookie, newGoogleFlow} from "@/lib/google-auth-flow";

export function POST(request: NextRequest) {
    const origin = request.headers.get("origin");
    if (origin && origin !== request.nextUrl.origin) {
        return new NextResponse(null, {status: 403});
    }

    const flow = newGoogleFlow();
    const response = NextResponse.json({flow}, {headers: {"Cache-Control": "no-store"}});
    response.cookies.set(googleFlowCookie, flow, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 600,
    });
    return response;
}
