
import {
  MessageRole,
  MessageType,
  prisma,
} from "@/lib/db";

import { inngest } from "./client";
import { Sandbox } from "e2b";

import { PROMPT } from "@/lib/prompt";
import { createPreviewUrl } from "@/lib/preview-url";
import http from "node:http";
import https from "node:https";

// ==================================================
// SANDBOX CONNECTION CACHE
// ==================================================

type SandboxInstance = InstanceType<typeof Sandbox>;

type SandboxCacheEntry = {
  promise: Promise<SandboxInstance>;
  expiresAt: number;
};

type Nova0Global = typeof globalThis & {
  __nova0SandboxCache?: Map<
    string,
    SandboxCacheEntry
  >;
};

const nova0Global = globalThis as Nova0Global;

const sandboxCache =
  (nova0Global.__nova0SandboxCache ??=
    new Map<string, SandboxCacheEntry>());

const SANDBOX_CACHE_TTL = 55 * 60 * 1000;
const CONNECTION_FAILURE_COOLDOWN = 30 * 1000;

function rememberSandbox(
  sandbox: SandboxInstance
): void {
  const now = Date.now();

  for (const [id, entry] of sandboxCache.entries()) {
    if (entry.expiresAt <= now) {
      sandboxCache.delete(id);
    }
  }

  sandboxCache.set(sandbox.sandboxId, {
    promise: Promise.resolve(sandbox),
    expiresAt: now + SANDBOX_CACHE_TTL,
  });

  console.log("[Nova0] Cached created sandbox:", {
    sandboxId: sandbox.sandboxId,
  });
}

async function getSandboxInstance(
  sandboxId: string
): Promise<SandboxInstance> {
  const now = Date.now();
  const cached = sandboxCache.get(sandboxId);

  if (cached && cached.expiresAt > now) {
    console.log("[Nova0] Reusing cached sandbox:", {
      sandboxId,
    });

    return cached.promise;
  }

  if (cached) {
    sandboxCache.delete(sandboxId);
  }

  console.warn("[Nova0] Reconnecting to sandbox:", {
    sandboxId,
  });

  const entry: SandboxCacheEntry = {
    promise: Sandbox.connect(sandboxId, {
      requestTimeoutMs: 30_000,
      retries: 0,
    }),
    expiresAt: now + CONNECTION_FAILURE_COOLDOWN,
  };

  sandboxCache.set(sandboxId, entry);

  try {
    const connectedSandbox = await entry.promise;

    entry.expiresAt =
      Date.now() + SANDBOX_CACHE_TTL;

    return connectedSandbox;
  } catch (error) {
    entry.expiresAt =
      Date.now() + CONNECTION_FAILURE_COOLDOWN;

    console.error(
      "[Nova0] Sandbox reconnect failed:",
      error instanceof Error
        ? error.message
        : String(error)
    );

    throw error;
  }
}

// ==================================================
// TYPES
// ==================================================

type OpenRouterToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

type OpenRouterMessage =
  | {
      role: "system" | "user";
      content: string;
    }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: OpenRouterToolCall[];
    }
  | {
      role: "tool";
      content: string;
      tool_call_id: string;
      name: string;
    };

type ToolExecutionResult = {
  output: string;
  file?: {
    path: string;
    content: string;
  };
};

type PreviewFailureStage =
  | "generation"
  | "server_startup"
  | "root_page"
  | "css"
  | "javascript";

type StepToolCall = {
  id: string;
  name: string;
  arguments: string;
};

type StepInferenceResult = {
  content: string | null;
  toolCalls: StepToolCall[];
  finishReason: string | null;
};

type PreviewCheckResult =
  | {
      ok: true;
      url: string;
      trafficAccessToken: string;
      status: number;
      cssAssetsChecked: number;
      jsAssetsChecked: number;
    }
  | {
      ok: false;
      stage: PreviewFailureStage;
      error: string;
    };

// ==================================================
// LIMITS
// ==================================================

const MAX_AGENT_ITERATIONS = 22;
const MAX_TERMINAL_OUTPUT = 12_000;
const MAX_READ_FILE_CHARS = 18_000;
const MAX_WRITE_FILE_CHARS = 350_000;
const MAX_DIAGNOSTIC_CHARS = 12_000;

// ==================================================
// OPENROUTER TOOL DEFINITIONS
// ==================================================

const OPENROUTER_TOOLS = [
  {
    type: "function",
    function: {
      name: "terminal",
      description:
        "Run a necessary terminal command in the sandbox. " +
        "Use this only for inspecting files or genuinely necessary setup. " +
        "Do not run builds or start the development server.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
          },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "createOrUpdateFile",
      description:
        "Create or update exactly one file. " +
        "Always provide the complete file contents and a relative path.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
          },
          content: {
            type: "string",
          },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "readFiles",
      description:
        "Read existing project files before modifying them.",
      parameters: {
        type: "object",
        properties: {
          files: {
            type: "array",
            items: {
              type: "string",
            },
          },
        },
        required: ["files"],
        additionalProperties: false,
      },
    },
  },
] as const;

// ==================================================
// OPENROUTER API
// ==================================================

async function callOpenRouterOnce(
  apiKey: string,
  messages: OpenRouterMessage[]
): Promise<{
  retryable: boolean;
  errorMessage?: string;
  result?: StepInferenceResult;
}> {
  let response: Response;

  try {
    response = await fetch(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer":
            process.env.NEXT_PUBLIC_APP_URL ??
            "http://localhost:3000",
          "X-Title": "Nova0",
        },
        body: JSON.stringify({
          model: "openrouter/free",
          messages,
          tools: OPENROUTER_TOOLS,
          tool_choice: "auto",
          parallel_tool_calls: false,
          temperature: 0.1,
          max_tokens: 16384,
        }),
        signal: AbortSignal.timeout(60_000),
      }
    );
  } catch (error) {
    return {
      retryable: true,
      errorMessage:
        error instanceof Error
          ? error.message
          : String(error),
    };
  }

  const payload = await response
    .json()
    .catch(() => null) as {
      model?: string;
      choices?: Array<{
        finish_reason?: string | null;
        message?: {
          content?: unknown;
          tool_calls?: unknown[];
        };
      }>;
      error?: {
        message?: string;
        code?: number | string;
      };
    } | null;

  if (!response.ok) {
    const retryable =
      response.status === 429 ||
      response.status >= 500;

    return {
      retryable,
      errorMessage:
        payload?.error?.message ??
        `OpenRouter returned HTTP ${response.status}.`,
    };
  }

  const choice = payload?.choices?.[0];

  if (!choice?.message) {
    return {
      retryable: true,
      errorMessage:
        payload?.error?.message ??
        "OpenRouter returned no assistant message.",
    };
  }

  const rawMessage = choice.message;

  const content =
    typeof rawMessage.content === "string"
      ? rawMessage.content
      : rawMessage.content == null
        ? null
        : JSON.stringify(rawMessage.content);

  const toolCalls: StepToolCall[] = [];
  let hasMalformedToolCall = false;

  if (Array.isArray(rawMessage.tool_calls)) {
    for (
      let index = 0;
      index < rawMessage.tool_calls.length;
      index++
    ) {
      const rawCall = rawMessage.tool_calls[index];

      if (
        !rawCall ||
        typeof rawCall !== "object"
      ) {
        hasMalformedToolCall = true;
        continue;
      }

      const call = rawCall as {
        id?: unknown;
        function?: {
          name?: unknown;
          arguments?: unknown;
        };
      };

      const name = call.function?.name;

      if (typeof name !== "string" || !name.trim()) {
        hasMalformedToolCall = true;
        continue;
      }

      const rawArgs = call.function?.arguments;
      const serializedArgs =
        typeof rawArgs === "string"
          ? rawArgs
          : JSON.stringify(rawArgs ?? {});

      try {
        const parsedArgs = JSON.parse(serializedArgs) as Record<string, unknown>;
        if (!parsedArgs || typeof parsedArgs !== "object" || Array.isArray(parsedArgs)) {
          hasMalformedToolCall = true;
        } else if (
          name === "createOrUpdateFile" &&
          (typeof parsedArgs.path !== "string" ||
            !parsedArgs.path.trim() ||
            typeof parsedArgs.content !== "string")
        ) {
          hasMalformedToolCall = true;
        } else if (
          name === "terminal" &&
          (typeof parsedArgs.command !== "string" || !parsedArgs.command.trim())
        ) {
          hasMalformedToolCall = true;
        } else if (
          name === "readFiles" &&
          (!Array.isArray(parsedArgs.files) || parsedArgs.files.length === 0)
        ) {
          hasMalformedToolCall = true;
        }
      } catch {
        hasMalformedToolCall = true;
      }

      toolCalls.push({
        id:
          typeof call.id === "string" && call.id.trim()
            ? call.id
            : `tool-call-${index + 1}`,
        name,
        arguments: serializedArgs,
      });
    }
  }

  const finishReason = choice.finish_reason ?? null;
  if (hasMalformedToolCall) {
    return {
      retryable: true,
      errorMessage: `OpenRouter routed model (${payload?.model ?? "unknown"}) returned incomplete/malformed tool arguments.`,
    };
  }

  if (finishReason === "length" && toolCalls.length === 0 && !content?.trim()) {
    return {
      retryable: true,
      errorMessage: `OpenRouter routed model (${payload?.model ?? "unknown"}) truncated response before emitting output.`,
    };
  }

  if (payload?.model) {
    console.log("[Nova0] OpenRouter routed model:", {
      model: payload.model,
      finishReason,
      toolCallCount: toolCalls.length,
    });
  }

  return {
    retryable: false,
    result: {
      content,
      toolCalls,
      finishReason,
    },
  };
}

