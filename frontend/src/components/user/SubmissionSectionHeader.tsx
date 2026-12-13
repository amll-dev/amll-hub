import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { UserSubmissionSort } from '@/lib/types';

/** 投稿区排序项（与后端 sort 参数一一对应） */
const SUBMISSION_SORTS: { value: UserSubmissionSort; label: string }[] = [
  { value: 'newest', label: '最新发布' },
  { value: 'oldest', label: '最早发布' },
  { value: 'updated', label: '最近更新' },
];

interface SubmissionSectionHeaderProps {
  /** 投稿总数 */
  total: number;
  sort: UserSubmissionSort;
  onSortChange: (sort: UserSubmissionSort) => void;
  seeAllHref?: string;
  title?: string;
  className?: string;
}

/** 投稿区标题*/
export function SubmissionSectionHeader({
  total,
  sort,
  onSortChange,
  seeAllHref,
  title = '投稿',
  className,
}: SubmissionSectionHeaderProps) {
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          <span className="text-xs text-ink-3">· {formatNumber(total)}</span>
        </div>

        {seeAllHref && (
          <Link
            to={seeAllHref}
            className="inline-flex shrink-0 items-center gap-0.5 text-xs text-ink-3 transition-colors hover:text-primary"
          >
            查看更多
            <ChevronRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {SUBMISSION_SORTS.map((s) => (
          <button
            key={s.value}
            type="button"
            onClick={() => onSortChange(s.value)}
            className={cn(
              'rounded px-2 py-0.5 text-xs transition-colors',
              sort === s.value
                ? 'bg-primary font-medium text-primary-foreground'
                : 'text-ink-2 hover:text-foreground'
            )}
          >
            {s.label}
          </button>
        ))}
      </div>
    </div>
  );
}
