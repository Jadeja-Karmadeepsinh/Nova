
import crypto from "crypto";

import { prisma } from "@/lib/db";
import { connection } from "next/server";

import {
  createPreviewUrl,
  decodePreviewFragmentId,
  verifyPreviewSignature,
} from "@/lib/preview-url";

// When Nova0 runs under `next dev`, Next's upgrade handler intercepts same-host
// `/_next/hmr` WebSockets before Route Handlers run and closes/reloads mismatched
// sandbox clients ("HMR hash mismatch"). Guard preview HTML so `/_next/hmr` stays
// inert, and replay the request's React dev debug frames from the sandbox over the
// guarded socket so Next 16 Flight hydration completes with full interactivity.
const PREVIEW_HMR_GUARD_SCRIPT = [
  "(function(){",
  "var dfRaw=\"\";",
  "try{",
  "var cur=document.currentScript;",
  'if(cur)dfRaw=cur.getAttribute("data-debug-frames")||"";',
  "var df=dfRaw?dfRaw.split(\",\").filter(Boolean):[];",
  "var O=window.WebSocket;",
  'if(typeof O!=="function"||O.__nova0Guarded)return;',
  "function emit(w,t,ls,name,ev){",
  'var h=w["on"+name];if(typeof h==="function")h.call(w,ev);',
  "if(t)t.dispatchEvent(ev);else(ls[name]||[]).slice().forEach(function(fn){fn.call(w,ev);});",
  "}",
  "function b64ToBytes(b64){",
  "var bin=atob(b64),out=new Uint8Array(bin.length);",
  "for(var i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);",
  "return out;",
  "}",
  "function replayDebugFrames(w,t,ls){",
  "if(w.readyState!==1||!df.length)return;",
  "for(var i=0;i<df.length;i++){",
  "var bytes=b64ToBytes(df[i]);",
  'var payload=w.binaryType==="arraybuffer"?bytes.buffer:new Blob([bytes]);',
  'emit(w,t,ls,"message",new MessageEvent("message",{data:payload}));',
  "}",
  "}",
  "function G(u,p){",
  "var s=String(u),isHmr=false;",
  "try{",
  "var url=new URL(s,window.location.href);",
  'isHmr=url.host===window.location.host&&(url.pathname.indexOf("/_next/hmr")===0||url.pathname.indexOf("/_next/webpack-hmr")===0);',
  "}catch(_){}",
  "if(!isHmr)return p!==undefined?new O(u,p):new O(u);",
  'var t=typeof EventTarget==="function"?new EventTarget():null,ls={};',
  'var w={CONNECTING:0,OPEN:1,CLOSING:2,CLOSED:3,readyState:1,bufferedAmount:0,extensions:"",protocol:"",binaryType:"blob",url:s,onopen:null,onmessage:null,onerror:null,onclose:null,',
  "send:function(){},",
  "close:function(){",
  "if(w.readyState===3)return;w.readyState=3;",
  'emit(w,t,ls,"close",new Event("close"));',
  "},",
  "addEventListener:function(type,fn,opt){if(t)t.addEventListener(type,fn,opt);else{(ls[type]=ls[type]||[]).push(fn);}},",
  "removeEventListener:function(type,fn,opt){if(t)t.removeEventListener(type,fn,opt);else if(ls[type]){ls[type]=ls[type].filter(function(f){return f!==fn;});}},",
  "dispatchEvent:function(ev){return t?t.dispatchEvent(ev):true;}};",
  "setTimeout(function(){",
  "if(w.readyState!==1)return;",
  'emit(w,t,ls,"open",new Event("open"));',
  "replayDebugFrames(w,t,ls);",
  "},0);",
  "return w;",
  "}",
  "G.prototype=O.prototype;G.CONNECTING=0;G.OPEN=1;G.CLOSING=2;G.CLOSED=3;G.__nova0Guarded=true;",
  "window.WebSocket=G;",
  "}finally{var cs=document.currentScript;if(cs&&cs.parentNode)cs.parentNode.removeChild(cs);}",
  "})();",
].join("");

type NodeWebSocketConstructor = new (
  url: string,
  options?: { headers?: Record<string, string> }
) => WebSocket;

