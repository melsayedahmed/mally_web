import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { InstallPrompt } from './pwa/InstallPrompt';
import { StatusBanners } from './pwa/StatusBanners';
import { startPwa } from './pwa/pwa';
import './index.css';

startPwa();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
    <StatusBanners />
    <InstallPrompt />
  </StrictMode>,
);
