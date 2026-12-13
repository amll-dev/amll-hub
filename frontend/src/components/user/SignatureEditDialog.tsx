import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, PenLine, Save } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { buttonTap } from '@/lib/motion';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { Gender, PublicUserProfile } from '@/lib/types';

/** 签名长度上限 */
const BIO_MAX = 200;

export function SignatureEditDialog({
  open,
  onOpenChange,
  username,
  bio,
  birthday,
  gender,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  username: string;
  bio: string;
  birthday: string | null;
  gender: Gender;
}) {
  const [value, setValue] = useState(bio);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (open) setValue(bio);
  }, [open, bio]);

  const mutation = useMutation({
    mutationFn: (nextBio: string) => api.updateMyProfile({ bio: nextBio, birthday, gender }),
    onSuccess: (fields) => {
      queryClient.setQueryData<PublicUserProfile>(queryKeys.userProfile(username), (prev) =>
        prev ? { ...prev, ...fields } : prev
      );
      toast.success('个性签名已更新');
      onOpenChange(false);
    },
    onError: (err: Error) => toast.error(err.message || '保存失败'),
  });

  const trimmed = value.trim();
  const canSave = !mutation.isPending && trimmed !== bio;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 上传中不允许关闭
        if (!next && mutation.isPending) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PenLine className="h-4 w-4" />
            编辑个性签名
          </DialogTitle>
          <DialogDescription>展示在你的个人主页头部，最多 {BIO_MAX} 字。</DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Textarea
            rows={4}
            autoFocus
            value={value}
            maxLength={BIO_MAX}
            placeholder="一句话介绍自己"
            className="resize-none"
            disabled={mutation.isPending}
            onChange={(e) => setValue(e.target.value)}
          />
          <div className="text-right text-xs text-ink-3">
            {value.length}/{BIO_MAX}
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            {...buttonTap}
            disabled={!canSave}
            onClick={() => mutation.mutate(trimmed)}
            className="min-w-20"
          >
            {mutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            {mutation.isPending ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
