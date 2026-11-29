import { useEffect, useId, useState, type ReactNode } from 'react';
import { useStore } from 'jotai';
import { Loader2 } from 'lucide-react';
import { useDebouncedPreferenceSave, useUserPreferences } from '@/hooks/useUserPreferences';
import { applyAmllPreferences } from '@/lib/amllPreferences';
import { AMLL_RENDERER_OPTIONS, AMLL_SIZE_PRESET_OPTIONS } from '@/lib/preferences';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/Skeleton';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { AmllBackgroundRendererId, AmllLyricSizePreset, AmllPreferences } from '@/lib/types';

interface SettingRowProps {
  label: string;
  description?: string;
  children: ReactNode;
}

/** 左侧文案、右侧控件的设置行 */
function SettingRow({ label, description, children }: SettingRowProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{label}</p>
        {description && <p className="mt-0.5 text-xs text-ink-3">{description}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

interface SliderRowProps {
  label: string;
  description?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
}

/** 滑杆独立成行，方便拖拽 */
function SliderRow({
  label,
  description,
  value,
  min,
  max,
  step,
  onChange,
  format = (v) => v.toFixed(1),
}: SliderRowProps) {
  const id = useId();
  return (
    <div className="py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <label htmlFor={id} className="text-sm font-medium text-foreground">
            {label}
          </label>
          {description && <p className="mt-0.5 text-xs text-ink-3">{description}</p>}
        </div>
        <span className="shrink-0 text-xs tabular-nums text-ink-3">{format(value)}</span>
      </div>
      <Slider
        id={id}
        className="mt-2"
        min={min}
        max={max}
        step={step}
        value={value}
        onValueChange={onChange}
      />
    </div>
  );
}

interface SwitchRowProps {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function SwitchRow({ label, description, checked, onChange }: SwitchRowProps) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {label}
        </label>
        {description && <p className="mt-0.5 text-xs text-ink-3">{description}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** AMLL 歌词页样式：背景 + 歌词 */
export function AmllPreferencesCard() {
  const { data, isPending, isError, error } = useUserPreferences();
  const store = useStore();
  const { schedule, state } = useDebouncedPreferenceSave();
  const [draft, setDraft] = useState<AmllPreferences | null>(null);

  // 首次拿到服务端数据时初始化草稿；之后以本地草稿为准，避免刷新覆盖正在编辑的值
  useEffect(() => {
    if (data && !draft) setDraft(data.amll);
  }, [data, draft]);

  // 改动即时写入 AMLL atoms，打开歌词页就能看到效果
  useEffect(() => {
    if (draft) applyAmllPreferences(store, draft);
  }, [draft, store]);

  if (isPending) {
    return <Skeleton className="h-72 w-full" />;
  }
  if (isError) {
    return (
      <p className="text-sm text-error">
        {error instanceof Error ? error.message : '加载个性化配置失败，请稍后重试'}
      </p>
    );
  }
  if (!draft) return null;

  const update = (patch: Partial<AmllPreferences>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    schedule({ amll: next });
  };

  const rendererOption = AMLL_RENDERER_OPTIONS.find((o) => o.value === draft.renderer);

  return (
    <Tabs defaultValue="background">
      <TabsList className="mb-4">
        <TabsTrigger value="background">背景</TabsTrigger>
        <TabsTrigger value="lyrics">歌词</TabsTrigger>
      </TabsList>

      <TabsContent value="background">
        <div className="divide-y divide-line">
          <SettingRow label="背景渲染器" description={rendererOption?.description}>
            <Select
              value={draft.renderer}
              className="w-56"
              onChange={(e) => update({ renderer: e.target.value as AmllBackgroundRendererId })}
            >
              {AMLL_RENDERER_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </SettingRow>

          <SliderRow
            label="流动速度"
            description="数字越大背景流动越快"
            value={draft.flowSpeed}
            min={0.1}
            max={10}
            step={0.1}
            onChange={(v) => update({ flowSpeed: v })}
          />

          <SwitchRow
            label="静态模式"
            description="固定背景流动状态，遇到性能问题时可以开启"
            checked={draft.staticMode}
            onChange={(checked) => update({ staticMode: checked })}
          />

          <SliderRow
            label="渲染帧率"
            description="背景的最大刷新帧率"
            value={draft.fps}
            min={24}
            max={120}
            step={2}
            onChange={(v) => update({ fps: v })}
            format={(v) => `${v} FPS`}
          />

          <SliderRow
            label="渲染倍率"
            description="越低越省性能，画面也会更糊"
            value={draft.renderScale}
            min={0.5}
            max={2}
            step={0.1}
            onChange={(v) => update({ renderScale: v })}
            format={(v) => `${v.toFixed(1)}x`}
          />
        </div>
      </TabsContent>

      <TabsContent value="lyrics">
        <div className="divide-y divide-line">
          <SettingRow label="字号预设" description="AMLL 的整档字号，随窗口自适应">
            <Select
              value={draft.sizePreset}
              className="w-40"
              onChange={(e) => update({ sizePreset: e.target.value as AmllLyricSizePreset })}
            >
              {AMLL_SIZE_PRESET_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </SettingRow>

          <SettingRow label="字体" description="CSS font-family，留空使用站点默认字体">
            <Input
              value={draft.fontFamily}
              maxLength={200}
              placeholder="留空使用默认字体"
              className="h-8 w-56 text-xs"
              onChange={(e) => update({ fontFamily: e.target.value })}
            />
          </SettingRow>

          <SliderRow
            label="字重"
            description="数值越大笔画越粗"
            value={draft.fontWeight}
            min={100}
            max={900}
            step={100}
            onChange={(v) => update({ fontWeight: v })}
            format={(v) => String(v)}
          />

          <SettingRow label="字间距" description="CSS letter-spacing，如 0.02em">
            <Input
              value={draft.letterSpacing}
              maxLength={32}
              placeholder="normal"
              className="h-8 w-56 text-xs"
              onChange={(e) => update({ letterSpacing: e.target.value })}
            />
          </SettingRow>

          <div className="divide-y divide-line">
            <SwitchRow
              label="行模糊"
              description="非当前行轻微模糊，突出正在播放的歌词"
              checked={draft.enableBlur}
              onChange={(checked) => update({ enableBlur: checked })}
            />
            <SwitchRow
              label="行缩放"
              description="非当前行轻微缩小"
              checked={draft.enableScale}
              onChange={(checked) => update({ enableScale: checked })}
            />
            <SwitchRow
              label="弹簧动画"
              description="使用物理弹簧算法滚动，效果更顺滑但更吃性能"
              checked={draft.enableSpring}
              onChange={(checked) => update({ enableSpring: checked })}
            />

            <SliderRow
              label="逐词渐变宽度"
              description="逐词歌词的渐变过渡宽度，1 接近 Android 效果，0.5 接近 iPad 效果"
              value={draft.wordFadeWidth}
              min={0.1}
              max={1}
              step={0.1}
              onChange={(v) => update({ wordFadeWidth: v })}
            />

            <SwitchRow
              label="显示翻译"
              checked={draft.showTranslation}
              onChange={(checked) => update({ showTranslation: checked })}
            />
            <SwitchRow
              label="显示音译"
              checked={draft.showRoman}
              onChange={(checked) => update({ showRoman: checked })}
            />
            <SwitchRow
              label="交换音译与翻译位置"
              description="开启后音译行显示在翻译行原来的位置"
              checked={draft.swapTransRoman}
              onChange={(checked) => update({ swapTransRoman: checked })}
            />
          </div>
        </div>
      </TabsContent>

      {(state === 'saving' || state === 'error') && (
        <p className="mt-3 flex h-4 items-center gap-1.5 text-xs text-ink-3">
          {state === 'saving' ? (
            <>
              <Loader2 className="h-3 w-3 animate-spin" />
              保存中…
            </>
          ) : (
            <span className="text-error">保存失败，请稍后重试</span>
          )}
        </p>
      )}
    </Tabs>
  );
}
