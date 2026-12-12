import { useEffect, useState } from 'react';

export function useConnection() {
  const [online, setOnline] = useState(false);
  useEffect(() => {
    let controller: AbortController | undefined;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      clearTimeout(timer);
      controller?.abort();
      if (document.hidden || disposed) return;
      const current = new AbortController();
      controller = current;
      const timeout = setTimeout(() => current.abort(), 3000);
      try {
        const response = await fetch('/health/ready', {
          cache: 'no-store',
          signal: current.signal,
        });
        if (controller === current && !disposed) setOnline(response.ok);
      } catch {
        if (controller === current && !disposed) setOnline(false);
      } finally {
        clearTimeout(timeout);
        if (controller === current && !document.hidden && !disposed)
          timer = setTimeout(check, 15000);
      }
    }
    function offline() {
      setOnline(false);
      void check();
    }
    void check();
    window.addEventListener('online', check);
    window.addEventListener('offline', offline);
    window.addEventListener('api-unavailable', offline);
    document.addEventListener('visibilitychange', check);
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
      window.removeEventListener('online', check);
      window.removeEventListener('offline', offline);
      window.removeEventListener('api-unavailable', offline);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return online;
}
