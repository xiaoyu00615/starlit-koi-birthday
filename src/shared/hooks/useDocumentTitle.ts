import { useEffect } from 'react';

export const BASE_DOCUMENT_TITLE = 'MEMORIA · 把星光留给值得的人';

/**
 * 统一维护 document.title。
 * 路由级标题来自路由表的 handle，页面本身不需要重复声明。
 */
export function useDocumentTitle(title?: string) {
  useEffect(() => {
    document.title = title ? `${title} · MEMORIA` : BASE_DOCUMENT_TITLE;
  }, [title]);
}
