import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useAtom } from 'jotai';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Camera, Loader2, Save } from 'lucide-react';
import { z } from 'zod';
import { avatarMsgAtom, profileMsgAtom } from '@/atoms/profileForm';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import { compressImageAreaTo, type CropArea } from '@/lib/image';
import { buttonTap } from '@/lib/motion';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { SectionCard } from '@/components/profile/SectionCard';
import { ImageCropDialog } from '@/components/shared/ImageCropDialog';
import { HomepageProfileSection } from '@/components/profile/HomepageProfileSection';
import { fieldClass, useResetProfileForm } from './shared';

const profileSchema = z.object({
  displayName: z.string().trim().min(1, '昵称不能为空'),
});
type ProfileValues = z.infer<typeof profileSchema>;

/** 我的信息 */
export function ProfileInfo() {
  const { user, refreshUser } = useAuth();
  useResetProfileForm();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [avatarMsg, setAvatarMsg] = useAtom(avatarMsgAtom);
  const [profileMsg, setProfileMsg] = useAtom(profileMsgAtom);
  /** 选好但还没确认上传的头像原图 */
  const [avatarFile, setAvatarFile] = useState<File | null>(null);

  const profileForm = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: { displayName: user?.displayName ?? '' },
  });
  // 直链进入时首帧 user 还没加载，defaultValues 会被定死为空串。
  // user 就绪后回填一次；只在首次就绪时 reset，避免之后 refreshUser 覆盖用户正在编辑的昵称。
  const userLoadedRef = useRef(false);
  const { reset } = profileForm;
  useEffect(() => {
    if (user && !userLoadedRef.current) {
      userLoadedRef.current = true;
      reset({ displayName: user.displayName ?? '' });
    }
  }, [user, reset]);

  const avatarMutation = useMutation({
    // 本地按选区裁成 1:1 并压缩
    mutationFn: async (vars: { file: File; crop: CropArea }) => {
      const compressed = await compressImageAreaTo(vars.file, vars.crop, {
        width: 512,
        height: 512,
        maxSizeMB: 0.4,
        initialQuality: 0.92,
      });
      return api.uploadAvatar(compressed);
    },
    onMutate: () => setAvatarMsg(null),
    onSuccess: async () => {
      await refreshUser();
      setAvatarMsg({ ok: true, text: '头像更新成功' });
    },
    onError: (err: Error) => setAvatarMsg({ ok: false, text: err.message || '头像更新失败' }),
    onSettled: () => {
      if (fileInputRef.current) fileInputRef.current.value = '';
    },
  });

  const closeAvatarDialog = () => {
    setAvatarFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const profileMutation = useMutation({
    mutationFn: (vars: ProfileValues) => api.updateProfile({ displayName: vars.displayName }),
    onMutate: () => setProfileMsg(null),
    onSuccess: async () => {
      await refreshUser();
      setProfileMsg({ ok: true, text: '资料保存成功' });
    },
    onError: (err: Error) => setProfileMsg({ ok: false, text: err.message || '保存失败' }),
  });
  const profileSaving = profileMutation.isPending;

  if (!user) return null;
  const initial = (user.displayName || user.name || '?').charAt(0).toUpperCase();

  return (
    <div className="space-y-6">
      {/* 头像 */}
      <SectionCard icon={<Camera />} title="头像" description="支持 JPG / PNG / WebP，最大 50MB">
        <div className="flex flex-wrap items-center gap-5">
          <div
            className={`flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full text-2xl font-semibold ${
              user.avatar ? '' : 'bg-primary text-primary-foreground'
            }`}
          >
            {user.avatar ? (
              <img
                src={user.avatar}
                alt={user.displayName || user.name}
                width={80}
                height={80}
                decoding="async"
                className="h-20 w-20 rounded-full object-cover"
              />
            ) : (
              initial
            )}
          </div>
          <div className="min-w-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/avif"
              onChange={(e) => {
                const file = e.target.files?.[0];
                // 先弹预览框确认构图，确认后才压缩上传
                if (file) setAvatarFile(file);
              }}
              className="hidden"
            />
            <Button
              type="button"
              variant="secondary"
              {...buttonTap}
              disabled={avatarMutation.isPending}
              onClick={() => fileInputRef.current?.click()}
            >
              {avatarMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
              {avatarMutation.isPending ? '上传中…' : '更换头像'}
            </Button>
            {avatarMsg && (
              <p className={`mt-2 text-sm ${avatarMsg.ok ? 'text-success' : 'text-error'}`}>
                {avatarMsg.text}
              </p>
            )}
          </div>
        </div>
      </SectionCard>

      <ImageCropDialog
        open={avatarFile !== null}
        file={avatarFile}
        pending={avatarMutation.isPending}
        onCancel={closeAvatarDialog}
        onConfirm={({ crop }) => {
          if (!avatarFile) return;
          avatarMutation.mutate({ file: avatarFile, crop }, { onSettled: closeAvatarDialog });
        }}
        title="上传头像"
        hint="拖动选区调整构图，比例固定 1:1"
        aspect={1}
      />

      {/* 昵称 + 用户名 */}
      <SectionCard icon={<Save />} title="基本资料" description="用户名注册后不可修改">
        <Form {...profileForm}>
          <form
            onSubmit={profileForm.handleSubmit((v) => profileMutation.mutate(v))}
            className="space-y-4"
          >
            <FormField
              control={profileForm.control}
              name="displayName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-sm font-medium text-ink-2">昵称</FormLabel>
                  <FormControl>
                    <Input type="text" placeholder="输入昵称" className={fieldClass} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div>
              <label className="mb-1.5 block text-sm font-medium text-ink-2">用户名</label>
              <Input
                type="text"
                value={user.name}
                readOnly
                className={`${fieldClass} cursor-not-allowed opacity-70`}
              />
            </div>
            <div className="flex items-center gap-3 pt-1">
              <Button type="submit" disabled={profileSaving} {...buttonTap}>
                {profileSaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                {profileSaving ? '保存中…' : '保存'}
              </Button>
              {profileMsg && (
                <p className={`text-sm ${profileMsg.ok ? 'text-success' : 'text-error'}`}>
                  {profileMsg.text}
                </p>
              )}
            </div>
          </form>
        </Form>
      </SectionCard>

      {/* 主页资料 + 主页背景图：展示在 /user/用户名，与 Casdoor 账号资料分离 */}
      <HomepageProfileSection />
    </div>
  );
}
