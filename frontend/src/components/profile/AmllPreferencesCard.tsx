import { useEffect, useId, useState, type ReactNode } from 'react';
import { useStore } from 'jotai';
import { Loader2 } from 'lucide-react';
import { useDebouncedPreferenceSave, useUserPreferences } from '@/hooks/useUserPreferences';
import {
  applyAmllPreferences,
  applyLyricTranslationAskPreference,
  applyLyricTranslationPreference,
} from '@/lib/amllPreferences';
import { formatTranslationLanguage } from '@/lib/lyricTranslation';
import {
  AMLL_PALETTE_ALGORITHM_OPTIONS,
  AMLL_RENDERER_OPTIONS,
  AMLL_SIZE_PRESET_OPTIONS,
  AMLL_TRANSLATION_LANGUAGE_OPTIONS,
} from '@/lib/preferences';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/Skeleton';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type {
  AmllBackgroundRendererId,
  AmllIsolationOptions,
  AmllLyricSizePreset,
  AmllPaletteAlgorithm,
  AmllPreferences,
  AmllSpringParams,
  AmllTitaniumOptions,
} from '@/lib/types';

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

/** 分组小标题（渲染器专属选项 / 弹簧参数） */
function GroupTitle({ children, description }: { children: ReactNode; description?: string }) {
  return (
    <div className="pt-4 pb-1">
      <p className="text-xs font-semibold tracking-wide text-ink-2">{children}</p>
      {description && <p className="mt-0.5 text-xs text-ink-3">{description}</p>}
    </div>
  );
}

