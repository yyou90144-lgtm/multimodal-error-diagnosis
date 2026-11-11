import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '多模态报错诊断台',
  description: '把报错原文变成可执行的排查步骤：客户版话术 + 内部记录 + 下一步对照实验',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
