import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { HexColorPicker } from 'react-colorful';
import { AnimatePresence, motion } from 'framer-motion';
import { toast } from 'sonner';
import {
  Check,
  GripVertical,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { compressImageAreaTo } from '@/lib/image';
import { buttonTap } from '@/lib/motion';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import { buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { TagInput } from '@/components/ui/tag-input';
import { ImageCropDialog, type ImageCropResult } from '@/components/shared/ImageCropDialog';
import { useFormDraft } from '@/hooks/useFormDraft';
import type { SearchIpData, SearchIpMatchMember, SearchIpMatchTeam } from '@/lib/types';

const DEFAULT_COLOR = '#e0303f';
const MAX_TITLE = 200;
const MAX_NAME = 100;

const IMAGE_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
};

const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/bmp',
]);

type ImageStatus = 'pending' | 'uploading' | 'ready' | 'error';

interface ManualImage {
  id: string;
  /** 提交时作为 pictures 文件名，同时是 tempKeys 的 key */
  fileName: string;
  previewUrl: string;
  tempKey: string;
  status: ImageStatus;
  progress: number;
  error: string;
  /** 复用的已审核对象 key；草稿只持久化这个字段 */
  sourceKey?: string;
  /** 预览地址是否为远程 URL（远程地址不需要 revoke） */
  remote: boolean;
  /** 本地原始文件，仅当前会话可用，用于失败重试 */
  localFile?: File;
}

interface MemberDraft {
  id: string;
  name: string;
  aliases: string[];
  color: string;
  image: ManualImage | null;
}

interface GroupDraft {
  id: string;
  name: string;
  aliases: string[];
  color: string;
  image: ManualImage | null;
  members: MemberDraft[];
}

interface DraftMember {
  id: string;
  name: string;
  aliases: string[];
  color: string;
  sourceKey?: string;
}

interface DraftGroup {
  id: string;
  name: string;
  aliases: string[];
  color: string;
  sourceKey?: string;
  members: DraftMember[];
}

interface ManualDraft {
  title: string;
  groups: DraftGroup[];
}

type ImageOwner =
  { kind: 'group'; groupId: string } | { kind: 'member'; groupId: string; memberId: string };

type DeleteConfirm =
  | { kind: 'group'; groupId: string; label: string }
  | { kind: 'member'; groupId: string; memberId: string; label: string };

/** 团队/成员是否已填写任意内容，用于删除前二次确认 */
function groupHasData(group: GroupDraft): boolean {
  return Boolean(
    group.name.trim() ||
    group.aliases.length ||
    group.color ||
    group.image ||
    group.members.some(memberHasData)
  );
}

function memberHasData(member: MemberDraft): boolean {
  return Boolean(member.name.trim() || member.aliases.length || member.color || member.image);
}

function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function extFromMime(type: string): string {
  return IMAGE_MIME_EXT[type] ?? '';
}

function extFromName(name: string): string {
  const matched = /\.[a-z0-9]+$/i.exec(name);
  return matched ? matched[0].toLowerCase() : '';
}

function createEmptyMember(): MemberDraft {
  return { id: newId(), name: '', aliases: [], color: '', image: null };
}

function createEmptyGroup(): GroupDraft {
  return { id: newId(), name: '', aliases: [], color: '', image: null, members: [] };
}

function createRemotePlaceholder(sourceKey: string): ManualImage {
  return {
    id: newId(),
    fileName: '',
    previewUrl: api.searchIpImageUrl(sourceKey),
    tempKey: '',
    status: 'pending',
    progress: 0,
    error: '',
    sourceKey,
    remote: true,
  };
}

function restoreGroup(draft: DraftGroup): GroupDraft {
  return {
    id: typeof draft.id === 'string' && draft.id ? draft.id : newId(),
    name: typeof draft.name === 'string' ? draft.name : '',
    aliases: Array.isArray(draft.aliases) ? draft.aliases.filter((a) => typeof a === 'string') : [],
    color: typeof draft.color === 'string' ? draft.color : '',
    image: draft.sourceKey ? createRemotePlaceholder(draft.sourceKey) : null,
    members: Array.isArray(draft.members)
      ? draft.members.map((m) => ({
          id: typeof m.id === 'string' && m.id ? m.id : newId(),
          name: typeof m.name === 'string' ? m.name : '',
          aliases: Array.isArray(m.aliases) ? m.aliases.filter((a) => typeof a === 'string') : [],
          color: typeof m.color === 'string' ? m.color : '',
          image: m.sourceKey ? createRemotePlaceholder(m.sourceKey) : null,
        }))
      : [],
  };
}

function toDraftGroup(group: GroupDraft): DraftGroup {
  return {
    id: group.id,
    name: group.name,
    aliases: group.aliases,
    color: group.color,
    sourceKey: group.image?.sourceKey,
    members: group.members.map((m) => ({
      id: m.id,
      name: m.name,
      aliases: m.aliases,
      color: m.color,
      sourceKey: m.image?.sourceKey,
    })),
  };
}

