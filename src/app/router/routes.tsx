import type { RouteObject } from 'react-router-dom';

import { RouteError } from '@/components/feedback/RouteError';
import { DashboardPage } from '@/pages/Dashboard';
import { ExplorePage } from '@/pages/Explore';
import { GalaxyEntryPage } from '@/pages/GalaxyEntry';
import { GiftPage } from '@/pages/Gift';
import { LoginPage } from '@/pages/Login';
import { NotFoundPage } from '@/pages/NotFound';
import { RegisterPage } from '@/pages/Register';
import { StarIntroPage } from '@/pages/StarIntro';
import { StarJourneyPage } from '@/pages/StarJourney';

import { RootLayout } from '@/app/layouts/RootLayout';
import type { RouteMeta } from '@/app/router/route-meta';

/**
 * 路由表：唯一的路由声明处。
 * 每条路由自带页面元信息（title / navLabel / stage），
 * 页面组件本身不关心自己在 URL 上的位置。
 */
export const routes: RouteObject[] = [
  {
    path: '/',
    element: <RootLayout />,
    errorElement: <RouteError />,
    children: [
      {
        index: true,
        element: <StarIntroPage />,
        handle: { title: '把星光留给值得的人', navLabel: '星光首页', stage: 'M00' } satisfies RouteMeta,
      },
      {
        path: 'journey',
        element: <StarJourneyPage />,
        handle: { title: '星轨穿梭', navLabel: '星轨', stage: 'M01' } satisfies RouteMeta,
      },
      {
        path: 'entry',
        element: <GalaxyEntryPage />,
        handle: { title: '银河入口', navLabel: '银河入口', stage: 'M00' } satisfies RouteMeta,
      },
      {
        path: 'login',
        element: <LoginPage />,
        handle: { title: '登录', navLabel: '登录', stage: 'M04' } satisfies RouteMeta,
      },
      {
        path: 'register',
        element: <RegisterPage />,
        handle: { title: '注册', navLabel: '注册', stage: 'M04' } satisfies RouteMeta,
      },
      {
        path: 'app',
        element: <DashboardPage />,
        handle: { title: '个人星域', navLabel: '个人星域', stage: 'M06' } satisfies RouteMeta,
      },
      {
        path: 'explore',
        element: <ExplorePage />,
        handle: { title: '游客探索', navLabel: '探索', stage: 'M07' } satisfies RouteMeta,
      },
      {
        path: 'gift/:cardCode',
        element: <GiftPage />,
        handle: { title: '星空礼物', navLabel: '礼物', stage: 'M08' } satisfies RouteMeta,
      },
      {
        path: '*',
        element: <NotFoundPage />,
        handle: { title: '页面未找到', navLabel: '404', stage: 'M00' } satisfies RouteMeta,
      },
    ],
  },
];
