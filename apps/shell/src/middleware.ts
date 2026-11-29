import { NextResponse, type NextRequest } from "next/server";

// Single-product mode: when NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG is set, the shell serves that product at
// the root. "/x" is rewritten internally to "/p/<slug>/x", and old "/p/<slug>/x" links redirect to "/x"
// so the address bar stays clean. Other slugs still work at /p/<other>/... (multi-product stays possible).
const SLUG = process.env.NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG ?? "";

export function middleware(req: NextRequest) {
  if (!SLUG) return NextResponse.next();
  const { pathname } = req.nextUrl;
  const prefix = `/p/${SLUG}`;

  if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
    const url = req.nextUrl.clone();
    url.pathname = pathname.slice(prefix.length) || "/";
    return NextResponse.redirect(url, 308);
  }
  if (pathname.startsWith("/p/")) return NextResponse.next();

  const url = req.nextUrl.clone();
  url.pathname = pathname === "/" ? prefix : `${prefix}${pathname}`;
  return NextResponse.rewrite(url);
}

export const config = {
  // Skip API proxy, Next internals and static files.
  matcher: ["/((?!api/|_next/|favicon\\.ico|.*\\.[a-zA-Z0-9]+$).*)"],
};
