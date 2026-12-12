import { expect, test } from '@playwright/test';

test('готовность PostgreSQL, manifest и офлайн-оболочка PWA', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Сервер доступен');

  const manifest = await page
    .locator('link[rel="manifest"]')
    .getAttribute('href');
  if (!manifest) throw new Error('Отсутствует ссылка на manifest');
  const response = await page.request.get(manifest);
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body).toMatchObject({
    name: 'Бобик Снобик',
    display: 'standalone',
    start_url: '/',
  });
  for (const size of [192, 512]) {
    const icon = await page.request.get(`/icon-${size}.png`);
    expect(icon.ok()).toBe(true);
    expect(icon.headers()['content-type']).toContain('image/png');
  }
  await page.evaluate(() =>
    navigator.serviceWorker.ready.then(() => undefined),
  );
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('status')).toHaveText(
    'Нет подтверждённой связи с сервером',
  );
  await expect(
    page.evaluate(async () => {
      const response = await caches.match('/health/ready');
      return response === undefined;
    }),
  ).resolves.toBe(true);
});
