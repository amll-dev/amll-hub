import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { useAuth } from '@/hooks/useAuth';
import { EmptyState } from '@/components/ui/EmptyState';
import { CardDetailSkeleton } from '@/components/ui/Skeleton';
import { PlaceholderForm } from './PlaceholderForm';
import type { LyricPlaceholderPayload } from '@/lib/types';

/** 编辑歌词制作占位 */
export function PlaceholderEditPanel({ id }: { id: number }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const qc = useQueryClient();

  const detailQuery = useQuery({
    queryKey: queryKeys.lyricPlaceholder(id),
    queryFn: () => api.getLyricPlaceholder(id),
    enabled: Number.isFinite(id) && id > 0,
  });

  const updateMutation = useMutation({
    mutationFn: (payload: LyricPlaceholderPayload) => api.updateLyricPlaceholder(id, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['lyric-placeholders'] });
      toast.success('已保存');
      navigate(`/creator/placeholders/${id}`);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '保存失败'),
  });

  if (detailQuery.isLoading) return <CardDetailSkeleton />;

  const ph = detailQuery.data;
  if (!ph) {
    return (
      <EmptyState
        title="占位不存在或已被删除"
        description={detailQuery.error instanceof Error ? detailQuery.error.message : undefined}
      />
    );
  }
  if (!user || ph.ownerName !== user.name) {
    return <EmptyState title="只能编辑自己创建的占位" description="这个占位不属于当前账号" />;
  }
  if (ph.status !== 'open') {
    return <EmptyState title="占位已关闭，无法再编辑" description="如需修改请联系管理员" />;
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xl font-bold tracking-tight text-foreground">编辑歌词制作占位</h2>
        <p className="mt-1 text-sm text-ink-3">
          #{ph.id} · {ph.title}
        </p>
      </div>

      <PlaceholderForm
        initial={{
          title: ph.title,
          note: ph.note,
          items: ph.items.map((it) => ({
            id: it.id,
            songName: it.songName,
            artist: it.artist,
          })),
        }}
        submitLabel="保存修改"
        submitting={updateMutation.isPending}
        onSubmit={(payload) => updateMutation.mutate(payload)}
      />
    </div>
  );
}
