import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { App } from './App';
import { GAMES } from './data/catalog';

export { GAMES };

export function renderRoute(routePath: string): string {
  return renderToString(
    <StrictMode>
      <App initialPath={routePath} initialSearch="" />
    </StrictMode>,
  );
}
