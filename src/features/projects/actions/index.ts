"use server";

import { getCurrentUser } from "@/features/auth/actions/index";
import { inngest } from "@/features/inngest/client";
import { MessageRole, MessageType, prisma } from "@/lib/db";
import { generateSlug } from "random-word-slugs";

export type { MessageRole, MessageType };

export const createProject = async (value: string) => {
    const user = await getCurrentUser();

    if(!user) {
        return {
            error: "Unauthorized",
        }
    }

    try {
        const project = await prisma.orm.public.Project.create({
            name: generateSlug(2, { format: "kebab" }),
            userId: user.id,
            messages: (messages) => 
                messages.create({
                    content: value,
                    role: MessageRole.USER,
                    type: MessageType.RESULT,
                }),
        });

        try {
            await inngest.send({
                name: "code-agent/run",
                data: {
                    value,
                    projectId: project.id,
                },
            });
        } catch (sendError) {
            await prisma.orm.public.Message.create({
                projectId: project.id,
                content: "Failed to start background code generation job. Please ensure Inngest is running and submit a follow-up prompt.",
                role: MessageRole.ASSISTANT,
                type: MessageType.ERROR,
            }).catch(() => {});
            console.error("❌ Error enqueueing initial generation:", sendError);
        }

        return project;
    } catch (error) {
        console.error("❌ Error creating project:", error);
        return {
            error: "Failed to create project",
        }
    }
}

export const getProjects = async () => {
    const user = await getCurrentUser();

    if (!user) {
        return {
            error: "Unauthorized",
        }
    }

    try {
        const projects = await prisma.orm.public.Project
                                .where({ userId: user.id })
                                .orderBy((p) => p.createdAt.desc())
                                .all();

        return projects;
    } catch (error) {
        console.error("❌ Error getting projects:", error);
        return {
            error: "Failed to get projects",
        }
    }
}

export const getProjectById = async (id: string) => {
    const user = await getCurrentUser();

    if (!user) {
        return {
            error: "Unauthorized",
        }
    }

    try {
        const project = await prisma.orm.public.Project
                                .where({ id, userId: user.id })
                                .include("messages")
                                .first();

        if (!project) {
            return {
                error: "Project not found",
            }
        }

        return project;
    } catch (error) {
        console.error("❌ Error getting project by id:", error);
        return {
            error: "Failed to get project by id",
        }
    }
}
