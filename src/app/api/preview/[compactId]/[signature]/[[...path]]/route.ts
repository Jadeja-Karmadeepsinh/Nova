import { prisma } from "@/lib/db";
import { connection } from "next/server";

import {
  decodePreviewFragmentId,
  verifyPreviewSignature,
} from "@/lib/preview-url";

// Do not export "runtime" or "dynamic" here.
// This project has cacheComponents: true.
// The default Route Handler runtime is Node.js.

type RouteContext = {
  params: Promise<{
    compactId: string;
    signature: string;
    path?: string[];
  }>;
};

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "accept-encoding",
  "origin",
  "referer",
]);

async function proxyPreviewRequest(
  request: Request,
  context: RouteContext
): Promise<Response> {
  // Make this handler request-time when Cache Components are enabled.
  // Keep this outside the try/catch so Next.js can handle its
  // internal prerendering signal correctly.
  await connection();

  try {
    // --------------------------------------------------
    // 1. READ AND VERIFY THE SIGNED PREVIEW HOST
    // --------------------------------------------------

    const { compactId, signature, path = [] } =
      await context.params;

    const fragmentId = decodePreviewFragmentId(compactId);

    if (!fragmentId) {
      return new Response("Invalid preview ID", {
        status: 404,
      });
    }

    if (!verifyPreviewSignature(compactId, signature)) {
      return new Response("Invalid preview signature", {
        status: 404,
      });
    }

    // --------------------------------------------------
    // 2. GET THE FRAGMENT FROM THE DATABASE
    // --------------------------------------------------

    const fragment = await prisma.orm.public.Fragment
      .where({ id: fragmentId })
      .first();

    if (!fragment) {
      return new Response("Preview not found", {
        status: 404,
      });
    }

    if (!fragment.trafficAccessToken) {
      return new Response(
        "This preview has no saved SandBase traffic token. Generate a new fragment.",
        {
          status: 410,
        }
      );
    }

    // --------------------------------------------------
    // 3. VALIDATE THE UPSTREAM SANDBOX URL
    // --------------------------------------------------

    const upstreamUrl = new URL(fragment.sandboxUrl);

    if (
      upstreamUrl.protocol !== "https:" ||
      !upstreamUrl.hostname.endsWith(".sandbox.sandbase.ai")
    ) {
      console.error("[Nova0 Preview] Invalid sandbox URL:", {
        fragmentId,
        protocol: upstreamUrl.protocol,
        hostname: upstreamUrl.hostname,
      });

      return new Response("Invalid sandbox host", {
        status: 502,
      });
    }

    // Log the selected sandbox, but NEVER log its traffic token.
    console.log("[Nova0 Preview] Selected fragment:", {
      fragmentId,
      sandboxHost: upstreamUrl.hostname,
      hasTrafficAccessToken: Boolean(fragment.trafficAccessToken),
    });

    // --------------------------------------------------
    // 4. RECREATE THE UPSTREAM PATH AND QUERY
    // --------------------------------------------------

    const upstreamPath = path
      .map((segment) => encodeURIComponent(segment))
      .join("/");

    upstreamUrl.pathname = upstreamPath
      ? `/${upstreamPath}`
      : "/";

    upstreamUrl.search = new URL(request.url).search;

    // --------------------------------------------------
    // 5. PREPARE THE AUTHENTICATED UPSTREAM REQUEST
    // --------------------------------------------------

    const upstreamHeaders = new Headers();

    for (const [name, value] of request.headers.entries()) {
      const lowerName = name.toLowerCase();

      if (
        HOP_BY_HOP_HEADERS.has(lowerName) ||
        lowerName.startsWith("sec-") ||
        lowerName.startsWith("x-forwarded-")
      ) {
        continue;
      }

      upstreamHeaders.set(name, value);
    }

    // Keep the private SandBase token server-side.
    upstreamHeaders.set(
      "e2b-traffic-access-token",
      fragment.trafficAccessToken
    );

    upstreamHeaders.set("origin", upstreamUrl.origin);
    upstreamHeaders.set("referer", `${upstreamUrl.origin}/`);

    upstreamHeaders.set("x-forwarded-host", upstreamUrl.host);
    upstreamHeaders.set("x-forwarded-proto", "https");
    upstreamHeaders.set("x-forwarded-port", "443");

    const method = request.method.toUpperCase();

    const requestBody =
      method === "GET" || method === "HEAD"
        ? undefined
        : await request.arrayBuffer();

    // --------------------------------------------------
    // 6. SEND REQUEST TO SANDBASE
    // --------------------------------------------------

    const upstreamResponse = await fetch(upstreamUrl, {
      method,
      headers: upstreamHeaders,
      body: requestBody,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });

    // Log upstream failures with enough detail to identify
    // the problem, without exposing the traffic token.
    if (!upstreamResponse.ok) {
      const errorBody = await upstreamResponse.clone().text();

      console.error("[Nova0 Preview] SandBase upstream error:", {
        fragmentId,
        sandboxHost: upstreamUrl.hostname,
        method,
        path: upstreamUrl.pathname,
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        body: errorBody.slice(0, 600),
      });
    }

    // --------------------------------------------------
    // 7. COPY RESPONSE HEADERS
    // --------------------------------------------------

    const responseHeaders = new Headers();

    for (const [name, value] of upstreamResponse.headers.entries()) {
      const lowerName = name.toLowerCase();

      if (
        HOP_BY_HOP_HEADERS.has(lowerName) ||
        lowerName === "set-cookie" ||
        lowerName === "content-encoding"
      ) {
        continue;
      }

      responseHeaders.set(name, value);
    }

    // Keep cookies scoped to this preview hostname.
    const headersWithCookies = upstreamResponse.headers as Headers & {
      getSetCookie?: () => string[];
    };

    const setCookies =
      headersWithCookies.getSetCookie?.() ??
      (upstreamResponse.headers.get("set-cookie")
        ? [upstreamResponse.headers.get("set-cookie")!]
        : []);

    for (const cookie of setCookies) {
      const isolatedCookie = cookie.replace(
        /;\s*domain=[^;]*/i,
        ""
      );

      responseHeaders.append("set-cookie", isolatedCookie);
    }

    // --------------------------------------------------
    // 8. REWRITE SAME-SANDBOX REDIRECTS
    // --------------------------------------------------

    const location = upstreamResponse.headers.get("location");
    const browserOrigin = new URL(request.url).origin;

    if (location) {
      try {
        const redirectUrl = new URL(location, upstreamUrl);

        if (redirectUrl.origin === upstreamUrl.origin) {
          responseHeaders.set(
            "location",
            `${browserOrigin}${redirectUrl.pathname}${redirectUrl.search}${redirectUrl.hash}`
          );
        }
      } catch {
        // Leave unusual external redirect locations unchanged.
      }
    }

    // Allow Nova0 to embed the preview.
    responseHeaders.delete("x-frame-options");
    responseHeaders.delete("content-security-policy");

    responseHeaders.set("referrer-policy", "no-referrer");
    responseHeaders.set("x-robots-tag", "noindex, nofollow");

    // Fetch transparently decodes compressed responses.
    responseHeaders.delete("content-length");

    // --------------------------------------------------
    // 9. PREPARE THE RESPONSE BODY
    // --------------------------------------------------

    const hasResponseBody =
      method !== "HEAD" &&
      upstreamResponse.status !== 204 &&
      upstreamResponse.status !== 304;

    const contentType =
      upstreamResponse.headers.get("content-type") ?? "";

    const shouldRewriteText =
      /text\/html|text\/css|javascript|text\/x-component/i.test(
        contentType
      );

    let responseBody: BodyInit | null =
      hasResponseBody ? upstreamResponse.body : null;

    if (hasResponseBody && shouldRewriteText) {
      let text = await upstreamResponse.text();

      // Replace the SandBase origin with the preview origin
      // when it appears in HTML, CSS, or JavaScript responses.
      text = text.split(upstreamUrl.origin).join(browserOrigin);

      responseBody = text;
    }

    // --------------------------------------------------
    // 10. RETURN SANDBASE RESPONSE
    // --------------------------------------------------

    return new Response(responseBody, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : String(error);

    console.error("[Nova0 Preview] Proxy request failed:", message);

    return new Response(
      "Failed to load the sandbox preview.",
      {
        status: 502,
      }
    );
  }
}

export {
  proxyPreviewRequest as GET,
  proxyPreviewRequest as HEAD,
  proxyPreviewRequest as POST,
  proxyPreviewRequest as PUT,
  proxyPreviewRequest as PATCH,
  proxyPreviewRequest as DELETE,
  proxyPreviewRequest as OPTIONS,
};
