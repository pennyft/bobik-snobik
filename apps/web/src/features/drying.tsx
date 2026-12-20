import { useContext, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { mass } from './shipment';
import {
  kg,
  productionWeightError,
  weightSchema,
  weightInGrams,
  normalizeWeightInput,
} from '@bobik/shared/weight';
import { api, type Entry, type Page } from '../lib/api';
import {
  DraftInput,
  DraftAccess,
  readDraft,
  clearDraft,
  type Draft,
} from '../lib/drafts';
import { DataTable, SectionHeading } from '../components/workspace';
import { ListControls, ListPagination, useList } from './access/admin';
import { field, message, RequiredField } from './access/forms';
import {
  BatchNumber,
  DraftText,
  Picker,
  directoryTitle,
  PostingForm,
  ProductionHistory,
  CorrectionActions,
  weight,
} from './inventory';

type Load = {
  operationId: string;
  id: string;
  batchId: string;
  number: string;
  name: string;
  weight: string;
  actor: string;
  createdAt: string;
  productId: string | null;
  productName: string | null;
};
const timestamp = (row: Load) =>
  new Date(row.createdAt).toLocaleString('ru-RU', { timeZone: 'Europe/Minsk' });
const finishPath = (id: string) =>
  '/production/finish?ovenId=' + encodeURIComponent(id);

export function Oven({ canPost, admin }: { canPost: boolean; admin: boolean }) {
  const [params] = useSearchParams();
  const batch = params.get('batchId');
  const history =
    params.get('view') === 'history' ||
    params.has('dateFrom') ||
    params.has('dateTo');
  const target = batch
    ? '/production?batchId=' + encodeURIComponent(batch)
    : '/production';
  return (
    <>
      <SectionHeading
        title="В печи"
        action={
          canPost && (
            <Link className="button" to="/production/new">
              Отправить в печь
            </Link>
          )
        }
      />
      <nav aria-label="Сушка" className="tabs">
        <Link aria-current={!history} to={target}>
          Активные загрузки
        </Link>
        <Link
          aria-current={history}
          to={target + (batch ? '&' : '?') + 'view=history'}
        >
          История выпуска
        </Link>
      </nav>
      {history ? (
        <ProductionHistory admin={admin} />
      ) : (
        <ActiveLoads canPost={canPost} admin={admin} batch={batch} />
      )}
    </>
  );
}
function ActiveLoads({
  canPost,
  admin,
  batch,
}: {
  canPost: boolean;
  admin: boolean;
  batch: string | null;
}) {
  const list = useList<Load>(
    '/oven-loads?sort=desc' +
      (batch ? '&batchId=' + encodeURIComponent(batch) : ''),
  );
  const current = list.result as (Page<Load> & { weight: string }) | undefined;
  return (
    <>
      {batch && <Link to="/production">Все загрузки</Link>}
      {current && (
        <p role="status">
          {list.search || batch ? 'По фильтру' : 'Всего в печи'}:{' '}
          <strong>{kg(current.weight)}</strong> · Загрузок: {current.total}
        </p>
      )}
      <ListControls list={list} />
      <DataTable
        layout="oven"
        label="Загрузки в печи"
        rows={current?.items ?? []}
        identify={(row) => row.id}
        columns={[
          {
            label: 'Сырьё',
            cell: (row) => (
              <Link to={'/raw-batches/' + row.batchId}>
                {row.name} · {row.number}
              </Link>
            ),
          },
          { label: 'Вес', cell: (row) => <strong>{kg(row.weight)}</strong> },
          { label: 'Загружено', cell: timestamp },
          { label: 'Сотрудник', cell: (row) => row.actor },
          {
            label: 'Сушка',
            cell: (row) =>
              canPost ? (
                <Link className="button secondary" to={finishPath(row.id)}>
                  Завершить сушку
                </Link>
              ) : (
                (row.productName ?? 'В печи')
              ),
          },
          ...(admin
            ? [
                {
                  label: 'Действия',
                  cell: (row: Load) => (
                    <CorrectionActions id={row.operationId} />
                  ),
                },
              ]
            : []),
        ]}
      />
      <ListPagination list={list} />
    </>
  );
}

async function activeLoad(id: string) {
  const result = await api<Page<Load>>(
    '/oven-loads?ovenId=' + encodeURIComponent(id),
  );
  const load = result.items[0];
  if (!load)
    throw Error(
      'Загрузка уже закрыта или недоступна. Проверьте историю выпуска.',
    );
  return load;
}

const productsPath = '/directories/product-types?pageSize=100';
function productWords(name: string) {
  return (
    name
      .toLowerCase()
      .replaceAll('ё', 'е')
      .match(/[\p{L}]{4,}/gu)
      ?.filter((word) => word !== 'сырье') ?? []
  );
}

export function FinishDrying() {
  const [params] = useSearchParams();
  const selected = params.get('ovenId');
  const { userId, online } = useContext(DraftAccess) ?? {};
  const [savedDraft, setSavedDraft] = useState<Draft>();
  const [load, setLoad] = useState<Load>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    async function open() {
      if (!userId) return;
      const draft = await readDraft(userId, 'drying');
      if (!active) return;
      setSavedDraft(draft);
      const saved = new URLSearchParams(draft?.fields).get('ovenId');
      const id = selected || saved;
      if (!id) throw Error('Выберите загрузку в списке «В печи».');
      if (saved && saved !== id)
        throw Error(
          'Сохранён черновик другой загрузки. Сначала проверьте его.',
        );
      const snapshot = new URLSearchParams(draft?.fields).get('load');
      if (snapshot && (!online || draft?.pending)) {
        const stored = JSON.parse(snapshot) as Load;
        if (
          stored.id !== id ||
          typeof stored.weight !== 'string' ||
          typeof stored.name !== 'string' ||
          (stored.productName !== null &&
            typeof stored.productName !== 'string')
        )
          throw Error('Не удалось проверить сохранённую загрузку.');
        if (active) setLoad(stored);
        return;
      }
      const current = await activeLoad(id);
      if (active) setLoad(current);
    }
    void open().catch((e) => {
      if (active) setError(message(e));
    });
    return () => {
      active = false;
    };
  }, [selected, userId, online, retry]);
  if (!load || (error && !savedDraft?.pending))
    return error ? (
      <section className="panel">
        <p role="alert">{error}</p>
        <div className="toolbar">
          <Link to="/production">К загрузкам</Link>
          {selected && savedDraft && (
            <Link to="/production/finish">Открыть черновик</Link>
          )}
          {savedDraft && !savedDraft.pending && (
            <button
              className="cancel-action"
              onClick={async () => {
                if (
                  !window.confirm(
                    'Удалить только черновик завершения сушки с этого устройства?',
                  )
                )
                  return;
                try {
                  await clearDraft(savedDraft);
                  setSavedDraft(undefined);
                  setError('');
                  setRetry(retry + 1);
                } catch (e) {
                  setError(message(e));
                }
              }}
            >
              Удалить черновик
            </button>
          )}
          <button
            className="secondary"
            onClick={() => {
              setError('');
              setRetry(retry + 1);
            }}
          >
            Повторить
          </button>
        </div>
      </section>
    ) : (
      <p role="status">Проверяем загрузку…</p>
    );
  const words = new Set(productWords(load.name));
  return (
    <PostingForm
      key={load.id}
      mode="drying"
      initialFields={
        load.productId && load.productName
          ? [
              ['product', load.productId],
              ['productLabel', load.productName],
            ]
          : undefined
      }
      title="Завершить сушку"
      confirmLabel="Завершить сушку"
      prepare={async (values) => {
        const output = weight(values, 'output');
        const batchNumber = field(values, 'batchNumber').trim();
        if (!batchNumber) throw Error('Введите номер партии');
        const productTypeId = field(values, 'product');
        const productName = field(values, 'productLabel');
        if (!productTypeId || !productName)
          throw Error('Выберите сушёную продукцию.');
        const current = await activeLoad(load.id);
        if (
          current.productId !== productTypeId ||
          current.productName !== productName
        ) {
          const page = await api<Page<Entry>>(
            productsPath + '&search=' + encodeURIComponent(productName),
          );
          if (
            !page.items.some(
              (item) =>
                item.active &&
                item.id === productTypeId &&
                item.name === productName,
            )
          )
            throw Error(
              'Вид продукции изменился или перенесён в архив. Выберите его заново.',
            );
        }
        const validation = productionWeightError(current.weight, output);
        if (validation) throw Error(validation);
        return {
          body: {
            ovenId: current.id,
            productTypeId,
            weight: output,
            batchNumber,
          },
          summary:
            current.name +
            ' · партия ' +
            current.number +
            ' · ' +
            timestamp(current) +
            '\nИз печи: ' +
            kg(current.weight) +
            '\nВысушено: ' +
            productName +
            ' · ' +
            kg(output) +
            ' · партия ' +
            batchNumber,
        };
      }}
    >
      <input type="hidden" name="ovenId" value={load.id} />
      <input type="hidden" name="load" value={JSON.stringify(load)} />
      <p>
        <strong>
          {load.name} · партия {load.number}
        </strong>
        <br />
        {timestamp(load)} · {load.actor}
      </p>
      <p>
        Загружено: <strong>{kg(load.weight)}</strong>
      </p>
      <Picker<Entry>
        path={productsPath}
        label="Сушёная продукция"
        name="product"
        eligible={(item) => item.active}
        title={directoryTitle}
        suggest={(name) => productWords(name).some((word) => words.has(word))}
      />
      <Yield loaded={load.weight} />
      <BatchNumber manual />
    </PostingForm>
  );
}
function Yield({ loaded }: { loaded: string }) {
  const draft = useContext(DraftInput);
  const [value, setValue] = useState(
    () => new URLSearchParams(draft).get('output') ?? '',
  );
  const parsed = weightSchema.safeParse(normalizeWeightInput(value.trim()));
  const error = parsed.success
    ? productionWeightError(loaded, parsed.data)
    : undefined;
  return (
    <>
      <RequiredField label="Вес выпуска, кг">
        <DraftText name="output" onValue={setValue} />
      </RequiredField>
      {parsed.success &&
        (error ? (
          <small className="error" role="status">
            {error}
          </small>
        ) : (
          <small role="status">
            Усушка · {mass(weightInGrams(loaded) - weightInGrams(parsed.data))}
          </small>
        ))}
    </>
  );
}
