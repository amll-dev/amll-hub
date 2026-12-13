import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Compass, Plus, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { useAuth } from '@/hooks/useAuth';
import { fadeUp, staggerContainer } from '@/lib/motion';
import { buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/EmptyState';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { ListPagination } from '@/components/ui/list-pagination';
import { SubmissionListRows } from './SubmissionListRows';

const PAGE_SIZE = 20;

// 广场状态筛选：processing 对应 pending+reviewing+need_revision+missing_audio
const statusOptions: { key: string; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'processing', label: '进行中' },
  { key: 'approved', label: '已通过' },
  { key: 'rejected', label: '未通过' },
];

/** 投稿广场：全站非草稿投稿公开列表，游客可浏览，登录后可评论/投稿 */
export function SubmissionSquareList() {
  const navigate = useNavigate();
  const { user, openLogin } = useAuth();
  const [status, setStatus] = useState('all');
  const [keyword, setKeyword] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const listQuery = useQuery({
    queryKey: queryKeys.submissions({ mode: 'square', status, search, limit: PAGE_SIZE, page }),
    queryFn: () =>
      api.listSquareSubmissions({
        status,
        search: search || undefined,
        page,
        limit: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });

  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const errorMsg =
    listQuery.error instanceof Error ? listQuery.error.message : listQuery.error ? '加载失败' : '';

  // 条目减少后当前页可能越界
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const goSubmit = () => {
    if (!user) {
      openLogin('/creator?tab=lyrics');
      return;
    }
    navigate('/creator?tab=lyrics');
  };

  return (
    <motion.div variants={staggerContainer} initial="hidden" animate="show" className="space-y-5">
      {/* 标题与投稿入口 */}
      <motion.div variants={fadeUp} className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">投稿广场</h2>
        </div>
        <motion.button type="button" onClick={goSubmit} className={buttonVariants({ size: 'sm' })}>
          <Plus className="mr-1 h-4 w-4" />
          去投稿
        </motion.button>
      </motion.div>

      {/* 筛选栏 */}
      <motion.div variants={fadeUp} className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1.5">
          {statusOptions.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => {
                setStatus(opt.key);
                setPage(1);
              }}
              className={`rounded-full px-3 py-1 text-xs transition-colors ${
                status === opt.key
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-surface-2 text-ink-2 hover:text-foreground'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <form
          className="relative ml-auto w-full sm:w-56"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(keyword.trim());
            setPage(1);
          }}
        >
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索歌名 / 歌手 / 专辑 / 投稿人"
            className="h-8 pl-8 text-sm"
          />
        </form>
      </motion.div>

      {listQuery.isPending ? (
        <ListSkeleton rows={6} />
      ) : errorMsg ? (
        <p className="py-12 text-center text-sm text-error">{errorMsg}</p>
      ) : items.length === 0 ? (
        <EmptyState
          icon={Compass}
          title="暂无投稿"
          description={search || status !== 'all' ? '换个筛选条件试试' : '成为第一个投稿的人吧'}
          action={
            <button type="button" onClick={goSubmit} className={buttonVariants({ size: 'sm' })}>
              <Plus className="mr-1 h-4 w-4" />
              去投稿
            </button>
          }
        />
      ) : (
        <>
          <p className="mb-3 text-xs text-ink-3">
            共 {total} 条 · 第 {page} / {totalPages} 页
          </p>
          <SubmissionListRows
            items={items}
            showSubmitter
            onOpen={(id) => navigate(`/creator/gallery/detail?id=${id}`)}
          />
          <ListPagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </>
      )}
    </motion.div>
  );
}
