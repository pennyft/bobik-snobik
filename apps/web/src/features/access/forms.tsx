import { useState, type FormEvent, type ReactNode } from 'react';
import type { Role } from '../../lib/api';

export const labels: Record<Role, string> = {
  P: 'Производство',
  S: 'Отгрузки',
  B: 'Бухгалтер',
  A: 'Администратор',
};
export const field = (data: FormData, name: string) =>
  String(data.get(name) ?? '');
export const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : 'Не удалось выполнить действие';

export function ActionForm({
  children,
  label,
  action,
}: {
  children?: ReactNode;
  label: string;
  action: (data: FormData) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError('');
    try {
      await action(new FormData(form));
      for (const input of form.querySelectorAll<HTMLInputElement>(
        'input[type="password"]',
      ))
        input.value = '';
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <fieldset className="form-fields" disabled={busy}>
        {children}
        <button>{busy ? 'Подождите…' : label}</button>
      </fieldset>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function Roles({ selected = [] }: { selected?: Role[] }) {
  return (
    <fieldset className="role-picker">
      <legend>Роли</legend>
      {(Object.entries(labels) as [Role, string][]).map(([role, label]) => (
        <label key={role}>
          <input
            type="checkbox"
            name="roles"
            value={role}
            defaultChecked={selected.includes(role)}
          />
          {label}
        </label>
      ))}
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
  return (
    <>
      <label>
        {label}
        <input
          name={name}
          type={visible ? 'text' : 'password'}
          required
          minLength={fresh ? 12 : 1}
          maxLength={128}
          autoComplete={fresh ? 'new-password' : 'current-password'}
        />
      </label>
      {show && (
        <label className="check">
          <input
            type="checkbox"
            checked={visible}
            onChange={(event) => setVisible(event.target.checked)}
          />
          Показать пароль
        </label>
      )}
    </>
  );
}
