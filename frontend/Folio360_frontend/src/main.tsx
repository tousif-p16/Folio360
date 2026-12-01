import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from '@/App';
import '@/design/tokens.css';
import { API_CONFIG } from '@/services/config';

async function bootstrap() {
  if (API_CONFIG.useMocks) {
    const { initMockAdapter } = await import('@/services/mock/mockAdapter');
    initMockAdapter();
  }

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void bootstrap();
