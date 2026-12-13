import 'dotenv/config';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import type { Contract, Models } from '../prisma/contract';
import type { Scalars } from '@prisma/orm-postgres/family-contract/types';
import contractJson from '../prisma/contract.json' with { type: 'json' };

export const contract = contractFromJson<Contract>(contractJson);

function normalizePostgresUrl(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl);
        const sslmode = parsed.searchParams.get("sslmode")?.toLowerCase();
        if (
            sslmode === "prefer" ||
            sslmode === "require" ||
            sslmode === "verify-ca"
        ) {
            parsed.searchParams.set("sslmode", "verify-full");
            return parsed.toString();
        }
        return rawUrl;
    } catch {
        return rawUrl;
    }
}

function createDb() {
    const rawUrl = process.env["DATABASE_URL"];

    if(!rawUrl) {
        throw new Error("DATABASE_URL is not set");
    }

    const url = normalizePostgresUrl(rawUrl);
    return postgres({ contract, url });
}

const globalForDb = globalThis as unknown as {
    prisma: ReturnType<typeof createDb> | undefined
}

export const prisma = globalForDb.prisma ?? createDb();

if (process.env.NODE_ENV !== "production") {
    globalForDb.prisma = prisma;
}

//TODO: learn about this
export { MessageRole, MessageType } from './enums';

export type Fragment = Scalars<Models.public_Fragment>;
