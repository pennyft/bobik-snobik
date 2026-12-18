import { useState, type FormEvent } from 'react';
import { api, downloadReport, type Entry } from '../lib/api';
import { DataTable, SectionHeading } from '../components/workspace';
import { message } from './access/forms';
import { Picker, kg } from './inventory';
import { actionLabels } from './stock-documents';

const types = {
  combined: 'Конструктор отчётов',
  balances: 'Остатки на дату',
  'batch-movement': 'Движение партии',
  shipments: 'Отгрузки за период',
  'write-offs': 'Списания за период',
  audit: 'Аудит',
};
const sections = [
  ['receipts', 'Приёмка сырья'],
  ['oven', 'Загрузки в печь'],
  ['production', 'Производство'],
  ['packing', 'Фасовка'],
  ['shipments', 'Отгрузки'],
  ['write-offs', 'Списания'],
  ['balances', 'Складские остатки'],
] as const;
type Section = (typeof sections)[number][0];
type Type = keyof typeof types;
type Row = { id: string; cells: string[] };
type Result = {
  rows: Row[];
  columns: string[];
  total: number;
  page: number;
  pageSize: number;
  title: string;
  dateFrom?: string;
  dateTo: string;
  weight?: string;
  groups: { name: string; weight: string }[];
  metrics?: { name: string; weight: string }[];
};
type Document = {
  productDefects?: string;
  dateFrom?: string;
  dateTo: string;
  sections: (Result & { type: Type | Section })[];
};
type BatchOption = { kind: string; id: string; number: string; name: string };
type Staff = { id: string; displayName: string };

const today = () =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Minsk' }).format(
    new Date(),
  );
const date = (value: string) => value.split('-').reverse().join('.');

