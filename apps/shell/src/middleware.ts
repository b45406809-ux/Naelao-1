import { NextResponse, type NextRequest } from "next/server";
import { withShellCsp } from "./lib/auth-csp";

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

// D01.M3.1: every shell page response carries the CSP (see lib/auth-csp.ts).
export function middleware(req: NextRequest) {
  return withShellCsp(routeRequest(req));
}

function routeRequest(req: NextRequest) {
  if (!SLUG) return NextResponse.next();
  const { pathname } = req.nextUrl;
  const prefix = `/p/${SLUG}`;

  if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
    const target = defaultProductBotRoute(pathname.slice(prefix.length) || "/", prefix);
    if (target) {
      const url = req.nextUrl.clone();
      url.pathname = target;
      return NextResponse.rewrite(url);
    }
    const url = req.nextUrl.clone();
    url.pathname = pathname.slice(prefix.length) || "/";
    return NextResponse.redirect(url, 308);
  }
  if (pathname.startsWith("/p/")) return NextResponse.next();

  const url = req.nextUrl.clone();
  const botTarget = defaultProductBotRoute(pathname, prefix);
  if (botTarget) {
    url.pathname = botTarget;
    return NextResponse.rewrite(url);
  }
  url.pathname = pathname === "/" ? prefix : `${prefix}${pathname}`;
  return NextResponse.rewrite(url);
}

export const config = {
  // Skip API proxy, Next internals and static files.
  matcher: ["/((?!api/|_next/|favicon\\.ico|.*\\.[a-zA-Z0-9]+$).*)"],
};