async function callOpenRouter(
  messages: OpenRouterMessage[]
): Promise<StepInferenceResult> {
  const apiKey = process.env.OPENROUTER_API_KEY;

  if (!apiKey) {
    throw new Error(
      "OPENROUTER_API_KEY is missing."
    );
  }

  const retryDelays = [1_000, 2_000, 3_500];
  let lastError = "OpenRouter request failed.";

  for (
    let attempt = 0;
    attempt <= retryDelays.length;
    attempt++
  ) {
    const attemptResult =
      await callOpenRouterOnce(apiKey, messages);

    if (attemptResult.result) {
      return attemptResult.result;
    }

    lastError =
      attemptResult.errorMessage ?? lastError;

    if (
      !attemptResult.retryable ||
      attempt === retryDelays.length
    ) {
      break;
    }

    console.warn(
      "[Nova0] Retrying transient OpenRouter failure:",
      {
        attempt: attempt + 1,
        error: lastError.slice(0, 300),
      }
    );

    await delay(retryDelays[attempt]);
  }

  throw new Error(lastError);
}

// ==================================================
// SAFE SANDBOX PATHS
// ==================================================

function normalizeSandboxPath(
  input: unknown
): {
  absolutePath: string;
  relativePath: string;
} {
  if (
    typeof input !== "string" ||
    !input.trim()
  ) {
    throw new Error("A valid file path is required.");
  }

  let value = input
    .trim()
    .replace(/\\/g, "/");

  const root = "/home/user/";

  if (value.startsWith(root)) {
    value = value.slice(root.length);
  } else if (value.startsWith("/")) {
    throw new Error(
      "File paths must stay inside /home/user."
    );
  }

  value = value.replace(/^\.\/+/, "");

  const segments = value
    .split("/")
    .filter(
      (segment) =>
        segment !== "" &&
        segment !== "."
    );

  if (
    segments.length === 0 ||
    segments.includes("..")
  ) {
    throw new Error("Invalid or unsafe file path.");
  }

  const relativePath = segments.join("/");

  return {
    relativePath,
    absolutePath: `${root}${relativePath}`,
  };
}

// ==================================================
// SANDBOX NEXT.CONFIG PATCH
// ==================================================

type DevOriginConfigResult = {
  configPath: string;
  changed: boolean;
};

type JsToken = {
  type: "ident" | "string" | "template" | "punct" | "other";
  value: string;
  stringValue?: string;
  start: number;
  end: number;
};

const REQUIRED_DEV_ORIGINS = [
  "preview.localhost",
  "*.preview.localhost",
] as const;

function tokenizeConfigSource(source: string): JsToken[] {
  const tokens: JsToken[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        i++;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (
        i < source.length &&
        !(source[i] === "*" && source[i + 1] === "/")
      ) {
        i++;
      }
      i += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const start = i;
      const quote = ch;
      let decoded = "";
      i++;
      while (i < source.length) {
        const cur = source[i];
        if (cur === "\\") {
          decoded += source[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (cur === quote) {
          i++;
          break;
        }
        decoded += cur;
        i++;
      }
      tokens.push({
        type: "string",
        value: source.slice(start, i),
        stringValue: decoded,
        start,
        end: i,
      });
      continue;
    }

    if (ch === "`") {
      const start = i;
      let decoded = "";
      let hasInterpolation = false;
      i++;
      while (i < source.length) {
        const cur = source[i];
        if (cur === "\\") {
          decoded += source[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (cur === "$" && source[i + 1] === "{") {
          hasInterpolation = true;
          i += 2;
          let depth = 1;
          while (i < source.length && depth > 0) {
            if (source[i] === "{") depth++;
            else if (source[i] === "}") depth--;
            i++;
          }
          continue;
        }
        if (cur === "`") {
          i++;
          break;
        }
        decoded += cur;
        i++;
      }
      tokens.push({
        type: "template",
        value: source.slice(start, i),
        ...(hasInterpolation ? {} : { stringValue: decoded }),
        start,
        end: i,
      });
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) {
        i++;
      }
      tokens.push({
        type: "ident",
        value: source.slice(start, i),
        start,
        end: i,
      });
      continue;
    }

    if (ch === "=" && next === ">") {
      tokens.push({
        type: "punct",
        value: "=>",
        start: i,
        end: i + 2,
      });
      i += 2;
      continue;
    }

    if ("{}[]():,=;.".includes(ch)) {
      tokens.push({
        type: "punct",
        value: ch,
        start: i,
        end: i + 1,
      });
      i++;
      continue;
    }

    const start = i;
    i++;
    tokens.push({
      type: "other",
      value: source.slice(start, i),
      start,
      end: i,
    });
  }

  return tokens;
}

function findMatchingToken(
  tokens: JsToken[],
  openIdx: number,
  openVal: string,
  closeVal: string
): number {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "punct" && t.value === openVal) depth++;
    else if (t.type === "punct" && t.value === closeVal) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findNextConfigObjectSpan(
  tokens: JsToken[]
): { openIdx: number; closeIdx: number } | null {
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type !== "punct" || tok.value !== "{") continue;

    const prev = tokens[i - 1];
    const prev2 = tokens[i - 2];

    const isAssignedObject =
      prev?.type === "punct" && prev.value === "=";
    const isParenthesizedArrow =
      prev?.type === "punct" &&
      prev.value === "(" &&
      prev2?.type === "punct" &&
      prev2.value === "=>";
    const isReturnObject =
      prev?.type === "ident" && prev.value === "return";
    const isExportDefaultObject =
      prev?.type === "ident" &&
      prev.value === "default" &&
      prev2?.type === "ident" &&
      prev2.value === "export";
    const isDefineConfigCall =
      prev?.type === "punct" &&
      prev.value === "(" &&
      prev2?.type === "ident" &&
      prev2.value === "defineConfig";

    if (
      isAssignedObject ||
      isParenthesizedArrow ||
      isReturnObject ||
      isExportDefaultObject ||
      isDefineConfigCall
    ) {
      const closeIdx = findMatchingToken(tokens, i, "{", "}");
      if (closeIdx !== -1) {
        return { openIdx: i, closeIdx };
      }
    }
  }

  return null;
}

function inspectConfigAllowedDevOrigins(source: string):
  | {
      kind: "already-configured";
    }
  | {
      kind: "needs-array-entries";
      openBracketEnd: number;
      closeBracketStart: number;
      missing: string[];
      hasTrailingComma: boolean;
      hasExistingItems: boolean;
    }
  | {
      kind: "needs-property";
      openBraceEnd: number;
    }
  | {
      kind: "unsupported";
      reason: string;
    } {
  const tokens = tokenizeConfigSource(source);
  const objSpan = findNextConfigObjectSpan(tokens);

  if (!objSpan) {
    return {
      kind: "unsupported",
      reason: "Could not locate NextConfig object literal.",
    };
  }

  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;

  for (let i = objSpan.openIdx; i <= objSpan.closeIdx; i++) {
    const t = tokens[i];
    if (t.type === "punct") {
      if (t.value === "{") braceDepth++;
      else if (t.value === "}") braceDepth--;
      else if (t.value === "[") bracketDepth++;
      else if (t.value === "]") bracketDepth--;
      else if (t.value === "(") parenDepth++;
      else if (t.value === ")") parenDepth--;
    }

    if (braceDepth !== 1 || bracketDepth !== 0 || parenDepth !== 0) {
      continue;
    }

    const isAllowedDevOriginsKey =
      (t.type === "ident" && t.value === "allowedDevOrigins") ||
      (t.type === "string" && t.stringValue === "allowedDevOrigins");

    if (!isAllowedDevOriginsKey) continue;

    const colon = tokens[i + 1];
    if (!colon || colon.type !== "punct" || colon.value !== ":") {
      continue;
    }

    const valueTok = tokens[i + 2];
    if (!valueTok || valueTok.type !== "punct" || valueTok.value !== "[") {
      return {
        kind: "unsupported",
        reason: "allowedDevOrigins exists but is not an array literal.",
      };
    }

    const closeBracketIdx = findMatchingToken(tokens, i + 2, "[", "]");
    if (closeBracketIdx === -1) {
      return {
        kind: "unsupported",
        reason: "Unclosed allowedDevOrigins array literal.",
      };
    }

    const innerTokens = tokens.slice(i + 3, closeBracketIdx);
    const existingEntries = innerTokens
      .filter((tok) => typeof tok.stringValue === "string")
      .map((tok) => tok.stringValue!);

    const missing = REQUIRED_DEV_ORIGINS.filter(
      (origin) => !existingEntries.includes(origin)
    );

    if (missing.length === 0) {
      return { kind: "already-configured" };
    }

    const lastInner = innerTokens[innerTokens.length - 1];
    const hasExistingItems = innerTokens.length > 0;
    const hasTrailingComma =
      lastInner?.type === "punct" && lastInner.value === ",";

    return {
      kind: "needs-array-entries",
      openBracketEnd: valueTok.end,
      closeBracketStart: tokens[closeBracketIdx].start,
      missing,
      hasTrailingComma,
      hasExistingItems,
    };
  }

  return {
    kind: "needs-property",
    openBraceEnd: tokens[objSpan.openIdx].end,
  };
}

