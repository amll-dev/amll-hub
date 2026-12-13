import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { ImageOff, ImagePlus, Loader2 } from 'lucide-react';
import { type FC, useEffect, useId, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useDebouncedPreferenceSave } from '@/hooks/useUserPreferences';
import { api } from '@/lib/api';
import { compressImageAreaTo } from '@/lib/image';
import { normalizeUserPreferences } from '@/lib/preferences';
import { queryKeys } from '@/lib/query';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { ImageCropDialog, type ImageCropResult } from '@/components/shared/ImageCropDialog';
import {
  customBackgroundBlurAtom,
  customBackgroundBrightnessAtom,
  customBackgroundImageAtom,
  customBackgroundImageInitAtom,
  customBackgroundMaskAtom,
  customBackgroundOpacityAtom,
  writeAppliedBackgroundKey,
} from '$/modules/settings/states/custom-background';

const MAX_BACKGROUND_BYTES = 8 * 1024 * 1024;

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
}

const SliderRow: FC<SliderRowProps> = ({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format = (v) => v.toFixed(2),
}) => {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <Label htmlFor={id} className="text-xs">
          {label}
        </Label>
        <span className="text-xs tabular-nums text-ink-3">{format(value)}</span>
      </div>
      <Slider
        id={id}
        min={min}
        max={max}
        step={step}
        value={value}
        onValueChange={(next) => onChange(next)}
      />
    </div>
  );
};

/**
 * 自定义编辑器背景：上传图片 + 四个观感参数。
 *
 * 登录后图片上传到对象存储、参数随账号同步；
 * 未登录（理论上进不了编辑器）时降级为只存本机。
 */
