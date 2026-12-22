import { NextRequest, NextResponse } from "next/server";

function getHostname(req: NextRequest): string {
  const raw = req.headers.get("host") || "";
  return raw.split(":")[0].toLowerCase().trim();
}

export function middleware(req: NextRequest) {
  const host = getHostname(req);
  const { pathname } = req.nextUrl;

  // Never block or rewrite during local development
  if (!host || host === "localhost" || host === "127.0.0.1") {
    return NextResponse.next();
  }

  // Allow Next.js internals, static assets, and API routes everywhere
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api/") ||
    pathname === "/favicon.ico" ||
    /\.[a-z0-9]+$/i.test(pathname)
  ) {
    return NextResponse.next();
  }

  // 1. anak.cekwarga.my.id -> child registration only
  if (host === "anak.cekwarga.my.id") {
    if (pathname === "/") {
      const url = req.nextUrl.clone();
      url.pathname = "/anak";
      return NextResponse.rewrite(url);
    }
    if (
      pathname.startsWith("/dewasa") ||
      pathname.startsWith("/cek-qr") ||
      pathname.startsWith("/petugas") ||
      pathname.startsWith("/admin") ||
      pathname.startsWith("/booth")
    ) {
      return new NextResponse("Not Found", { status: 404 });
    }
    return NextResponse.next();
  }

  // 2. petugas.cekwarga.my.id -> petugas scanner & login
  if (host === "petugas.cekwarga.my.id") {
    if (pathname === "/") {
      const url = req.nextUrl.clone();
      url.pathname = "/petugas";
      return NextResponse.rewrite(url);
    }
    if (
      pathname.startsWith("/admin") ||
      pathname.startsWith("/booth") ||
      pathname.startsWith("/dewasa")
    ) {
      return new NextResponse("Not Found", { status: 404 });
    }
    return NextResponse.next();
  }

  // 3. admin.cekwarga.my.id -> admin dashboard & login
  if (host === "admin.cekwarga.my.id") {
    if (pathname === "/") {
      const url = req.nextUrl.clone();
      url.pathname = "/admin";
      return NextResponse.rewrite(url);
    }
    if (pathname.startsWith("/booth") || pathname.startsWith("/dewasa")) {
      return new NextResponse("Not Found", { status: 404 });
    }
    return NextResponse.next();
  }

  // 4. booth.cekwarga.my.id -> compact single-screen QR scanner using existing petugas scan API
  if (host === "booth.cekwarga.my.id") {
    if (pathname === "/") {
      const url = req.nextUrl.clone();
      url.pathname = "/booth-scan";
      return NextResponse.rewrite(url);
    }
    if (pathname.startsWith("/admin") || pathname.startsWith("/dewasa")) {
      return new NextResponse("Not Found", { status: 404 });
    }
    return NextResponse.next();
  }

  // 5. cekwarga.my.id / www.cekwarga.my.id -> adult KTP registration + /cek-qr ONLY
  if (host === "cekwarga.my.id" || host === "www.cekwarga.my.id") {
    if (pathname === "/") {
      const url = req.nextUrl.clone();
      url.pathname = "/dewasa";
      return NextResponse.rewrite(url);
    }
    if (
      pathname.startsWith("/anak") ||
      pathname.startsWith("/petugas") ||
      pathname.startsWith("/admin") ||
      pathname.startsWith("/booth")
    ) {
      return new NextResponse("Not Found", { status: 404 });
    }
    return NextResponse.next();
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