/** 一组弹簧参数：质量 / 阻力 / 弹性 / 强制软弹簧 */
function SpringGroup({
  title,
  params,
  onChange,
}: {
  title: string;
  params: AmllSpringParams;
  onChange: (patch: Partial<AmllSpringParams>) => void;
}) {
  return (
    <>
      <GroupTitle description="仅在开启弹簧动画时生效">{title}</GroupTitle>
      <SliderRow
        label="质量"
        value={params.mass}
        min={0.1}
        max={5}
        step={0.1}
        onChange={(v) => onChange({ mass: v })}
      />
      <SliderRow
        label="阻力"
        value={params.damping}
        min={1}
        max={50}
        step={1}
        onChange={(v) => onChange({ damping: v })}
        format={(v) => String(v)}
      />
      <SliderRow
        label="弹性"
        value={params.stiffness}
        min={10}
        max={400}
        step={5}
        onChange={(v) => onChange({ stiffness: v })}
        format={(v) => String(v)}
      />
      <SwitchRow
        label="强制软弹簧"
        description="阻力小于 1 时可用"
        checked={params.soft}
        onChange={(checked) => onChange({ soft: checked })}
      />
    </>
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
    // 翻译语言 / 询问开关同时写入全局 atom 与本地记忆，播放中的歌词立即生效
    if (patch.translationLanguage !== undefined) {
      applyLyricTranslationPreference(store, next.translationLanguage);
    }
    if (patch.translationAskDisabled !== undefined) {
      applyLyricTranslationAskPreference(store, next.translationAskDisabled);
    }
    schedule({ amll: next });
  };

  // 嵌套分组要局部合并，否则浅覆盖会把整组选项清空
  const updateTitanium = (patch: Partial<AmllTitaniumOptions>) =>
    update({ titanium: { ...draft.titanium, ...patch } });
  const updateIsolation = (patch: Partial<AmllIsolationOptions>) =>
    update({ isolation: { ...draft.isolation, ...patch } });
  const updateSpring = (key: 'posYSpring' | 'scaleSpring', patch: Partial<AmllSpringParams>) =>
    update({ [key]: { ...draft[key], ...patch } } as Partial<AmllPreferences>);

  const rendererOption = AMLL_RENDERER_OPTIONS.find((o) => o.value === draft.renderer);
  // 取色算法只对 Isolation / Titanium 两种渲染器有效
  const showPalette = draft.renderer === 'isolation' || draft.renderer === 'titanium';
  // 播放时选过的语言可能不在预设里，补一项避免下拉显示空白
  const translationLanguageOptions = AMLL_TRANSLATION_LANGUAGE_OPTIONS.some(
    (o) => o.value === draft.translationLanguage
  )
    ? AMLL_TRANSLATION_LANGUAGE_OPTIONS
    : [
        ...AMLL_TRANSLATION_LANGUAGE_OPTIONS,
        {
          value: draft.translationLanguage,
          label: formatTranslationLanguage(draft.translationLanguage),
        },
      ];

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
              className="w-60"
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
            label="分辨率比率"
            description="越低越省性能，画面也会更糊"
            value={draft.renderScale}
            min={0.5}
            max={2}
            step={0.1}
            onChange={(v) => update({ renderScale: v })}
            format={(v) => `${v.toFixed(2)}`}
          />

          <SliderRow
            label="帧率"
            description="背景的最大刷新帧率"
            value={draft.fps}
            min={24}
            max={120}
            step={2}
            onChange={(v) => update({ fps: v })}
            format={(v) => `${v} FPS`}
          />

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

          {showPalette && (
            <SettingRow label="取色算法" description="从封面提取背景主色的方式">
              <Select
                value={draft.paletteAlgorithm}
                className="w-64"
                onChange={(e) =>
                  update({ paletteAlgorithm: e.target.value as AmllPaletteAlgorithm })
                }
              >
                {AMLL_PALETTE_ALGORITHM_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </SettingRow>
          )}

          {draft.renderer === 'titanium' && (
            <>
              <GroupTitle>Titanium 选项</GroupTitle>

              <SliderRow
                label="颗粒强度"
                description="细颗粒的粉末质感"
                value={draft.titanium.grain}
                min={0}
                max={1}
                step={0.05}
                onChange={(v) => updateTitanium({ grain: v })}
                format={(v) => v.toFixed(2)}
              />

              <SliderRow
                label="闪粉强度"
                description="金属闪粉的亮度"
                value={draft.titanium.sparkle}
                min={0}
                max={1}
                step={0.05}
                onChange={(v) => updateTitanium({ sparkle: v })}
                format={(v) => v.toFixed(2)}
              />

              <SliderRow
                label="金属高光"
                description="高光反射的强度"
                value={draft.titanium.sheen}
                min={0}
                max={1}
                step={0.05}
                onChange={(v) => updateTitanium({ sheen: v })}
                format={(v) => v.toFixed(2)}
              />

              <SliderRow
                label="金属化"
                description="向画面亮度去饱和，越大越像金属"
                value={draft.titanium.metalness}
                min={0}
                max={1}
                step={0.05}
                onChange={(v) => updateTitanium({ metalness: v })}
                format={(v) => v.toFixed(2)}
              />

              <SliderRow
                label="锋线迁移时长"
                description="换封面时锋线的过渡时间，0 表示直接切换"
                value={draft.titanium.crestShiftMs}
                min={0}
                max={5000}
                step={100}
                onChange={(v) => updateTitanium({ crestShiftMs: v })}
                format={(v) => `${v} ms`}
              />

              <SwitchRow
                label="抖动"
                description="叠加极弱噪声消除颗粒产生的色带"
                checked={draft.titanium.dithering}
                onChange={(checked) => updateTitanium({ dithering: checked })}
              />
            </>
          )}

          {draft.renderer === 'isolation' && (
            <>
              <GroupTitle>Isolation 选项</GroupTitle>

              <SwitchRow
                label="光波效果"
                description="让渐变的明度随时间波动"
                checked={draft.isolation.lightWave}
                onChange={(checked) => updateIsolation({ lightWave: checked })}
              />

              <SwitchRow
                label="抖动"
                description="叠加极弱噪声消除渐变色带"
                checked={draft.isolation.dithering}
                onChange={(checked) => updateIsolation({ dithering: checked })}
              />
            </>
          )}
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

          <SliderRow
            label="歌词渐变宽度"
            description="逐词歌词的渐变过渡宽度，1 接近 Android 效果，0.5 接近 iPad 效果"
            value={draft.wordFadeWidth}
            min={0.1}
            max={1}
            step={0.1}
            onChange={(v) => update({ wordFadeWidth: v })}
            format={(v) => v.toFixed(2)}
          />

          <SwitchRow
            label="歌词模糊"
            description="为非焦点行启用模糊效果"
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
            label="使用弹簧动画"
            description="使用物理弹簧替代 CSS transition"
            checked={draft.enableSpring}
            onChange={(checked) => update({ enableSpring: checked })}
          />

          <SpringGroup
            title="垂直位移弹簧"
            params={draft.posYSpring}
            onChange={(patch) => updateSpring('posYSpring', patch)}
          />

          <SpringGroup
            title="缩放弹簧"
            params={draft.scaleSpring}
            onChange={(patch) => updateSpring('scaleSpring', patch)}
          />

          <SettingRow label="翻译语言" description="多语言 TTML 歌词显示的翻译语言">
            <Select
              value={draft.translationLanguage}
              className="w-64"
              onChange={(e) => update({ translationLanguage: e.target.value })}
            >
              {translationLanguageOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </SettingRow>

          <SwitchRow
            label="每次询问翻译版本"
            description="播放含多种翻译语言的歌词时弹窗选择；关闭后将直接使用上方翻译语言"
            checked={!draft.translationAskDisabled}
            onChange={(checked) => update({ translationAskDisabled: !checked })}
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
