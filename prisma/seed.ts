import { PrismaClient } from '@prisma/client';
import { seedFxRates } from '../src/infrastructure/fx/fx-seed';

const prisma = new PrismaClient();

seedFxRates(prisma)
  .then(() => prisma.$disconnect())
  .catch((error: unknown) => {
    console.error(error);
    return prisma.$disconnect().finally(() => process.exit(1));
  });