async function fetchSandboxReactDebugFrames(
  upstreamUrl: URL,
  previewOrigin: string,
  trafficAccessToken: string,
  requestId: string
): Promise<string[]> {
  if (!requestId || typeof globalThis.WebSocket !== "function") {
    return [];
  }

  const wsUrl = `wss://${upstreamUrl.host}/_next/hmr?id=${encodeURIComponent(
    requestId
  )}`;
  const WsCtor =
    globalThis.WebSocket as unknown as NodeWebSocketConstructor;

  return new Promise((resolve) => {
    const frames: string[] = [];
    let settled = false;
    let ws: WebSocket | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // Ignore close errors.
      }
      resolve(frames);
    };

    const timer = setTimeout(finish, 1500);

    try {
      ws = new WsCtor(wsUrl, {
        headers: {
          "e2b-traffic-access-token": trafficAccessToken,
          origin: previewOrigin,
        },
      });
      ws.binaryType = "arraybuffer";

      ws.addEventListener("error", finish);
      ws.addEventListener("close", finish);
      ws.addEventListener("message", (event: MessageEvent) => {
        if (!(event.data instanceof ArrayBuffer)) {
          return;
        }
        const buf = new Uint8Array(event.data);
        if (buf.length < 2 || buf[0] !== 0) {
          return;
        }
        const idLen = buf[1];
        if (buf.length < 2 + idLen) {
          return;
        }
        const frameReqId = new TextDecoder().decode(
          buf.subarray(2, 2 + idLen)
        );
        if (frameReqId !== requestId) {
          return;
        }
        frames.push(Buffer.from(buf).toString("base64"));
        const chunkLen = buf.length - (2 + idLen);
        if (chunkLen === 0) {
          finish();
        }
      });
    } catch {
      finish();
    }
  });
}

const PREVIEW_HMR_GUARD_SHA256 = crypto
  .createHash("sha256")
  .update(PREVIEW_HMR_GUARD_SCRIPT, "utf8")
  .digest("base64");

function allowInlineHashInCsp(
  cspValue: string,
  sha256Base64: string
): string {
  const hashToken = `'sha256-${sha256Base64}'`;
  const directives = cspValue
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean);

  let hasScriptSrc = false;
  let updated = directives.map((directive) => {
    if (/^script-src(?:\s|$)/i.test(directive)) {
      hasScriptSrc = true;
      if (
        !directive.includes("'unsafe-inline'") &&
        !directive.includes(hashToken)
      ) {
        return `${directive} ${hashToken}`;
      }
    }
    return directive;
  });

  if (!hasScriptSrc) {
    updated = updated.map((directive) => {
      if (
        /^default-src(?:\s|$)/i.test(directive) &&
        !directive.includes("'unsafe-inline'") &&
        !directive.includes(hashToken)
      ) {
        return `${directive} ${hashToken}`;
      }
      return directive;
    });
  }

  return updated.join("; ");
}

