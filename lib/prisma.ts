import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

// Na Vercelu integracja Prisma Postgres daje też DATABASE_URL_POOLED (pula, ok. 100 połączeń). Bezpośredni DATABASE_URL
// ma ich 5 i przy wdrożeniu (stara + nowa instancja) kończył się błędem P2037. Lokalnie tej zmiennej nie ma, więc zostaje
// DATABASE_URL. Migracje idą przez DIRECT_URL (schema.prisma), nie przez tego klienta.
const datasourceUrl = process.env.DATABASE_URL_POOLED || undefined;

export const prisma = globalForPrisma.prisma ?? new PrismaClient(datasourceUrl ? { datasourceUrl } : undefined);

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
