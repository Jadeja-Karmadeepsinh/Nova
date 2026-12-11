// import { MessageRole, MessageType, prisma } from "@/lib/db";
// import { inngest } from "./client";
// import { Sandbox } from "e2b";
// import { createAgent, createNetwork, createState, createTool, openai } from "@inngest/agent-kit";
// import { FRAGMENT_TITLE_PROMPT, PROMPT, RESPONSE_PROMPT } from "@/lib/prompt";
// import z from "zod"
// import { agentOutputText, captureTaskSummary, connectSandbox, lastAssistantTextMessageContent } from "./utils";
 
// export interface CodeAgentState {
//   sandboxId: string;
//   summary: string;
//   files: Record<string, string>;
// }

// export const processTask = inngest.createFunction(
//   { id: "process-task", triggers: { event: "app/task.created" } },
//   async ({ event, step }) => {
//     const result = await step.run("handle-task", async () => {
//       return { processed: true, id: event.data.id };
//     });

//     await step.sleep("pause", "1s");

//     return { message: `Task ${event.data.id} complete`, result };
//   }
// );

// export const codeAgentFunction = inngest.createFunction(
//   {
//     id: "code-agent",
//     triggers: {
//       event: "code-agent/run"
//     }
//   },
//   async ({ event, step }) => {
//     const sandboxId = await step.run("get-sandbox-id", async () => {
//       // const sandbox = await Sandbox.create({
//       //   template: "tpl_28f3dedbac884b6bae423cb27e1379de"
//       // });
//       const sandbox = await Sandbox.create(
//         "tpl_28f3dedbac884b6bae423cb27e1379de"
//       );

//       return sandbox.sandboxId;
//     });

//     const previousMessages = await step.run("get-previous-messages", async () => {
//       const messages = await prisma.orm.public.Message
//                               .where({ projectId: event.data.projectId })
//                               .orderBy((m) => m.createdAt.asc())
//                               .all();

//       //TODO: learn this
//       return messages.map((message) => ({
//         type: "text" as const,
//         role: message.role === MessageRole.ASSISTANT ? ("assistant" as const) : ("user" as const),
//         content: message.content,
//       }));
//     });

//     //TODO: learn about this
//     const state = createState<CodeAgentState>(
//       { sandboxId, summary: "", files: {} },
//       { messages: previousMessages } 
//     );

//     //TODO: learn about this
//     const openRouterModel = openai({
//       model: "openrouter/free",
//       apiKey: process.env.OPENROUTER_API_KEY!,
//       baseUrl: "https://openrouter.ai/api/v1",
//       step,
//       defaultParameters: {
//         temperature: 0,
//         max_completion_tokens: 8192,
//       },
//     } as Parameters<typeof openai>[0]);

//     //TODO: learn about this
//     const codeAgent = createAgent({
//       name: "code-agent",
//       description: "An expert coding agent",
//       system: PROMPT,
//       model: openRouterModel,
//       tools: [
//         //TODO: learn about this
//         // 1. Terminal
//         createTool({
//           name: "terminal",
//           description: "Use the terminal to run commands",
//           parameters: z.object({ command: z.string() }),
//           handler: async ({ command }, { step, network }) => {
//             return step?.run(`terminal`, async () => {
//               const buffers = { stdout: "", stderr: "" };

//               try {
//                 // const sandbox = await connectSandbox(network!.state.data.sandboxId);
//                 // const sandbox = await connectSandbox(sandboxId);
//                 const sandbox = await Sandbox.connect(sandboxId);

//                 const result = await sandbox.commands.run(command, {
//                   onStdout(data) {
//                     buffers.stdout += data;
//                   },
//                   onStderr(data) {
//                     buffers.stderr += data;
//                   },
//                 });

//                 return result.stdout;
//               } catch (error) {
//                 console.log(
//                   `Command failed: ${error} \n stdout: ${buffers.stdout}\n stderr: ${buffers.stderr}`
//                 );

//                 return `Command failed: ${error} \n stdout: ${buffers.stdout}\n stderr: ${buffers.stderr}`;
//               }
//             });
//           },
//         }),

//         //TODO: learn about this
//         // 2. createOrUpdateFiles
//         createTool({
//           name: "createOrUpdateFiles",
//           description: "Create or update files in the sanbox",
//           parameters: z.object({
//             files: z.array(
//               z.object({
//                 path: z.string(),
//                 content: z.string(),
//               })
//             ),
//           }),

