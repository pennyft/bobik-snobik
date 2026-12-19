import Dexie, { type EntityTable } from 'dexie';
import { createContext } from 'react';

export type DraftFields = [string, string][];
export type Pending = {
  key: string;
  body: object;
  summary: string;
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
  packGrams?: number;
  version?: string;
  quantity?: string;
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
export const readDraft = (userId: string, mode: string) =>
  db.drafts.get({ userId, mode });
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
export async function clearDraft(expected: Draft) {
  await db.transaction('rw', db.drafts, async () => {
    checkVersion(await db.drafts.get(expected.id), expected);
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
      const previous = await readDraft(userId, mode);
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
        id: previous?.id ?? crypto.randomUUID(),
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
      await db.drafts.put(draft);
      return draft;
    },
  );
}

// Serialize autosaves from this form; IndexedDB checks the version shared across tabs.
export class DraftWriter {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private current?: Draft) {}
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
  async clear() {
    await this.tail;
    if (this.current) await clearDraft(this.current);
    this.current = undefined;
  }
}
export const readChoices = (userId: string, path: string) =>
  db.choices.get(JSON.stringify([userId, path]));
export const saveChoices = (userId: string, path: string, options: Option[]) =>
  db.transaction('rw', db.choices, async () => {
    const previous = await readChoices(userId, path);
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
      options: [...items.values()].slice(0, 100),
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
