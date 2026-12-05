import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from '@/app/App';

import '@/shared/styles/tokens.css';
import '@/shared/styles/reset.css';
import '@/shared/styles/global.css';

const container = document.getElementById('root');

if (!container) {
  throw new Error('未找到挂载节点 #root，index.html 可能被改动。');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
