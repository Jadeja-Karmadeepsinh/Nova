import { serve } from "inngest/next";
import { inngest } from "@/features/inngest/client";
import { processTask, codeAgentFunction } from "@/features/inngest/functions";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [processTask, codeAgentFunction],
});
