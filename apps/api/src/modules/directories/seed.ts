import { PrismaClient } from '@prisma/client';
import { normalize } from '../../lib/http.js';

async function seed() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    process.env.NODE_ENV === 'production' ||
    !['localhost', '127.0.0.1'].includes(url.hostname)
  ) {
    throw new Error('Synthetic data requires local development PostgreSQL');
  }
  const prisma = new PrismaClient();
  try {
    const material = 'Тестовое сырьё';
    const product = 'Тестовая продукция';
    const supplier = 'Тестовый поставщик';
    const customer = 'Тестовый получатель';
    await prisma.$transaction([
      prisma.materialType.createMany({
        data: { name: material, nameNormalized: normalize(material) },
        skipDuplicates: true,
      }),
      prisma.productType.createMany({
        data: { name: product, nameNormalized: normalize(product) },
        skipDuplicates: true,
      }),
      prisma.supplier.createMany({
        data: { name: supplier, nameNormalized: normalize(supplier) },
        skipDuplicates: true,
      }),
      prisma.customer.createMany({
        data: { name: customer, nameNormalized: normalize(customer) },
        skipDuplicates: true,
      }),
    ]);
    const dried = await prisma.productType.findUniqueOrThrow({
      where: { nameNormalized: normalize(product) },
    });
    await prisma.materialType.updateMany({
      where: { nameNormalized: normalize(material), productTypeId: null },
      data: { productTypeId: dried.id },
    });
    await prisma.sku.createMany({
      data: [50, 100].map((packGrams) => ({
        article: '00' + packGrams,
        code: 'TEST-' + packGrams,
        name: product + ' ' + packGrams + ' г',
        productTypeId: dried.id,
        packGrams,
      })),
      skipDuplicates: true,
    });
  } finally {
    await prisma.$disconnect();
  }
}

try {
  await seed();
} catch {
  process.stderr.write(
    'Начальные данные требуют локальной базы с применёнными миграциями.\n',
  );
  process.exitCode = 1;
}
