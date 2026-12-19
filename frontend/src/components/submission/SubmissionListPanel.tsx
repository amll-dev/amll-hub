import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderOpen } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { useSubmissionListSync } from '@/hooks/useSubmissionListSync';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { ListPagination } from '@/components/ui/list-pagination';
import { SubmissionListRows } from './SubmissionListRows';
import type { SubmissionListItem, SubmissionListResult } from '@/lib/types';

/** 投稿列表每页条数（审核中心与创作中心共用） */
export const SUBMISSION_LIST_PAGE_SIZE = 20;

export interface SubmissionListPanelProps {
  mode: 'review' | 'creator';
  /** 当前状态筛选（各页面自己维护 tab，这里只负责查询与渲染） */
  status: string;
  /** 审核中心的搜索词；创作中心不传 */
  search?: string;
  /** 语言筛选（zh / en / ja / ko / others，空表示全部） */
  language?: string;
  /** 列表卡片是否展示投稿者 / 审核员 */
  showSubmitter?: boolean;
  showReviewer?: boolean;
  /** 打开详情页（两个中心的跳转路径不同，由页面决定） */
  onOpen: (id: number) => void;
}

/**
 * 审核中心与创作中心的投稿列表。
 *
 * 两边的查询组装、翻页越界回退、状态补丁、加载/错误/空态、分页完全一致，
 * 差别只在筛选 tab 与详情跳转，因此收敛成一个组件，避免两份代码各自演化。
 */
export function SubmissionListPanel({
  mode,
  status,
  search,
  language,
  showSubmitter = false,
  showReviewer = false,
  onOpen,
}: SubmissionListPanelProps) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const trimmedSearch = mode === 'review' ? search?.trim() || undefined : undefined;
  const trimmedLanguage = language?.trim() || undefined;

  const listKey = queryKeys.submissions(
    mode === 'review'
      ? {
          mode,
          status,
          search: trimmedSearch,
          language: trimmedLanguage,
          limit: SUBMISSION_LIST_PAGE_SIZE,
          page,
        }
      : { mode, status, language: trimmedLanguage, limit: SUBMISSION_LIST_PAGE_SIZE, page }
  );

  const listQuery = useQuery({
    queryKey: listKey,
    queryFn: () =>
      mode === 'review'
        ? api.listAllSubmissions({
            status,
            search: trimmedSearch,
            language: trimmedLanguage,
            page,
            limit: SUBMISSION_LIST_PAGE_SIZE,
          })
        : api.listSubmissions({
            status,
            language: trimmedLanguage,
            page,
            limit: SUBMISSION_LIST_PAGE_SIZE,
          }),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / SUBMISSION_LIST_PAGE_SIZE));
  const errorMsg =
    listQuery.error instanceof Error ? listQuery.error.message : listQuery.error ? '加载失败' : '';

  // 切换筛选条件或搜索词时回到第一页
  useEffect(() => {
    setPage(1);
  }, [status, trimmedSearch, trimmedLanguage]);

  // 条目减少后当前页可能越界（如末页稿件被审核掉），自动收回
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  // 订阅全局投稿状态变更：直接补丁当前页
  useSubmissionListSync((payload) => {
    const id = payload.id ?? payload.submissionId;
    if (!id || !payload.status) return;
    queryClient.setQueryData<SubmissionListResult>(listKey, (prev) =>
      prev
        ? {
            ...prev,
            items: (prev.items ?? []).map((it) =>
              it.id === id
                ? {
                    ...it,
                    status: payload.status as SubmissionListItem['status'],
                    reviewer: payload.reviewer ?? it.reviewer,
                    reviewerInfo: payload.reviewerInfo ?? it.reviewerInfo,
                  }
                : it
            ),
          }
        : prev
    );
  });

  if (listQuery.isPending) {
    return <ListSkeleton rows={6} />;
  }
  if (errorMsg) {
    return <p className="py-12 text-center text-sm text-red-600">{errorMsg}</p>;
  }
  if (items.length === 0) {
    return <EmptyState icon={FolderOpen} title="暂无稿件" description="换个筛选条件试试" />;
  }

  return (
    <>
      <p className="mb-3 text-xs text-ink-3">
        共 {total} 条 · 第 {page} / {totalPages} 页
      </p>
      <SubmissionListRows
        items={items}
        onOpen={onOpen}
        showSubmitter={showSubmitter}
        showReviewer={showReviewer}
      />
      <ListPagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </>
  );
}

export default SubmissionListPanel;
