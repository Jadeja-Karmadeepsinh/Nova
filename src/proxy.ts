// import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server'

// const isPublicRoute = createRouteMatcher(['/sign-in(.*)' , '/api/inngest(.*)'])

// export default clerkMiddleware(async (auth, req) => {
//   if (!isPublicRoute(req)) {
//     await auth.protect()
//   }
// })

// export const config = {
//   matcher: [
//     // Skip Next.js internals and all static files, unless found in search params
//     '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
//     // Always run for API routes
//     '/(api|trpc)(.*)',
//     // Always run for Clerk-specific frontend API routes
//     '/__clerk/(.*)',
//   ],
// }


import { clerkMiddleware } from "@clerk/nextjs/server";

import {
  type NextFetchEvent,
  NextRequest,
  NextResponse,
} from "next/server";

// Preview routes are public because the preview API verifies
// its own HMAC signature before accessing the saved sandbox token.
function isPublicPathname(pathname: string): boolean {
  return (
    pathname === "/sign-in" ||
    pathname.startsWith("/sign-in/") ||
    pathname === "/sign-up" ||
    pathname.startsWith("/sign-up/") ||
    pathname === "/api/inngest" ||
    pathname.startsWith("/api/inngest/") ||
    pathname === "/api/preview" ||
    pathname.startsWith("/api/preview/") ||
    pathname === "/__clerk" ||
    pathname.startsWith("/__clerk/")
  );
}

type PreviewHostResult =
  | {
      compactId: string;
      signature: string;
    }
  | "invalid"
  | null;

/**
 * Extract a hostname from a Host/Forwarded-Host authority.
 *
 * Examples:
 * localhost:3000                         -> localhost
 * abc.preview.localhost:3000             -> abc.preview.localhost
 */
function extractHostname(value: string | null): string | null {
  if (!value) return null;

  const authority = value.split(",")[0].trim();

  try {
    return new URL(`http://${authority}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Detects preview hostnames:
 *
 * <32-character-id>-<24-character-signature>.preview.localhost
 *
 * IMPORTANT:
 * Use the actual Host header before request.nextUrl.hostname.
 */
function getPreviewHost(
  request: NextRequest
): PreviewHostResult {
  const configuredBaseUrl = process.env.PREVIEW_BASE_URL;

  if (!configuredBaseUrl) {
    return null;
  }

  let baseHostname: string;

  try {
    baseHostname = new URL(configuredBaseUrl).hostname.toLowerCase();
  } catch {
    console.error("Invalid PREVIEW_BASE_URL");
    return null;
  }

  const suffix = `.${baseHostname}`;

  // Next.js may report localhost through nextUrl.hostname
  // even when the original request used a custom Host header.
  const candidates = [
    request.headers.get("host"),
    request.headers.get("x-forwarded-host"),
    request.nextUrl.host,
    request.nextUrl.hostname,
  ];

  const hostnames = candidates
    .map(extractHostname)
    .filter((value): value is string => value !== null);

  // Find the actual preview hostname.
  const previewHostname = hostnames.find((hostname) =>
    hostname.endsWith(suffix)
  );

  if (!previewHostname) {
    return null;
  }

  const previewLabel = previewHostname.slice(
    0,
    -suffix.length
  );

  const match = previewLabel.match(
    /^([0-9a-f]{32})-([0-9a-f]{24})$/i
  );

  if (!match) {
    return "invalid";
  }

  return {
    compactId: match[1].toLowerCase(),
    signature: match[2].toLowerCase(),
  };
}

const clerkProxy = clerkMiddleware(async (auth, req) => {
  const pathname = req.nextUrl.pathname;

  // Normal static files bypass Clerk auth checks.
  const isStaticFile =
    /(?:^|\/)[^/]*\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)$/i.test(
      pathname
    );

  const isApiRoute =
    pathname.startsWith("/api/") ||
    pathname.startsWith("/trpc/");

  if (
    !isApiRoute &&
    (pathname.startsWith("/_next/") || isStaticFile)
  ) {
    return NextResponse.next();
  }

  if (!isPublicPathname(pathname)) {
    await auth.protect();
  }

  return NextResponse.next();
});

export default function proxy(
  req: NextRequest,
  event: NextFetchEvent
) {
  // Handle signed preview subdomains BEFORE Clerk runs so preview traffic
  // never triggers Clerk handshakes, auth redirects, or session cookies.
  const previewHost = getPreviewHost(req);

  if (previewHost === "invalid") {
    return new Response("Invalid preview URL", {
      status: 404,
    });
  }

  if (previewHost) {
    const rewriteUrl = req.nextUrl.clone();

    const originalPath =
      req.nextUrl.pathname === "/"
        ? ""
        : req.nextUrl.pathname;

    rewriteUrl.pathname =
      `/api/preview/${previewHost.compactId}/${previewHost.signature}` +
      originalPath;

    rewriteUrl.search = req.nextUrl.search;

    return NextResponse.rewrite(rewriteUrl);
  }

  return clerkProxy(req, event);
}

export const config = {
  matcher: ["/:path*"],
};
