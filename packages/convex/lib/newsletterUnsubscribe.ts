function unsubscribePage(content: string) {
    return new Response(`<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>GotujTo</title></head><body style="font-family:Arial,sans-serif;background:#09090b;color:#fafafa;display:grid;place-items:center;min-height:100vh;margin:0"><main style="max-width:440px;padding:32px;text-align:center"><h1 style="color:#a3e635">GotujTo</h1>${content}<a href="https://gotujto.com" style="color:#bef264">Wróć do GotujTo</a></main></body></html>`, {
        headers: {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
    });
}

export function getUnsubscribeResponse(request: Request) {
    const hasToken = Boolean(new URL(request.url).searchParams.get("token")?.trim());
    return unsubscribePage(hasToken
        ? '<p>Czy chcesz zrezygnować z newslettera GotujTo?</p><form method="post"><button type="submit" style="margin:16px;padding:12px 20px;cursor:pointer">Wypisz mnie z newslettera</button></form>'
        : '<p>Ten link jest nieprawidłowy.</p>');
}

export async function postUnsubscribeResponse(request: Request, unsubscribe: (token: string) => Promise<boolean>) {
    const token = new URL(request.url).searchParams.get("token")?.trim();
    const unsubscribed = token ? await unsubscribe(token) : false;
    return unsubscribePage(unsubscribed
        ? '<p>Nie będziesz już otrzymywać newslettera GotujTo.</p>'
        : '<p>Ten link jest nieprawidłowy albo newsletter został już wyłączony.</p>');
}
