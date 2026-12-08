"use server";

import { getCurrentUser } from "@/features/auth/actions/index";
import { inngest } from "@/features/inngest/client";
import { prisma } from "@/lib/db";
import { generateSlug } from "random-word-slugs";

const MessageRole = prisma.enums.public.MessageRole.members;
export type MessageRole = (typeof MessageRole)[keyof typeof MessageRole];

const MessageType = prisma.enums.public.MessageType.members;
export type MessageType = (typeof MessageType)[keyof typeof MessageType];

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

        // TODO: Send the project to the inngest 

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