function patchSandboxDevOriginsSource(
  source: string,
  configPath: string
): { content: string; changed: boolean } {
  const analysis = inspectConfigAllowedDevOrigins(source);

  if (analysis.kind === "already-configured") {
    return { content: source, changed: false };
  }

  if (analysis.kind === "unsupported") {
    throw new Error(
      `Cannot safely update allowedDevOrigins in ${configPath}: ${analysis.reason}`
    );
  }

  let updated: string;

  if (analysis.kind === "needs-array-entries") {
    const inner = source.slice(
      analysis.openBracketEnd,
      analysis.closeBracketStart
    );
    const trimmedInner = inner.trimEnd();
    const formattedAdditions = analysis.missing
      .map((entry) => `    ${JSON.stringify(entry)},`)
      .join("\n");

    const prefix = !analysis.hasExistingItems
      ? "\n"
      : analysis.hasTrailingComma
        ? `${trimmedInner}\n`
        : `${trimmedInner},\n`;

    updated =
      source.slice(0, analysis.openBracketEnd) +
      prefix +
      formattedAdditions +
      "\n  " +
      source.slice(analysis.closeBracketStart);
  } else {
    updated =
      source.slice(0, analysis.openBraceEnd) +
      `\n  // Allow Nova0's signed preview subdomains.\n  allowedDevOrigins: [\n    "preview.localhost",\n    "*.preview.localhost",\n  ],` +
      source.slice(analysis.openBraceEnd);
  }

  if (updated === source) {
    return { content: source, changed: false };
  }

  const verify = inspectConfigAllowedDevOrigins(updated);
  if (verify.kind !== "already-configured") {
    throw new Error(
      `Patched Next.js config verification failed for ${configPath}.`
    );
  }

  return { content: updated, changed: true };
}

/**
 * The Nova0 parent's next.config.ts does not configure the
 * separate Next.js application running inside SandBase.
 *
 * Add preview-host allowance to the sandbox's own config.
 * Preserve all other existing configuration idempotently.
 */
async function ensureSandboxDevOrigins(
  sandbox: SandboxInstance
): Promise<DevOriginConfigResult> {
  const candidates = [
    "/home/user/next.config.ts",
    "/home/user/next.config.mjs",
    "/home/user/next.config.js",
    "/home/user/next.config.cjs",
  ];

  let configPath: string | null = null;
  let configContent: string | null = null;

  for (const candidate of candidates) {
    try {
      configContent = await sandbox.files.read(candidate);
      configPath = candidate;
      break;
    } catch {
      // Try the next supported config filename.
    }
  }

  // No config file exists. Create a minimal one.
  if (!configPath || configContent === null) {
    const newPath = "/home/user/next.config.ts";

    const newContent = `import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: [
    "preview.localhost",
    "*.preview.localhost",
  ],
};

export default nextConfig;
`;

    await sandbox.files.write(newPath, newContent);

    console.log(
      "[Nova0] Created sandbox Next.js config with preview origins."
    );

    return {
      configPath: newPath,
      changed: true,
    };
  }

  const patched = patchSandboxDevOriginsSource(
    configContent,
    configPath
  );

  if (!patched.changed) {
    return {
      configPath,
      changed: false,
    };
  }

  const loader = configPath.endsWith(".ts") ? "ts" : "js";
  const b64 = Buffer.from(patched.content, "utf8").toString("base64");
  const checkCmd =
    `bun -e "const src = Buffer.from('${b64}', 'base64').toString('utf8'); ` +
    `new Bun.Transpiler({ loader: '${loader}' }).transformSync(src); ` +
    `console.log('CONFIG_SYNTAX_OK');"`;

  const syntaxCheck = await sandbox.commands.run(checkCmd, {
    cwd: "/home/user",
    timeoutMs: 10_000,
  });

  if (!syntaxCheck.stdout.includes("CONFIG_SYNTAX_OK")) {
    throw new Error(
      `Generated config failed syntax validation for ${configPath}: ${syntaxCheck.stderr || syntaxCheck.stdout}`
    );
  }

  await sandbox.files.write(configPath, patched.content);

  console.log("[Nova0] Updated sandbox Next.js config:", {
    configPath,
  });

  return {
    configPath,
    changed: true,
  };
}

// ==================================================
// START / RESTART SANDBOX NEXT.JS
// ==================================================

async function runSandboxBunScript(
  sandbox: SandboxInstance,
  scriptName: string,
  scriptSource: string,
  timeoutMs = 15_000
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const b64 = Buffer.from(scriptSource, "utf8").toString("base64");
  const scriptPath = `/tmp/${scriptName}.mjs`;
  const cmd =
    `echo '${b64}' | base64 -d > ${scriptPath} && ` +
    `bun ${scriptPath}; EXIT=$?; rm -f ${scriptPath}; exit $EXIT`;

  return sandbox.commands.run(cmd, {
    cwd: "/home/user",
    timeoutMs,
  });
}

async function stopSandboxNext(
  sandbox: SandboxInstance
): Promise<{ stoppedPids: number[] }> {
  try {
    const runningCmds = await sandbox.commands.list({
      requestTimeoutMs: 10_000,
    });
    for (const proc of runningCmds) {
      const fullCmd = [proc.cmd, ...(proc.args ?? [])].join(" ");
      if (
        fullCmd.includes("next dev") ||
        fullCmd.includes("run dev") ||
        fullCmd.includes("start-server.js")
      ) {
        await sandbox.commands.kill(proc.pid).catch(() => false);
      }
    }
  } catch {
    // Continue with direct /proc cleanup inside the sandbox.
  }

  const stopScript = `
import fs from "node:fs";

const myPid = process.pid;
const myPpid = process.ppid;
const ancestors = new Set([myPid, myPpid]);
let cur = myPpid;

for (let i = 0; i < 12; i++) {
  try {
    const stat = fs.readFileSync("/proc/" + cur + "/stat", "utf8");
    const rparen = stat.lastIndexOf(")");
    const fields = stat.slice(rparen + 2).split(" ");
    const ppid = Number(fields[1]);
    if (!Number.isFinite(ppid) || ppid <= 1 || ancestors.has(ppid)) break;
    ancestors.add(ppid);
    cur = ppid;
  } catch {
    break;
  }
}

const listenInodes = new Set();
for (const tcpFile of ["/proc/net/tcp", "/proc/net/tcp6"]) {
  try {
    const lines = fs.readFileSync(tcpFile, "utf8").split("\\n").slice(1);
    for (const line of lines) {
      const cols = line.trim().split(/\\s+/);
      if (cols.length < 10) continue;
      const local = cols[1] || "";
      const state = cols[3] || "";
      const inode = cols[9] || "";
      if (state === "0A" && local.endsWith(":0BB8") && inode) {
        listenInodes.add(inode);
      }
    }
  } catch {}
}

const targets = new Set();
for (const entry of fs.readdirSync("/proc")) {
  if (!/^\\d+$/.test(entry)) continue;
  const pid = Number(entry);
  if (pid <= 1 || ancestors.has(pid)) continue;

  let argv = [];
  try {
    const raw = fs.readFileSync("/proc/" + entry + "/cmdline");
    argv = raw.toString("utf8").split("\\0").filter(Boolean);
  } catch {
    continue;
  }
  if (argv.length === 0) continue;

  const exe = argv[0] || "";
  const joined = argv.join(" ");
  let isNextProcess = false;

  if (
    exe !== "/bin/bash" &&
    exe !== "bash" &&
    exe !== "/bin/sh" &&
    exe !== "sh"
  ) {
    if (
      joined.includes("node_modules/.bin/next") ||
      joined.includes("next/dist/server/lib/start-server.js") ||
      joined.includes("pool_entry-[turbopack-node]") ||
      /(?:^|\\/)next-server$/.test(exe) ||
      (/(?:^|\\/)bun$/.test(exe) &&
        argv.includes("run") &&
        argv.includes("dev"))
    ) {
      isNextProcess = true;
    }
  }

  let holdsPort3000 = false;
  if (listenInodes.size > 0) {
    try {
      for (const fd of fs.readdirSync("/proc/" + entry + "/fd")) {
        try {
          const link = fs.readlinkSync("/proc/" + entry + "/fd/" + fd);
          const m = link.match(/^socket:\\[(\\d+)\\]$/);
          if (m && listenInodes.has(m[1])) {
            holdsPort3000 = true;
            break;
          }
        } catch {}
      }
    } catch {}
  }

  if (isNextProcess || holdsPort3000) {
    targets.add(pid);
  }
}

console.log("STOP_TARGETS=" + JSON.stringify([...targets]));

for (const pid of targets) {
  try {
    process.kill(pid, "SIGTERM");
  } catch {}
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const deadline = Date.now() + 2500;
while (Date.now() < deadline && [...targets].some(isAlive)) {
  await sleep(100);
}

for (const pid of targets) {
  if (isAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}

await sleep(200);
try { fs.rmSync("/home/user/.next/dev/lock", { force: true }); } catch {}
try { fs.rmSync("/tmp/nova0-next.pid", { force: true }); } catch {}

const remaining = [...targets].filter(isAlive);
console.log("STOP_REMAINING=" + JSON.stringify(remaining));
if (remaining.length > 0) {
  process.exit(1);
}
`;

  const res = await runSandboxBunScript(
    sandbox,
    "nova0-stop-next",
    stopScript,
    15_000
  );

  const match = res.stdout.match(/STOP_TARGETS=(\[[^\]]*\])/);
  const stoppedPids: number[] = match
    ? (JSON.parse(match[1]) as number[])
    : [];

  console.log("[Nova0 Preview] Stopped sandbox Next.js processes:", {
    stoppedPids,
  });

  return { stoppedPids };
}

