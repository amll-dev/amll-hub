import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** 创作中心 / 审核中心首页的卡片外壳 */
export function CenterCard({
  title,
  subtitle,
  action,
  className,
  bodyClassName,
  children,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cn(
        'flex min-w-0 flex-col rounded-2xl border border-line bg-card p-4 sm:p-5',
        className
      )}
    >
      {(title || action) && (
        <header className="mb-3 flex shrink-0 items-start justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <h2 className="truncate text-sm font-bold tracking-tight text-foreground">{title}</h2>
            )}
            {subtitle && <p className="mt-0.5 truncate text-xs text-ink-3">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </header>
      )}
      <div className={cn('min-w-0 flex-1', bodyClassName)}>{children}</div>
    </section>
  );
}

/** 卡片内的极简加载占位 */
export function CenterCardSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-8 animate-pulse rounded-lg bg-surface-2" />
      ))}
    </div>
  );
}

/** 卡片内的空态文案 */
export function CenterEmpty({ children }: { children: ReactNode }) {
  return <p className="py-8 text-center text-xs text-ink-3">{children}</p>;
}

/** 卡片内的错误文案 */
export function CenterError({ children }: { children: ReactNode }) {
  return <p className="py-8 text-center text-xs text-error">{children}</p>;
}
