/// <reference types="vite/client" />
import { useEffect, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { api } from '../lib/api';
import { message } from './access/forms';

export function AppUpdate() {
  const [waiting, setWaiting] = useState<ServiceWorker>();
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    const lifecycle = new AbortController();
    const { signal } = lifecycle;
    void navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        if (signal.aborted) return;
        const check = () => {
          if (
            !signal.aborted &&
            navigator.serviceWorker.controller &&
            registration.waiting
          )
            setWaiting(registration.waiting);
        };
        const observe = () =>
          registration.installing?.addEventListener('statechange', check, {
            signal,
          });
        registration.addEventListener('updatefound', observe, { signal });
        observe();
        check();
      })
      .catch(() => undefined);
    return () => lifecycle.abort();
  }, []);
  return (
    waiting && (
      <section className="panel" role="status">
        Доступна новая версия приложения. Завершите проведение операции или
        сохраните форму перед перезагрузкой.{' '}
        <button
          type="button"
          className="secondary"
          onClick={() => {
            if (!window.confirm('Перезагрузить приложение сейчас?')) return;
            navigator.serviceWorker.addEventListener(
              'controllerchange',
              () => window.location.reload(),
              { once: true },
            );
            waiting.postMessage({ type: 'SKIP_WAITING' });
          }}
        >
          Обновить приложение
        </button>
      </section>
    )
  );
}

export async function deviceSubscription() {
  try {
    return await (
      await navigator.serviceWorker?.getRegistration()
    )?.pushManager.getSubscription();
  } catch {
    return undefined;
  }
}

export function PushSettings() {
  const [key, setKey] = useState<string | null>();
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const supported =
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;
  useEffect(() => {
    let active = true;
    if (supported) {
      void Promise.all([
        api<{ publicKey: string | null }>('/push/config'),
        deviceSubscription(),
      ])
        .then(async ([config, subscription]) => {
          if (!active) return;
          const linked =
            subscription &&
            (await api<{ active: boolean }>('/push/status', 'POST', {
              endpoint: subscription.endpoint,
            }));
          if (active) {
            setKey(config.publicKey);
            setEnabled(Boolean(linked?.active));
          }
        })
        .catch((reason) => {
          if (active) setStatus(message(reason));
        });
    }
    return () => {
      active = false;
    };
  }, [supported]);
  async function toggle() {
    setBusy(true);
    setStatus('');
    try {
      if (enabled) {
        const subscription = await deviceSubscription();
        if (subscription) {
          await api('/push/unsubscribe', 'POST', {
            endpoint: subscription.endpoint,
          });
          await subscription.unsubscribe();
        }
        setEnabled(false);
      } else if (key) {
        if ((await Notification.requestPermission()) !== 'granted')
          throw new Error('Разрешите уведомления в настройках браузера.');
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration?.active)
          throw new Error(
            'Откройте установленное приложение или перезагрузите страницу.',
          );
        const applicationServerKey = Uint8Array.from(
          atob(
            key.replace(/-/g, '+').replace(/_/g, '/') +
              '='.repeat((4 - (key.length % 4)) % 4),
          ),
          (character) => character.charCodeAt(0),
        );
        const subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        });
        try {
          const key = (name: PushEncryptionKeyName) => {
            const value = subscription.getKey(name);
            if (!value)
              throw new Error('Браузер не предоставил ключ подписки.');
            return btoa(String.fromCharCode(...new Uint8Array(value)))
              .replace(/\+/g, '-')
              .replace(/\//g, '_')
              .replace(/=+$/, '');
          };
          await api('/push/subscriptions', 'POST', {
            endpoint: subscription.endpoint,
            p256dh: key('p256dh'),
            auth: key('auth'),
          });
        } catch (reason) {
          await subscription.unsubscribe();
          throw reason;
        }
        setEnabled(true);
      }
    } catch (reason) {
      setStatus(message(reason));
    } finally {
      setBusy(false);
    }
  }
  if (supported && !key && !enabled && !status) {
    const checking = key === undefined;
    const Icon = checking ? Bell : BellOff;
    return (
      <p className="push-status" role="status">
        <Icon size={18} aria-hidden="true" />
        {checking
          ? 'Проверяем настройки уведомлений…'
          : 'Уведомления пока недоступны'}
      </p>
    );
  }
  return (
    <section className="panel stack">
      <h2>Уведомления на устройстве</h2>
      <p>О выпуске, отгрузке и списании без подробностей операции.</p>
      {!supported && (
        <p>
          Браузер не поддерживает уведомления. На iPhone откройте приложение с
          экрана «Домой».
        </p>
      )}
      {key === null && enabled && (
        <p>Отправка уведомлений временно недоступна.</p>
      )}
      {supported && (key || enabled) && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void toggle()}
        >
          {enabled ? 'Отключить уведомления' : 'Включить уведомления'}
        </button>
      )}
      {status && <p role="alert">{status}</p>}
    </section>
  );
}
