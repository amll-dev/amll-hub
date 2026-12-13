import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { ArrowRight, ListMusic } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { staggerContainer, whileInViewProps } from '@/lib/motion';
import { PlaceholderCard } from '@/components/placeholder/PlaceholderCard';
import { buttonVariants } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/Skeleton';

const HOME_PAGE_SIZE = 4;

/** 首页歌词制作占位：仅展示进行中的最新占位 */
export function PlaceholderHomeList() {
  const params = { status: 'open' as const, page: 1, pageSize: HOME_PAGE_SIZE };

  const { data, isLoading } = useQuery({
    queryKey: queryKeys.lyricPlaceholders(params),
    queryFn: () => api.listLyricPlaceholders(params),
  });

  const items = data?.items ?? [];

  return (
    <motion.section {...whileInViewProps} variants={staggerContainer}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">歌词制作占位</h2>
        </div>
        <Link
          to="/creator/placeholders"
          className={buttonVariants({ variant: 'outline', size: 'sm' })}
        >
          查看全部
          <ArrowRight className="ml-1 h-3.5 w-3.5" />
        </Link>
      </div>

      {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {Array.from({ length: HOME_PAGE_SIZE }).map((_, i) => (
            <Skeleton key={i} className="h-[104px] rounded-lg" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-line bg-card py-12 text-center">
          <ListMusic className="h-8 w-8 text-ink-3" />
          <p className="mt-3 text-sm text-ink-2">还没有人创建占位</p>
          <p className="mt-1 text-xs text-ink-3">想做的歌还没人开工？去创作中心创建第一条占位</p>
          <Link
            to="/creator?tab=placeholders"
            className={buttonVariants({ size: 'sm', className: 'mt-4' })}
          >
            创建占位
          </Link>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {items.map((item) => (
            <PlaceholderCard key={item.id} placeholder={item} compact />
          ))}
        </div>
      )}
    </motion.section>
  );
}
