import { RouterProvider } from 'react-router-dom';

import { AppProviders } from './providers/AppProviders';
import { appRouter } from './router/router';

/**
 * 应用装配点：Provider → Router。
 * 这里不做页面编排，页面由 app/router/routes.tsx 声明。
 */
export function App() {
  return (
    <AppProviders>
      <RouterProvider router={appRouter} />
    </AppProviders>
  );
}