function ShipmentReport({ section }: { section: Result }) {
  const get = (row: Row, key: string) =>
    row.cells[section.columns.indexOf(key)] ?? '—';
  const documents = new Map<string, Row[]>();
  for (const row of section.rows) {
    const key = get(row, 'Документ');
    const items = documents.get(key) ?? [];
    items.push(row);
    documents.set(key, items);
  }
  return (
    <>
      {[...documents].map(([number, rows]) => {
        const first = rows[0]!;
        const total = get(first, 'Документ, кг');
        return (
          <div className="shipment-group" key={number}>
            <h3>
              {number} · {date(get(first, 'Дата'))} · {get(first, 'Покупатель')}
            </h3>
            <p>
              {get(first, 'Склад расхода')} · {get(first, 'Доставка')} ·{' '}
              {get(first, 'Сотрудник')} ·{' '}
              <strong>
                {total === '—'
                  ? 'Продолжение документа'
                  : 'Весь документ: ' + kg(total)}
              </strong>
            </p>
            <DataTable<Row>
              label={'Состав ' + number}
              rows={rows}
              identify={(row) => row.id}
              columns={[
                'Продукция',
                'Наименование',
                'Артикул',
                'Фасовка, г',
                'Пачек',
                'Вес, кг',
              ].map((label) => ({
                label,
                cell: (row) =>
                  label === 'Вес, кг'
                    ? kg(get(row, label)).slice(0, -3)
                    : get(row, label),
              }))}
            />
          </div>
        );
      })}
    </>
  );
}
export function Reports() {
  const [type, setType] = useState<Type>('combined');
  const [selected, setSelected] = useState<Section[]>(['balances']);
  const [kind, setKind] = useState('');
  const [result, setResult] = useState<Document>();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const path = `/reports/${type}`;
  const combined = type === 'combined';

  async function load(filters: string, page = 1) {
    setError('');
    setBusy(true);
    try {
      if (combined) setResult(await api<Document>(`${path}?${filters}`));
      else {
        const section = await api<Result>(`${path}?${filters}&page=${page}`);
        setResult({ ...section, sections: [{ ...section, type }] });
      }
      setQuery(filters);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (combined && !selected.length) {
      setError('Выберите хотя бы один раздел.');
      return;
    }
    const filters = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, key) => {
      if (typeof value === 'string' && value && !key.endsWith('Label'))
        filters.set(key, value);
    });
    if (combined) filters.set('sections', selected.join(','));
    setResult(undefined);
    void load(filters.toString());
  }
  async function save(format: 'xlsx' | 'pdf') {
    if (!result) return;
    setError('');
    setExporting(true);
    try {
      await downloadReport(
        `${path}/export?${query}&format=${format}`,
        `${type}-${result.dateTo}.${format}`,
      );
    } catch (reason) {
      setError(message(reason));
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <SectionHeading title="Отчёты" />
      <form
        className="panel report-panel"
        onSubmit={submit}
        onChange={() => {
          setResult(undefined);
          setError('');
        }}
      >
        <fieldset className="report-fields" disabled={busy || exporting}>
          <label>
            Вид отчёта
            <select
              value={type}
              onChange={(event) => {
                const next = event.target.value as Type;
                setType(next);
                setKind(next === 'batch-movement' ? 'RAW' : '');
                setError('');
              }}
            >
              {Object.entries(types).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {type !== 'balances' && (
            <label>
              С даты
              <input
                type="date"
                name="dateFrom"
                defaultValue={
                  combined ? `${today().slice(0, 7)}-01` : undefined
                }
                required={combined}
              />
            </label>
          )}
          <label>
            {type === 'balances' ? 'На конец дня' : 'По дату'}
            <input type="date" name="dateTo" defaultValue={today()} required />
          </label>
          {(type === 'balances' ||
            type === 'write-offs' ||
            type === 'batch-movement') && (
            <label>
              Тип партии
              <select
                name="kind"
                value={kind}
                onChange={(event) => setKind(event.target.value)}
              >
                {type !== 'batch-movement' && (
                  <option value="">Все партии</option>
                )}
                <option value="RAW">Сырьё</option>
                {type !== 'batch-movement' && (
                  <>
                    <option value="PACKED">Готовая продукция</option>
                    {type === 'balances' && (
                      <option value="OVEN">В печи</option>
                    )}
                  </>
                )}
                <option value="PRODUCT">Продукция</option>
              </select>
            </label>
          )}
          {(type === 'balances' ||
            (combined && selected.includes('balances'))) && (
            <label className="check">
              <input type="checkbox" name="detail" value="batches" />
              Показать партии сырья
            </label>
          )}
          {type === 'batch-movement' && (
            <Picker<BatchOption>
              key={kind}
              path={`/batches?kind=${kind || 'RAW'}`}
              name="batchId"
              label={kind === 'RAW' ? 'Партия' : 'Продукция'}
              title={(item) =>
                item.kind === 'RAW'
                  ? item.number + ' · ' + item.name
                  : item.name
              }
            />
          )}
          {type === 'shipments' && (
            <Picker<Entry>
              path="/directories/customers"
              name="customerId"
              label="Получатель"
              title={(item) => item.name}
              optional
            />
          )}
          {type === 'audit' && (
            <>
              <Picker<Staff>
                path="/audit/actors"
                name="actorId"
                label="Сотрудник"
                title={(item) => item.displayName}
                optional
              />
              <label>
                Действие{' '}
                <select name="action">
                  <option value="">Все действия</option>
                  {Object.entries(actionLabels).map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {combined && (
            <>
              <fieldset className="report-sections">
                <legend>Разделы отчёта</legend>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setSelected(
                      selected.length === sections.length
                        ? []
                        : sections.map(([key]) => key),
                    );
                    setResult(undefined);
                    setError('');
                  }}
                >
                  {selected.length === sections.length
                    ? 'Снять выбор'
                    : 'Выбрать все разделы'}
                </button>
                <div>
                  {sections.map(([key, label]) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={selected.includes(key)}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? [...selected, key]
                              : selected.filter((item) => item !== key),
                          )
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              {selected.some((section) => section !== 'receipts') && (
                <Picker<Entry>
                  path="/directories/product-types"
                  name="productTypeId"
                  label="Продукция"
                  title={(item) => item.name}
                  optional
                />
              )}
              {!!selected.length && (
                <Picker<BatchOption>
                  path="/batches"
                  name="batchId"
                  label="Партия сырья или продукция"
                  title={(item) =>
                    item.kind === 'RAW'
                      ? item.number + ' · ' + item.name
                      : item.name
                  }
                  optional
                />
              )}
              {selected.includes('receipts') && (
                <Picker<Entry>
                  path="/directories/suppliers"
                  name="supplierId"
                  label="Поставщик приёмки"
                  title={(item) => item.name}
                  optional
                />
              )}
              {selected.includes('shipments') && (
                <Picker<Entry>
                  path="/directories/customers"
                  name="customerId"
                  label="Получатель отгрузки"
                  title={(item) => item.name}
                  optional
                />
              )}
            </>
          )}
          <button type="submit">
            {busy ? 'Формируем…' : 'Сформировать отчёт'}
          </button>
        </fieldset>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {busy && <p role="status">Загружаем отчёт…</p>}
      {result && (
        <>
          <section
            className="panel report-panel"
            aria-label="Предварительный просмотр"
          >
            <SectionHeading
              title="Предварительный просмотр"
              note={`${result.dateFrom ? `${date(result.dateFrom)} — ` : 'По '}${date(result.dateTo)}`}
            />
            {result.productDefects && (
              <p>
                Брак продукции при фасовке и отдельных списаниях ·{' '}
                <strong>{kg(result.productDefects)}</strong>
              </p>
            )}
            <div className="report-actions">
              <button
                type="button"
                className="secondary"
                disabled={exporting}
                onClick={() => void save('xlsx')}
              >
                Скачать Excel
              </button>
              <button
                type="button"
                className="secondary"
                disabled={exporting}
                onClick={() => void save('pdf')}
              >
                Скачать PDF
              </button>
              {exporting && <span role="status">Формируем файл…</span>}
            </div>
          </section>
          {result.sections.map((section) => (
            <section
              className="panel report-panel"
              key={section.type}
              aria-label={section.title}
            >
              <SectionHeading
                title={section.title}
                note={`${section.type === 'balances' ? `На конец ${date(section.dateTo)} · ` : ''}Строк: ${section.total}${!section.metrics && section.weight !== undefined ? ` · итого ${kg(section.weight)}` : ''}`}
              />
              {!!section.metrics?.length && (
                <ul className="report-metrics">
                  {section.metrics.map((metric) => (
                    <li key={metric.name}>
                      {metric.name} <strong>{kg(metric.weight)}</strong>
                    </li>
                  ))}
                </ul>
              )}
              {section.groups.length > 0 && (
                <>
                  <h3>Итоги по получателям</h3>
                  <DataTable
                    rows={section.groups}
                    identify={(row) => row.name}
                    label="Итоги по получателям"
                    columns={[
                      { label: 'Получатель', cell: (row) => row.name },
                      {
                        label: 'Вес, кг',
                        cell: (row) => kg(row.weight).slice(0, -3),
                        numeric: true,
                      },
                    ]}
                  />
                </>
              )}
              {!section.total && <p>По выбранным условиям записей нет.</p>}
              {section.type === 'shipments' ? (
                <ShipmentReport section={section} />
              ) : (
                <DataTable<Row>
                  rows={section.rows}
                  identify={(row) => row.id}
                  label={section.title}
                  columns={section.columns.map((label, index) => ({
                    label,
                    cell: (row) =>
                      label.endsWith(', кг') && row.cells[index] !== '—'
                        ? kg(row.cells[index]!).slice(0, -3)
                        : label === 'Дата' && section.type !== 'audit'
                          ? date(row.cells[index]!)
                          : section.type === 'audit' && label === 'Действие'
                            ? (actionLabels[row.cells[index] ?? ''] ??
                              row.cells[index])
                            : row.cells[index],
                    numeric: label.endsWith(', кг'),
                  }))}
                />
              )}
              {combined && section.total > section.rows.length && (
                <p>
                  В предпросмотре первые {section.rows.length} строк. В выгрузку
                  войдут все строки раздела с учётом лимита отчёта.
                </p>
              )}
              {!combined && section.total > section.pageSize && (
                <div className="report-actions" aria-label="Страницы">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || exporting || section.page <= 1}
                    onClick={() => void load(query, section.page - 1)}
                  >
                    Назад
                  </button>
                  <span role="status">
                    Страница {section.page} из{' '}
                    {Math.ceil(section.total / section.pageSize)}
                  </span>
                  <button
                    type="button"
                    className="secondary"
                    disabled={
                      busy ||
                      exporting ||
                      section.page * section.pageSize >= section.total
                    }
                    onClick={() => void load(query, section.page + 1)}
                  >
                    Далее
                  </button>
                </div>
              )}
            </section>
          ))}
        </>
      )}
    </>
  );
}
