// "use server";

// import { getCurrentUser } from "@/features/auth/actions";
// import { inngest } from "@/features/inngest/client";
// import { prisma } from "@/lib/db";
// import { MessageRole, MessageType } from "@/lib/db";

// //TODO: learn about this
// /**
//  * Create a new user message in a project and kick off an agent run.
//  *
//  * Verifies the caller owns the target project, stores the message, then sends a
//  * `code-agent/run` event so the coding agent generates a response.
//  *
//  * @param value - The message content typed by the user.
//  * @param projectId - The project the message belongs to.
//  * @returns The newly created message record.
//  * @throws If the user is unauthorized or the project is not found.
//  */
// export const createMessage = async (value: string, projectId: string) => {
//   const user = await getCurrentUser();

//   if (!user) {
//     throw new Error("Unauthorized");
//   }

//   const project = await prisma.orm.public.Project.first({
//     id: projectId,
//     userId: user.id,
//   });

//   if (!project) {
//     throw new Error("Project not found");
//   }

//   const newMessage = await prisma.orm.public.Message.create({
//     projectId,
//     content: value,
//     role: MessageRole.USER,
//     type: MessageType.RESULT,
//   });

//   await inngest.send({
//     name: "code-agent/run",
//     data: {
//       value,
//       projectId,
//     },
//   });

//   return newMessage;
// };

// /**
//  * List all messages for a project, oldest first, including their fragments.
//  *
//  * Ensures the signed-in user owns the project before returning anything.
//  *
//  * @param projectId - The project whose messages should be returned.
//  * @returns The project's messages (with related fragments) ordered by `updatedAt`.
//  * @throws If the user is unauthorized or the project is not found.
//  */
// export const getMessages = async (projectId: string) => {
//   const user = await getCurrentUser();

//   if (!user) {
//     throw new Error("Unauthorized");
//   }

//   const project = await prisma.orm.public.Project.first({
//     id: projectId,
//     userId: user.id,
//   });

//   if (!project) {
//     throw new Error("Project not found or unauthorized");
//   }

//   return await prisma.orm.public.Message
//                 .where({ projectId })
//                 .include("fragments")
//                 .orderBy((m) => m.updatedAt.asc())
//                 .all();
// };


"use server";

import { getCurrentUser } from "@/features/auth/actions";
import { inngest } from "@/features/inngest/client";
import { prisma } from "@/lib/db";
import { MessageRole, MessageType } from "@/lib/db";
import { createPreviewUrl } from "@/lib/preview-url";

// Create a message and start the coding agent.
export const createMessage = async (
  value: string,
  projectId: string
) => {
  const user = await getCurrentUser();

  if (!user) {
    throw new Error("Unauthorized");
  }

  const project = await prisma.orm.public.Project.first({
    id: projectId,
    userId: user.id,
  });

  if (!project) {
    throw new Error("Project not found");
  }

  const newMessage = await prisma.orm.public.Message.create({
    projectId,
    content: value,
    role: MessageRole.USER,
    type: MessageType.RESULT,
  });

  try {
    await inngest.send({
      name: "code-agent/run",
      data: {
        value,
        projectId,
      },
    });
  } catch (error) {
    await prisma.orm.public.Message.create({
      projectId,
      content:
        "Failed to start the background code generation job. Please verify Inngest is running and try again.",
      role: MessageRole.ASSISTANT,
      type: MessageType.ERROR,
    }).catch(() => {});

    throw error;
  }

  return newMessage;
};

// Get messages and their fragments for the current user's project.
export const getMessages = async (projectId: string) => {
  const user = await getCurrentUser();

  if (!user) {
    throw new Error("Unauthorized");
  }

  const project = await prisma.orm.public.Project.first({
    id: projectId,
    userId: user.id,
  });

  if (!project) {
    throw new Error("Project not found or unauthorized");
  }

  const messages = await prisma.orm.public.Message
    .where({ projectId })
    .include("fragments")
    .orderBy((message) => message.updatedAt.asc())
    .all();

  // Never send the actual SandBase token to the frontend.
  // The browser receives only a signed preview URL.
  return messages.map((message) => {
    const fragment = message.fragments;

    if (!fragment) {
      return message;
    }

    const hasVerifiedPreview = Boolean(
      fragment.trafficAccessToken
    );

    return {
      ...message,

      fragments: {
        ...fragment,

        // Only expose a signed preview URL when verification succeeded and a token exists.
        sandboxUrl: hasVerifiedPreview
          ? createPreviewUrl(fragment.id)
          : "",

        // Explicitly remove the secret from the client response.
        trafficAccessToken: null,
      },
    };
  });
};
