// import type { AgentResult } from "@inngest/agent-kit";
// import { Sandbox } from "e2b";

// //TODO: learn about all these
// export interface CodeAgentState {
//   sandboxId: string;
//   summary: string;
//   files: Record<string, string>;
// }

// function textFromMessage(
//   message: AgentResult["output"][number]
// ): string | undefined {
//   if (message.type !== "text") {
//     return undefined;
//   }

//   if (Array.isArray(message.content)) {
//     return message.content
//       .map((part) => (typeof part === "string" ? part : part.text ?? ""))
//       .join("");
//   }

//   return message.content;
// }

// /**
//  * Extract the text of the most recent assistant message from an agent result.
//  */
// // export function lastAssistantTextMessageContent(
// //   result: AgentResult
// // ): string | undefined {
// //   for (let i = result.output.length - 1; i >= 0; i--) {
// //     const message = result.output[i];
// //     if (message.role !== "assistant") {
// //       continue;
// //     }

// //     const text = textFromMessage(message);
// //     if (text !== undefined) {
// //       return text;
// //     }
// //   }

// //   return undefined;
// // }

// /** Plain text from agent output, with a fallback when nothing is found. */
// export function agentOutputText(
//   output: AgentResult["output"],
//   fallback: string
// ): string {
//   return lastAssistantTextMessageContent({ output } as AgentResult) ?? fallback;
// }

// /** Save `<task_summary>` from the agent's latest reply into network state. */
// export function captureTaskSummary(
//   result: AgentResult,
//   network?: { state: { data: { summary?: string } } }
// ) {
//   const text = lastAssistantTextMessageContent(result);
//   if (text?.includes("<task_summary>") && network) {
//     network.state.data.summary = text;
//   }
// }

// export async function connectSandbox(sandboxId: string) {
//   return Sandbox.connect(sandboxId);
// }

// //@ts-ignore
// export function lastAssistantTextMessageContent(result){
  
//   const lastAssistantTextMessageIndex = result.output.findLastIndex(
//       //@ts-ignore
//       (message) => message.role === "assistant"
//   )

//   const message = result.output[lastAssistantTextMessageIndex] 

//   //@ts-ignore
//   return message?.content ? typeof message.content === "string" ? message.content : message.content.map((c)=>c.text).join("") : undefined
// }


//TODO: learn about all this
import type { AgentResult } from "@inngest/agent-kit";
import { Sandbox } from "e2b";

export interface CodeAgentState {
  sandboxId: string;
  summary: string;
  files: Record<string, string>;
}

function textFromMessage(
  message: AgentResult["output"][number]
): string | undefined {
  if (message.type !== "text") {
    return undefined;
  }

  if (typeof message.content === "string") {
    return message.content;
  }

  if (Array.isArray(message.content)) {
    return message.content
      .map((part) =>
        typeof part === "string" ? part : part.text ?? ""
      )
      .join("");
  }

  return undefined;
}

export function lastAssistantTextMessageContent(
  result: Pick<AgentResult, "output">
): string | undefined {
  for (let i = result.output.length - 1; i >= 0; i--) {
    const message = result.output[i];

    if (message.role !== "assistant") {
      continue;
    }

    const text = textFromMessage(message);

    if (text !== undefined) {
      return text;
    }
  }

  return undefined;
}

export function agentOutputText(
  output: AgentResult["output"],
  fallback: string
): string {
  return (
    lastAssistantTextMessageContent({ output }) ?? fallback
  );
}

export function captureTaskSummary(
  result: AgentResult,
  network?: { state: { data: { summary?: string } } }
): void {
  const text = lastAssistantTextMessageContent(result);

  if (!text || !network) {
    return;
  }

  const match = text.match(
    /<task_summary>([\s\S]*?)<\/task_summary>/
  );

  if (match) {
    network.state.data.summary = match[1].trim();
  }
}

export async function connectSandbox(sandboxId: string) {
  return Sandbox.connect(sandboxId);
}
