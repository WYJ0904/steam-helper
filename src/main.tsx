import './styles/tokens.css';
import './styles/global.css';
import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { App } from './App';

const rootEl = document.getElementById('root')!;
const app = (
  <StrictMode>
    <App />
  </StrictMode>
);

// Only hydrate when the root actually contains SSR-rendered element markup
// (ignore HTML comments like <!--ssr-html--> or whitespace-only text nodes).
if (rootEl.firstElementChild !== null && !rootEl.hasAttribute('data-no-hydrate')) {
  hydrateRoot(rootEl, app);
} else {
  createRoot(rootEl).render(app);
}
