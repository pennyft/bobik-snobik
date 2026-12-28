import { useContext, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ArrowRight, ArrowUpRight, Flame, PackageOpen } from 'lucide-react';
import {
  dryingSummary,
  dryingRates,
  dryingLabels,
  showDrying,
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
  readChoices,
  listDrafts,
  useDrafts,
  clearDraft,
  type Draft,
} from '../lib/drafts';
import { DataTable, SectionHeading } from '../components/workspace';
import { ListControls, ListPagination, useList } from './access/admin';
import { field, message, RequiredField } from './access/forms';
import {
  DraftText,
  Picker,
  directoryTitle,
  PostingForm,
  ProductionHistory,
  useStockPosition,
  CorrectionActions,
  weight,
} from './inventory';

import {
  mass,
  available,
  decimal,
  local,
  reserved,
  savedLoad,
  type Load,
} from '../lib/draft-plan';
import { loadTitle, ovenPath } from '../lib/offline-choices';
const timestamp = (row: Load) =>
  new Date(row.createdAt).toLocaleString('ru-RU', {
    timeZone: 'Europe/Minsk',
    dateStyle: 'short',
    timeStyle: 'medium',
  });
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
        pinned
        title="В печи"
        action={
          canPost && (
            <>
              <Link className="button" to="/production/new">
                <Flame size={18} aria-hidden="true" />
                Загрузить
              </Link>
              <Link
                className="button secondary"
                to="/production/finish"
                aria-label="Выгрузить из печи"
              >
                <PackageOpen size={18} aria-hidden="true" />
                Выгрузить
              </Link>
            </>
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
  const navigate = useNavigate();
  const { saved, remember, restore, state } = useStockPosition();
  const list = useList<Load>(
    '/oven-loads?sort=desc' +
      (batch ? '&batchId=' + encodeURIComponent(batch) : ''),
    true,
    undefined,
    undefined,
    saved,
  );
  useEffect(() => {
    if (list.result) restore();
  }, [list.result, restore]);
  const current = list.result as (Page<Load> & { weight: string }) | undefined;
  return (
    <>
      {batch && <Link to="/production">Все загрузки</Link>}
      {current && (
        <div role="status" className="oven-summary">
          <span>
            {list.search || batch ? 'По фильтру' : 'Всего в печи'}:{' '}
            <strong>{kg(current.weight)}</strong>
          </span>
          <span>Загрузок: {current.total}</span>
        </div>
      )}
      <ListControls list={list} placeholder="Сырьё или номер партии" />
      <DataTable
        layout="oven"
        onRowClick={
          canPost ? (row) => void navigate(finishPath(row.id)) : undefined
        }
        label="Загрузки в печи"
        rows={current?.items ?? []}
        identify={(row) => row.id}
        columns={[
          {
            label: 'Сырьё',
            cell: (row) => (
              <>
                <strong>{row.name}</strong>
                <Link
                  className="oven-batch"
                  state={state}
                  onClick={() => remember(list)}
                  aria-label={'О партии ' + row.number}
                  to={'/raw-batches/' + row.batchId}
                >
                  № {row.number} <ArrowUpRight size={14} aria-hidden="true" />
                </Link>
              </>
            ),
          },
          {
            label: 'В печи',
            cell: (row) => (
              <>
                <strong>{kg(row.weight)}</strong>
                {row.weight !== row.loadedWeight && (
                  <small className="cell-note">из {kg(row.loadedWeight)}</small>
                )}
              </>
            ),
          },
          {
            label: 'Загрузка',
            cell: (row) => (
              <>
                <time dateTime={row.createdAt}>{timestamp(row)}</time>
                <span className="cell-note">{row.actor}</span>
              </>
            ),
          },
          {
            label: 'Сушка',
            cell: (row) =>
              canPost ? (
                <Link className="row-go" to={finishPath(row.id)}>
                  Выгрузить <ArrowRight size={16} aria-hidden="true" />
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

function ChooseLoad() {
  const { userId } = useContext(DraftAccess) ?? {};
  const drafts = useDrafts(userId);
  const loads = available(drafts?.items ?? []).flatMap((s) =>
    s.load ? [s.load] : [],
  );
  const materials = [
    ...new Map(
      loads.map((l) => [l.materialId, { id: l.materialId, title: l.name }]),
    ).values(),
  ];
  const [material, setMaterial] = useState('');
  const navigate = useNavigate();
  return (
    <>
      <SectionHeading title="Выгрузить из печи" />
      <section className="panel form-fields">
        <Picker<{ id: string; name: string }>
          label="Вид сырья"
          name="ovenMaterial"
          path="/oven-loads/materials"
          extra={materials}
          title={(row) => row.name}
          onPick={setMaterial}
        />
        {material && (
          <Picker<Load>
            key={material}
            name="loadId"
            label="Партия в печи"
            path={ovenPath(material)}
            extra={loads
              .filter((l) => l.materialId === material)
              .map((l) => ({ id: l.id, title: loadTitle(l) + ' · Черновик' }))}
            title={loadTitle}
            metadata={(load) => ({
              load: { ...load, actor: 'Сохранённая загрузка' },
            })}
            onPick={(id) => {
              if (id)
                void navigate(
                  finishPath(id) + '&material=' + encodeURIComponent(material),
                );
            }}
          />
        )}
        <Link to="/production" className="button cancel-action">
          Отмена
        </Link>
      </section>
    </>
  );
}

export function FinishDrying() {
  const [params] = useSearchParams();
  const selected = params.get('ovenId');
  const material = params.get('material');
  const { userId, online } = useContext(DraftAccess) ?? {};
  const [savedDraft, setSavedDraft] = useState<Draft>();
  const [load, setLoad] = useState<Load>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [choose, setChoose] = useState(false);
  useEffect(() => {
    let active = true;
    async function open() {
      if (!userId || load) return;
      const draft = await readDraft(userId, 'drying');
      if (!active) return;
      setSavedDraft(draft);
      setError('');
      const saved = new URLSearchParams(draft?.fields).get('ovenId');
      const id = selected || saved;
      if (!id) {
        setLoad(undefined);
        setChoose(true);
        return;
      }
      setChoose(false);
      const snapshot = savedLoad(new URLSearchParams(draft?.fields));
      if (snapshot && snapshot.id === id) {
        if (active) setLoad(snapshot);
        return;
      }
      const all = await listDrafts(userId);
      if (local(id)) {
        const row = available(all, draft?.id).find((x) => x.id === id)?.load;
        if (!row)
          throw Error(
            'Загрузка изменилась. Откройте черновики и проверьте остаток.',
          );
        if (active) setLoad(row);
        return;
      }
      const current = online
        ? await activeLoad(id)
        : material
          ? (await readChoices(userId, ovenPath(material)))?.options.find(
              (x) => x.id === id,
            )?.load
          : undefined;
      if (!current)
        throw Error(
          'Нет сохранённых данных об этой загрузке. Подключитесь к серверу.',
        );
      const planned = reserved(all, draft?.id).get(id) ?? 0n;
      const remaining = weightInGrams(current.weight) - planned;
      if (remaining <= 0n)
        throw Error('Весь остаток уже указан в черновиках выгрузки.');
      if (active)
        setLoad(
          planned
            ? {
                ...current,
                weight: decimal(remaining),
                reserved: decimal(planned),
              }
            : current,
        );
    }
    void open().catch((e) => {
      if (active) setError(message(e));
    });
    return () => {
      active = false;
    };
  }, [selected, material, userId, online, retry, load]);
  if (choose && !selected && !error && !load) return <ChooseLoad />;
  if (
    !load ||
    (selected && selected !== load.id) ||
    (error && !savedDraft?.pending)
  )
    return error ? (
      <section className="panel">
        <p role="alert">{error}</p>
        <div className="toolbar">
          <Link to="/drafts">К черновикам</Link>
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
                    'Удалить только черновик выгрузки с этого устройства?',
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
      title="Выгрузить из печи"
      confirmLabel="Подтвердить выгрузку"
      prepare={async (values) => {
        const output = weight(values, 'output');
        const partial = field(values, 'unload') === 'partial';
        const inputWeight = partial
          ? weight(values, 'inputWeight')
          : load.weight;
        const batchNumber = field(values, 'batchNumber').trim() || undefined;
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
        if (
          !partial &&
          !load.reserved &&
          weightInGrams(current.weight) !== weightInGrams(load.weight)
        )
          throw Error(
            'Остаток в печи изменился. Откройте загрузку заново и проверьте вес.',
          );
        if (weightInGrams(inputWeight) > weightInGrams(current.weight))
          throw Error(
            'В печи доступно ' +
              kg(current.weight) +
              '. Уменьшите вес сырья до сушки.',
          );
        const validation = productionWeightError(inputWeight, output);
        if (validation) throw Error(validation);
        return {
          drying: { name: productName, input: inputWeight, output },
          body: {
            ovenId: current.id,
            productTypeId,
            inputWeight,
            weight: output,
            batchNumber,
          },
          summary: [
            {
              label: current.name,
              detail: 'Партия ' + current.number + ' · ' + timestamp(current),
            },
            { label: 'До сушки', value: kg(inputWeight) },
            {
              label: productName,
              detail: 'После сушки',
              value: kg(output),
              total: true,
            },
            {
              label: 'Усушка',
              value: mass(weightInGrams(inputWeight) - weightInGrams(output)),
              detail: dryingSummary(inputWeight, output),
            },
            {
              label: 'Останется в печи',
              value: mass(
                weightInGrams(current.weight) - weightInGrams(inputWeight),
              ),
            },
          ],
        };
      }}
    >
      <input type="hidden" name="loadNumber" value={load.number} />
      <input type="hidden" name="ovenId" value={load.id} />
      <input type="hidden" name="load" value={JSON.stringify(load)} />
      <div className="oven-source">
        <strong>{load.name}</strong>
        <span>Партия № {load.number}</span>
        <small>
          {local(load.id) ? 'Черновик загрузки · ' : ''}
          {timestamp(load)}
          {!local(load.id) && ' · ' + load.actor}
        </small>
        <div>
          {load.reserved
            ? 'Свободно с учётом черновиков'
            : local(load.id)
              ? 'По черновику'
              : 'В печи'}{' '}
          <strong>{kg(load.weight)}</strong>
        </div>
      </div>
      <Picker<Entry>
        path={productsPath}
        label="Сушёная продукция"
        name="product"
        eligible={(item) => item.active}
        title={directoryTitle}
        suggest={(name) => productWords(name).some((word) => words.has(word))}
      />
      <Yield loaded={load.weight} />
      <SavedNumber />
    </PostingForm>
  );
}
// Older unsubmitted drafts may already have a manually assigned release number.
function SavedNumber() {
  const number = new URLSearchParams(useContext(DraftInput)).get('batchNumber');
  return number ? (
    <p>
      Номер выпуска: {number}
      <input type="hidden" name="batchNumber" value={number} />
    </p>
  ) : null;
}
function Yield({ loaded }: { loaded: string }) {
  const saved = new URLSearchParams(useContext(DraftInput));
  // Before the mode selector, a draft stored only the weight to unload.
  const previous = saved.get('inputWeight') ?? '';
  const [partial, setPartial] = useState(() => {
    if (saved.has('unload')) return saved.get('unload') === 'partial';
    const old = weightSchema.safeParse(normalizeWeightInput(previous));
    return (
      previous !== '' &&
      (!old.success || weightInGrams(old.data) !== weightInGrams(loaded))
    );
  });
  const [input, setInput] = useState(() => (partial ? previous : ''));
  const consumed = weightSchema.safeParse(
    partial ? normalizeWeightInput(input) : loaded,
  );
  const [value, setValue] = useState(() => saved.get('output') ?? '');
  const parsed = weightSchema.safeParse(normalizeWeightInput(value.trim()));
  const error =
    consumed.success && weightInGrams(consumed.data) > weightInGrams(loaded)
      ? 'Вес сырья до сушки превышает остаток в печи.'
      : parsed.success && consumed.success
        ? productionWeightError(consumed.data, parsed.data)
        : undefined;
  const rates =
    consumed.success && parsed.success && !error
      ? dryingRates(weightInGrams(consumed.data), weightInGrams(parsed.data))
      : undefined;
  return (
    <>
      <div
        className="unload-mode"
        role="radiogroup"
        aria-label="Объём выгрузки"
      >
        <label>
          <input
            type="radio"
            name="unload"
            value="all"
            checked={!partial}
            onChange={() => setPartial(false)}
          />
          Весь остаток
        </label>
        <label>
          <input
            type="radio"
            name="unload"
            value="partial"
            checked={partial}
            onChange={() => setPartial(true)}
          />
          Часть
        </label>
      </div>
      {partial && (
        <div className="oven-weight">
          <RequiredField label="Вес этой части до сушки, кг">
            <DraftText
              name="inputWeight"
              value={input}
              onValue={setInput}
              describedBy="oven-weight-hint"
            />
          </RequiredField>
          <small id="oven-weight-hint">
            Укажите, сколько сырья пошло на эту часть продукции.
          </small>
        </div>
      )}
      <RequiredField label="Вес продукции после сушки, кг">
        <DraftText name="output" onValue={setValue} />
      </RequiredField>
      {error ? (
        <small className="error" role="status">
          {error}
        </small>
      ) : (
        consumed.success &&
        (partial || parsed.success) && (
          <div role="status" className="oven-totals">
            {partial && (
              <span>
                Останется в печи{' '}
                <strong>
                  {mass(weightInGrams(loaded) - weightInGrams(consumed.data))}
                </strong>
              </span>
            )}
            {parsed.success && (
              <span>
                До сушки {kg(consumed.data)} → получено {kg(parsed.data)}
              </span>
            )}
            {parsed.success && (
              <span>
                Усушка{' '}
                <strong>
                  {mass(
                    weightInGrams(consumed.data) - weightInGrams(parsed.data),
                  )}
                </strong>
                {rates && (
                  <>
                    {' '}
                    ({showDrying(dryingLabels.percent, rates.percent)}) · Выход{' '}
                    {showDrying(
                      dryingLabels.percent,
                      (100 - Number(rates.percent)).toFixed(2),
                    )}
                  </>
                )}
              </span>
            )}
          </div>
        )
      )}
    </>
  );
}
