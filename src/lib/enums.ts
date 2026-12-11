import type { Models } from "@/prisma/contract";

export type MessageRole = Models.public_Message["role"];
export const MessageRole = {
  USER: "USER",
  ASSISTANT: "ASSISTANT",
} as const satisfies Record<MessageRole, MessageRole>;

export type MessageType = Models.public_Message["type"];
export const MessageType = {
  RESULT: "RESULT",
  ERROR: "ERROR",
} as const satisfies Record<MessageType, MessageType>;
