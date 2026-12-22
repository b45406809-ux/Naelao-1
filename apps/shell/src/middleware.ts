import { NextResponse, type NextRequest } from "next/server";
import { generateCspNonce, shellContentSecurityPolicy, withShellCsp } from "./lib/auth-csp";

type RouteInit = { request: { headers: Headers } };

// Single-product mode: when NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG is set, the shell serves that product at
// the root. "/x" is rewritten internally to "/p/<slug>/x", and old "/p/<slug>/x" links redirect to "/x"
// so the address bar stays clean. Other slugs still work at /p/<other>/... (multi-product stays possible).
const SLUG = process.env.NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG ?? "";

function defaultProductBotRoute(pathname: string, prefix: string): string | null {
  const chat = /^\/bots\/([^/]+)\/chats\/([^/]+)$/.exec(pathname);
  if (chat) return `${prefix}/projects/${chat[1]}/threads/${chat[2]}`;
  const bot = /^\/bots\/([^/]+)$/.exec(pathname);
  if (bot) return `${prefix}/projects/${bot[1]}`;
  return null;
}

// D01.M3.1 / D22.W11: every shell page response carries a per-request nonce CSP and the security headers
// (see lib/auth-csp.ts). The nonce is also sent to Next on the request so its inline scripts can use it.
export function middleware(req: NextRequest) {
  const nonce = generateCspNonce();
  const policy = shellContentSecurityPolicy(nonce);
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", policy);
  return withShellCsp(routeRequest(req, { request: { headers: requestHeaders } }), policy);
}

function routeRequest(req: NextRequest, init: RouteInit) {
  if (!SLUG) return NextResponse.next(init);
  const { pathname } = req.nextUrl;
  const prefix = `/p/${SLUG}`;

  if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
    const target = defaultProductBotRoute(pathname.slice(prefix.length) || "/", prefix);
    if (target) {
      const url = req.nextUrl.clone();
      url.pathname = target;
      return NextResponse.rewrite(url, init);
    }
    const url = req.nextUrl.clone();
    url.pathname = pathname.slice(prefix.length) || "/";
    return NextResponse.redirect(url, 308);
  }
  // /auth/* belongs to no product: it is the one redirect address registered with Google.
  if (pathname.startsWith("/p/") || pathname.startsWith("/auth/")) return NextResponse.next(init);

  const url = req.nextUrl.clone();
  const botTarget = defaultProductBotRoute(pathname, prefix);
  if (botTarget) {
    url.pathname = botTarget;
    return NextResponse.rewrite(url, init);
  }
  url.pathname = pathname === "/" ? prefix : `${prefix}${pathname}`;
  return NextResponse.rewrite(url, init);
}

export const config = {
  // Skip API proxy, Next internals and static files.
  matcher: ["/((?!api/|_next/|favicon\\.ico|.*\\.[a-zA-Z0-9]+$).*)"],
};
