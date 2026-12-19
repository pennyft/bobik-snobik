import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { kg } from '@bobik/shared/weight';
import type { Option } from '../lib/drafts';
import type { useList } from './access/admin';

type Source<T> = ReturnType<typeof useList<T>>;

export function SelectField({
  label,
  items,
  name,
  value,
  onChange,
  className,
}: {
  label: string;
  items: Record<string, string>;
  name?: string;
  value?: string;
  onChange?: (id: string) => void;
  className?: string;
}) {
  const [local, setLocal] = useState('');
  const choices = Object.entries(items).map(([id, title]) => ({ id, title }));
  const chosen =
    choices.find((option) => option.id === (value ?? local)) ?? choices[0];
  return (
    <label className={className}>
      <span className={className === 'role-control' ? 'sr-only' : undefined}>
        {label}
      </span>
      <ChoiceField
        label={label}
        name={name}
        choices={choices}
        chosen={chosen}
        onPick={(id) => {
          if (value === undefined) setLocal(id);
          onChange?.(id);
        }}
      />
    </label>
  );
}

export function ChoiceField<T>({
  label,
  choices,
  chosen,
  online = true,
  list,
  name,
  placeholder,
  required,
  onPick,
}: {
  label: string;
  choices: Option[];
  chosen?: Option;
  online?: boolean;
  list?: Source<T>;
  name?: string;
  placeholder?: string;
  required?: boolean;
  onPick: (id: string, option?: Option) => void;
}) {
  const trigger = useRef<HTMLSelectElement>(null);
  const [query, setQuery] = useState<string>();
  const open = query !== undefined;
  const available =
    chosen && !choices.some((option) => option.id === chosen.id)
      ? [chosen, ...choices]
      : choices;
  const searchable = !!list || choices.length >= 6;
  function show(text = '') {
    if (list && online && text) list.setSearch(text);
    setQuery(text);
  }
  function close() {
    setQuery(undefined);
    list?.setSearch('');
    requestAnimationFrame(() =>
      trigger.current?.focus({ preventScroll: true }),
    );
  }
  const Icon = list ? Search : ChevronDown;
  return (
    <>
      <span className="choice-field">
        {chosen && (
          <span aria-hidden="true" className="selected-title">
            {chosen.title.replace(/(\d) (?=к?г(?:[^\p{L}]|$))/gu, '$1\u00a0')}
          </span>
        )}
        <select
          ref={trigger}
          name={name}
          required={required}
          aria-haspopup="dialog"
          aria-expanded={open}
          value={chosen?.id ?? ''}
          onPointerDown={(e) => {
            if (e.pointerType === 'touch' || e.pointerType === 'pen')
              e.preventDefault();
          }}
          onMouseDown={(e) => {
            if (e.button === 0) e.preventDefault();
          }}
          onClick={(e) => {
            e.preventDefault();
            show();
          }}
          onKeyDown={(e) => {
            if (e.ctrlKey || e.metaKey) return;
            if (
              [
                'ArrowDown',
                'ArrowUp',
                'ArrowLeft',
                'ArrowRight',
                'Home',
                'End',
                'PageDown',
                'PageUp',
                'F4',
                'Enter',
                ' ',
              ].includes(e.key)
            ) {
              e.preventDefault();
              show();
            } else if (
              !e.altKey &&
              e.key.length === 1 &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              show(e.key);
            }
          }}
          onChange={(e) =>
            onPick(
              e.target.value,
              available.find((option) => option.id === e.target.value),
            )
          }
        >
          {placeholder !== undefined && <option value="">{placeholder}</option>}
          {available.map((option) => (
            <option key={option.id} value={option.id}>
              {option.title}
            </option>
          ))}
        </select>
        <Icon size={17} aria-hidden="true" />
      </span>
      {open && (
        <Choices
          label={label}
          online={online}
          list={list}
          selected={chosen?.id}
          choices={choices}
          close={close}
          sku={!!name?.startsWith('sku')}
          searchable={searchable || !!query}
          initialSearch={query}
          clear={
            placeholder === undefined
              ? undefined
              : required
                ? chosen
                  ? 'Очистить'
                  : undefined
                : placeholder
          }
          choose={(id) => {
            const el = trigger.current;
            if (!el) return;
            if (el.value !== id || list) {
              el.value = id;
              el.dispatchEvent(new Event('change', { bubbles: true }));
            }
            close();
          }}
        />
      )}
    </>
  );
}