/** 按 owner 定位并更新图片；update 返回原引用时表示不修改 */
function updateOwnerImage(
  groups: GroupDraft[],
  owner: ImageOwner,
  update: (image: ManualImage | null) => ManualImage | null
): GroupDraft[] {
  return groups.map((group) => {
    if (group.id !== owner.groupId) return group;
    if (owner.kind === 'group') {
      const next = update(group.image);
      return next === group.image ? group : { ...group, image: next };
    }
    let memberChanged = false;
    const members = group.members.map((member) => {
      if (member.id !== owner.memberId) return member;
      const next = update(member.image);
      if (next === member.image) return member;
      memberChanged = true;
      return { ...member, image: next };
    });
    return memberChanged ? { ...group, members } : group;
  });
}

function findImage(groups: GroupDraft[], owner: ImageOwner): ManualImage | null {
  const group = groups.find((g) => g.id === owner.groupId);
  if (!group) return null;
  if (owner.kind === 'group') return group.image;
  return group.members.find((m) => m.id === owner.memberId)?.image ?? null;
}

function revokeLocalImage(image: ManualImage | null): void {
  if (image && !image.remote) URL.revokeObjectURL(image.previewUrl);
}

function toLowerMap<T>(record: Record<string, T>): Map<string, T> {
  const map = new Map<string, T>();
  for (const [key, value] of Object.entries(record)) map.set(key.toLowerCase(), value);
  return map;
}

function findTeamMatch(
  group: Pick<GroupDraft, 'name' | 'aliases'>,
  teams: Map<string, SearchIpMatchTeam>
): SearchIpMatchTeam | null {
  const keys = [group.name, ...group.aliases].map((v) => v.trim().toLowerCase()).filter(Boolean);
  for (const key of keys) {
    const team = teams.get(key);
    if (team) return team;
  }
  return null;
}

function findMemberMatch(
  member: Pick<MemberDraft, 'name' | 'aliases'>,
  members: Map<string, SearchIpMatchMember>
): SearchIpMatchMember | null {
  const keys = [member.name, ...member.aliases].map((v) => v.trim().toLowerCase()).filter(Boolean);
  for (const key of keys) {
    const matched = members.get(key);
    if (matched) return matched;
  }
  return null;
}

/** 收集草稿恢复后需要重新转存的图片（本地 File 无法持久化） */
function collectRestoredPending(
  groups: GroupDraft[]
): Array<{ owner: ImageOwner; sourceKey: string }> {
  const list: Array<{ owner: ImageOwner; sourceKey: string }> = [];
  for (const group of groups) {
    if (group.image?.sourceKey) {
      list.push({ owner: { kind: 'group', groupId: group.id }, sourceKey: group.image.sourceKey });
    }
    for (const member of group.members) {
      if (member.image?.sourceKey) {
        list.push({
          owner: { kind: 'member', groupId: group.id, memberId: member.id },
          sourceKey: member.image.sourceKey,
        });
      }
    }
  }
  return list;
}

