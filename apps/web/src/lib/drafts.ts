import { createContext, useEffect, useState } from 'react';
import {
  consumption,
  local,
  parents,
  reserved,
  resolveChild,
  supplies,
  type Balance,
  type Load,
} from './draft-plan';
import Dexie, { liveQuery, type EntityTable } from 'dexie';

export type DraftFields = [string, string][];
export type ReviewLine = {
  label: string;
  value?: string;
  detail?: string;
  total?: boolean;
};
type Pending = {
  key: string;
  body: object;
  summary: string | ReviewLine[];
  uncertain: boolean;
};
export type Draft = {
  id: string;
  userId: string;
  installationId: string;
  schemaVersion: 1;
  revision?: string;
  mode: string;
  fields: DraftFields;
  createdAt: number;
  updatedAt: number;
  state: 'draft' | 'pending' | 'conflict';
  idempotencyKey?: string;
  pending?: Pending;
};
export type Option = {
  id: string;
  title: string;
  skuName?: string;
  article?: string;
  brand?: string;
  packGrams?: number;
  version?: string;
  quantity?: string;
  number?: string;
  load?: Load;
  source?: string;
};
type Choices = {
  key: string;
  userId: string;
  options: Option[];
  updatedAt: number;
};
type Account = { id: string; signature: string };
type Installation = { key: string; id: string };

const db = new Dexie('bobik-drafts') as Dexie & {
  drafts: EntityTable<Draft, 'id'>;
  choices: EntityTable<Choices, 'key'>;
  accounts: EntityTable<Account, 'id'>;
  installations: EntityTable<Installation, 'key'>;
};
db.version(1).stores({
  drafts: 'id, userId, [userId+mode]',
  choices: 'key,userId',
  accounts: 'id',
  installations: 'key',
});
export const DraftAccess = createContext<{
  userId: string;
  online: boolean;
} | null>(null);
export const DraftInput = createContext<DraftFields>([]);
export const draftLifetime = 7 * 24 * 60 * 60 * 1000;
export const storageFailure =
  'Хранилище устройства недоступно. Черновик может быть не сохранён.';

export function activeDraftId() {
  return (
    new URLSearchParams(location.search).get('draft') ||
    (history.state?.bobikDraft as string | undefined)
  );
}
export async function readDraft(
  userId: string,
  mode: string,
  id = activeDraftId(),
) {
  if (mode.startsWith('corrections')) return db.drafts.get({ userId, mode });
  if (!id) return;
  const draft = await db.drafts.get(id);
  if (!draft || draft.userId !== userId || draft.mode !== mode)
    throw new DraftConflict();
  return draft;
}
export const listDrafts = (userId: string) =>
  db.drafts.where({ userId }).sortBy('createdAt');
export function useDrafts(userId?: string) {
  const [result, set] = useState<{
    userId: string;
    items: Draft[];
    error?: string;
  }>();
  useEffect(() => {
    if (!userId) return;
    const subscription = liveQuery(() => listDrafts(userId)).subscribe({
      next: (items) => set({ userId, items }),
      error: () => set({ userId, items: [], error: storageFailure }),
    });
    return () => subscription.unsubscribe();
  }, [userId]);
  return result?.userId === userId ? result : undefined;
}
export class DraftDependency extends Error {}
function validateLinks(next: Draft, previous: Draft | undefined, all: Draft[]) {
  const used = reserved(all, next.id);
  const inputs = all
    .filter((d) => d.id !== next.id && !d.pending)
    .flatMap(supplies);
  for (const [id, n] of consumption(next.mode, next.fields)) {
    if (!local(id)) continue;
    const item = inputs.find((x) => x.id === id);
    if (!item || n + (used.get(id) ?? 0n) > item.amount)
      throw new DraftDependency(
        'Проверьте источник и вес. Часть остатка уже указана в других черновиках.',
      );
  }
  if (!previous) return;
  const outputs = supplies(next);
  for (const old of supplies(previous)) {
    if (!used.has(old.id)) continue;
    const changed = outputs.find((x) => x.id === old.id);
    if (
      !changed ||
      changed.source !== old.source ||
      changed.number !== old.number ||
      changed.amount < used.get(old.id)!
    )
      throw new DraftDependency(
        'Эта позиция нужна следующему черновику. Сначала измените зависимый документ.',
      );
  }
}

export const countDrafts = (userId: string) =>
  db.drafts.where({ userId }).count();
export class DraftConflict extends Error {
  constructor() {
    super(
      'Черновик изменён в другой вкладке. Обновите страницу перед продолжением.',
    );
  }
}
function checkVersion(actual: Draft | undefined, expected: Draft | undefined) {
  if (actual?.id !== expected?.id || actual?.revision !== expected?.revision)
    throw new DraftConflict();
}
export async function clearDraft(expected: Draft, balances?: Balance[]) {
  await db.transaction('rw', db.drafts, async () => {
    checkVersion(await db.drafts.get(expected.id), expected);
    if (expected.pending && !balances)
      throw new DraftDependency('Сначала проверьте результат отправки.');
    for (const child of await listDrafts(expected.userId)) {
      if (!parents(child).includes(expected.id)) continue;
      if (!balances || child.pending)
        throw new DraftDependency(
          'Сначала удалите или измените связанные черновики.',
        );
      await db.drafts.put(resolveChild(child, expected, balances));
    }
    await db.drafts.delete(expected.id);
  });
}