function Choices<T>({
  label,
  choices,
  selected,
  online,
  list,
  choose,
  close,
  clear,
  sku,
  searchable,
  initialSearch,
}: {
  label: string;
  choices: Option[];
  selected?: string;
  online: boolean;
  list?: Source<T>;
  searchable: boolean;
  initialSearch: string;
  choose: (id: string) => void;
  close: () => void;
  clear?: string;
  sku: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [local, setLocal] = useState(initialSearch);
  const remote = online ? list : undefined;
  const filtered = remote
    ? choices
    : choices.filter((o) =>
        o.title.toLowerCase().includes(local.toLowerCase().trim()),
      );
  useEffect(() => {
    dialog.current?.showModal();
    if (search.current) {
      if (list || initialSearch || !matchMedia('(pointer: coarse)').matches)
        search.current.focus();
      else dialog.current?.focus();
    } else
      (
        dialog.current?.querySelector<HTMLButtonElement>(
          '.choice[aria-pressed=true]',
        ) ?? dialog.current?.querySelector<HTMLButtonElement>('.choice')
      )?.focus();
  }, []);
  const result = remote?.result;
  return createPortal(
    <dialog
      ref={dialog}
      className={
        list ? 'sheet choice-sheet' : 'sheet choice-sheet local-choices'
      }
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      onKeyDown={(e) => {
        if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;
        const buttons = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>(
            '.choice-results .choice',
          ),
        );
        const i = buttons.findIndex((x) => x === e.target);
        if (e.target !== search.current && i < 0) return;
        if (e.key === 'Enter') {
          if (i === -1) {
            e.preventDefault();
            buttons[0]?.click();
          }
          return;
        }
        e.preventDefault();
        const next = i + (e.key === 'ArrowDown' ? 1 : -1);
        if (next < 0) {
          if (search.current) search.current.focus();
          else buttons[buttons.length - 1]?.focus();
        } else if (next >= buttons.length && !search.current)
          buttons[0]?.focus();
        else buttons[next]?.focus();
      }}
    >
      <div>
        <div className="sheet-title">
          <h2>{label}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            onClick={close}
          >
            <X />
          </button>
        </div>
        {searchable && (
          <label className="list-search">
            <Search size={18} />
            <input
              ref={search}
              type="search"
              aria-label={'Поиск · ' + label}
              placeholder={sku ? 'Название или артикул' : 'Поиск'}
              value={remote ? remote.search : local}
              onChange={(e) => {
                e.stopPropagation();
                if (remote) remote.setSearch(e.target.value);
                else setLocal(e.target.value);
              }}
            />
          </label>
        )}
        {!online && <small>Сохранённые варианты · без связи</small>}
        <div className="choice-results">
          {remote?.error ? (
            <p role="alert">
              {remote.error}{' '}
              <button
                type="button"
                className="secondary"
                onClick={remote.reload}
              >
                Повторить
              </button>
            </p>
          ) : remote && !result ? (
            <p role="status">Загружаем…</p>
          ) : !filtered.length ? (
            <p role="status">Нет подходящих вариантов</p>
          ) : (
            filtered.map((o) => {
              const parts = o.title.split(' · ');
              const isSku = o.packGrams && parts.length >= 3;
              return (
                <button
                  type="button"
                  className="choice"
                  key={o.id}
                  aria-pressed={selected === o.id}
                  onClick={() => choose(o.id)}
                >
                  <span>
                    {isSku ? parts[1] : parts[0]}
                    {parts.length > 1 && (
                      <small>
                        {(isSku
                          ? [parts[0], ...parts.slice(2)]
                          : parts.slice(1)
                        ).join(' · ')}
                      </small>
                    )}
                  </span>
                  {o.quantity && (
                    <strong>
                      {o.packGrams ? o.quantity + ' пач.' : kg(o.quantity)}
                    </strong>
                  )}
                  {selected === o.id && <Check size={18} />}
                </button>
              );
            })
          )}
        </div>
        <div className="choice-footer">
          {clear && (
            <button
              type="button"
              className="secondary"
              onClick={() => choose('')}
            >
              {clear}
            </button>
          )}
          {remote && result && result.total > result.pageSize && (
            <>
              <button
                type="button"
                className="secondary"
                disabled={remote.page === 1}
                onClick={() => remote.setPage(remote.page - 1)}
              >
                Назад
              </button>
              <span>
                {remote.page} / {Math.ceil(result.total / result.pageSize)}
              </span>
              <button
                type="button"
                className="secondary"
                disabled={remote.page * result.pageSize >= result.total}
                onClick={() => remote.setPage(remote.page + 1)}
              >
                Далее
              </button>
            </>
          )}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