//           handler: async ({ files }, { step, network }) => {
//             const newFiles = await step?.run(
//               "createOrUpdateFiles",
//               async () => {
//                 try {
//                   const updatedFiles = network?.state?.data.files || {};

//                   const sanbox = await Sandbox.connect(sandboxId);

//                   for (const file of files) {
//                     await sanbox.files.write(file.path, file.content);
//                     updatedFiles[file.path] = file.content;
//                   }

//                   return updatedFiles;
//                 } catch (error) {
//                   return "Error" + error;
//                 }
//               }
//             );

//             if (typeof newFiles === "object") {
//               network.state.data.files = newFiles;
//             }
//           },
//         }),

//         //TODO: learn about this
//         // 3. readFiles
//         createTool({
//           name: "readFiles",
//           description: "Read files in the sandbox",

//           parameters: z.object({
//             files: z.array(z.string()),
//           }),
//           handler: async ({ files }, { step }) => {
//             return await step?.run("readFiles", async () => {
//               try {
//                 const sanbox = await Sandbox.connect(sandboxId);

//                 const contents:any = [];
//                 console.log(contents)

//                 for (const file of files) {
//                   const content = await sanbox.files.read(file);
//                   contents.push({ path: file, content });
//                 }
//                 return JSON.stringify(contents);
//               } catch (error) {
//                 return "Error" + error;
//               }
//             });
//           },
//         }),
//       ],
//       //TODO: learn about this
//       lifecycle: {
//         onResponse: async({ result, network }) => {
//           console.log(result);
//           const lastAssistantMessageText =
//             lastAssistantTextMessageContent(result);

//           if (lastAssistantMessageText && network) {
//             if (lastAssistantMessageText.includes("<task_summary>")) {
//               network.state.data.summary = lastAssistantMessageText;
//             }
//           }

//           return result;
//         }
//       }
//     });

//     //TODO: learn about this
//     const network = createNetwork({
//       name: "code-agent-network",
//       agents: [codeAgent],
//       maxIter: 15,
//       router: async({ network }) => {
//         const summary = network.state.data.summary;

//         if(summary){
//           return;
//         }

//         return codeAgent;
//       },
//     });

//     //TODO: learn about this
//     const result = await network.run(event.data.value, { state });
//     console.log(result);
//     const { summary, files } = result.state.data;
    
//     //TODO: learn about this
//     const makeTextAgent = (name: string, system: string) => createAgent({ name, system, model: openRouterModel });
    
//     const fragmentTitleGenerator = makeTextAgent("fragment-title-generator", FRAGMENT_TITLE_PROMPT);
//     const responseGenerator = makeTextAgent("response-generator", RESPONSE_PROMPT);

//     const [{ output: fragmentTitleOutput }, { output: responseOutput }] = await Promise.all([
//       fragmentTitleGenerator.run(summary, { step }),
//       responseGenerator.run(summary, { step }),
//     ]);

//     const fragmentTitle = agentOutputText(fragmentTitleOutput, "Untitled");
//     const responseText = agentOutputText(responseOutput, "Here you go");

//     console.log(files);

//     const isError = !result.state.data.summary || Object.keys(result.state.data.files || {}).length === 0;

//     const sandboxUrl = await step.run("get-sandbox-url", async () => {
//       const sandbox = await connectSandbox(sandboxId);
//       return `http://${sandbox.getHost(3000)}`;
//     });

//     await step.run("save-result", async () => {
//       if(isError) {
//         return prisma.orm.public.Message.create({
//           projectId: event.data.projectId,
//           content: "Something went wrong. Please try again",
//           role: MessageRole.ASSISTANT,
//           type: MessageType.ERROR,
//         });
//       }

//       return prisma.orm.public.Message.create({
//         projectId: event.data.projectId,
//         content: responseText,
//         role: MessageRole.ASSISTANT,
//         type: MessageType.RESULT,
//         fragments: (fragments) => 
//           fragments.create({
//             sandboxUrl,
//             title: fragmentTitle,
//             files,
//           }),
//       });
//     });

//     return {
//       url: sandboxUrl, 
//       title: fragmentTitle,
//       files,
//       summary,
//     }
//   }
// );

