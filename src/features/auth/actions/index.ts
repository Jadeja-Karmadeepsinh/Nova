"use server";

import { auth, currentUser } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";

export async function onBoardUser() {
    const { userId } = await auth(); //userid from clerk

    if(!userId) {
        return;
    }

    const clerkUser = await currentUser(); //user object from clerk

    if(!clerkUser) {
        return;
    }

    //TODO: learn about this two
    const email = clerkUser.primaryEmailAddress?.emailAddress ?? clerkUser.emailAddresses[0]?.emailAddress ?? null;
    const name = clerkUser?.fullName ?? ([clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ") || null);

    await prisma.orm.public.User.upsert({
        conflictOn: {
            clerkId: userId
        },
        create: {
            clerkId: userId,
            email,
            firstName: clerkUser.firstName,
            lastName: clerkUser.lastName,
            name,
            imageUrl: clerkUser.imageUrl,
        },
        update: {
            email,
            firstName: clerkUser.firstName,
            lastName: clerkUser.lastName,
            name,
            imageUrl: clerkUser.imageUrl,
        }
    });
}

export const getCurrentUser = async () => {
    try {
        const user = await currentUser();

        if(!user) {
            return null;
        }

        let dbUser = await prisma.orm.public.User.where({
            clerkId: user.id
        })
        .select("id", "email", "name", "imageUrl", "clerkId")
        .first();

        if (!dbUser) {
            await onBoardUser();
            dbUser = await prisma.orm.public.User.where({
                clerkId: user.id
            })
            .select("id", "email", "name", "imageUrl", "clerkId")
            .first();
        }

        return dbUser;
    } catch (error) {
        console.error("❌ Error fetching current user:", error);
        return null;
    }
}   
