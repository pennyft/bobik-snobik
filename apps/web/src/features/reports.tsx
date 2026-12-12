import { useState, type FormEvent } from 'react';
import { api, downloadReport, type Entry } from '../lib/api';
import { DataTable, SectionHeading } from '../components/workspace';
import { message } from './access/forms';
import { Picker } from './inventory';
import { actionLabels } from './stock-documents';

const types = {
  balances: 'Остатки на дату',
  'batch-movement': 'Движение партии',
  shipments: 'Отгрузки за период',
  'write-offs': 'Списания за период',
  audit: 'Аудит',
};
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
};
type BatchOption = { id: string; number: string; name: string };
type Staff = { id: string; displayName: string };

const today = () =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Minsk' }).format(
    new Date(),
  );
const date = (value: string) => value.split('-').reverse().join('.');

export function Reports() {
  const [type, setType] = useState<Type>('balances');
  const [kind, setKind] = useState('');
  const [result, setResult] = useState<Result>();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const path = `/reports/${type}`;

  async function load(filters: string, page = 1) {
    setError('');
    setBusy(true);
    try {
      setResult(await api<Result>(`${path}?${filters}&page=${page}`));
      setQuery(filters);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const filters = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, key) => {
      if (typeof value === 'string' && value && !key.endsWith('Label'))
        filters.set(key, value);
    });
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
        onChange={() => setResult(undefined)}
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
              <input type="date" name="dateFrom" />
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
                <option value="PRODUCT">Продукция</option>
              </select>
            </label>
          )}
          {type === 'batch-movement' && (
            <Picker<BatchOption>
              key={kind}
              path={`/batches?kind=${kind || 'RAW'}`}
              name="batchId"
              label="Партия"
              title={(item) => `${item.number} · ${item.name}`}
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
      {result && (
        <section className="panel report-panel" aria-label={result.title}>
          <SectionHeading
            title={result.title}
            note={`${result.dateFrom ? `${date(result.dateFrom)} — ` : 'По '}${date(result.dateTo)} · строк: ${result.total}${result.weight === undefined ? '' : ` · итого ${result.weight.replace('.', ',')} кг`}`}
          />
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
          {result.groups.length > 0 && (
            <>
              <h3>Итоги по получателям</h3>
              <DataTable
                rows={result.groups}
                identify={(row) => row.name}
                label="Итоги по получателям"
                columns={[
                  { label: 'Получатель', cell: (row) => row.name },
                  {
                    label: 'Вес, кг',
                    cell: (row) => row.weight.replace('.', ','),
                    numeric: true,
                  },
                ]}
              />
            </>
          )}
          {!result.total && <p>За выбранный период записей нет.</p>}
          <DataTable<Row>
            rows={result.rows}
            identify={(row) => row.id}
            label={result.title}
            columns={result.columns.map((label, index) => ({
              label,
              cell: (row) =>
                label === 'Вес, кг'
                  ? row.cells[index]?.replace('.', ',')
                  : type === 'audit' && label === 'Действие'
                    ? (actionLabels[row.cells[index] ?? ''] ?? row.cells[index])
                    : row.cells[index],
              numeric: label === 'Вес, кг',
            }))}
          />
          {result.total > result.pageSize && (
            <div className="report-actions" aria-label="Страницы">
              <button
                type="button"
                className="secondary"
                disabled={busy || result.page <= 1}
                onClick={() => void load(query, result.page - 1)}
              >
                Назад
              </button>
              <span role="status">
                Страница {result.page} из{' '}
                {Math.ceil(result.total / result.pageSize)}
              </span>
              <button
                type="button"
                className="secondary"
                disabled={busy || result.page * result.pageSize >= result.total}
                onClick={() => void load(query, result.page + 1)}
              >
                Далее
              </button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
