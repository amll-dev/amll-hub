import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * 首页 KPI 卡：一个数字 + 一行说明。
 * 加载中传 value=null，占位显示破折号，避免整块跳动。
 */
export function KpiCard({
  label,
  value,
  unit,
  hint,
  hintTone = 'muted',
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: string;
  hintTone?: 'muted' | 'primary' | 'success' | 'warning' | 'info' | 'error';
}) {
  const hintClass =
    hintTone === 'muted'
      ? 'text-ink-3'
      : hintTone === 'primary'
        ? 'text-primary'
        : hintTone === 'success'
          ? 'text-success'
          : hintTone === 'warning'
            ? 'text-warning'
            : hintTone === 'info'
              ? 'text-info'
              : 'text-error';

  return (
    <div className="flex min-w-0 flex-col rounded-2xl border border-line bg-card p-4">
      <p className="truncate text-xs text-ink-3">{label}</p>
      <p className="mt-1.5 flex items-baseline gap-1">
        <span className="text-2xl font-bold leading-none tracking-tight text-foreground tabular-nums">
          {value ?? '—'}
        </span>
        {unit && <span className="text-xs text-ink-2">{unit}</span>}
      </p>
      {hint && <p className={cn('mt-2 truncate text-xs', hintClass)}>{hint}</p>}
    </div>
  );
}