//1:36:00



import { MessageRole, MessageType, prisma } from "@/lib/db";
import { inngest } from "./client";
import { Sandbox } from "e2b";

import {
  createAgent,
  createNetwork,
  createState,
  createTool,
  openai,
} from "@inngest/agent-kit";

import {
  FRAGMENT_TITLE_PROMPT,
  PROMPT,
  RESPONSE_PROMPT,
} from "@/lib/prompt";

import { z } from "zod";

import {
  agentOutputText,
  captureTaskSummary,
} from "./utils";

// ==================================================
// SANDBOX CONNECTION CACHE
// ==================================================

type SandboxInstance = InstanceType<typeof Sandbox>;

type SandboxCacheEntry = {
  promise: Promise<SandboxInstance>;
  expiresAt: number;
};

type Nova0Global = typeof globalThis & {
  __nova0SandboxCache?: Map<string, SandboxCacheEntry>;
};

const nova0Global = globalThis as Nova0Global;

const sandboxCache =
  (nova0Global.__nova0SandboxCache ??=
    new Map<string, SandboxCacheEntry>());

const SANDBOX_CACHE_TTL = 55 * 60 * 1000;
const CONNECTION_FAILURE_COOLDOWN = 30 * 1000;

function rememberSandbox(sandbox: SandboxInstance): void {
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

  // Reuse the instance returned by Sandbox.create().
  if (cached && cached.expiresAt > now) {
    console.log("[Nova0] Reusing cached sandbox connection:", {
      sandboxId,
    });

    return cached.promise;
  }

  if (cached) {
    sandboxCache.delete(sandboxId);
  }

  // Fallback for cases where the Node.js process restarted.
  // Only one connection attempt is made, with SDK retries disabled.
  console.warn("[Nova0] No cached connection. Connecting once:", {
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

    entry.expiresAt = Date.now() + SANDBOX_CACHE_TTL;

    console.log("[Nova0] Sandbox fallback connection succeeded:", {
      sandboxId,
    });

    return connectedSandbox;
  } catch (error) {
    entry.expiresAt =
      Date.now() + CONNECTION_FAILURE_COOLDOWN;

    console.error("[Nova0] Sandbox connection failed:", {
      sandboxId,
      error:
        error instanceof Error
          ? error.message
          : String(error),
    });

    throw error;
  }
}

// ==================================================
// GENERAL HELPERS
// ==================================================

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const MAX_TERMINAL_OUTPUT = 12_000;

// State maintained by the coding agent.
export interface CodeAgentState {
  sandboxId: string;
  summary: string;
  files: Record<string, string>;
}

// Preview verification result.
type PreviewCheckResult =
  | {
      ok: true;
      url: string;
      trafficAccessToken: string;
      status: number;
    }
  | {
      ok: false;
      error: string;
    };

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
    const result = await step.run("handle-task", async () => {
      return {
        processed: true,
        id: event.data.id,
      };
    });

    await step.sleep("pause", "1s");

    return {
      message: `Task ${event.data.id} complete`,
      result,
    };
  }
);

// ==================================================
// MAIN AI CODING AGENT
// ==================================================

