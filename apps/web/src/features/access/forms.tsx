import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Link } from 'react-router';
import type { Role } from '../../lib/api';

export const labels: Record<Role, string> = {
  P: 'Производство',
  S: 'Отгрузки',
  A: 'Администратор',
  M: 'Руководитель',
};
export const field = (data: FormData, name: string) =>
  String(data.get(name) ?? '');
export const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : 'Не удалось выполнить действие';

function PeriodDate({
  name,
  initial,
}: {
  name: 'from' | 'to';
  initial: string;
}) {
  const [empty, setEmpty] = useState(!initial);
  return (
    <label>
      {name === 'from' ? 'Дата с' : 'Дата по'}
      <span className="period-date">
        <input
          name={name}
          type="date"
          defaultValue={initial}
          onChange={(event) => setEmpty(!event.currentTarget.value)}
        />
        {empty && <span aria-hidden="true">Выбрать дату</span>}
      </span>
    </label>
  );
}

export function PeriodDates({ params }: { params: URLSearchParams }) {
  const from = params.get('dateFrom') ?? '';
  const to = params.get('dateTo') ?? '';
  return (
    <>
      <PeriodDate key={'from-' + from} name="from" initial={from} />
      <PeriodDate key={'to-' + to} name="to" initial={to} />
    </>
  );
}

export function RequiredField({
  label,
  children,
  optional,
}: {
  optional?: boolean;
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <label>
        <span>
          {label}
          {!optional && <span aria-hidden="true" className="required-mark" />}
        </span>
        {children}
      </label>
    </div>
  );
}

export function ActionForm({
  children,
  label,
  action,
  secondary,
  danger,
  cancelTo,
  onCancel,
  extraAction,
  hideSubmit = false,
}: {
  hideSubmit?: boolean;
  children?: ReactNode;
  label: string;
  action: (data: FormData) => Promise<void>;
  secondary?: boolean;
  danger?: boolean;
  cancelTo?: string;
  onCancel?: () => void;
  extraAction?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    const form = event.currentTarget;
    setBusy(true);
    setError('');
    try {
      await action(new FormData(form));
      for (const input of form.querySelectorAll<HTMLInputElement>(
        'input[data-password]',
      ))
        input.value = '';
    } catch (reason) {
      setError(message(reason));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} aria-busy={busy}>
      <fieldset className="form-fields" disabled={busy}>
        {children}
        <div className="form-actions">
          <button
            hidden={hideSubmit}
            type="submit"
            className={danger ? 'danger' : secondary ? 'secondary' : undefined}
          >
            {busy ? 'Подождите…' : label}
          </button>
          {extraAction}
          {onCancel ? (
            <button type="button" className="cancel-action" onClick={onCancel}>
              Отмена
            </button>
          ) : (
            cancelTo && (
              <Link className="button cancel-action" to={cancelTo}>
                Отмена
              </Link>
            )
          )}
        </div>
      </fieldset>
      {error && (
        <p className="error" ref={alert} tabIndex={-1} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function Roles({ selected = [] }: { selected?: Role[] }) {
  const [roles, setRoles] = useState(selected);
  return (
    <fieldset className="role-picker">
      <legend>Роли</legend>
      {(Object.entries(labels) as [Role, string][]).map(([role, label]) => (
        <label key={role}>
          <input
            type="checkbox"
            name="roles"
            value={role}
            checked={roles.includes(role)}
            onChange={(event) =>
              setRoles(
                event.target.checked
                  ? role === 'M'
                    ? ['M']
                    : [...roles.filter((r) => r !== 'M'), role]
                  : roles.filter((r) => r !== role),
              )
            }
          />
          {label}
        </label>
      ))}
      {roles.includes('M') && (
        <small>
          Только просмотр. Другие роли для этой учётной записи недоступны.
        </small>
      )}
    </fieldset>
  );
}

export function Password({
  name,
  label,
  fresh = false,
  show = false,
}: {
  name: string;
  label: string;
  fresh?: boolean;
  show?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return (
    <div className="password-field">
      <label htmlFor={id}>
        {label}
        <span aria-hidden="true" className="required-mark" />
      </label>
      <div className="password-input">
        <input
          id={id}
          name={name}
          data-password
          type={visible ? 'text' : 'password'}
          required
          minLength={fresh ? 12 : 1}
          maxLength={128}
          autoComplete={fresh ? 'new-password' : 'current-password'}
        />
        {show && (
          <button
            type="button"
            className="icon-button password-toggle"
            aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOff size={19} /> : <Eye size={19} />}
          </button>
        )}
      </div>
    </div>
  );
}
