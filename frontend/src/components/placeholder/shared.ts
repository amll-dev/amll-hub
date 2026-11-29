import type { LyricPlaceholder } from '@/lib/types';

export type PlaceholderBadgeVariant =
  'default' | 'secondary' | 'outline' | 'success' | 'warning' | 'destructive';

/** 列表 / 详情展示用的占位状态 */
export function placeholderDisplayStatus(ph: {
  status: LyricPlaceholder['status'];
  closeReason: LyricPlaceholder['closeReason'];
}): { label: string; variant: PlaceholderBadgeVariant } {
  if (ph.status === 'open') return { label: '进行中', variant: 'warning' };
  if (ph.closeReason === 'auto') return { label: '已完成', variant: 'success' };
  return { label: '已关闭', variant: 'secondary' };
}

/** 关闭原因的补充说明 */
export function placeholderCloseText(ph: {
  status: LyricPlaceholder['status'];
  closeReason: LyricPlaceholder['closeReason'];
}): string {
  if (ph.status === 'open') return '';
  return ph.closeReason === 'auto' ? '全部条目完成后自动关闭' : '创建者手动关闭';
}

/** 展示用的创建者名称与头像 */
export function placeholderOwnerIdentity(ph: LyricPlaceholder): { name: string; avatar: string } {
  const displayName =
    typeof ph.ownerInfo?.displayName === 'string' && ph.ownerInfo.displayName
      ? ph.ownerInfo.displayName
      : ph.ownerName;
  const avatar = typeof ph.ownerInfo?.avatar === 'string' ? ph.ownerInfo.avatar : '';
  return { name: displayName, avatar };
}