function injectPreviewHmrGuard(
  html: string,
  debugFrames: string[] = []
): string {
  const safeAttr = debugFrames
    .filter((f) => /^[A-Za-z0-9+/=]+$/.test(f))
    .join(",");
  const attr = safeAttr ? ` data-debug-frames="${safeAttr}"` : "";
  const tag = `<script data-nova0-hmr-guard${attr}>${PREVIEW_HMR_GUARD_SCRIPT}</script>`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}${tag}`);
  }
  return `${tag}${html}`;
}

type RouteContext = {
  params: Promise<{
    compactId: string;
    signature: string;
    path?: string[];
  }>;
};

function stripFrameAncestorsCsp(
  cspValue: string
): string | null {
  const remaining = cspValue
    .split(";")
    .map((directive) => directive.trim())
    .filter(
      (directive) =>
        directive.length > 0 &&
        !/^frame-ancestors(?:\s|$)/i.test(directive)
    );

  return remaining.length > 0
    ? remaining.join("; ")
    : null;
}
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
]);

function createUpstreamHeaders(
  request: Request,
  previewUrl: URL,
  trafficAccessToken: string
): Headers {
  const headers = new Headers();

  for (const [name, value] of request.headers.entries()) {
    const lowerName = name.toLowerCase();

    if (
      HOP_BY_HOP_HEADERS.has(lowerName) ||
      lowerName === "origin" ||
      lowerName === "referer" ||
      lowerName.startsWith("x-forwarded-")
    ) {
      continue;
    }

    headers.set(name, value);
  }

  // The signed preview URL is the authoritative browser origin.
  // Do not use the parent application's iframe origin here.
  headers.set("origin", previewUrl.origin);
  headers.set("referer", `${previewUrl.origin}/`);

  // SandBase authenticates application-port requests with this token.
  headers.set(
    "e2b-traffic-access-token",
    trafficAccessToken
  );

  // The upstream HTTP Host is set by fetch to the SandBase host.
  // These forwarded values tell Next.js which public hostname
  // the browser actually requested.
  headers.set(
    "x-forwarded-host",
    previewUrl.host
  );

  headers.set(
    "x-forwarded-proto",
    previewUrl.protocol.replace(":", "")
  );

  headers.set(
    "x-forwarded-port",
    previewUrl.port ||
      (previewUrl.protocol === "https:" ? "443" : "80")
  );

  return headers;
}

async function proxyPreviewRequest(
  request: Request,
  context: RouteContext
): Promise<Response> {
  // Required with Cache Components.
  // Keep outside try/catch.
  await connection();

  try {
    // --------------------------------------------------
    // 1. VERIFY THE SIGNED PREVIEW URL
    // --------------------------------------------------

    const {
      compactId,
      signature,
      path = [],
    } = await context.params;

    const fragmentId =
      decodePreviewFragmentId(compactId);

    if (!fragmentId) {
      return new Response("Invalid preview ID", {
        status: 404,
      });
    }

    if (
      !verifyPreviewSignature(
        compactId,
        signature
      )
    ) {
      return new Response("Invalid preview signature", {
        status: 404,
      });
    }

    // --------------------------------------------------
    // 2. LOAD THE FRAGMENT
    // --------------------------------------------------

    const fragment =
      await prisma.orm.public.Fragment
        .where({ id: fragmentId })
        .first();

    if (!fragment) {
      return new Response("Preview not found", {
        status: 404,
      });
    }

    if (!fragment.trafficAccessToken) {
      return new Response(
        "Preview has no SandBase traffic token. Generate a new preview.",
        { status: 410 }
      );
    }

    // --------------------------------------------------
    // 3. VALIDATE THE SANDBOX HOST
    // --------------------------------------------------

    const upstreamUrl = new URL(
      fragment.sandboxUrl
    );

    if (
      upstreamUrl.protocol !== "https:" ||
      !upstreamUrl.hostname.endsWith(
        ".sandbox.sandbase.ai"
      )
    ) {
      console.error(
        "[Nova0 Preview] Invalid sandbox URL:",
        {
          fragmentId,
          hostname: upstreamUrl.hostname,
          protocol: upstreamUrl.protocol,
        }
      );

      return new Response("Invalid sandbox host", {
        status: 502,
      });
    }

    // --------------------------------------------------
    // 4. RECONSTRUCT THE SIGNED BROWSER URL
    // --------------------------------------------------

    // This is more reliable than request.headers.referer:
    // the Referer of an iframe's first request can be the
    // Nova0 parent page rather than the preview page.
    const previewUrl = new URL(
      createPreviewUrl(fragmentId)
    );

    // --------------------------------------------------
    // 5. RECONSTRUCT THE UPSTREAM PATH AND QUERY
    // --------------------------------------------------

    const upstreamPath = path
      .map((segment) => encodeURIComponent(segment))
      .join("/");

    upstreamUrl.pathname = upstreamPath
      ? `/${upstreamPath}`
      : "/";

    upstreamUrl.search =
      new URL(request.url).search;

    // --------------------------------------------------
    // 6. BUILD THE UPSTREAM REQUEST
    // --------------------------------------------------

    const method = request.method.toUpperCase();

    const upstreamHeaders = createUpstreamHeaders(
      request,
      previewUrl,
      fragment.trafficAccessToken
    );

    const requestBody =
      method === "GET" || method === "HEAD"
        ? undefined
        : await request.arrayBuffer();

    console.log(
      "[Nova0 Preview] Forwarding request:",
      {
        fragmentId,
        method,
        path: upstreamUrl.pathname,
        previewOrigin: previewUrl.origin,
        origin: upstreamHeaders.get("origin"),
        referer: upstreamHeaders.get("referer"),
        forwardedHost:
          upstreamHeaders.get("x-forwarded-host"),
      }
    );

    // --------------------------------------------------
    // 7. FETCH FROM SANDBASE
    // --------------------------------------------------

    const upstreamResponse = await fetch(
      upstreamUrl,
      {
        method,
        headers: upstreamHeaders,
        body: requestBody,
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      }
    );

    // --------------------------------------------------
    // 8. LOG UPSTREAM ERRORS
    // --------------------------------------------------

    if (!upstreamResponse.ok) {
      const errorBody = await upstreamResponse
        .clone()
        .text()
        .catch(() => "");

      console.error(
        "[Nova0 Preview] SandBase upstream error:",
        {
          fragmentId,
          method,
          path: upstreamUrl.pathname,
          status: upstreamResponse.status,
          statusText: upstreamResponse.statusText,
          body: errorBody.slice(0, 2_000),
          previewOrigin: previewUrl.origin,
          forwardedOrigin:
            upstreamHeaders.get("origin"),
          forwardedReferer:
            upstreamHeaders.get("referer"),
          forwardedHost:
            upstreamHeaders.get("x-forwarded-host"),
        }
      );
    }

    // --------------------------------------------------
    // 9. COPY RESPONSE HEADERS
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

    if (
      upstreamResponse.status === 401 ||
      upstreamResponse.status === 403
    ) {
      responseHeaders.set(
        "cache-control",
        "no-store, max-age=0"
      );
    }

    // --------------------------------------------------
    // 10. FORWARD COOKIES
    // --------------------------------------------------

    const cookieHeaders =
      upstreamResponse.headers as Headers & {
        getSetCookie?: () => string[];
      };

    const cookies =
      cookieHeaders.getSetCookie?.() ??
      (
        upstreamResponse.headers.get("set-cookie")
          ? [
              upstreamResponse.headers.get("set-cookie")!,
            ]
          : []
      );

    for (const cookie of cookies) {
      responseHeaders.append(
        "set-cookie",
        cookie.replace(
          /;\s*domain=[^;]*/i,
          ""
        )
      );
    }

    // --------------------------------------------------
    // 11. REWRITE SAME-SANDBOX REDIRECTS
    // --------------------------------------------------

    const location =
      upstreamResponse.headers.get("location");

    if (location) {
      try {
        const redirectUrl = new URL(
          location,
          upstreamUrl
        );

        if (redirectUrl.origin === upstreamUrl.origin) {
          responseHeaders.set(
            "location",
            `${previewUrl.origin}${redirectUrl.pathname}${redirectUrl.search}${redirectUrl.hash}`
          );
        }
      } catch {
        // Preserve unusual external redirects.
      }
    }

    // --------------------------------------------------
    // 12. ALLOW THE PREVIEW TO BE EMBEDDED
    // --------------------------------------------------

    responseHeaders.delete("x-frame-options");

    const contentType =
      upstreamResponse.headers.get("content-type") ?? "";
    const isHtml = /\btext\/html\b/i.test(contentType);

    const existingCsp = responseHeaders.get(
      "content-security-policy"
    );
    if (existingCsp) {
      let sanitizedCsp =
        stripFrameAncestorsCsp(existingCsp);
      if (sanitizedCsp && isHtml) {
        sanitizedCsp = allowInlineHashInCsp(
          sanitizedCsp,
          PREVIEW_HMR_GUARD_SHA256
        );
      }
      if (sanitizedCsp) {
        responseHeaders.set(
          "content-security-policy",
          sanitizedCsp
        );
      } else {
        responseHeaders.delete("content-security-policy");
      }
    }

    // Same-origin preview asset requests must be able to
    // send their preview Referer to the Next.js dev server.
    responseHeaders.set(
      "referrer-policy",
      "strict-origin-when-cross-origin"
    );

    responseHeaders.set(
      "x-robots-tag",
      "noindex, nofollow"
    );

    // Fetch decodes compressed responses.
    responseHeaders.delete("content-length");

    // --------------------------------------------------
    // 13. REWRITE ABSOLUTE SANDBOX URLS
    // --------------------------------------------------

    const hasBody =
      method !== "HEAD" &&
      upstreamResponse.status !== 204 &&
      upstreamResponse.status !== 304;

    const shouldRewriteText =
      /text\/html|text\/css|javascript|text\/x-component/i.test(
        contentType
      );

    let responseBody: BodyInit | null =
      hasBody ? upstreamResponse.body : null;

    if (hasBody && shouldRewriteText) {
      let text = await upstreamResponse.text();
      const previewWsOrigin = `${
        previewUrl.protocol === "https:" ? "wss:" : "ws:"
      }//${previewUrl.host}`;
      const upstreamWsOrigin = `wss://${upstreamUrl.host}`;

      text = text
        .split(upstreamUrl.origin)
        .join(previewUrl.origin)
        .split(upstreamWsOrigin)
        .join(previewWsOrigin);

      if (isHtml) {
        const reqIdMatch = text.match(/self\.__next_r="([^"]+)"/);
        const debugFrames = reqIdMatch
          ? await fetchSandboxReactDebugFrames(
              upstreamUrl,
              previewUrl.origin,
              fragment.trafficAccessToken,
              reqIdMatch[1]
            )
          : [];
        text = injectPreviewHmrGuard(text, debugFrames);
      }

      responseBody = text;
    }

    // --------------------------------------------------
    // 14. RETURN THE RESPONSE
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

    console.error(
      "[Nova0 Preview] Proxy failed:",
      message
    );

    return new Response(
      "Failed to load the sandbox preview.",
      { status: 502 }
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
