import { useContext, useState } from 'react';
import { Link } from 'react-router';
import { SectionHeading } from '../components/workspace';
import { DraftAccess, clearDraft, useDrafts, type Draft } from '../lib/drafts';
import { filledDraft, parents } from '../lib/draft-plan';
import { draftUrl, resultTitles, type PostingMode } from './inventory';
import { message } from './access/forms';

const modeOf = (d: Draft) => d.mode.split('?')[0] as PostingMode;
function description(d: Draft) {
  const fields = new URLSearchParams(d.fields);
  const labels = d.fields
    .filter(([name]) => name.endsWith('Label'))
    .map(([key, v]) => {
      const label = v.split(/ · (?:остаток|Черновик)/)[0] ?? '';
      if (d.mode === 'production' && key.startsWith('batch'))
        return '№ ' + label.split(' · ')[0];
      return label;
    });
  const weight = fields.get('weight') || fields.get('output');
  const packs = d.fields.reduce(
    (n, [key, value]) =>
      /^packs(-|$)/.test(key) && /^\d{1,10}$/.test(value)
        ? n + BigInt(value)
        : n,
    0n,
  );
  const number = fields.get('batchNumber') || fields.get('loadNumber');
  return (
    [
      ...new Set(
        [
          number ? '№ ' + number : '',
          ...labels.slice(0, 3),
          packs ? packs + '\u00a0пач.' : '',
          fields.get('unload') !== 'all' && fields.get('inputWeight')
            ? 'До сушки ' + fields.get('inputWeight') + '\u00a0кг'
            : '',
          weight
            ? (d.mode === 'drying' ? 'Выход ' : '') + weight + '\u00a0кг'
            : '',
          fields.get('reason'),
        ].filter(Boolean),
      ),
    ].join(' · ') || 'Данные не заполнены'
  );
}

export function DraftList({ paths }: { paths: string[][] }) {
  const access = useContext(DraftAccess);
  const data = useDrafts(access?.userId);
  const [error, setError] = useState('');
  if (!data) return <p role="status">Загружаем черновики…</p>;
  const all = data.items;
  const byId = new Map(all.map((d) => [d.id, d]));
  const linked = new Set(all.flatMap(parents));
  const ordered: Draft[] = [];
  const seen = new Set<string>();
  function add(d: Draft) {
    if (seen.has(d.id)) return;
    seen.add(d.id);
    for (const id of parents(d)) {
      const source = byId.get(id);
      if (source) add(source);
    }
    ordered.push(d);
  }
  all.forEach(add);
  return (
    <>
      <SectionHeading
        title="Черновики"
        note={
          all.length
            ? 'На этом устройстве · ' +
              all.length +
              ' · ' +
              (access?.online ? 'Проведение вручную' : 'Без связи')
            : undefined
        }
      />
      <details className="draft-create">
        <summary>Создать черновик</summary>
        <div className="toolbar">
          {paths.map(([path, title]) => (
            <Link key={path} className="button secondary" to={path!}>
              {title}
            </Link>
          ))}
        </div>
      </details>
      {(error || data.error) && <p role="alert">{error || data.error}</p>}
      {!all.length && !data.error && <p>Сохранённых черновиков нет.</p>}
      {all.length > 0 && (
        <ul className="draft-list table-surface">
          {ordered.map((d) => {
            const dependencies = parents(d);
            const used = linked.has(d.id);
            return (
              <li key={d.id}>
                <Link
                  className="draft-open"
                  to={draftUrl(d)}
                  aria-label={
                    (d.pending ? 'Проверить результат' : 'Открыть') +
                    ' · ' +
                    resultTitles[modeOf(d)]
                  }
                >
                  <div>
                    <strong>{resultTitles[modeOf(d)]}</strong>{' '}
                    <small>
                      {new Date(d.updatedAt).toLocaleString('ru-RU', {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </small>
                  </div>
                  <p>{description(d)}</p>
                  {d.pending ? (
                    <strong>Результат неизвестен · Проверить</strong>
                  ) : d.state === 'conflict' || modeOf(d) === 'corrections' ? (
                    <strong>Нужно проверить данные</strong>
                  ) : !dependencies.length ? (
                    <small>
                      {filledDraft(d) ? 'К проверке' : 'Заполнить данные'}
                    </small>
                  ) : null}
                  {dependencies.map((id) => {
                    const source = byId.get(id);
                    return (
                      <small key={id}>
                        {source
                          ? 'Сначала проведите документ «' +
                            resultTitles[modeOf(source)] +
                            '»'
                          : 'Исходный документ недоступен'}
                      </small>
                    );
                  })}
                </Link>
                {!d.pending && !used && (
                  <div className="draft-tools">
                    <button
                      type="button"
                      className="cancel-action"
                      onClick={async () => {
                        if (
                          !window.confirm('Удалить этот черновик с устройства?')
                        )
                          return;
                        try {
                          await clearDraft(d);
                          setError('');
                        } catch (e) {
                          setError(message(e));
                        }
                      }}
                    >
                      Удалить
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
