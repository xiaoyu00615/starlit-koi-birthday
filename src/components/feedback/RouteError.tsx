import { isRouteErrorResponse, useRouteError } from 'react-router-dom';

import { Button } from '@/components/common/Button';
import { paths } from '@/app/router/paths';

import styles from './RouteError.module.css';

function describeError(error: unknown): string {
  if (isRouteErrorResponse(error)) {
    return `${error.status} ${error.statusText}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return '未知错误';
}

/** 路由级错误边界：避免白屏，保留回到首页的出口。 */
export function RouteError() {
  const error = useRouteError();

  return (
    <div className={styles.wrap} role="alert">
      <p className={styles.code}>ROUTE ERROR</p>
      <h1 className={styles.title}>这条星轨暂时中断了</h1>
      <p className={styles.detail}>{describeError(error)}</p>
      <div className={styles.actions}>
        <Button to={paths.home}>回到星光首页</Button>
        <Button to={paths.entry} variant="ghost">
          换个入口
        </Button>
      </div>
    </div>
  );
}
