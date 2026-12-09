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
  connectSandbox,
} from "./utils";

//TODO: learn about all this
// State maintained by the coding agent.
export interface CodeAgentState {
  sandboxId: string;
  summary: string;
  files: Record<string, string>;
}

// Simple test Inngest function.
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

// Main AI coding agent.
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

    const sandboxId = await step.run("get-sandbox-id", async () => {
      const sandbox = await Sandbox.create(
        "tpl_28f3dedbac884b6bae423cb27e1379de"
      );

      return sandbox.sandboxId;
    });

    // Connect once and reuse this connection.
    const sandbox = await connectSandbox(sandboxId);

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
          .orderBy((m) => m.createdAt.asc())
          .all();

        // Only send the latest 8 messages to the AI.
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

      description: "An expert coding agent",

      system: PROMPT,

      model: openRouterModel,

      tools: [
        // ==============================================
        // TOOL 1: TERMINAL
        // ==============================================

        createTool({
          name: "terminal",

          description: "Use the terminal to run commands in the sandbox.",

          parameters: z.object({
            command: z.string(),
          }),

          handler: async ({ command }, { step }) => {
            return (
              (await step?.run(
                nextToolStepId("terminal"),
                async () => {
                  const buffers = {
                    stdout: "",
                    stderr: "",
                  };

                  try {
                    const result = await sandbox.commands.run(command, {
                      onStdout(data) {
                        buffers.stdout += data;
                      },

                      onStderr(data) {
                        buffers.stderr += data;
                      },
                    });

                    return [result.stdout, result.stderr]
                      .filter(Boolean)
                      .join("\n");
                  } catch (error) {
                    console.error("Terminal command failed:", error);

                    return [
                      `Command failed: ${error}`,
                      `stdout: ${buffers.stdout}`,
                      `stderr: ${buffers.stderr}`,
                    ].join("\n");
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
                  console.error("File write failed:", error);

                  return {
                    success: false,
                    message: `Failed to write ${path}: ${error}`,
                  };
                }
              }
            );

            if (!writeResult) {
              return "File writing tool could not execute.";
            }

            if ("files" in writeResult && writeResult.success && network) {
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
                    console.error("File reading failed:", error);

                    return `Error reading files: ${error}`;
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
          console.log("Agent response:", result);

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

        // Stop the coding agent once it has generated
        // the task summary.
        if (summary) {
          return;
        }

        // Otherwise, continue using the coding agent.
        return codeAgent;
      },
    });

    // --------------------------------------------------
    // 9. RUN THE CODING AGENT
    // --------------------------------------------------

    const result = await network.run(event.data.value, {
      state,
    });

    console.log("Final agent result:", result);

    const rawSummary = result.state.data.summary?.trim() ?? "";

    const files = result.state.data.files ?? {};

    const generatedFilePaths = Object.keys(files);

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

    console.log("Raw agent summary:", rawSummary);
    console.log("Final summary:", summary);
    console.log("Generated files:", files);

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

    // Give the title generator both the original request
    // and the implementation summary.
    const titleInput = `User request: ${event.data.value} Implementation summary: ${summary} Generate a short title for this task.`;

    const [
      { output: fragmentTitleOutput },
      { output: responseOutput },
    ] = await Promise.all([
      fragmentTitleGenerator.run(titleInput, { step }),

      responseGenerator.run(summary, { step }),
    ]);

    // Extract and clean the generated title.
    const generatedTitle = agentOutputText(
      fragmentTitleOutput,
      ""
    )
      .trim()
      .replace(/^["']|["']$/g, "")
      .replace(/\s+/g, " ");

    // Reject useless model responses.
    const invalidTitle =
      !generatedTitle ||
      /please provide|code task|cannot generate|no task|untitled/i.test(
        generatedTitle
      );

    // Deterministic fallback title from the original request.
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

    // Generate the response shown to the user.
    const responseText = agentOutputText(
      responseOutput,
      "Your requested files have been generated. Check the preview and verify the implementation."
    ).trim();

    console.log("Generated title:", fragmentTitle);
    console.log("Generated response:", responseText);

    // --------------------------------------------------
    // 13. CHECK WHETHER GENERATION SUCCEEDED
    // --------------------------------------------------

    // A missing explicit summary does not automatically
    // mean failure if the agent actually generated files.
    const isError = generatedFilePaths.length === 0;

    // --------------------------------------------------
    // 14. GET SANDBOX PREVIEW URL
    // --------------------------------------------------

    const sandboxUrl = await step.run(
      "get-sandbox-url",
      async () => {
        return `https://${sandbox.getHost(3000)}`;
      }
    );

    // --------------------------------------------------
    // 15. SAVE RESULT TO DATABASE
    // --------------------------------------------------

    await step.run("save-result", async () => {
      if (isError) {
        return prisma.orm.public.Message.create({
          projectId: event.data.projectId,

          content: "Something went wrong. Please try again.",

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
            sandboxUrl,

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
    };
  }
);