export async function clearDrafts(userId: string) {
  await db.transaction('rw', db.drafts, db.choices, db.accounts, async () => {
    await db.drafts.where({ userId }).delete();
    await db.choices.where({ userId }).delete();
    await db.accounts.delete(userId);
  });
}

export async function verifyDraftAccess(userId: string, signature: string) {
  await db.transaction('rw', db.drafts, db.choices, db.accounts, async () => {
    const previous = await db.accounts.get(userId);
    if (previous && previous.signature !== signature) await clearDrafts(userId);
    await db.accounts.put({ id: userId, signature });
  });
}

async function saveDraft(
  expected: Draft | undefined,
  id: string,
  userId: string,
  mode: string,
  fields: DraftFields,
  state: Draft['state'],
  pending?: Pending,
) {
  return db.transaction(
    'rw',
    db.drafts,
    db.installations,
    db.accounts,
    async () => {
      if (!(await db.accounts.get(userId))) throw new DraftConflict();
      const previous = mode.startsWith('corrections')
        ? await readDraft(userId, mode)
        : await db.drafts.get(id);
      if (previous && (previous.userId !== userId || previous.mode !== mode))
        throw new DraftConflict();
      checkVersion(previous, expected);
      if (
        previous?.pending &&
        state !== 'conflict' &&
        pending?.key !== previous.pending.key
      )
        throw new DraftConflict();
      let installation = await db.installations.get('local');
      if (!installation) {
        installation = { key: 'local', id: crypto.randomUUID() };
        await db.installations.add(installation);
      }
      const now = Date.now();
      const draft: Draft = {
        revision: crypto.randomUUID(),
        id,
        userId,
        mode,
        schemaVersion: 1,
        installationId: installation.id,
        fields,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
        state,
        idempotencyKey: pending?.key,
        pending,
      };
      if (!previous?.pending && state !== 'conflict')
        validateLinks(draft, previous, await listDrafts(userId));
      if (pending && parents(draft).length)
        throw new DraftDependency('Сначала проведите исходные черновики.');
      await db.drafts.put(draft);
      return draft;
    },
  );
}

// Serialize autosaves from this form; IndexedDB checks the version shared across tabs.
export class DraftWriter {
  private tail: Promise<unknown> = Promise.resolve();
  readonly id: string;
  constructor(
    private current?: Draft,
    id: string = crypto.randomUUID(),
  ) {
    this.id = current?.id ?? id;
  }
  save(
    user: string,
    mode: string,
    fields: DraftFields,
    state: Draft['state'],
    pending?: Pending,
  ) {
    const task = this.tail.then(async () => {
      this.current = await saveDraft(
        this.current,
        this.id,
        user,
        mode,
        fields,
        state,
        pending,
      );
      return this.current.updatedAt;
    });
    this.tail = task.catch(() => undefined);
    return task;
  }
  clear(balances?: Balance[]) {
    const task = this.tail.then(async () => {
      if (this.current) await clearDraft(this.current, balances);
      this.current = undefined;
    });
    this.tail = task.catch(() => undefined);
    return task;
  }
}
// A complete refresh must also drop groups whose final batch has been consumed.
export async function replaceChoiceGroups(
  userId: string,
  prefix: string,
  groups: Map<string, Option[]>,
) {
  await db.transaction('rw', db.accounts, db.choices, async () => {
    if (!(await db.accounts.get(userId))) return;
    const keys = await db.choices.where({ userId }).primaryKeys();
    const start = JSON.stringify([userId, prefix]).slice(0, -2);
    await db.choices.bulkDelete(keys.filter((key) => key.startsWith(start)));
    await db.choices.bulkPut(
      [...groups].map(([path, options]) => ({
        key: JSON.stringify([userId, path]),
        userId,
        options,
        updatedAt: Date.now(),
      })),
    );
  });
}
export const readChoices = (userId: string, path: string) =>
  db.choices.get(JSON.stringify([userId, path]));
export const saveChoices = (
  userId: string,
  path: string,
  options: Option[],
  replace = false,
) =>
  db.transaction('rw', db.choices, db.accounts, async () => {
    if (!(await db.accounts.get(userId))) return;
    const previous = replace ? undefined : await readChoices(userId, path);
    const items = new Map(
      [
        ...options,
        ...(previous?.options ?? []).filter(
          (item) => !options.some((option) => option.id === item.id),
        ),
      ].map((item) => [item.id, item]),
    );
    await db.choices.put({
      key: JSON.stringify([userId, path]),
      userId,
      options: [...items.values()],
      updatedAt: Date.now(),
    });
  });

export function formFields(form: HTMLFormElement): DraftFields {
  return [...new FormData(form)].flatMap(([key, value]) =>
    typeof value === 'string' &&
    value.length <=
      (key === 'load'
        ? 2048
        : key.startsWith('sku-') && key.endsWith('Label')
          ? 800
          : 500)
      ? [[key, value]]
      : [],
  );
}
