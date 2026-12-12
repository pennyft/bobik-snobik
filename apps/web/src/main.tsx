import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
function App() {
  const [status, setStatus] = useState('Проверяем подключение…');
  useEffect(() => {
    let active = true;
    let controller: AbortController | undefined;
    async function check() {
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      const timeout = setTimeout(() => controller?.abort(), 4000);
      try {
        const response = await fetch('/health/ready', {cache:'no-store', signal});
        if (active && !signal.aborted) setStatus(response.ok ? 'Сервер доступен' : 'Сервер пока не готов к работе');
      } catch { if (active) setStatus('Нет подтверждённой связи с сервером'); }
      finally { clearTimeout(timeout); }
    }
    void check();
    const timer = setInterval(() => void check(), 30000);
    return () => { active = false; clearInterval(timer); controller?.abort(); };
  }, []);
  return <div className="shell"><header><img src="/icon-192.png" alt="" width="40" height="40"/><div><strong>Бобик Снобик</strong><small>Производственный учёт</small></div></header><main><p className="eyebrow">Рабочее пространство</p><h1>Добро пожаловать</h1><section className="panel"><h2>Состояние системы</h2><p role="status">{status}</p><p>Подготовительный этап. Авторизация и складские операции ещё не реализованы.</p></section><section className="panel"><h2>Установка приложения</h2><p>На iPhone откройте Safari и выберите «На экран Домой» в меню «Поделиться». На Android используйте меню установки браузера, если оно доступно.</p></section></main><footer>Версия разработки · операции недоступны</footer></div>;
}
const root = document.getElementById('root');
if (!root) throw new Error('Root element missing');
createRoot(root).render(<StrictMode><App /></StrictMode>);
