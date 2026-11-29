import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { PlaceholderForm } from './PlaceholderForm';
import type { LyricPlaceholderPayload } from '@/lib/types';

/** 创建歌词制作占位 */
export function PlaceholderSubmitPanel({
  onSuccess,
}: {
  onSuccess?: (result: { id: number }) => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();

  const mutation = useMutation({
    mutationFn: (payload: LyricPlaceholderPayload) => api.createLyricPlaceholder(payload),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['lyric-placeholders'] });
      toast.success('占位已发布');
      if (onSuccess) onSuccess(res);
      else navigate(`/creator/placeholders/${res.id}`);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '发布失败'),
  });

  return (
    <PlaceholderForm
      submitting={mutation.isPending}
      onSubmit={(payload) => mutation.mutate(payload)}
    />
  );
}