async function startSandboxNext(
  sandbox: SandboxInstance
): Promise<{ pid: number }> {
  const startScript = `
import fs from "node:fs";
import { spawn } from "node:child_process";

const logFd = fs.openSync("/tmp/nova0-next.log", "w");
const child = spawn(
  "bun",
  ["--bun", "run", "dev", "--turbo", "--hostname", "0.0.0.0"],
  {
    cwd: "/home/user",
    detached: true,
    stdio: ["ignore", logFd, logFd],
  }
);

if (!child.pid) {
  throw new Error("Failed to spawn detached Next.js dev process.");
}

fs.writeFileSync("/tmp/nova0-next.pid", String(child.pid) + "\\n");
child.unref();
console.log("STARTED_PID=" + child.pid);
`;

  const res = await runSandboxBunScript(
    sandbox,
    "nova0-start-next",
    startScript,
    10_000
  );

  const match = res.stdout.match(/STARTED_PID=(\d+)/);
  if (!match) {
    throw new Error(
      `Failed to start detached Next.js server: ${res.stderr || res.stdout}`
    );
  }

  const pid = Number(match[1]);
  console.log("[Nova0 Preview] Started detached Next.js server:", { pid });
  return { pid };
}

async function waitForSandboxHttpReady(
  sandbox: SandboxInstance
): Promise<{ pidCount: number; status: number }> {
  const waitScript = `
import fs from "node:fs";

const deadline = Date.now() + 60_000;
let lastErr = "";

function countNextServers() {
  let count = 0;
  for (const entry of fs.readdirSync("/proc")) {
    if (!/^\\d+$/.test(entry)) continue;
    try {
      const raw = fs.readFileSync("/proc/" + entry + "/cmdline");
      const joined = raw.toString("utf8").replace(/\\0/g, " ");
      if (joined.includes("next/dist/server/lib/start-server.js")) {
        count++;
      }
    } catch {}
  }
  return count;
}

while (Date.now() < deadline) {
  try {
    const res = await fetch("http://127.0.0.1:3000/", {
      method: "GET",
      signal: AbortSignal.timeout(2_500),
    });
    const pidCount = countNextServers();
    console.log("HTTP_READY=" + JSON.stringify({ status: res.status, pidCount }));
    process.exit(0);
  } catch (err) {
    lastErr = err instanceof Error ? err.message : String(err);
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
}

console.log("HTTP_NOT_READY=" + lastErr);
process.exit(1);
`;

  try {
    const res = await runSandboxBunScript(
      sandbox,
      "nova0-wait-next",
      waitScript,
      70_000
    );

    const match = res.stdout.match(/HTTP_READY=(\{[^\n]+\})/);
    if (!match) {
      const logs = await readSandboxNextLogs(sandbox);
      throw new Error(
        ["Next.js server did not pass HTTP readiness.", logs]
          .filter(Boolean)
          .join("\n")
      );
    }

    return JSON.parse(match[1]) as {
      pidCount: number;
      status: number;
    };
  } catch (error) {
    const logs = await readSandboxNextLogs(sandbox);
    throw new Error(
      [
        error instanceof Error ? error.message : String(error),
        logs ? `Sandbox Next.js log:\n${logs}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    );
  }
}

async function restartSandboxNext(
  sandbox: SandboxInstance
): Promise<{ stoppedPids: number[]; startedPid: number; httpStatus: number }> {
  const { stoppedPids } = await stopSandboxNext(sandbox);
  const { pid: startedPid } = await startSandboxNext(sandbox);
  const readiness = await waitForSandboxHttpReady(sandbox);

  if (readiness.pidCount > 1) {
    console.warn("[Nova0 Preview] Duplicate start-server processes detected after restart:", {
      pidCount: readiness.pidCount,
    });
  }

  console.log("[Nova0 Preview] Restarted sandbox Next.js cleanly:", {
    stoppedPids,
    startedPid,
    httpStatus: readiness.status,
    pidCount: readiness.pidCount,
  });

  return {
    stoppedPids,
    startedPid,
    httpStatus: readiness.status,
  };
}

async function readSandboxNextLogs(
  sandbox: SandboxInstance
): Promise<string> {
  try {
    const result = await sandbox.commands.run(
      "tail -n 120 /tmp/nova0-next.log 2>/dev/null || true",
      {
        cwd: "/home/user",
        timeoutMs: 5_000,
      }
    );

    return [
      result.stdout,
      result.stderr,
    ]
      .filter(Boolean)
      .join("\n")
      .slice(-MAX_DIAGNOSTIC_CHARS);
  } catch (error) {
    return (
      error instanceof Error
        ? error.message
        : String(error)
    );
  }
}

// ==================================================
// SERVER PORT READINESS
// ==================================================

async function ensureSandboxServerReady(
  sandbox: SandboxInstance
): Promise<void> {
  const probeScript = `
try {
  const res = await fetch("http://127.0.0.1:3000/", {
    method: "HEAD",
    signal: AbortSignal.timeout(2_000),
  });
  console.log("LOCAL_HTTP_OK=" + res.status);
} catch {
  console.log("LOCAL_HTTP_DOWN");
}
`;

  const probe = await runSandboxBunScript(
    sandbox,
    "nova0-probe-next",
    probeScript,
    8_000
  );

  if (probe.stdout.includes("LOCAL_HTTP_OK=")) {
    console.log(
      "[Nova0 Preview] Existing Next.js server is healthy on port 3000."
    );
    return;
  }

  console.log(
    "[Nova0 Preview] Port 3000 is not serving HTTP. Starting Next.js..."
  );

  await stopSandboxNext(sandbox);
  await startSandboxNext(sandbox);
  await waitForSandboxHttpReady(sandbox);
}

// ==================================================
// PREVIEW + CSS + JS ASSET VERIFICATION
// ==================================================

async function verifySandboxPreview(
  sandbox: SandboxInstance,
  fallbackTrafficToken: string,
  overrideProbeOrigin?: string
): Promise<PreviewCheckResult> {
  let currentStage: PreviewFailureStage = "root_page";

  try {
    const trafficAccessToken =
      sandbox.trafficAccessToken || fallbackTrafficToken;

    if (!trafficAccessToken) {
      return {
        ok: false,
        stage: "server_startup",
        error: "SandBase traffic access token is unavailable.",
      };
    }

    const sandboxUrl = new URL(
      `https://${sandbox.getHost(3000)}`
    );

    const previewBaseValue =
      process.env.PREVIEW_BASE_URL;

    if (!previewBaseValue && !overrideProbeOrigin) {
      throw new Error(
        "PREVIEW_BASE_URL is missing."
      );
    }

    let probeOrigin: URL;
    if (overrideProbeOrigin) {
      probeOrigin = new URL(overrideProbeOrigin);
    } else {
      const previewBase = new URL(previewBaseValue!);
      probeOrigin = new URL(previewBase.origin);
      probeOrigin.hostname =
        `nova0-check.${previewBase.hostname}`;
      probeOrigin.pathname = "/";
      probeOrigin.search = "";
      probeOrigin.hash = "";
    }

    const probeHeaders = new Headers({
      "e2b-traffic-access-token":
        trafficAccessToken,
      origin: probeOrigin.origin,
      referer: `${probeOrigin.origin}/`,
      "x-forwarded-host": probeOrigin.host,
      "x-forwarded-proto":
        probeOrigin.protocol.replace(":", ""),
      "x-forwarded-port":
        probeOrigin.port ||
        (probeOrigin.protocol === "https:"
          ? "443"
          : "80"),
    });

    console.log(
      "[Nova0 Preview] Testing the sandbox with preview-origin headers:",
      {
        sandboxHost: sandboxUrl.hostname,
        origin: probeOrigin.origin,
        forwardedHost: probeOrigin.host,
      }
    );

    // ----------------------------------------------
    // 1. CHECK ROOT PAGE
    // ----------------------------------------------

    currentStage = "root_page";

    const rootResponse = await fetch(
      sandboxUrl,
      {
        method: "GET",
        headers: probeHeaders,
        cache: "no-store",
        redirect: "follow",
        signal: AbortSignal.timeout(20_000),
      }
    );

    const rootHtml = await rootResponse
      .text()
      .catch(() => "");

    if (!rootResponse.ok) {
      const logs =
        await readSandboxNextLogs(sandbox);

      return {
        ok: false,
        stage:
          rootResponse.status === 502 ||
          rootResponse.status === 503
            ? "server_startup"
            : "root_page",
        error: [
          `SandBase Next.js returned HTTP ${rootResponse.status} ${rootResponse.statusText}.`,
          "Response body:",
          rootHtml.slice(0, MAX_DIAGNOSTIC_CHARS),
          "Sandbox Next.js log:",
          logs || "(No /tmp/nova0-next.log output was available.)",
        ].join("\n"),
      };
    }

    const lowerHtml = rootHtml.toLowerCase();
    const isNextAppHtml =
      lowerHtml.includes("<html") &&
      (rootHtml.includes("/_next/") ||
        lowerHtml.includes("<body"));

    if (!isNextAppHtml) {
      return {
        ok: false,
        stage: "root_page",
        error: `Sandbox returned unexpected HTML body (len=${rootHtml.length}).`,
      };
    }

    const hasNextErrorOverlay =
      rootHtml.includes("Application error:") ||
      rootHtml.includes("Unhandled Runtime Error") ||
      rootHtml.includes("Build Error");

    if (hasNextErrorOverlay) {
      const logs =
        await readSandboxNextLogs(sandbox);

      return {
        ok: false,
        stage: "root_page",
        error: [
          "Next.js rendered an error page or overlay on GET /.",
          rootHtml.slice(0, 2_500),
          "Sandbox Next.js log:",
          logs || "(No /tmp/nova0-next.log output was available.)",
        ].join("\n"),
      };
    }

    // ----------------------------------------------
    // 2. EXTRACT AND VERIFY CSS STYLESHEETS
    // ----------------------------------------------

    currentStage = "css";

    const cssPaths = new Set<string>();

    const cssPattern =
      /<link\b[^>]*\bhref=["']([^"']+\.css(?:\?[^"']*)?)["'][^>]*>/gi;

    for (
      let match = cssPattern.exec(rootHtml);
      match;
      match = cssPattern.exec(rootHtml)
    ) {
      cssPaths.add(match[1]);
    }

    if (cssPaths.size === 0 && !/<style\b/i.test(rootHtml)) {
      return {
        ok: false,
        stage: "css",
        error:
          "No CSS stylesheet links or inline styles were emitted by Next.js on GET /.",
      };
    }

    let cssAssetsChecked = 0;

    for (const cssPath of [...cssPaths].slice(0, 8)) {
      const cssUrl = new URL(cssPath, sandboxUrl);

      const cssResponse = await fetch(cssUrl, {
        method: "GET",
        headers: probeHeaders,
        cache: "no-store",
        redirect: "follow",
        signal: AbortSignal.timeout(15_000),
      });

      const cssContentType =
        cssResponse.headers.get("content-type") ?? "";
      const cssBody = await cssResponse.text().catch(() => "");

      if (
        !cssResponse.ok ||
        !/text\/css/i.test(cssContentType) ||
        cssBody.trim().length === 0 ||
        /^\s*(?:<!doctype|<html|unauthorized)/i.test(cssBody)
      ) {
        const logs =
          await readSandboxNextLogs(sandbox);

        return {
          ok: false,
          stage: "css",
          error: [
            `Next.js returned HTTP ${cssResponse.status} (${cssContentType}) for a CSS asset.`,
            `Asset: ${cssUrl.pathname}`,
            `Origin sent: ${probeOrigin.origin}`,
            `Referer sent: ${probeOrigin.origin}/`,
            `Forwarded host: ${probeOrigin.host}`,
            `Response: ${cssBody.slice(0, 2_000)}`,
            "Sandbox Next.js log:",
            logs || "(No /tmp/nova0-next.log output was available.)",
            "The sandbox's allowedDevOrigins configuration may not have been loaded.",
          ].join("\n"),
        };
      }

      cssAssetsChecked += 1;
    }

    // ----------------------------------------------
    // 3. EXTRACT AND VERIFY JAVASCRIPT CHUNKS
    // ----------------------------------------------

    currentStage = "javascript";

    const jsPaths = new Set<string>();
    const jsPattern =
      /<(?:script|link)\b[^>]*\b(?:src|href)=["']([^"']*\/_next\/static\/[^"']+\.m?js(?:\?[^"']*)?)["'][^>]*>/gi;

    for (
      let match = jsPattern.exec(rootHtml);
      match;
      match = jsPattern.exec(rootHtml)
    ) {
      jsPaths.add(match[1]);
    }

    if (jsPaths.size === 0) {
      return {
        ok: false,
        stage: "javascript",
        error: "No Next.js client JavaScript chunks were found in root HTML.",
      };
    }

    let jsAssetsChecked = 0;

    for (const jsPath of [...jsPaths].slice(0, 8)) {
      const jsUrl = new URL(jsPath, sandboxUrl);

      const jsResponse = await fetch(jsUrl, {
        method: "GET",
        headers: probeHeaders,
        cache: "no-store",
        redirect: "follow",
        signal: AbortSignal.timeout(15_000),
      });

      const jsContentType =
        jsResponse.headers.get("content-type") ?? "";
      const jsBody = await jsResponse.text().catch(() => "");

      if (
        !jsResponse.ok ||
        !/javascript|ecmascript/i.test(jsContentType) ||
        jsBody.trim().length === 0 ||
        /^\s*(?:<!doctype|<html|unauthorized)/i.test(jsBody)
      ) {
        const logs =
          await readSandboxNextLogs(sandbox);

        return {
          ok: false,
          stage: "javascript",
          error: [
            `Next.js returned HTTP ${jsResponse.status} (${jsContentType}) for a JS chunk.`,
            `Asset: ${jsUrl.pathname}`,
            `Origin sent: ${probeOrigin.origin}`,
            `Response: ${jsBody.slice(0, 2_000)}`,
            "Sandbox Next.js log:",
            logs || "(No /tmp/nova0-next.log output was available.)",
          ].join("\n"),
        };
      }

      jsAssetsChecked += 1;
    }

    console.log(
      "[Nova0 Preview] Preview, CSS, and JS verification passed:",
      {
        sandboxHost: sandboxUrl.hostname,
        rootStatus: rootResponse.status,
        cssAssetsChecked,
        jsAssetsChecked,
      }
    );

    return {
      ok: true,
      url: sandboxUrl.toString(),
      trafficAccessToken,
      status: rootResponse.status,
      cssAssetsChecked,
      jsAssetsChecked,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : String(error);

    console.error(
      "[Nova0 Preview] Preview verification failed:",
      {
        stage: currentStage,
        error: message.slice(0, MAX_DIAGNOSTIC_CHARS),
      }
    );

    return {
      ok: false,
      stage: currentStage,
      error: message.slice(0, MAX_DIAGNOSTIC_CHARS),
    };
  }
}

// ==================================================
// OPENROUTER TOOL EXECUTION
// ==================================================

async function runTerminal(
  sandbox: SandboxInstance,
  args: Record<string, unknown>
): Promise<ToolExecutionResult> {
  const command =
    typeof args.command === "string"
      ? args.command.trim()
      : "";

  if (!command) {
    return {
      output: "Error: command is required.",
    };
  }

  const normalized = command
    .replace(/\s+/g, " ")
    .toLowerCase();

  const blockedCommands = [
    /(?:^|[;&|]\s*)(?:bunx|npx|bun|npm|pnpm)?\s*tsc(?:\.js)?\b/,
    /(?:^|[;&|]\s*)(?:bunx|npx)?\s*next\s+build\b/,
    /(?:^|[;&|]\s*)(?:npm|pnpm|bun)\s+run\s+(?:build|typecheck|type-check)\b/,
    /(?:^|[;&|]\s*)(?:next|npm|pnpm|bun)\s+(?:run\s+)?dev\b/,
    /(?:^|[;&|]\s*)(?:curl|wget)\b.*(?:localhost|127\.0\.0\.1).*3000/,
    /(?:^|[;&|]\s*)(?:sudo\s+)?(?:shutdown|reboot|poweroff)\b/,
  ];

  if (
    blockedCommands.some((pattern) =>
      pattern.test(normalized)
    )
  ) {
    return {
      output:
        "Command blocked. Nova0 controls Next.js preview startup and verification. " +
        "Do not run builds or start the development server.",
    };
  }

  const buffers = {
    stdout: "",
    stderr: "",
  };

  try {
    const result = await sandbox.commands.run(
      command,
      {
        cwd: "/home/user",
        timeoutMs: 30_000,

        onStdout(data) {
          const remaining =
            MAX_TERMINAL_OUTPUT -
            buffers.stdout.length;

          if (remaining > 0) {
            buffers.stdout += data.slice(
              0,
              remaining
            );
          }
        },

        onStderr(data) {
          const remaining =
            MAX_TERMINAL_OUTPUT -
            buffers.stderr.length;

          if (remaining > 0) {
            buffers.stderr += data.slice(
              0,
              remaining
            );
          }
        },
      }
    );

    const output = [
      buffers.stdout || result.stdout || "",
      buffers.stderr || result.stderr || "",
    ]
      .filter(Boolean)
      .join("\n");

    return {
      output:
        output.slice(0, MAX_TERMINAL_OUTPUT) ||
        "Command completed successfully.",
    };
  } catch (error) {
    return {
      output: [
        `Command failed: ${
          error instanceof Error
            ? error.message
            : String(error)
        }`,
        buffers.stdout,
        buffers.stderr,
      ]
        .filter(Boolean)
        .join("\n")
        .slice(0, MAX_TERMINAL_OUTPUT),
    };
  }
}

async function writeSandboxFile(
  sandbox: SandboxInstance,
  args: Record<string, unknown>
): Promise<ToolExecutionResult> {
  try {
    const {
      absolutePath,
      relativePath,
    } = normalizeSandboxPath(args.path);

    if (typeof args.content !== "string") {
      return {
        output: "Error: file content must be a string.",
      };
    }

    const content = args.content;

    if (content.length > MAX_WRITE_FILE_CHARS) {
      return {
        output:
          `File is too large. Maximum allowed length is ${MAX_WRITE_FILE_CHARS} characters.`,
      };
    }

    await sandbox.files.write(
      absolutePath,
      content
    );

    const transpilerLoader =
      relativePath.endsWith(".tsx")
        ? "tsx"
        : relativePath.endsWith(".ts")
          ? "ts"
          : relativePath.endsWith(".jsx")
            ? "jsx"
            : relativePath.endsWith(".js")
              ? "js"
              : null;

    let syntaxWarning = "";
    if (transpilerLoader) {
      const checkScript = `
const src = await Bun.file(${JSON.stringify(absolutePath)}).text();
try {
  new Bun.Transpiler({ loader: ${JSON.stringify(transpilerLoader)} }).transformSync(src);
  console.log("SYNTAX_OK");
} catch (err) {
  console.log("SYNTAX_ERR=" + (err && typeof err === "object" && "message" in err ? err.message : String(err)));
}
`;
      try {
        const syntaxRes = await runSandboxBunScript(
          sandbox,
          "nova0-syntax-check",
          checkScript,
          8_000
        );
        const errMatch = syntaxRes.stdout.match(/SYNTAX_ERR=([\s\S]+)/);
        if (errMatch?.[1]) {
          syntaxWarning = errMatch[1].trim();
        } else if (!syntaxRes.stdout.includes("SYNTAX_OK")) {
          syntaxWarning = (syntaxRes.stderr || syntaxRes.stdout).trim();
        }
      } catch (syntaxErr) {
        const resErr = syntaxErr as { stderr?: string; stdout?: string; message?: string };
        syntaxWarning =
          resErr.stderr ||
          resErr.stdout ||
          (syntaxErr instanceof Error ? syntaxErr.message : String(syntaxErr));
      }
    }

    console.log("[Nova0] File written:", {
      path: relativePath,
      characters: content.length,
      hasSyntaxWarning: Boolean(syntaxWarning),
    });

    if (syntaxWarning) {
      return {
        output: [
          `Wrote ${relativePath}, BUT syntax error detected:`,
          syntaxWarning.slice(0, 1_500),
          `Fix this syntax error in ${relativePath} immediately with createOrUpdateFile.`,
        ].join("\n"),
        file: {
          path: relativePath,
          content,
        },
      };
    }

    return {
      output:
        `Successfully created or updated ${relativePath}.`,
      file: {
        path: relativePath,
        content,
      },
    };
  } catch (error) {
    return {
      output:
        `File write failed: ${
          error instanceof Error
            ? error.message
            : String(error)
        }`,
    };
  }
}

async function readSandboxFiles(
  sandbox: SandboxInstance,
  args: Record<string, unknown>
): Promise<ToolExecutionResult> {
  if (!Array.isArray(args.files)) {
    return {
      output: "Error: files must be an array.",
    };
  }

  if (args.files.length === 0) {
    return {
      output:
        "Error: provide at least one file path.",
    };
  }

  const contents: Array<{
    path: string;
    content: string;
  }> = [];

  for (const filePath of args.files.slice(0, 10)) {
    try {
      const {
        absolutePath,
        relativePath,
      } = normalizeSandboxPath(filePath);

      const content =
        await sandbox.files.read(absolutePath);

      contents.push({
        path: relativePath,
        content: content.slice(
          0,
          MAX_READ_FILE_CHARS
        ),
      });
    } catch (error) {
      contents.push({
        path: String(filePath),
        content:
          `Unable to read file: ${
            error instanceof Error
              ? error.message
              : String(error)
          }`,
      });
    }
  }

  return {
    output: JSON.stringify(contents),
  };
}

async function executeSandboxTool(
  sandbox: SandboxInstance,
  name: string,
  args: Record<string, unknown>
): Promise<ToolExecutionResult> {
  switch (name) {
    case "terminal":
      return runTerminal(sandbox, args);

    case "createOrUpdateFile":
      return writeSandboxFile(sandbox, args);

    case "readFiles":
      return readSandboxFiles(sandbox, args);

    default:
      return {
        output: `Unknown tool: ${name}`,
      };
  }
}

// ==================================================
// AGENT HELPERS
// ==================================================

function extractTaskSummary(
  content: string | null
): string {
  if (!content) return "";

  const match = content.match(
    /<task_summary>([\s\S]*?)<\/task_summary>/i
  );

  return match?.[1]?.trim() ?? "";
}

function createProjectTitle(
  value: string
): string {
  const words = value
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3);

  if (words.length === 0) {
    return "New Project";
  }

  return words
    .map(
      (word) =>
        word.charAt(0).toUpperCase() +
        word.slice(1)
    )
    .join(" ")
    .slice(0, 80);
}

const delay = (ms: number) =>
  new Promise<void>((resolve) =>
    setTimeout(resolve, ms)
  );

// ==================================================
// SIMPLE TEST INNGEST FUNCTION
// ==================================================

export const processTask = inngest.createFunction(
  {
    id: "process-task",
    triggers: {
      event: "app/task.created",
    },
  },

  async ({ event, step }) => {
    const result = await step.run(
      "handle-task",
      async () => ({
        processed: true,
        id: event.data.id,
      })
    );

    await step.sleep("pause", "1s");

    return {
      message: `Task ${event.data.id} complete`,
      result,
    };
  }
);

// ==================================================
// MAIN AI CODING FUNCTION
// ==================================================

export const codeAgentFunction = inngest.createFunction(
  {
    id: "code-agent",
    concurrency: {
      limit: 1,
      key: "event.data.projectId",
    },
    triggers: {
      event: "code-agent/run",
    },
  },

  async ({ event, step }) => {
    // --------------------------------------------------
    // 1. CREATE OR REUSE PROJECT SANDBOX
    // --------------------------------------------------

    const sandboxId = await step.run(
      "nova0-v4-get-sandbox-id",
      async () => {
        const previousMessagesWithFragments =
          await prisma.orm.public.Message
            .where({ projectId: event.data.projectId })
            .include("fragments")
            .orderBy((message) => message.createdAt.desc())
            .all();

        const latestWithFragment =
          previousMessagesWithFragments.find(
            (m) =>
              m.fragments &&
              typeof m.fragments.files === "object" &&
              m.fragments.files !== null
          );

        const latestFragment = latestWithFragment?.fragments ?? null;

        // Reuse the project's existing sandbox when it is still alive.
        if (latestFragment?.sandboxUrl) {
          try {
            const hostMatch = new URL(latestFragment.sandboxUrl).hostname.match(
              /^3000-([a-z0-9-]+)\.sandbox\.sandbase\.ai$/i
            );
            if (hostMatch?.[1]) {
              const existingSandbox = await Sandbox.connect(hostMatch[1], {
                requestTimeoutMs: 20_000,
                retries: 0,
              });
              await existingSandbox.files.read("/home/user/package.json");
              rememberSandbox(existingSandbox);
              console.log("[Nova0] Reconnected existing project sandbox:", {
                sandboxId: existingSandbox.sandboxId,
              });
              return existingSandbox.sandboxId;
            }
          } catch {
            // Fall through to creating a fresh sandbox and restoring files.
          }
        }

        const createdSandbox =
          await Sandbox.create(
            "tpl_28f3dedbac884b6bae423cb27e1379de",
            {
              timeoutMs: 60 * 60 * 1000,
              requestTimeoutMs: 30_000,
              retries: 0,
            }
          );

        rememberSandbox(createdSandbox);

        if (
          latestFragment?.files &&
          typeof latestFragment.files === "object" &&
          !Array.isArray(latestFragment.files)
        ) {
          const priorFiles = latestFragment.files as Record<string, unknown>;
          let restoredCount = 0;

          for (const [rawPath, rawContent] of Object.entries(priorFiles)) {
            if (typeof rawContent !== "string") continue;
            try {
              const { absolutePath } = normalizeSandboxPath(rawPath);
              await createdSandbox.files.write(absolutePath, rawContent);
              restoredCount++;
            } catch {
              // Skip invalid paths while restoring previous project snapshot.
            }
          }

          if (restoredCount > 0) {
            console.log("[Nova0] Restored previous fragment files into fresh sandbox:", {
              sandboxId: createdSandbox.sandboxId,
              restoredCount,
            });
          }
        }

        console.log("[Nova0] Sandbox created:", {
          sandboxId: createdSandbox.sandboxId,
          hasTrafficAccessToken: Boolean(
            createdSandbox.trafficAccessToken
          ),
        });

        return createdSandbox.sandboxId;
      }
    );

    const sandbox =
      await getSandboxInstance(sandboxId);

    const initialToken =
      sandbox.trafficAccessToken;

    if (!initialToken) {
      throw new Error(
        "SandBase did not return a traffic access token."
      );
    }

    const fallbackToken: string = initialToken;

    console.log("[Nova0] Sandbox ready:", {
      sandboxId,
      hasTrafficAccessToken: true,
    });

    // --------------------------------------------------
    // 2. CONFIGURE THE SANDBOX'S OWN NEXT.CONFIG
    // --------------------------------------------------

    const devOriginConfig = await step.run(
      "nova0-v4-configure-sandbox-dev-origin",
      async () =>
        ensureSandboxDevOrigins(sandbox)
    );

    console.log(
      "[Nova0] Sandbox Next.js origin config:",
      devOriginConfig
    );

    // Next.js loads next.config at startup.
    // Restart safely only when the config file actually changed.
    if (devOriginConfig.changed) {
      await step.run(
        "nova0-v4-restart-sandbox-next",
        async () => {
          const restarted =
            await restartSandboxNext(sandbox);

          return {
            restarted: true,
            configPath: devOriginConfig.configPath,
            ...restarted,
          };
        }
      );
    }

    // --------------------------------------------------
    // 3. LOAD PREVIOUS CONVERSATION MESSAGES & FILES
    // --------------------------------------------------

    const conversationState = await step.run(
      "nova0-v4-get-previous-messages",
      async () => {
        const previousMessagesWithFragments =
          await prisma.orm.public.Message
            .where({
              projectId: event.data.projectId,
            })
            .include("fragments")
            .orderBy((message) =>
              message.createdAt.asc()
            )
            .all();

        const chatHistory = previousMessagesWithFragments
          .slice(-8)
          .map((message) => ({
            role:
              message.role === MessageRole.ASSISTANT
                ? ("assistant" as const)
                : ("user" as const),
            content: message.content.slice(0, 12_000),
          }));

        let baselineFiles: Record<string, string> = {};
        for (
          let idx = previousMessagesWithFragments.length - 1;
          idx >= 0;
          idx--
        ) {
          const fragFiles =
            previousMessagesWithFragments[idx].fragments?.files;
          if (
            fragFiles &&
            typeof fragFiles === "object" &&
            !Array.isArray(fragFiles)
          ) {
            const safeEntries: Record<string, string> = {};
            for (const [k, v] of Object.entries(fragFiles)) {
              if (typeof v === "string" && v.length <= MAX_WRITE_FILE_CHARS) {
                safeEntries[k] = v;
              }
            }
            baselineFiles = safeEntries;
            break;
          }
        }

        return { chatHistory, baselineFiles };
      }
    );

    const existingProjectPaths = Object.keys(
      conversationState.baselineFiles
    );

    const workspaceContextNote =
      existingProjectPaths.length > 0
        ? [
            "",
            "CURRENT PROJECT WORKSPACE STATE:",
            "- Sandbox runtime note: only `/usr/local/bin/bun` is installed for JS/TS execution (there is no `node`, `python`, or `python3`). Prefer `createOrUpdateFile` directly to edit files instead of python/sed terminal scripts.",
            `- Pre-installed in /home/user: app/layout.tsx, app/globals.css, lib/utils.ts (cn helper), and Shadcn components under components/ui/ (button, card, badge, input, textarea, tabs, accordion, dialog, avatar, separator).`,
            `- Files from earlier turns in this project: ${existingProjectPaths.join(", ")}.`,
            "- For follow-up changes, use readFiles on the specific file(s) you plan to edit, preserve existing working sections/components unless asked to remove them, and make sure any newly created component is actually imported and rendered in app/page.tsx before finishing.",
          ].join("\n")
        : [
            "",
            "SANDBOX TEMPLATE INVENTORY (NO NEED TO SCAN REPEATEDLY):",
            "- Sandbox runtime note: only `/usr/local/bin/bun` is installed for JS/TS execution (there is no `node`, `python`, or `python3`). Prefer `createOrUpdateFile` directly rather than terminal scripts.",
            "- Ready to import immediately: Next.js App Router (app/layout.tsx, app/globals.css already configured with Tailwind v4 + Shadcn theme tokens), lib/utils.ts (`import { cn } from \"@/lib/utils\"`), `lucide-react`, and standard Shadcn UI files (`@/components/ui/button`, `card`, `badge`, `tabs`, `accordion`, `input`, `separator`, `avatar`).",
            "- Skip unnecessary `ls`/`grep` exploration and start creating clean TypeScript components immediately with createOrUpdateFile.",
          ].join("\n");

    const messages: OpenRouterMessage[] = [
      {
        role: "system",
        content: `${PROMPT}${workspaceContextNote}`,
      },
      ...conversationState.chatHistory,
    ];

    const lastMessage =
      conversationState.chatHistory[
        conversationState.chatHistory.length - 1
      ];

    if (
      !lastMessage ||
      lastMessage.role !== "user" ||
      lastMessage.content !== event.data.value
    ) {
      messages.push({
        role: "user",
        content: event.data.value,
      });
    }

    // --------------------------------------------------
    // 4. RUN OPENROUTER TOOL LOOP
    // --------------------------------------------------

    const allFiles: Record<string, string> = {
      ...conversationState.baselineFiles,
    };
    const modifiedFilesThisTurn: Record<string, string> = {};

    let taskSummary = "";
    let lastModelText = "";
    let successfulToolCalls = 0;
    let consecutiveNoToolResponses = 0;

    for (
      let iteration = 1;
      iteration <= MAX_AGENT_ITERATIONS;
      iteration++
    ) {
      const inference = await step.run(
        `nova0-v4-inference-${iteration}`,
        async () =>
          callOpenRouter(messages)
      );

      const content = inference.content ?? "";
      lastModelText = content;

      const toolCalls: OpenRouterToolCall[] =
        (inference.toolCalls ?? []).map((call) => ({
          id: call.id,
          type: "function",
          function: {
            name: call.name,
            arguments: call.arguments,
          },
        }));

      messages.push({
        role: "assistant",
        content: inference.content ?? null,
        ...(toolCalls.length > 0
          ? { tool_calls: toolCalls }
          : {}),
      });

      const extractedSummary =
        extractTaskSummary(content);

      if (extractedSummary) {
        taskSummary = extractedSummary;
      }

      console.log("[Nova0] Model iteration:", {
        iteration,
        toolCallCount: toolCalls.length,
        finishReason: inference.finishReason,
      });

      // Model has finished using tools.
      if (toolCalls.length === 0) {
        if (Object.keys(modifiedFilesThisTurn).length > 0) {
          break;
        }

        consecutiveNoToolResponses += 1;
        if (consecutiveNoToolResponses >= 3) {
          console.warn(
            "[Nova0] Stopping early after repeated responses without tool calls."
          );
          break;
        }

        messages.push({
          role: "user",
          content:
            "You have not created or updated any files yet. " +
            "Call createOrUpdateFile to implement the requested application. " +
            "Do not only describe the implementation.",
        });

        continue;
      }

      consecutiveNoToolResponses = 0;

      // ----------------------------------------------
      // EXECUTE MODEL TOOL CALLS
      // ----------------------------------------------

      for (
        let toolIndex = 0;
        toolIndex < toolCalls.length;
        toolIndex++
      ) {
        const toolCall = toolCalls[toolIndex];

        let args: Record<string, unknown>;

        try {
          const parsed = JSON.parse(
            toolCall.function.arguments || "{}"
          );

          if (
            !parsed ||
            typeof parsed !== "object" ||
            Array.isArray(parsed)
          ) {
            throw new Error(
              "Tool arguments must be a JSON object."
            );
          }

          args = parsed as Record<string, unknown>;
        } catch (error) {
          messages.push({
            role: "tool",
            tool_call_id: toolCall.id,
            name: toolCall.function.name,
            content:
              `Invalid tool arguments: ${
                error instanceof Error
                  ? error.message
                  : String(error)
              }`,
          });

          continue;
        }

        const toolResult = await step.run(
          `nova0-v4-tool-${iteration}-${toolIndex + 1}`,
          async () => {
            try {
              return await executeSandboxTool(
                sandbox,
                toolCall.function.name,
                args
              );
            } catch (error) {
              return {
                output:
                  `Tool failed: ${
                    error instanceof Error
                      ? error.message
                      : String(error)
                  }`,
              };
            }
          }
        );

        if (toolResult.file) {
          modifiedFilesThisTurn[toolResult.file.path] =
            toolResult.file.content;
          allFiles[toolResult.file.path] =
            toolResult.file.content;
          successfulToolCalls += 1;
        } else if (!toolResult.output.startsWith("Command failed:") &&
                   !toolResult.output.startsWith("Command blocked.") &&
                   !toolResult.output.startsWith("Tool failed:") &&
                   !toolResult.output.startsWith("Unknown tool:")) {
          successfulToolCalls += 1;
        }

        console.log(
          "[Nova0] Tool completed:",
          {
            iteration,
            tool: toolCall.function.name,
            file: toolResult.file?.path ?? null,
          }
        );

        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          name: toolCall.function.name,
          content: toolResult.output.slice(
            0,
            MAX_TERMINAL_OUTPUT * 2
          ),
        });
      }
    }

    // --------------------------------------------------
    // 5. VALIDATE GENERATED FILES
    // --------------------------------------------------

    const generatedFilePaths =
      Object.keys(modifiedFilesThisTurn);

    const hasGeneratedFiles =
      generatedFilePaths.length > 0;

    if (hasGeneratedFiles && !taskSummary) {
      taskSummary = [
        "The requested implementation was written to the sandbox.",
        `Files created or updated: ${generatedFilePaths.join(", ")}.`,
      ].join(" ");
    }

    if (!hasGeneratedFiles) {
      taskSummary = [
        "The coding agent did not create or modify any files.",
        lastModelText
          ? `Last response: ${lastModelText.slice(0, 500)}`
          : "The model returned no usable output.",
        `Successful tool calls: ${successfulToolCalls}.`,
      ].join(" ");
    }

    console.log("[Nova0] Coding agent finished:", {
      sandboxId,
      generatedFileCount: generatedFilePaths.length,
      generatedFilePaths,
      totalSnapshotFileCount: Object.keys(allFiles).length,
      successfulToolCalls,
    });

    const fragmentTitle =
      createProjectTitle(event.data.value);

    // --------------------------------------------------
    // 6. START / VERIFY SANDBOX NEXT.JS
    // --------------------------------------------------

    let previewResult: PreviewCheckResult = {
      ok: false,
      stage: "generation",
      error: "No files were generated.",
    };

    if (hasGeneratedFiles) {
      const serverState = await step.run(
        "nova0-v4-ensure-sandbox-server",
        async () => {
          try {
            await ensureSandboxServerReady(sandbox);
            return {
              ready: true as const,
              port: 3000,
              error: null as string | null,
            };
          } catch (error) {
            return {
              ready: false as const,
              port: 3000,
              error:
                error instanceof Error
                  ? error.message
                  : String(error),
            };
          }
        }
      );

      if (!serverState.ready) {
        previewResult = {
          ok: false,
          stage: "server_startup",
          error:
            serverState.error ??
            "Next.js dev server failed to start on port 3000.",
        };
      } else {
        // ------------------------------------------------
        // 7. VERIFY ROOT PAGE, CSS, AND JS ASSETS
        // ------------------------------------------------

        previewResult = await step.run(
          "nova0-v4-verify-preview-and-css",
          async () => {
            const liveToken =
              sandbox.trafficAccessToken || fallbackToken;
            return verifySandboxPreview(
              sandbox,
              liveToken
            );
          }
        );

        // If preview failed on root_page compilation/runtime error, run one bounded self-repair pass.
        if (!previewResult.ok && previewResult.stage === "root_page") {
          messages.push({
            role: "user",
            content: [
              "The live Next.js preview failed with this build/runtime error:",
              previewResult.error.slice(0, 3_000),
              "Inspect the failing file(s) with readFiles if needed and fix ALL syntax errors, missing imports, or server errors using createOrUpdateFile. Then output <task_summary>.",
            ].join("\n\n"),
          });

          let repairedAnyFile = false;
          for (let repairIter = 1; repairIter <= 4; repairIter++) {
            const repairInference = await step.run(
              `nova0-v4-repair-inference-${repairIter}`,
              async () => callOpenRouter(messages)
            );

            const repairToolCalls: OpenRouterToolCall[] =
              (repairInference.toolCalls ?? []).map((call) => ({
                id: call.id,
                type: "function",
                function: {
                  name: call.name,
                  arguments: call.arguments,
                },
              }));

            messages.push({
              role: "assistant",
              content: repairInference.content ?? null,
              ...(repairToolCalls.length > 0
                ? { tool_calls: repairToolCalls }
                : {}),
            });

            if (repairInference.content) {
              const repairSummary = extractTaskSummary(repairInference.content);
              if (repairSummary) {
                taskSummary = repairSummary;
              }
            }

            if (repairToolCalls.length === 0) {
              break;
            }

            for (let tIdx = 0; tIdx < repairToolCalls.length; tIdx++) {
              const toolCall = repairToolCalls[tIdx];
              let args: Record<string, unknown>;
              try {
                const parsed = JSON.parse(toolCall.function.arguments || "{}");
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                  throw new Error("Tool arguments must be a JSON object.");
                }
                args = parsed as Record<string, unknown>;
              } catch (error) {
                messages.push({
                  role: "tool",
                  tool_call_id: toolCall.id,
                  name: toolCall.function.name,
                  content: `Invalid tool arguments: ${error instanceof Error ? error.message : String(error)}`,
                });
                continue;
              }

              const toolResult = await step.run(
                `nova0-v4-repair-tool-${repairIter}-${tIdx + 1}`,
                async () => {
                  try {
                    return await executeSandboxTool(
                      sandbox,
                      toolCall.function.name,
                      args
                    );
                  } catch (error) {
                    return {
                      output: `Tool failed: ${error instanceof Error ? error.message : String(error)}`,
                    };
                  }
                }
              );

              if (toolResult.file) {
                modifiedFilesThisTurn[toolResult.file.path] = toolResult.file.content;
                allFiles[toolResult.file.path] = toolResult.file.content;
                repairedAnyFile = true;
              }

              messages.push({
                role: "tool",
                tool_call_id: toolCall.id,
                name: toolCall.function.name,
                content: toolResult.output.slice(0, MAX_TERMINAL_OUTPUT * 2),
              });
            }
          }

          if (repairedAnyFile) {
            await step.run(
              "nova0-v4-ensure-sandbox-server-repair",
              async () => {
                await ensureSandboxServerReady(sandbox);
                return { ready: true };
              }
            );

            previewResult = await step.run(
              "nova0-v4-verify-preview-after-repair",
              async () => {
                const liveToken =
                  sandbox.trafficAccessToken || fallbackToken;
                return verifySandboxPreview(sandbox, liveToken);
              }
            );
          }
        }
      }
    }

    // --------------------------------------------------
    // 8. DETERMINE FINAL STATUS
    // --------------------------------------------------

    const verifiedPreview =
      previewResult.ok
        ? previewResult
        : null;

    const sandboxUrl =
      verifiedPreview?.url ?? null;

    const previewError =
      previewResult.ok
        ? null
        : previewResult.error;

    const failureStage =
      previewResult.ok
        ? null
        : previewResult.stage;

    const isError =
      !hasGeneratedFiles ||
      !verifiedPreview;

    // --------------------------------------------------
    // 9. SAVE RESULT (PRESERVING FILES ON PREVIEW FAILURE)
    // --------------------------------------------------

    const savedResult = await step.run(
      "nova0-v4-save-result",
      async () => {
        if (!hasGeneratedFiles) {
          const created =
            await prisma.orm.public.Message.create({
              projectId: event.data.projectId,
              content:
                "The coding agent could not generate the requested files. Please try again with a more specific prompt.",
              role: MessageRole.ASSISTANT,
              type: MessageType.ERROR,
            });

          return {
            messageId: created.id,
            fragmentId: null as string | null,
          };
        }

        if (!verifiedPreview) {
          const stageLabel =
            failureStage === "server_startup"
              ? "Preview startup failed"
              : failureStage === "root_page"
                ? "Preview root page failed"
                : failureStage === "css"
                  ? "Preview CSS verification failed"
                  : failureStage === "javascript"
                    ? "Preview JavaScript verification failed"
                    : "Preview verification failed";

          const errorMessage = [
            `Code files were generated and saved to the Code tab, but **${stageLabel}**.`,
            previewError ?? "Unknown preview error.",
          ].join("\n\n");

          const created =
            await prisma.orm.public.Message.create({
              projectId: event.data.projectId,
              content: errorMessage.slice(
                0,
                MAX_DIAGNOSTIC_CHARS
              ),
              role: MessageRole.ASSISTANT,
              type: MessageType.ERROR,
              fragments: (fragments) =>
                fragments.create({
                  sandboxUrl: `https://${sandbox.getHost(3000)}`,
                  trafficAccessToken: null,
                  title: fragmentTitle,
                  files: allFiles,
                }),
            });

          const savedFragment =
            await prisma.orm.public.Fragment
              .where({ messageId: created.id })
              .select("id")
              .first();

          return {
            messageId: created.id,
            fragmentId: savedFragment?.id ?? null,
          };
        }

        const created =
          await prisma.orm.public.Message.create({
            projectId: event.data.projectId,
            content: taskSummary,
            role: MessageRole.ASSISTANT,
            type: MessageType.RESULT,

            fragments: (fragments) =>
              fragments.create({
                sandboxUrl: verifiedPreview.url,
                trafficAccessToken:
                  verifiedPreview.trafficAccessToken,
                title: fragmentTitle,
                files: allFiles,
              }),
          });

        const savedFragment =
          await prisma.orm.public.Fragment
            .where({ messageId: created.id })
            .select("id")
            .first();

        return {
          messageId: created.id,
          fragmentId: savedFragment?.id ?? null,
        };
      }
    );

    // --------------------------------------------------
    // 10. VERIFY DEFINITIVE SIGNED PREVIEW ORIGIN
    // --------------------------------------------------

    let signedPreviewVerified = false;
    const savedFragmentId: string | null =
      typeof savedResult.fragmentId === "string"
        ? savedResult.fragmentId
        : null;

    if (verifiedPreview && savedFragmentId) {
      const signedCheck = await step.run(
        "nova0-v4-verify-signed-preview",
        async () => {
          const signedUrl = createPreviewUrl(savedFragmentId);
          const upstreamSignedCheck = await verifySandboxPreview(
            sandbox,
            verifiedPreview.trafficAccessToken,
            signedUrl
          );

          let localProxyOk = false;
          try {
            const parsed = new URL(signedUrl);
            const port = Number(
              parsed.port ||
                (parsed.protocol === "https:" ? 443 : 80)
            );
            const client =
              parsed.protocol === "https:" ? https : http;

            localProxyOk = await new Promise<boolean>((resolve) => {
              const req = client.request(
                {
                  hostname: "127.0.0.1",
                  port,
                  path: "/",
                  method: "GET",
                  headers: {
                    host: parsed.host,
                  },
                  timeout: 5_000,
                },
                (res) => {
                  const ok =
                    (res.statusCode ?? 0) >= 200 &&
                    (res.statusCode ?? 0) < 400;
                  res.resume();
                  resolve(ok);
                }
              );
              req.on("error", () => resolve(false));
              req.on("timeout", () => {
                req.destroy();
                resolve(false);
              });
              req.end();
            });
          } catch {
            localProxyOk = false;
          }

          return {
            upstreamOk: upstreamSignedCheck.ok,
            localProxyOk,
          };
        }
      );

      signedPreviewVerified = signedCheck.upstreamOk;
      console.log("[Nova0 Preview] Signed preview verification:", {
        fragmentId: savedFragmentId,
        ...signedCheck,
      });
    }

    // --------------------------------------------------
    // 11. RETURN
    // --------------------------------------------------

    return {
      url: sandboxUrl,
      title: fragmentTitle,
      files: allFiles,
      summary: taskSummary,
      isError,
      failureStage,
      previewError,
      signedPreviewVerified,
      cssAssetsChecked:
        verifiedPreview?.cssAssetsChecked ?? 0,
      jsAssetsChecked:
        verifiedPreview?.jsAssetsChecked ?? 0,
    };
  }
);
