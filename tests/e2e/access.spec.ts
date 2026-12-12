import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('администратор входит, меняет пароль, управляет сотрудником и справочником', async ({
  page,
}) => {
  const login = process.env.E2E_ADMIN_LOGIN;
  const temporary = process.env.E2E_ADMIN_PASSWORD;
  if (!login || !temporary)
    throw new Error(
      'Set E2E_ADMIN_LOGIN and E2E_ADMIN_PASSWORD from the local bootstrap',
    );
  const password = randomBytes(24).toString('base64url');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/login');
  await page.getByLabel('Логин').fill(login);
  await page.getByLabel('Пароль', { exact: true }).fill(temporary);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(
    page.getByRole('heading', { name: 'Смените временный пароль' }),
  ).toBeVisible();
  await page.getByLabel('Текущий пароль').fill(temporary);
  await page.getByLabel('Новый пароль').fill(password);
  await page.getByRole('button', { name: 'Сменить пароль' }).click();
  await expect(page.getByRole('navigation')).toBeVisible();

  await page.getByRole('link', { name: 'Сотрудники' }).click();
  const staff = `test-${randomUUID()}`;
  const createUser = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Новый сотрудник' }) });
  await createUser.getByLabel('Логин').fill(staff);
  await createUser.getByLabel('Имя сотрудника').fill('Сотрудник для проверки');
  await createUser.getByLabel('Производство').check();
  await createUser.getByLabel('Отгрузки').check();
  await createUser.getByRole('button', { name: 'Создать сотрудника' }).click();
  await expect(
    page.getByRole('heading', { name: `Временный пароль для ${staff}` }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Скрыть пароль' }).click();

  await page.getByRole('link', { name: 'Справочники' }).click();
  const directory = `Тестовый справочник ${randomUUID()}`;
  const createRow = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Новая запись' }) });
  await createRow.getByLabel('Название').fill(directory);
  await createRow.getByRole('button', { name: 'Добавить' }).click();
  await page.getByLabel('Поиск').fill(directory);
  const row = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: directory }) });
  await row.getByLabel('Активна').uncheck();
  await row.getByRole('button', { name: 'Сохранить запись' }).click();
  await expect(row.getByText('В архиве')).toBeVisible();
  await page.getByRole('link', { name: 'Профиль' }).click();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
});
