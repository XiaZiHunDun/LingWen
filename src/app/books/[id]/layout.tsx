import type { ReactNode } from 'react';
import Link from 'next/link';

/**
 * 书籍工作区外壳：给 /books/[id] 下的所有页面一条统一导航（返回书库 / 卷管理）。
 *
 * 为什么要放布局层：工作台页面（books/[id]/page.tsx）本身是 22 万字符的大文件，
 * 编辑工具无法改动它，因此「卷管理」入口挂在这一层，对所有子页面都生效。
 */
export default async function BookWorkspaceLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const bookId = Array.isArray(id) ? (id[0] ?? '') : (id ?? '');
  return (
    <>
      <nav className="book-subnav" aria-label="书籍导航">
        <Link href="/">← 返回书库</Link>
        <Link href={`/books/${bookId}/volumes`}>卷管理</Link>
      </nav>
      {children}
    </>
  );
}