/** 搜索IP显示投稿 - 手动添加表单 */
export function SearchIpManualForm() {
  const { restored, set: setDraft, clearDraft } = useFormDraft<ManualDraft>('search-ip-manual');
  const [title, setTitle] = useState(typeof restored?.title === 'string' ? restored.title : '');
  const [groups, setGroups] = useState<GroupDraft[]>(() =>
    Array.isArray(restored?.groups) && restored.groups.length > 0
      ? restored.groups.map(restoreGroup)
      : [createEmptyGroup()]
  );
  const [submitMsg, setSubmitMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  // 图片裁剪弹窗：选图后先调缩放，确认后再压缩上传
  const [cropTarget, setCropTarget] = useState<{ owner: ImageOwner; file: File } | null>(null);
  const [cropOpen, setCropOpen] = useState(false);
  const [cropProcessing, setCropProcessing] = useState(false);
  // 删除团队/成员前的二次确认
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirm | null>(null);

  const groupsRef = useRef(groups);
  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  // 草稿自动保存（只保存可序列化的文字字段与已匹配图片的 sourceKey）
  useEffect(() => {
    setDraft({ title, groups: groups.map(toDraftGroup) });
  }, [title, groups, setDraft]);

  const updateGroup = useCallback((groupId: string, patch: Partial<GroupDraft>) => {
    setGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, ...patch } : g)));
  }, []);

  const updateMember = useCallback(
    (groupId: string, memberId: string, patch: Partial<MemberDraft>) => {
      setGroups((prev) =>
        prev.map((g) =>
          g.id === groupId
            ? {
                ...g,
                members: g.members.map((m) => (m.id === memberId ? { ...m, ...patch } : m)),
              }
            : g
        )
      );
    },
    []
  );

  const setImageFor = useCallback((owner: ImageOwner, image: ManualImage | null) => {
    setGroups((prev) =>
      updateOwnerImage(prev, owner, (old) => {
        if (old && old !== image) revokeLocalImage(old);
        return image;
      })
    );
  }, []);

  const patchImage = useCallback(
    (owner: ImageOwner, imageId: string, patch: Partial<ManualImage>) => {
      setGroups((prev) =>
        updateOwnerImage(prev, owner, (image) =>
          image && image.id === imageId ? { ...image, ...patch } : image
        )
      );
    },
    []
  );

  /** 复用已审核图片：拉取原图后重新转存为用户自己的临时对象 */
  const adoptRemoteImage = useCallback(
    async (owner: ImageOwner, sourceKey: string) => {
      const id = newId();
      setImageFor(owner, {
        id,
        fileName: '',
        previewUrl: api.searchIpImageUrl(sourceKey),
        tempKey: '',
        status: 'uploading',
        progress: 0,
        error: '',
        sourceKey,
        remote: true,
      });
      try {
        const res = await fetch(api.searchIpImageUrl(sourceKey));
        if (!res.ok) throw new Error(`读取已有图片失败（HTTP ${res.status}）`);
        const blob = await res.blob();
        const ext = extFromMime(blob.type) || extFromName(sourceKey) || '.png';
        const fileName = `manual-${owner.kind}-${id}${ext}`;
        patchImage(owner, id, { fileName });
        const file = new File([blob], fileName, { type: blob.type || 'image/png' });
        const { tempKey } = await api.uploadTempImage(file, (percent) =>
          patchImage(owner, id, { progress: percent })
        );
        patchImage(owner, id, { tempKey, status: 'ready', progress: 100 });
      } catch (err) {
        patchImage(owner, id, {
          status: 'error',
          error: err instanceof Error ? err.message : '复用已有图片失败',
        });
      }
    },
    [patchImage, setImageFor]
  );

  /** 上传已裁切/压缩好的图片到临时区 */
  const uploadPreparedImage = useCallback(
    async (owner: ImageOwner, file: File) => {
      const id = newId();
      setImageFor(owner, {
        id,
        fileName: '',
        previewUrl: URL.createObjectURL(file),
        tempKey: '',
        status: 'uploading',
        progress: 0,
        error: '',
        remote: false,
        localFile: file,
      });
      try {
        const ext = extFromMime(file.type) || extFromName(file.name) || '.png';
        const fileName = `manual-${owner.kind}-${id}${ext}`;
        patchImage(owner, id, { fileName });
        const renamed = new File([file], fileName, { type: file.type || 'image/png' });
        const { tempKey } = await api.uploadTempImage(renamed, (percent) =>
          patchImage(owner, id, { progress: percent })
        );
        patchImage(owner, id, { tempKey, status: 'ready', progress: 100 });
      } catch (err) {
        patchImage(owner, id, {
          status: 'error',
          error: err instanceof Error ? err.message : '上传失败',
        });
      }
    },
    [patchImage, setImageFor]
  );

  /** 选择图片后先弹裁剪框；GIF 无法裁切，直接上传 */
  const requestImageCrop = useCallback(
    (owner: ImageOwner, file: File) => {
      if (file.type && !ALLOWED_IMAGE_TYPES.has(file.type)) {
        toast.error('仅支持 JPG / PNG / WebP / GIF / BMP 格式的图片');
        return;
      }
      if (file.size > 50 * 1024 * 1024) {
        toast.error('图片大小不能超过 50MB');
        return;
      }
      if (file.type === 'image/gif') {
        void uploadPreparedImage(owner, file);
        return;
      }
      setCropTarget({ owner, file });
      setCropOpen(true);
    },
    [uploadPreparedImage]
  );

  const handleCropConfirm = async (result: ImageCropResult) => {
    if (!cropTarget || cropProcessing) return;
    const { owner, file } = cropTarget;
    setCropProcessing(true);
    try {
      // 成员头像固定 1:1、团队 Logo 固定 2:1，输出尺寸与展示区域一致
      const prepared =
        owner.kind === 'member'
          ? await compressImageAreaTo(file, result.crop, {
              width: 512,
              height: 512,
              maxSizeMB: 0.5,
              initialQuality: 0.9,
            })
          : await compressImageAreaTo(file, result.crop, {
              width: 1200,
              height: 600,
              maxSizeMB: 0.8,
              initialQuality: 0.86,
            });
      setCropOpen(false);
      void uploadPreparedImage(owner, prepared);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      setCropProcessing(false);
    }
  };

  const retryImage = useCallback(
    (owner: ImageOwner) => {
      const image = findImage(groupsRef.current, owner);
      if (!image) return;
      if (image.sourceKey) {
        void adoptRemoteImage(owner, image.sourceKey);
      } else if (image.localFile) {
        void uploadPreparedImage(owner, image.localFile);
      }
    },
    [adoptRemoteImage, uploadPreparedImage]
  );

  const removeImage = useCallback(
    (owner: ImageOwner) => {
      setImageFor(owner, null);
    },
    [setImageFor]
  );

  // 草稿恢复：已匹配的图片重新转存（本地图片无法恢复）
  const [restoredPending] = useState(() => collectRestoredPending(groups));
  const restoredStartedRef = useRef(false);
  useEffect(() => {
    if (restoredStartedRef.current) return;
    restoredStartedRef.current = true;
    for (const item of restoredPending) void adoptRemoteImage(item.owner, item.sourceKey);
  }, [restoredPending, adoptRemoteImage]);

  const addGroup = () => setGroups((prev) => [...prev, createEmptyGroup()]);

  // 至少保留一个团队，删除最后一个团队时不执行
  const removeGroup = (groupId: string) => {
    setGroups((prev) => {
      if (prev.length <= 1) return prev;
      const target = prev.find((g) => g.id === groupId);
      if (target) {
        revokeLocalImage(target.image);
        target.members.forEach((m) => revokeLocalImage(m.image));
      }
      return prev.filter((g) => g.id !== groupId);
    });
  };

  /** 删除团队：已填写内容时先二次确认 */
  const requestRemoveGroup = (groupId: string) => {
    const target = groupsRef.current.find((g) => g.id === groupId);
    if (!target || groupsRef.current.length <= 1) return;
    if (!groupHasData(target)) {
      removeGroup(groupId);
      return;
    }
    setDeleteConfirm({ kind: 'group', groupId, label: target.name.trim() || '未命名团队' });
  };

  const addMember = (groupId: string) => {
    setGroups((prev) =>
      prev.map((g) =>
        g.id === groupId ? { ...g, members: [...g.members, createEmptyMember()] } : g
      )
    );
  };

  const removeMember = (groupId: string, memberId: string) => {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        const target = g.members.find((m) => m.id === memberId);
        revokeLocalImage(target?.image ?? null);
        return { ...g, members: g.members.filter((m) => m.id !== memberId) };
      })
    );
  };

  /** 删除成员：已填写内容时先二次确认 */
  const requestRemoveMember = (groupId: string, memberId: string) => {
    const group = groupsRef.current.find((g) => g.id === groupId);
    const target = group?.members.find((m) => m.id === memberId);
    if (!target) return;
    if (!memberHasData(target)) {
      removeMember(groupId, memberId);
      return;
    }
    setDeleteConfirm({
      kind: 'member',
      groupId,
      memberId,
      label: target.name.trim() || '未命名成员',
    });
  };

  const handleDeleteConfirm = () => {
    if (!deleteConfirm) return;
    if (deleteConfirm.kind === 'group') {
      removeGroup(deleteConfirm.groupId);
    } else {
      removeMember(deleteConfirm.groupId, deleteConfirm.memberId);
    }
    setDeleteConfirm(null);
  };

  // 收集所有名称与别名，防抖后请求自动匹配
  const allNames = useMemo(() => {
    const set = new Set<string>();
    const add = (value: string) => {
      const trimmed = value.trim();
      if (trimmed) set.add(trimmed);
    };
    for (const group of groups) {
      add(group.name);
      group.aliases.forEach(add);
      for (const member of group.members) {
        add(member.name);
        member.aliases.forEach(add);
      }
    }
    return [...set].sort();
  }, [groups]);

  const [matchNames, setMatchNames] = useState<string[]>([]);
  useEffect(() => {
    const timer = window.setTimeout(() => setMatchNames(allNames), 500);
    return () => window.clearTimeout(timer);
  }, [allNames]);

  const { data: matchData } = useQuery({
    queryKey: queryKeys.searchIpMatch(matchNames),
    queryFn: () => api.matchSearchIp(matchNames),
    enabled: matchNames.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const matchLookup = useMemo(() => {
    const teamMatches = new Map<string, SearchIpMatchTeam>();
    const memberMatches = new Map<string, SearchIpMatchMember>();
    if (!matchData) return { teamMatches, memberMatches };
    const teams = toLowerMap(matchData.teams);
    const members = toLowerMap(matchData.members);
    for (const group of groups) {
      const team = findTeamMatch(group, teams);
      if (team) teamMatches.set(group.id, team);
      for (const member of group.members) {
        const matched = findMemberMatch(member, members);
        if (matched) memberMatches.set(member.id, matched);
      }
    }
    return { teamMatches, memberMatches };
  }, [groups, matchData]);

  // 自动带入已匹配的颜色与图片（只填空值，不覆盖用户已填内容）
  const adoptedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!matchData) return;
    const teams = toLowerMap(matchData.teams);
    const members = toLowerMap(matchData.members);
    const adoptions: Array<{ owner: ImageOwner; sourceKey: string }> = [];
    let colorChanged = false;

    const next = groupsRef.current.map((group) => {
      let nextGroup = group;
      const team = findTeamMatch(group, teams);
      if (team) {
        if (!nextGroup.color && team.color) {
          nextGroup = { ...nextGroup, color: team.color };
          colorChanged = true;
        }
        if (!nextGroup.image && team.logoKey) {
          const adKey = `group:${group.id}:${team.logoKey}`;
          if (!adoptedRef.current.has(adKey)) {
            adoptedRef.current.add(adKey);
            adoptions.push({
              owner: { kind: 'group', groupId: group.id },
              sourceKey: team.logoKey,
            });
          }
        }
      }

      let memberChanged = false;
      const nextMembers = nextGroup.members.map((member) => {
        const matched = findMemberMatch(member, members);
        if (!matched) return member;
        let nextMember = member;
        if (!nextMember.color && matched.color) {
          nextMember = { ...nextMember, color: matched.color };
          memberChanged = true;
        }
        if (!nextMember.image && matched.avatarKey) {
          const adKey = `member:${member.id}:${matched.avatarKey}`;
          if (!adoptedRef.current.has(adKey)) {
            adoptedRef.current.add(adKey);
            adoptions.push({
              owner: { kind: 'member', groupId: group.id, memberId: member.id },
              sourceKey: matched.avatarKey,
            });
          }
        }
        return nextMember;
      });

      if (memberChanged) {
        nextGroup = { ...nextGroup, members: nextMembers };
        colorChanged = true;
      }
      return nextGroup;
    });

    if (colorChanged) setGroups(next);
    for (const item of adoptions) void adoptRemoteImage(item.owner, item.sourceKey);
  }, [matchData, adoptRemoteImage]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const activeId = String(active.id);
    const overId = String(over.id);

    const activeGroupIndex = groups.findIndex((g) => g.id === activeId);
    const overGroupIndex = groups.findIndex((g) => g.id === overId);
    if (activeGroupIndex >= 0 && overGroupIndex >= 0) {
      setGroups((prev) => arrayMove(prev, activeGroupIndex, overGroupIndex));
      return;
    }

    const activeOwner = groups.find((g) => g.members.some((m) => m.id === activeId));
    const overOwner = groups.find((g) => g.members.some((m) => m.id === overId));
    if (!activeOwner || !overOwner || activeOwner.id !== overOwner.id) return;
    const fromIndex = activeOwner.members.findIndex((m) => m.id === activeId);
    const toIndex = activeOwner.members.findIndex((m) => m.id === overId);
    if (fromIndex < 0 || toIndex < 0) return;
    setGroups((prev) =>
      prev.map((g) =>
        g.id === activeOwner.id ? { ...g, members: arrayMove(g.members, fromIndex, toIndex) } : g
      )
    );
  };

  const submitMutation = useMutation({
    mutationFn: (vars: { title: string; data: SearchIpData; tempKeys: Record<string, string> }) =>
      api.createSearchIpSubmission({
        title: vars.title,
        jsonData: vars.data,
        tempKeys: vars.tempKeys,
      }),
    onMutate: () => setSubmitMsg(null),
    onSuccess: (result) => {
      setSubmitMsg({
        type: 'success',
        text: `投稿成功！共上传 ${result.imageCount} 张图片`,
      });
      clearDraft();
      setTitle('');
      setGroups((prev) => {
        prev.forEach((group) => {
          revokeLocalImage(group.image);
          group.members.forEach((member) => revokeLocalImage(member.image));
        });
        return [createEmptyGroup()];
      });
    },
    onError: (err) => {
      setSubmitMsg({ type: 'error', text: err instanceof Error ? err.message : '投稿失败' });
    },
  });

  const submitting = submitMutation.isPending;

  const memberCount = useMemo(
    () => groups.reduce((total, group) => total + group.members.length, 0),
    [groups]
  );

  const handleSaveDraft = () => {
    setDraft({ title, groups: groups.map(toDraftGroup) });
    toast.success('草稿已保存');
  };

  const handleSubmit = () => {
    if (submitting) return;
    setSubmitMsg(null);

    const images: ManualImage[] = [];
    for (const group of groups) {
      if (group.image) images.push(group.image);
      for (const member of group.members) {
        if (member.image) images.push(member.image);
      }
    }
    if (images.some((image) => image.status === 'uploading' || image.status === 'pending')) {
      setSubmitMsg({ type: 'error', text: '图片还在转存中，请稍候再提交' });
      return;
    }
    const failedCount = images.filter((image) => image.status === 'error').length;
    if (failedCount > 0) {
      setSubmitMsg({
        type: 'error',
        text: `有 ${failedCount} 张图片上传失败，请重试或移除后再提交`,
      });
      return;
    }

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setSubmitMsg({ type: 'error', text: '请填写标题' });
      return;
    }

    const seenNames = new Set<string>();
    for (const group of groups) {
      const groupName = group.name.trim();
      if (!groupName) {
        setSubmitMsg({ type: 'error', text: '请填写团队名称' });
        return;
      }
      const lowerName = groupName.toLowerCase();
      if (seenNames.has(lowerName)) {
        setSubmitMsg({ type: 'error', text: `团队名称「${groupName}」重复，请修改后再提交` });
        return;
      }
      seenNames.add(lowerName);
      if (!group.image && group.members.length === 0) {
        setSubmitMsg({
          type: 'error',
          text: `团队「${groupName}」至少需要上传团队 Logo 或添加一位成员`,
        });
        return;
      }
      for (const member of group.members) {
        const memberName = member.name.trim();
        if (!memberName) {
          setSubmitMsg({ type: 'error', text: `团队「${groupName}」中有成员未填写名称` });
          return;
        }
        if (!member.image) {
          setSubmitMsg({
            type: 'error',
            text: `成员「${memberName}」未上传头像，未上传头像的成员不会展示`,
          });
          return;
        }
      }
    }

    const groupsRecord = Object.create(null) as SearchIpData['groups'];
    const data: SearchIpData = { groups: groupsRecord };
    const tempKeys: Record<string, string> = {};
    for (const group of groups) {
      const groupName = group.name.trim();
      const members = group.members.map((member) => {
        const memberName = member.name.trim();
        const image = member.image!;
        tempKeys[image.fileName] = image.tempKey;
        return {
          authors: [memberName, ...member.aliases.filter((alias) => alias.trim() !== memberName)],
          pictures: image.fileName,
          pictures_big: '',
          color: member.color || group.color || DEFAULT_COLOR,
        };
      });
      if (group.image) tempKeys[group.image.fileName] = group.image.tempKey;
      data.groups[groupName] = {
        aliases: group.aliases,
        album: '',
        pictures: group.image?.fileName ?? '',
        pictures_big: '',
        color: group.color || DEFAULT_COLOR,
        members,
      };
    }

    submitMutation.mutate({ title: trimmedTitle, data, tempKeys });
  };

  return (
    <div className="space-y-6">
      {/* 标题 */}
      <div>
        <label
          htmlFor="search-ip-manual-title"
          className="mb-1.5 block text-sm font-medium text-ink-2"
        >
          标题 <span className="text-error">*</span>
        </label>
        <Input
          id="search-ip-manual-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={MAX_TITLE}
          placeholder="请输入投稿标题"
          className="h-11"
        />
        <p className="mt-1.5 text-xs text-ink-3">
          输入团队或成员名称后会自动匹配已审核的
          Logo、头像与颜色。草稿会自动保存文字内容，本地图片不会随草稿保存。
        </p>
      </div>

      {/* 团队与成员 */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-foreground">团队与成员</h3>
          <span className="text-xs text-ink-3">
            共 {groups.length} 个团队 · {memberCount} 位成员
          </span>
        </div>

        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={groups.map((g) => g.id)} strategy={verticalListSortingStrategy}>
            <div className="space-y-4">
              <AnimatePresence initial={false}>
                {groups.map((group) => (
                  <SortableGroupCard
                    key={group.id}
                    group={group}
                    canRemove={groups.length > 1}
                    teamMatch={matchLookup.teamMatches.get(group.id) ?? null}
                    memberMatches={matchLookup.memberMatches}
                    onUpdate={(patch) => updateGroup(group.id, patch)}
                    onRemove={() => requestRemoveGroup(group.id)}
                    onAddMember={() => addMember(group.id)}
                    onUpdateMember={(memberId, patch) => updateMember(group.id, memberId, patch)}
                    onRemoveMember={(memberId) => requestRemoveMember(group.id, memberId)}
                    onPickImage={requestImageCrop}
                    onRemoveImage={removeImage}
                    onRetryImage={retryImage}
                  />
                ))}
              </AnimatePresence>
            </div>
          </SortableContext>
        </DndContext>

        <motion.button
          type="button"
          {...buttonTap}
          onClick={addGroup}
          className="flex h-11 w-full items-center justify-center gap-1.5 rounded-md border-2 border-dashed border-line text-sm font-medium text-ink-2 transition-colors hover:border-primary hover:text-primary"
        >
          <Plus className="h-4 w-4" />
          添加团队
        </motion.button>
      </div>

      {/* 协议声明 */}
      <p className="text-center text-xs text-ink-3">
        上传即表示同意
        <button type="button" className="text-primary hover:underline">
          《AMLL Hub使用协议》
        </button>
        与
        <button type="button" className="text-primary hover:underline">
          《社区公约》
        </button>
      </p>

      {submitMsg && (
        <Alert variant={submitMsg.type === 'success' ? 'success' : 'destructive'}>
          <AlertDescription>{submitMsg.text}</AlertDescription>
        </Alert>
      )}

      {/* 底部操作按钮 */}
      <div className="flex items-center justify-start gap-3 border-t border-line pt-6">
        <motion.button
          type="button"
          {...buttonTap}
          onClick={handleSaveDraft}
          className="inline-flex h-11 items-center justify-center rounded-md border border-line bg-card px-6 text-sm font-semibold text-ink-2 transition-colors hover:bg-surface-2"
        >
          存草稿
        </motion.button>
        <motion.button
          type="button"
          {...buttonTap}
          onClick={handleSubmit}
          disabled={submitting}
          className={buttonVariants()}
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {submitting ? '提交中...' : '立即投稿'}
        </motion.button>
      </div>

      {/* 删除确认：团队/成员已填写内容时二次确认 */}
      <AlertDialog
        open={deleteConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteConfirm(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              确认删除{deleteConfirm?.kind === 'member' ? '成员' : '团队'}？
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteConfirm?.kind === 'member'
                ? `成员「${deleteConfirm.label}」已填写的内容与上传的头像将被删除，此操作不可撤销。`
                : deleteConfirm
                  ? `团队「${deleteConfirm.label}」中已填写的内容（含成员与图片）将被删除，此操作不可撤销。`
                  : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteConfirm}
              className="bg-error text-white hover:bg-error/90"
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 图片裁剪：成员头像固定 1:1，团队 Logo 固定 2:1，确认后压缩上传 */}
      <ImageCropDialog
        open={cropOpen}
        file={cropTarget?.file ?? null}
        pending={cropProcessing}
        onCancel={() => {
          if (!cropProcessing) setCropOpen(false);
        }}
        onConfirm={(result) => void handleCropConfirm(result)}
        title={cropTarget?.owner.kind === 'member' ? '上传成员头像' : '上传团队 Logo'}
        hint={
          cropTarget?.owner.kind === 'member'
            ? '拖动选区调整构图，比例固定 1:1'
            : '拖动选区调整构图，比例固定 2:1'
        }
        aspect={cropTarget?.owner.kind === 'member' ? 1 : 2}
      />
    </div>
  );
}