export const BackgroundPanel: FC = () => {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { schedule, state } = useDebouncedPreferenceSave();
  const fileRef = useRef<HTMLInputElement>(null);
  // 超限提示放在窗口内部：toast 会被 DialogContent 的 z-[500] 挡住，
  // 而原生 alert 会打断模态窗口的操作流。
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  /** 选中但还没确认裁切的原图 */
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [cropProcessing, setCropProcessing] = useState(false);
  const image = useAtomValue(customBackgroundImageAtom);
  const setImage = useSetAtom(customBackgroundImageAtom);
  const initImage = useSetAtom(customBackgroundImageInitAtom);
  const [opacity, setOpacity] = useAtom(customBackgroundOpacityAtom);
  const [mask, setMask] = useAtom(customBackgroundMaskAtom);
  const [blur, setBlur] = useAtom(customBackgroundBlurAtom);
  const [brightness, setBrightness] = useAtom(customBackgroundBrightnessAtom);

  // 个人中心里没有 EditorWorkbench 的初始化层，这里补一次 IndexedDB 读取（只跑一次）
  const initializedRef = useRef(false);
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    if (!image) void initImage();
  }, [image, initImage]);

  /** 观感参数变化：先本地生效，再防抖同步到账号 */
  const updateParam = (patch: {
    opacity?: number;
    mask?: number;
    blur?: number;
    brightness?: number;
  }) => {
    const next = { opacity, mask, blur, brightness, ...patch };
    if (patch.opacity !== undefined) setOpacity(patch.opacity);
    if (patch.mask !== undefined) setMask(patch.mask);
    if (patch.blur !== undefined) setBlur(patch.blur);
    if (patch.brightness !== undefined) setBrightness(patch.brightness);
    if (user) schedule({ editor: next });
  };

  const handlePick = async (file: File) => {
    if (file.size > MAX_BACKGROUND_BYTES) {
      setError(`背景图超过 ${MAX_BACKGROUND_BYTES / 1024 / 1024} MB，请压缩后再选`);
      return;
    }
    setError(null);
    if (!user) {
      await setImage(file);
      return;
    }

    setUploading(true);
    try {
      const prefs = await api.uploadEditorBackground(file);
      await setImage(file);
      writeAppliedBackgroundKey(prefs.editor.backgroundKey);
      queryClient.setQueryData(queryKeys.userPreferences, normalizeUserPreferences(prefs));
    } catch (err) {
      setError(err instanceof Error ? err.message : '背景图上传失败');
    } finally {
      setUploading(false);
    }
  };

  const handleClear = async () => {
    setError(null);
    if (user) {
      setUploading(true);
      try {
        const prefs = await api.deleteEditorBackground();
        writeAppliedBackgroundKey('');
        queryClient.setQueryData(queryKeys.userPreferences, normalizeUserPreferences(prefs));
      } catch (err) {
        setError(err instanceof Error ? err.message : '清除背景图失败');
        setUploading(false);
        return;
      }
      setUploading(false);
    }
    await setImage(null);
  };

  /** 选图后先裁切：按 16:9 输出，保证不同屏幕上构图一致 */
  const handleCropConfirm = async ({ crop }: ImageCropResult) => {
    if (!cropFile || cropProcessing) return;
    setCropProcessing(true);
    setError(null);
    try {
      const prepared = await compressImageAreaTo(cropFile, crop, {
        width: 1920,
        height: 1080,
        maxSizeMB: 3,
        initialQuality: 0.9,
      });
      setCropFile(null);
      await handlePick(prepared);
    } catch (err) {
      setError(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      setCropProcessing(false);
    }
  };

  const saveHint =
    state === 'saving' ? '保存中…' : state === 'error' ? '保存失败，请稍后重试' : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label className="text-xs">背景图片</Label>
        {/* 预览：与编辑器里层叠方式一致（模糊 / 亮度 / 遮罩） */}
        <div className="relative aspect-[16/9] w-full overflow-hidden rounded-md border border-line bg-surface-2">
          {image ? (
            <>
              <img
                src={image}
                alt="背景预览"
                width={1280}
                height={720}
                decoding="async"
                className="h-full w-full object-cover"
                style={{ opacity, filter: `blur(${blur}px) brightness(${brightness})` }}
              />
              {mask > 0 && (
                <div
                  aria-hidden
                  className="absolute inset-0 bg-background"
                  style={{ opacity: mask }}
                />
              )}
            </>
          ) : (
            <div className="flex h-full w-full items-center justify-center text-xs text-ink-3">
              还没有设置背景图
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setCropFile(file);
            }}
          />
          <Button
            variant="secondary"
            className="h-7 px-2 text-xs"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? (
              <Loader2 className="mr-1 size-4 animate-spin" />
            ) : (
              <ImagePlus className="mr-1 size-4" />
            )}
            {uploading ? '上传中…' : '选择图片'}
          </Button>
          <Button
            variant="ghost"
            className="h-7 px-2 text-xs"
            disabled={!image || uploading}
            onClick={() => void handleClear()}
          >
            <ImageOff className="mr-1 size-4" />
            清除
          </Button>
        </div>
        {error ? (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : !user ? (
          <p className="text-xs text-ink-3">图片只保存在本机浏览器，不会上传。</p>
        ) : null}
      </div>

      <SliderRow
        label="不透明度"
        value={opacity}
        min={0}
        max={1}
        step={0.05}
        onChange={(v) => updateParam({ opacity: v })}
      />
      <SliderRow
        label="遮罩"
        value={mask}
        min={0}
        max={1}
        step={0.05}
        onChange={(v) => updateParam({ mask: v })}
      />
      <SliderRow
        label="模糊"
        value={blur}
        min={0}
        max={24}
        step={1}
        onChange={(v) => updateParam({ blur: v })}
        format={(v) => `${v}px`}
      />
      <SliderRow
        label="亮度"
        value={brightness}
        min={0.2}
        max={1.6}
        step={0.05}
        onChange={(v) => updateParam({ brightness: v })}
      />

      {saveHint && (
        <p className={`text-xs ${state === 'error' ? 'text-destructive' : 'text-ink-3'}`}>
          {saveHint}
        </p>
      )}

      <ImageCropDialog
        open={cropFile !== null}
        file={cropFile}
        pending={cropProcessing}
        onCancel={() => {
          if (!cropProcessing) setCropFile(null);
        }}
        onConfirm={(result) => void handleCropConfirm(result)}
        title="裁切背景图"
        hint="拖动选区调整构图，比例固定 16:9"
        aspect={16 / 9}
      />
    </div>
  );
};
