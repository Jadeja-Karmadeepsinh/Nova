import 'dotenv/config';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import type { Contract } from '../prisma/contract';
import contractJson from '../prisma/contract.json' with { type: 'json' };

export const contract = contractFromJson<Contract>(contractJson);

function createDb() {
    const url = process.env["DATABASE_URL"];

    if(!url) {
        throw new Error("DATABASE_URL is not set");
    }

    return postgres({ contract, url });
}

const globalForDb = globalThis as unknown as {
    prisma: ReturnType<typeof createDb> | undefined
}

export const prisma = globalForDb.prisma ?? createDb();

if (process.env.NODE_ENV !== "production") {
    globalForDb.prisma = prisma;
}
