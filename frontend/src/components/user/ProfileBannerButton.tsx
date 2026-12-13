import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Loader2, Palette } from 'lucide-react';
import ReactCrop, { type Crop, type PixelCrop } from 'react-image-crop';
import 'react-image-crop/dist/ReactCrop.css';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { compressBannerArea, type CropArea } from '@/lib/image';
import { formatBytes } from '@/lib/format';
import { buttonTap } from '@/lib/motion';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { PublicUserProfile } from '@/lib/types';

/** 主页背景图固定 8:1，与展示区域比例一致 */
const BANNER_ASPECT = 8;

/**
 * 主页「装扮」按钮：图标入口 → 装扮弹窗。
 * 选图后弹窗不关闭，直接在弹窗内拖拽 / 缩放选区裁切，确认后压缩上传。
 */
export function ProfileBannerButton({
  username,
  bannerKey,
  overlay = false,
}: {
  username: string;
  /** 当前背景图 key，用于弹窗内预览 */
  bannerKey: string;
  /** 叠在背景图上时用白色半透明样式 */
  overlay?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [open, setOpen] = useState(false);
  /** 选好但还没确认裁切的原图 */
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [crop, setCrop] = useState<Crop>();
  const [completedCrop, setCompletedCrop] = useState<PixelCrop | null>(null);
  const queryClient = useQueryClient();

  // 换文件时重建 object URL（旧的必须 revoke），并重置选区
  useEffect(() => {
    setCrop(undefined);
    setCompletedCrop(null);
    if (!file) {
      setPreview('');
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const resetFile = () => {
    setFile(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  const mutation = useMutation({
    mutationFn: async (vars: { file: File; area: CropArea }) => {
      const compressed = await compressBannerArea(vars.file, vars.area);
      return api.uploadBanner(compressed);
    },
    onSuccess: (nextBannerKey) => {
      // 直接改写主页缓存，不用整页重新拉取
      queryClient.setQueryData<PublicUserProfile>(queryKeys.userProfile(username), (prev) =>
        prev ? { ...prev, bannerKey: nextBannerKey } : prev
      );
      toast.success('背景图已更新');
      setOpen(false);
      resetFile();
    },
    onError: (err: Error) => toast.error(err.message || '上传失败'),
  });

  // 图片加载后给一个铺满宽度、居中 8:1 的默认选区
  const handleImageLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    const width = image.width;
    const height = image.height;
    if (!width || !height) return;
    let cropWidth = width;
    let cropHeight = width / BANNER_ASPECT;
    if (cropHeight > height) {
      cropHeight = height;
      cropWidth = height * BANNER_ASPECT;
    }
    const initial: PixelCrop = {
      unit: 'px',
      x: (width - cropWidth) / 2,
      y: (height - cropHeight) / 2,
      width: cropWidth,
      height: cropHeight,
    };
    setCrop(initial);
    setCompletedCrop(initial);
  };

  const handleSave = () => {
    const image = imgRef.current;
    if (!file || !image || !completedCrop) return;
    // 渲染尺寸下的选区换算为原图像素坐标
    const scaleX = image.naturalWidth / image.width;
    const scaleY = image.naturalHeight / image.height;
    mutation.mutate({
      file,
      area: {
        x: Math.round(completedCrop.x * scaleX),
        y: Math.round(completedCrop.y * scaleY),
        width: Math.round(completedCrop.width * scaleX),
        height: Math.round(completedCrop.height * scaleY),
      },
    });
  };

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="icon"
        aria-label="装扮"
        title="装扮"
        disabled={mutation.isPending}
        onClick={() => setOpen(true)}
        className={cn(
          'h-8 w-8',
          overlay &&
            'border border-white/30 bg-white/15 text-white backdrop-blur-sm hover:bg-white/25 hover:text-white'
        )}
      >
        {mutation.isPending ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Palette className="h-4 w-4" />
        )}
      </Button>

      {/* 装扮弹窗：未选图时预览当前背景；选图后同一个弹窗内裁切 */}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          // 上传中不允许关闭，避免请求还在跑弹窗就消失
          if (!next && mutation.isPending) return;
          if (!next) resetFile();
          setOpen(next);
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Palette className="h-4 w-4" />
              {file ? '裁剪背景图' : '装扮'}
            </DialogTitle>
            {file && (
              <DialogDescription>
                拖动选区确定构图，可拖四角缩放（比例固定 8:1）。
              </DialogDescription>
            )}
          </DialogHeader>

          {/* 放在弹窗内：避免模态遮罩把外部 input 标记为 aria-hidden 后点击失效 */}
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setFile(f);
            }}
          />

          {file ? (
            <div className="flex max-h-[52vh] justify-center overflow-hidden py-1">
              {preview ? (
                <ReactCrop
                  crop={crop}
                  aspect={BANNER_ASPECT}
                  ruleOfThirds
                  className="max-w-full"
                  onChange={(pixelCrop) => {
                    setCrop(pixelCrop);
                    setCompletedCrop(pixelCrop);
                  }}
                  onComplete={(pixelCrop) => setCompletedCrop(pixelCrop)}
                >
                  <img
                    ref={imgRef}
                    src={preview}
                    alt="背景图预览"
                    onLoad={handleImageLoad}
                    style={{ maxHeight: '52vh', maxWidth: '100%', width: 'auto', height: 'auto' }}
                  />
                </ReactCrop>
              ) : (
                <div className="flex h-40 w-full items-center justify-center text-sm text-ink-3">
                  加载中…
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="relative aspect-[8/1] w-full overflow-hidden rounded-md border border-line bg-surface-2">
                {bannerKey ? (
                  <img
                    src={api.uploadFileUrl(bannerKey)}
                    alt="当前背景图"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-xs text-ink-3">
                    还没有设置背景图
                  </div>
                )}
              </div>
              <p className="text-xs text-ink-3">建议宽幅横图（8:1），可拖动选区裁切后保存。</p>
            </div>
          )}

          {file && (
            <p className="text-center text-xs text-ink-3">
              {file.name} · {formatBytes(file.size)}
            </p>
          )}

          <DialogFooter>
            {file ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={mutation.isPending}
                  onClick={resetFile}
                >
                  返回
                </Button>
                <Button
                  type="button"
                  {...buttonTap}
                  disabled={mutation.isPending || !completedCrop}
                  onClick={handleSave}
                  className="min-w-20"
                >
                  {mutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ImagePlus className="h-4 w-4" />
                  )}
                  {mutation.isPending ? '上传中…' : '保存'}
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  取消
                </Button>
                <Button type="button" onClick={() => inputRef.current?.click()}>
                  更换背景图
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