function SortableGroupCard({
  group,
  canRemove,
  teamMatch,
  memberMatches,
  onUpdate,
  onRemove,
  onAddMember,
  onUpdateMember,
  onRemoveMember,
  onPickImage,
  onRemoveImage,
  onRetryImage,
}: {
  group: GroupDraft;
  /** 只剩一个团队时禁止删除 */
  canRemove: boolean;
  teamMatch: SearchIpMatchTeam | null;
  memberMatches: Map<string, SearchIpMatchMember>;
  onUpdate: (patch: Partial<GroupDraft>) => void;
  onRemove: () => void;
  onAddMember: () => void;
  onUpdateMember: (memberId: string, patch: Partial<MemberDraft>) => void;
  onRemoveMember: (memberId: string) => void;
  onPickImage: (owner: ImageOwner, file: File) => void;
  onRemoveImage: (owner: ImageOwner) => void;
  onRetryImage: (owner: ImageOwner) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: group.id,
  });
  const groupOwner: ImageOwner = { kind: 'group', groupId: group.id };
  const matchedParts = teamMatch
    ? [teamMatch.logoKey ? 'Logo' : '', teamMatch.color ? '颜色' : ''].filter(Boolean).join('、')
    : '';

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98 }}
      transition={{ duration: 0.18 }}
      className={cn(isDragging && 'relative z-10')}
    >
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Transform.toString(transform), transition }}
        className={cn(
          'rounded-lg border border-line bg-card',
          isDragging && 'relative z-10 shadow-lg'
        )}
      >
        {/* 团队标题栏 */}
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label="拖拽调整团队顺序"
            className="cursor-grab touch-none rounded p-1 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink-2 active:cursor-grabbing"
          >
            <GripVertical className="h-4 w-4" />
          </button>
          <Input
            value={group.name}
            onChange={(e) => onUpdate({ name: e.target.value })}
            maxLength={MAX_NAME}
            placeholder="团队名称"
            className="h-9 flex-1"
          />
          <button
            type="button"
            onClick={onRemove}
            disabled={!canRemove}
            title={canRemove ? '删除团队' : '至少保留一个团队'}
            aria-label="删除团队"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-error/5 hover:text-error disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink-3"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-4 py-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <ImageField
              label="团队 Logo"
              shape="logo"
              image={group.image}
              onSelect={(file) => onPickImage(groupOwner, file)}
              onRemove={() => onRemoveImage(groupOwner)}
              onRetry={() => onRetryImage(groupOwner)}
            />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <label className="mb-1 block text-xs text-ink-3">团队别名</label>
                <TagInput
                  tags={group.aliases}
                  placeholder="输入团队别名后按回车添加"
                  onAdd={(tag) => {
                    const value = tag.trim();
                    if (!value || group.aliases.includes(value)) return;
                    onUpdate({ aliases: [...group.aliases, value] });
                  }}
                  onRemove={(tag) => onUpdate({ aliases: group.aliases.filter((a) => a !== tag) })}
                />
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-ink-3">主题色</span>
                <ColorPicker value={group.color} onChange={(color) => onUpdate({ color })} />
              </div>
              {teamMatch && (
                <p className="flex items-center gap-1 text-xs text-success">
                  <Sparkles className="h-3 w-3 shrink-0" />
                  已自动匹配团队「{teamMatch.name}」{matchedParts ? `的 ${matchedParts}` : ''}
                </p>
              )}
            </div>
          </div>

          {/* 成员列表 */}
          <div className="rounded-md border border-line bg-surface-2/50 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-ink-2">成员（{group.members.length}）</span>
              <button
                type="button"
                onClick={onAddMember}
                className="inline-flex items-center gap-1 text-xs text-primary transition-colors hover:underline"
              >
                <UserPlus className="h-3.5 w-3.5" />
                添加成员
              </button>
            </div>
            {group.members.length === 0 && (
              <p className="py-3 text-center text-xs text-ink-3">
                暂无成员，添加成员后需为其上传头像
              </p>
            )}
            <SortableContext
              items={group.members.map((m) => m.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-2">
                <AnimatePresence initial={false}>
                  {group.members.map((member) => (
                    <SortableMemberRow
                      key={member.id}
                      groupId={group.id}
                      member={member}
                      match={memberMatches.get(member.id) ?? null}
                      onUpdate={(patch) => onUpdateMember(member.id, patch)}
                      onRemove={() => onRemoveMember(member.id)}
                      onPickImage={(owner, file) => onPickImage(owner, file)}
                      onRemoveImage={onRemoveImage}
                      onRetryImage={onRetryImage}
                    />
                  ))}
                </AnimatePresence>
              </div>
            </SortableContext>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

function SortableMemberRow({
  groupId,
  member,
  match,
  onUpdate,
  onRemove,
  onPickImage,
  onRemoveImage,
  onRetryImage,
}: {
  groupId: string;
  member: MemberDraft;
  match: SearchIpMatchMember | null;
  onUpdate: (patch: Partial<MemberDraft>) => void;
  onRemove: () => void;
  onPickImage: (owner: ImageOwner, file: File) => void;
  onRemoveImage: (owner: ImageOwner) => void;
  onRetryImage: (owner: ImageOwner) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: member.id,
  });
  const owner: ImageOwner = { kind: 'member', groupId, memberId: member.id };
  const matchedParts = match
    ? [match.avatarKey ? '头像' : '', match.color ? '颜色' : ''].filter(Boolean).join('、')
    : '';

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98 }}
      transition={{ duration: 0.18 }}
      className={cn(isDragging && 'relative z-10')}
    >
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Transform.toString(transform), transition }}
        className={cn(
          'flex items-start gap-2 rounded-md border border-line bg-card p-3',
          isDragging && 'relative z-10 shadow-lg'
        )}
      >
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label="拖拽调整成员顺序"
          className="mt-1.5 cursor-grab touch-none rounded p-1 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink-2 active:cursor-grabbing"
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <ImageField
          label="头像"
          shape="avatar"
          image={member.image}
          onSelect={(file) => onPickImage(owner, file)}
          onRemove={() => onRemoveImage(owner)}
          onRetry={() => onRetryImage(owner)}
        />
        <div className="min-w-0 flex-1 space-y-2">
          <Input
            value={member.name}
            onChange={(e) => onUpdate({ name: e.target.value })}
            maxLength={MAX_NAME}
            placeholder="成员名称"
            className="h-9"
          />
          <TagInput
            tags={member.aliases}
            placeholder="输入成员别名后按回车添加"
            onAdd={(tag) => {
              const value = tag.trim();
              if (!value || member.aliases.includes(value)) return;
              onUpdate({ aliases: [...member.aliases, value] });
            }}
            onRemove={(tag) => onUpdate({ aliases: member.aliases.filter((a) => a !== tag) })}
          />
          <div className="flex flex-wrap items-center gap-2">
            <ColorPicker value={member.color} onChange={(color) => onUpdate({ color })} />
            {match && (
              <span className="flex items-center gap-1 text-xs text-success">
                <Sparkles className="h-3 w-3 shrink-0" />
                已匹配{matchedParts ? ` ${matchedParts}` : '成员信息'}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label="删除成员"
          className="mt-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-error/5 hover:text-error"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </motion.div>
  );
}

