import { createBrowserRouter } from 'react-router-dom';

import { routes } from './routes';

/** 浏览器路由实例。测试里请用 createMemoryRouter(routes) 复用同一张路由表。 */
export const appRouter = createBrowserRouter(routes);