export const codeAgentFunction = inngest.createFunction(
  {
    id: "code-agent",
    triggers: {
      event: "code-agent/run",
    },
  },

  async ({ event, step }) => {
    // --------------------------------------------------
    // 1. CREATE SANDBOX
    // --------------------------------------------------

    const sandboxId = await step.run(
      "get-sandbox-id",
      async () => {
        const createdSandbox = await Sandbox.create(
          "tpl_28f3dedbac884b6bae423cb27e1379de",
          {
            timeoutMs: 60 * 60 * 1000,
            requestTimeoutMs: 30_000,
            retries: 0,
          }
        );

        // Cache the original connected instance before returning
        // the serializable ID to Inngest.
        rememberSandbox(createdSandbox);

        console.log("[Nova0] Sandbox created:", {
          sandboxId: createdSandbox.sandboxId,
          hasTrafficAccessToken: Boolean(
            createdSandbox.trafficAccessToken
          ),
        });

        return createdSandbox.sandboxId;
      }
    );

    const sandbox = await getSandboxInstance(sandboxId);

    const initialTrafficAccessToken = sandbox.trafficAccessToken;

    if (!initialTrafficAccessToken) {
      throw new Error(
        "SandBase did not return a traffic access token."
      );
    }

    // This is now definitely a string, not string | undefined.
    const trafficAccessToken: string =
      initialTrafficAccessToken;

    console.log("[Nova0] Sandbox ready:", {
      sandboxId,
      hasTrafficAccessToken: true,
    });

    // --------------------------------------------------
    // 2. GET PREVIOUS CONVERSATION MESSAGES
    // --------------------------------------------------

    const previousMessages = await step.run(
      "get-previous-messages",
      async () => {
        const messages = await prisma.orm.public.Message
          .where({
            projectId: event.data.projectId,
          })
          .orderBy((message) => message.createdAt.asc())
          .all();

        return messages.slice(-8).map((message) => ({
          type: "text" as const,

          role:
            message.role === MessageRole.ASSISTANT
              ? ("assistant" as const)
              : ("user" as const),

          content: message.content,
        }));
      }
    );

    // --------------------------------------------------
    // 3. CREATE AGENT STATE
    // --------------------------------------------------

    const state = createState<CodeAgentState>(
      {
        sandboxId,
        summary: "",
        files: {},
      },
      {
        messages: previousMessages,
      }
    );

    // --------------------------------------------------
    // 4. CONFIGURE OPENROUTER MODEL
    // --------------------------------------------------

    const openRouterModel = openai({
      model: "openrouter/free",

      apiKey: process.env.OPENROUTER_API_KEY!,

      baseUrl: "https://openrouter.ai/api/v1",

      step,

      defaultParameters: {
        temperature: 0,
        max_completion_tokens: 8192,
      },
    } as Parameters<typeof openai>[0]);

    // --------------------------------------------------
    // 5. UNIQUE TOOL STEP IDS
    // --------------------------------------------------

    let toolStepCounter = 0;

    const nextToolStepId = (prefix: string) => {
      toolStepCounter += 1;
      return `${prefix}-${toolStepCounter}`;
    };

    // --------------------------------------------------
    // 6. CREATE CODING AGENT
    // --------------------------------------------------

    const codeAgent = createAgent({
      name: "code-agent",

      description: "An expert software engineer building applications",

      system: PROMPT,

      model: openRouterModel,

      tools: [
        // ==============================================
        // TOOL 1: TERMINAL
        // ==============================================

        createTool({
          name: "terminal",

          description:
            "Use the terminal to inspect files and run necessary commands. " +
            "Do not run full TypeScript/build checks or start the dev server.",

          parameters: z.object({
            command: z.string(),
          }),

          handler: async ({ command }, { step }) => {
            // Avoid commands that repeatedly consume significant
            // sandbox memory while Next.js is already running.
            const normalizedCommand = command
              .replace(/\s+/g, " ")
              .toLowerCase();

            const expensiveCommand =
              /\btsc(?:\.js)?\b/.test(normalizedCommand) ||
              /\b(?:bunx|npx)\s+tsc\b/.test(normalizedCommand) ||
              /\bnext\s+build\b/.test(normalizedCommand) ||
              /\b(?:npm|pnpm|bun)\s+run\s+(?:build|typecheck|type-check)\b/.test(
                normalizedCommand
              ) ||
              /\b(?:next|npm|pnpm|bun)\s+(?:run\s+)?dev\b/.test(
                normalizedCommand
              ) ||
              /\b(?:curl|wget)\b.*(?:localhost|127\.0\.0\.1).*3000/.test(
                normalizedCommand
              );

            if (expensiveCommand) {
              return [
                "This command was skipped to protect the sandbox's memory.",
                "Do not run full TypeScript/build checks or dev-server checks.",
                "Nova0's orchestration layer handles preview startup and verification.",
              ].join(" ");
            }

            return (
              (await step?.run(
                nextToolStepId("terminal"),
                async () => {
                  const buffers = {
                    stdout: "",
                    stderr: "",
                  };

                  try {
                    const result = await sandbox.commands.run(
                      command,
                      {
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

                    const stdout =
                      buffers.stdout || result.stdout || "";

                    const stderr =
                      buffers.stderr || result.stderr || "";

                    const output = [
                      stdout,
                      stderr,
                    ]
                      .filter(Boolean)
                      .join("\n");

                    return output.length > MAX_TERMINAL_OUTPUT
                      ? `${output.slice(0, MAX_TERMINAL_OUTPUT)}\n[Output truncated]`
                      : output || "Command completed successfully.";
                  } catch (error) {
                    console.error(
                      "[Nova0] Terminal command failed:",
                      error instanceof Error
                        ? error.message
                        : error
                    );

                    return [
                      `Command failed: ${error instanceof Error ? error.message : String(error)}`,
                      buffers.stdout,
                      buffers.stderr,
                    ]
                      .filter(Boolean)
                      .join("\n")
                      .slice(0, MAX_TERMINAL_OUTPUT);
                  }
                }
              )) ?? "Terminal tool could not execute."
            );
          },
        }),

        // ==============================================
        // TOOL 2: CREATE OR UPDATE ONE FILE
        // ==============================================

        createTool({
          name: "createOrUpdateFile",

          description:
            "Create or update exactly one file in the sandbox. " +
            "Provide its relative path and complete file content.",

          parameters: z.object({
            path: z.string(),
            content: z.string(),
          }),

          handler: async ({ path, content }, { step, network }) => {
            const writeResult = await step?.run(
              nextToolStepId("write-file"),
              async () => {
                try {
                  await sandbox.files.write(path, content);

                  const updatedFiles = {
                    ...(network?.state?.data.files ?? {}),
                    [path]: content,
                  };

                  return {
                    success: true,
                    files: updatedFiles,
                    message: `Successfully created/updated ${path}`,
                  };
                } catch (error) {
                  console.error("[Nova0] File write failed:", error);

                  return {
                    success: false,
                    message: `Failed to write ${path}: ${
                      error instanceof Error
                        ? error.message
                        : String(error)
                    }`,
                  };
                }
              }
            );

            if (!writeResult) {
              return "File writing tool could not execute.";
            }

            if (
              "files" in writeResult &&
              writeResult.success &&
              network
            ) {
              network.state.data.files = writeResult.files;
            }

            return writeResult.message;
          },
        }),

        // ==============================================
        // TOOL 3: READ FILES
        // ==============================================

        createTool({
          name: "readFiles",

          description:
            "Read the contents of one or more existing files in the sandbox.",

          parameters: z.object({
            files: z.array(z.string()),
          }),

          handler: async ({ files }, { step }) => {
            return (
              (await step?.run(
                nextToolStepId("read-files"),
                async () => {
                  try {
                    const contents: {
                      path: string;
                      content: string;
                    }[] = [];

                    for (const file of files) {
                      const content = await sandbox.files.read(file);

                      contents.push({
                        path: file,
                        content,
                      });
                    }

                    return JSON.stringify(contents);
                  } catch (error) {
                    console.error(
                      "[Nova0] File reading failed:",
                      error
                    );

                    return `Error reading files: ${
                      error instanceof Error
                        ? error.message
                        : String(error)
                    }`;
                  }
                }
              )) ?? "File reading tool could not execute."
            );
          },
        }),
      ],

      // ------------------------------------------------
      // 7. AGENT LIFECYCLE
      // ------------------------------------------------

      lifecycle: {
        onResponse: async ({ result, network }) => {
          // Do not log the full agent result/history. It can be huge.
          captureTaskSummary(result, network);

          return result;
        },
      },
    });

    // --------------------------------------------------
    // 8. CREATE AGENT NETWORK
    // --------------------------------------------------

    const network = createNetwork({
      name: "code-agent-network",

      agents: [codeAgent],

      maxIter: 15,

      router: async ({ network }) => {
        const summary = network.state.data.summary;

        if (summary) {
          return;
        }

        return codeAgent;
      },
    });

    // --------------------------------------------------
    // 9. RUN THE CODING AGENT
    // --------------------------------------------------

    const result = await network.run(event.data.value, {
      state,
    });

    const rawSummary =
      result.state.data.summary?.trim() ?? "";

    const files = result.state.data.files ?? {};

    const generatedFilePaths = Object.keys(files);

    console.log("[Nova0] Coding agent finished:", {
      sandboxId,
      generatedFileCount: generatedFilePaths.length,
      generatedFilePaths,
      hasExplicitSummary: Boolean(rawSummary),
    });

    // --------------------------------------------------
    // 10. CREATE A SUMMARY EVEN IF THE MODEL FORGETS
    //     TO RETURN <task_summary>
    // --------------------------------------------------

    const summary =
      rawSummary ||
      (generatedFilePaths.length > 0
        ? [
            `The coding agent worked on this request: "${event.data.value}".`,
            `Files created or updated: ${generatedFilePaths.join(", ")}.`,
            "The agent did not return its explicit completion summary.",
            "The generated files should be checked before treating the implementation as complete.",
          ].join(" ")
        : [
            `The coding agent could not complete this request: "${event.data.value}".`,
            "It did not generate any files or return a completion summary.",
          ].join(" "));

    // --------------------------------------------------
    // 11. CREATE TEXT GENERATION AGENTS
    // --------------------------------------------------

    const makeTextAgent = (name: string, system: string) =>
      createAgent({
        name,
        system,
        model: openRouterModel,
      });

    const fragmentTitleGenerator = makeTextAgent(
      "fragment-title-generator",
      FRAGMENT_TITLE_PROMPT
    );

    const responseGenerator = makeTextAgent(
      "response-generator",
      RESPONSE_PROMPT
    );

    // --------------------------------------------------
    // 12. GENERATE TITLE AND USER RESPONSE
    // --------------------------------------------------

    const titleInput =
      `User request: ${event.data.value} ` +
      `Implementation summary: ${summary} ` +
      "Generate a short title for this task.";

    const [
      { output: fragmentTitleOutput },
      { output: responseOutput },
    ] = await Promise.all([
      fragmentTitleGenerator.run(titleInput, { step }),

      responseGenerator.run(summary, { step }),
    ]);

    const generatedTitle = agentOutputText(
      fragmentTitleOutput,
      ""
    )
      .trim()
      .replace(/^["']|["']$/g, "")
      .replace(/\s+/g, " ");

    const invalidTitle =
      !generatedTitle ||
      /please provide|code task|cannot generate|no task|untitled/i.test(
        generatedTitle
      );

    const fallbackTitle =
      String(event.data.value ?? "")
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .trim()
        .split(/\s+/)
        .slice(0, 3)
        .map(
          (word: string) =>
            word.charAt(0).toUpperCase() + word.slice(1)
        )
        .join(" ") || "New Project";

    const fragmentTitle = (
      invalidTitle ? fallbackTitle : generatedTitle
    ).slice(0, 80);

    const responseText = agentOutputText(
      responseOutput,
      "Your requested files have been generated. Check the preview and verify the implementation."
    ).trim();

    console.log("[Nova0] Generated result:", {
      title: fragmentTitle,
      generatedFileCount: generatedFilePaths.length,
    });

    // --------------------------------------------------
    // 13. ENSURE THE PREVIEW SERVER IS RUNNING
    // --------------------------------------------------

    let previewResult: PreviewCheckResult = {
      ok: false,
      error: "No files were generated.",
    };

    if (generatedFilePaths.length > 0) {
      previewResult = await step.run(
        "ensure-preview-ready-v2",
        async (): Promise<PreviewCheckResult> => {
          try {
            // ------------------------------------------
            // 13A. PORT PROBE
            // ------------------------------------------

            // IMPORTANT:
            // This command ALWAYS exits with status 0.
            // A closed port is a normal condition, not a command failure.
            //
            // The old implementation exited with status 1 when the
            // port was closed. E2B commands.run() throws on non-zero
            // exits, so the code never reached the server-start section.

            const portProbeCommand = `
              bun -e '
                const net = require("node:net");

                const socket = net.createConnection({
                  host: "127.0.0.1",
                  port: 3000
                });

                let finished = false;

                function finish(message) {
                  if (finished) return;

                  finished = true;
                  console.log(message);
                  socket.destroy();
                }

                socket.setTimeout(1200);

                socket.once("connect", () => {
                  finish("PORT_3000_OPEN");
                });

                socket.once("error", () => {
                  finish("PORT_3000_CLOSED");
                });

                socket.once("timeout", () => {
                  finish("PORT_3000_CLOSED");
                });
              '
            `;

            const initialProbe = await sandbox.commands.run(
              portProbeCommand,
              {
                cwd: "/home/user",
                timeoutMs: 5000,
              }
            );

            const portAlreadyOpen =
              initialProbe.stdout.includes("PORT_3000_OPEN");

            const portProbeSucceeded =
              portAlreadyOpen ||
              initialProbe.stdout.includes("PORT_3000_CLOSED");

            if (!portProbeSucceeded) {
              throw new Error(
                [
                  "Could not determine whether port 3000 is open.",
                  initialProbe.stdout,
                  initialProbe.stderr,
                ]
                  .filter(Boolean)
                  .join("\n")
              );
            }

            // ------------------------------------------
            // 13B. START NEXT.JS ONLY WHEN PORT IS CLOSED
            // ------------------------------------------

            if (!portAlreadyOpen) {
              console.log(
                "[Nova0 Preview] Port 3000 is closed. Starting Next.js..."
              );

              await sandbox.commands.run(
                "bun --bun run dev --turbo --hostname 0.0.0.0 > /tmp/nova0-next.log 2>&1",
                {
                  cwd: "/home/user",
                  background: true,
                  timeoutMs: 0,
                }
              );
            } else {
              console.log(
                "[Nova0 Preview] Existing server is listening on port 3000."
              );
            }

            // ------------------------------------------
            // 13C. WAIT FOR PORT 3000
            // ------------------------------------------

            // Use ONE Bun process for the entire wait.
            // Do not launch a new Bun process every second.
            //
            // This script also ALWAYS exits successfully.
            // The result is communicated through PORT_3000_READY
            // or PORT_3000_NOT_READY.

            const waitForPortCommand = `
              bun -e '
                const net = require("node:net");

                const deadline = Date.now() + 60000;
                let finished = false;

                function finish(message) {
                  if (finished) return;

                  finished = true;
                  console.log(message);
                }

                function probe() {
                  if (finished) return;

                  let settled = false;

                  const socket = net.createConnection({
                    host: "127.0.0.1",
                    port: 3000
                  });

                  socket.setTimeout(1200);

                  function retry() {
                    if (settled || finished) return;

                    settled = true;
                    socket.destroy();

                    if (Date.now() >= deadline) {
                      finish("PORT_3000_NOT_READY");
                      return;
                    }

                    setTimeout(probe, 500);
                  }

                  socket.once("connect", () => {
                    if (settled || finished) return;

                    settled = true;
                    socket.destroy();

                    finish("PORT_3000_READY");
                  });

                  socket.once("error", retry);
                  socket.once("timeout", retry);
                }

                probe();
              '
            `;

            const readiness = await sandbox.commands.run(
              waitForPortCommand,
              {
                cwd: "/home/user",
                timeoutMs: 70_000,
              }
            );

            const portReady =
              readiness.stdout.includes("PORT_3000_READY");

            if (!portReady) {
              // Collect useful Next.js logs rather than returning
              // only the generic "exit status 1" message.
              const serverLogs = await sandbox.commands.run(
                "tail -n 80 /tmp/nova0-next.log 2>/dev/null || true",
                {
                  cwd: "/home/user",
                  timeoutMs: 5000,
                }
              );

              throw new Error(
                [
                  "Next.js did not start listening on port 3000 within 60 seconds.",
                  "Port check:",
                  readiness.stdout,
                  "Next.js stdout:",
                  serverLogs.stdout,
                  "Next.js stderr:",
                  serverLogs.stderr,
                ]
                  .filter(Boolean)
                  .join("\n")
              );
            }

            console.log(
              "[Nova0 Preview] Port 3000 is listening. Testing SandBase's external gateway..."
            );

            // ------------------------------------------
            // 13D. VERIFY SANDBASE EXTERNAL PREVIEW
            // ------------------------------------------

            const currentToken: string = trafficAccessToken;

            const previewUrl = `https://${sandbox.getHost(3000)}`;

            let lastFailure =
              "No response received from SandBase.";

            for (let attempt = 1; attempt <= 10; attempt++) {
              let upstreamResponse: Response;

              try {
                upstreamResponse = await fetch(previewUrl, {
                  method: "GET",

                  headers: {
                    "e2b-traffic-access-token": currentToken,
                  },

                  cache: "no-store",
                  redirect: "manual",
                  signal: AbortSignal.timeout(10_000),
                });
              } catch (error) {
                lastFailure =
                  error instanceof Error
                    ? error.message
                    : String(error);

                console.warn(
                  `[Nova0 Preview] Gateway check ${attempt}/10 failed:`,
                  lastFailure
                );

                if (attempt < 10) {
                  await delay(1500);
                }

                continue;
              }

              // A 401 means the current traffic token was rejected.
              // Do not call Sandbox.connect() here. Reconnecting can
              // consume more connection tokens and does not fix a
              // port-readiness problem.
              if (upstreamResponse.status === 401) {
                const responseBody =
                  await upstreamResponse.text();

                throw new Error(
                  `SandBase rejected the current traffic access token: ${responseBody.slice(0, 600)}`
                );
              }

              // 2xx / 3xx means the gateway reached the application.
              // A 404 also proves an HTTP server answered on this port.
              if (
                (upstreamResponse.status >= 200 &&
                  upstreamResponse.status < 400) ||
                upstreamResponse.status === 404
              ) {
                const verifiedStatus =
                  upstreamResponse.status;

                await upstreamResponse.body?.cancel();

                console.log("[Nova0 Preview] Preview verified:", {
                  sandboxId,
                  host: new URL(previewUrl).hostname,
                  status: verifiedStatus,
                });

                return {
                  ok: true,
                  url: previewUrl,
                  trafficAccessToken: currentToken,
                  status: verifiedStatus,
                };
              }

              // 5xx can indicate the app is still compiling or
              // the external application-port gateway is warming up.
              if (upstreamResponse.status >= 500) {
                const responseBody =
                  await upstreamResponse.text();

                lastFailure =
                  `HTTP ${upstreamResponse.status}: ${responseBody.slice(0, 600)}`;

                console.warn(
                  `[Nova0 Preview] Gateway check ${attempt}/10 returned ${lastFailure}`
                );

                if (attempt < 10) {
                  await delay(1500);
                }

                continue;
              }

              const responseBody =
                await upstreamResponse.text();

              throw new Error(
                `SandBase preview check returned HTTP ${upstreamResponse.status}: ${responseBody.slice(0, 600)}`
              );
            }

            // Include the server log if the external gateway never
            // became reachable.
            const serverLogs = await sandbox.commands.run(
              "tail -n 80 /tmp/nova0-next.log 2>/dev/null || true",
              {
                cwd: "/home/user",
                timeoutMs: 5000,
              }
            );

            throw new Error(
              [
                `SandBase preview did not become reachable after 10 attempts. Last error: ${lastFailure}`,
                "Next.js logs:",
                serverLogs.stdout,
                serverLogs.stderr,
              ]
                .filter(Boolean)
                .join("\n")
            );
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : String(error);

            console.error(
              "[Nova0 Preview] Could not prepare preview:",
              message
            );

            return {
              ok: false,
              error: message,
            };
          }
        }
      );
    }

    // --------------------------------------------------
    // 14. DETERMINE FINAL GENERATION STATUS
    // --------------------------------------------------

    const verifiedPreview = previewResult.ok
      ? previewResult
      : null;

    const sandboxUrl = verifiedPreview?.url ?? null;

    const previewError = verifiedPreview
      ? null
      : previewResult.error;

    const isError =
      generatedFilePaths.length === 0 ||
      verifiedPreview === null;

    // --------------------------------------------------
    // 15. SAVE RESULT TO DATABASE
    // --------------------------------------------------

    await step.run("save-result", async () => {
      if (!verifiedPreview) {
        const errorMessage =
          generatedFilePaths.length === 0
            ? "The coding agent could not generate the requested files. Please try again."
            : `Your code files were generated, but the preview could not be started or reached: ${
                previewError ?? "Unknown preview error."
              }`;

        return prisma.orm.public.Message.create({
          projectId: event.data.projectId,

          content: errorMessage,

          role: MessageRole.ASSISTANT,

          type: MessageType.ERROR,
        });
      }

      return prisma.orm.public.Message.create({
        projectId: event.data.projectId,

        content: responseText || summary,

        role: MessageRole.ASSISTANT,

        type: MessageType.RESULT,

        fragments: (fragments) =>
          fragments.create({
            sandboxUrl: verifiedPreview.url,

            trafficAccessToken:
              verifiedPreview.trafficAccessToken,

            title: fragmentTitle,

            files,
          }),
      });
    });

    // --------------------------------------------------
    // 16. RETURN FINAL RESULT
    // --------------------------------------------------

    return {
      url: sandboxUrl,

      title: fragmentTitle,

      files,

      summary,

      isError,

      previewError,
    };
  }
);