function ImageField({
  label,
  shape,
  image,
  onSelect,
  onRemove,
  onRetry,
}: {
  label: string;
  shape: 'logo' | 'avatar';
  image: ManualImage | null;
  onSelect: (file: File) => void;
  onRemove: () => void;
  onRetry: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const boxClass = shape === 'logo' ? 'h-16 w-32 rounded-md' : 'h-16 w-16 rounded-full';

  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5">
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onSelect(file);
          e.target.value = '';
        }}
      />
      {image ? (
        <div className="relative">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            title="点击更换图片"
            className={cn(
              'relative block overflow-hidden border border-line bg-surface-2',
              boxClass
            )}
          >
            <img
              src={image.previewUrl}
              alt={label}
              width={shape === 'logo' ? 128 : 64}
              height={64}
              loading="lazy"
              decoding="async"
              className={cn('h-full w-full', shape === 'logo' ? 'object-contain' : 'object-cover')}
            />
            {image.status === 'uploading' && (
              <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/45 text-[10px] text-white">
                <Loader2 className="h-4 w-4 animate-spin" />
                {image.progress}%
              </span>
            )}
            {image.status === 'pending' && (
              <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-[10px] text-white">
                待转存
              </span>
            )}
            {image.status === 'error' && (
              <span className="absolute inset-0 flex items-center justify-center bg-error/70 text-[10px] text-white">
                上传失败
              </span>
            )}
            {image.status === 'ready' && (
              <span className="absolute bottom-1 right-1 flex h-4 w-4 items-center justify-center rounded-full bg-success text-white">
                <Check className="h-3 w-3" />
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={onRemove}
            aria-label="移除图片"
            className="absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-card text-ink-3 shadow-sm transition-colors hover:text-error"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className={cn(
            'flex flex-col items-center justify-center gap-1 border-2 border-dashed border-line bg-surface-2 text-ink-3 transition-colors hover:border-primary hover:text-primary',
            boxClass
          )}
        >
          <ImagePlus className="h-5 w-5" />
          <span className="px-1 text-center text-[10px] leading-tight">
            上传{shape === 'logo' ? ' Logo' : '头像'}
          </span>
        </button>
      )}
      {image?.status === 'uploading' && <Progress value={image.progress} className="w-24" />}
      {image?.status === 'error' && (
        <>
          <button
            type="button"
            onClick={onRetry}
            className="flex items-center gap-1 text-[11px] text-error transition-colors hover:underline"
          >
            <RefreshCw className="h-3 w-3" />
            重试
          </button>
          {image.error && (
            <p className="max-w-32 truncate text-[10px] text-ink-3" title={image.error}>
              {image.error}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const [open, setOpen] = useState(false);
  const committed = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? value : DEFAULT_COLOR;
  // 拖动时只更新本地 draft，松手（onChangeEnd）才提交给父组件；
  // 避免父组件随每次移动重渲染导致弹层重新定位、指针与色值互相抖动。
  const [draft, setDraft] = useState(committed);
  const [hexInput, setHexInput] = useState(value || DEFAULT_COLOR);

  useEffect(() => {
    if (!open) return;
    const current = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? value : DEFAULT_COLOR;
    setDraft(current);
    setHexInput(value || DEFAULT_COLOR);
  }, [open, value]);

  const commit = (color: string) => {
    setDraft(color);
    setHexInput(color);
    onChange(color);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-8 w-32 items-center gap-2 rounded-md border border-input bg-card px-2.5 text-xs text-ink-2 transition-colors hover:bg-surface-2"
        >
          <span
            className="h-3.5 w-3.5 shrink-0 rounded-full border border-black/10"
            style={{ backgroundColor: committed }}
          />
          <span className="truncate font-mono tabular-nums">{value || '默认颜色'}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64">
        <HexColorPicker color={draft} onChange={setDraft} onChangeEnd={commit} />
        <div className="mt-3 flex items-center gap-2">
          <Input
            value={hexInput}
            maxLength={7}
            onChange={(e) => {
              const next = e.target.value;
              setHexInput(next);
              if (/^#[0-9a-f]{6}$/i.test(next)) {
                setDraft(next);
                onChange(next);
              }
            }}
            placeholder={DEFAULT_COLOR}
            className="h-9 font-mono text-xs"
          />
          <button
            type="button"
            onClick={() => {
              setDraft(DEFAULT_COLOR);
              setHexInput(DEFAULT_COLOR);
              onChange('');
              setOpen(false);
            }}
            className="shrink-0 text-xs text-ink-3 transition-colors hover:text-primary"
          >
            恢复默认
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
