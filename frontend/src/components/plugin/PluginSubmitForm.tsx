import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  FileArchive,
  Loader2,
  Package,
  Puzzle,
  Upload,
  X,
} from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { buttonTap, fadeUp, staggerContainer } from '@/lib/motion';
import { useFormDraft } from '@/hooks/useFormDraft';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TagInput } from '@/components/ui/tag-input';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { channelLabel } from '@/components/plugin/shared';
import type { PluginChannel, PluginIssue } from '@/lib/types';

const MAX_ARTIFACT_BYTES = 48 * 1024 * 1024;

interface FormState {
  summary: string;
  descriptionMd: string;
  repoUrl: string;
  license: string;
}

interface DraftState extends FormState {
  tags: string[];
}

const emptyForm: FormState = {
  summary: '',
  descriptionMd: '',
  repoUrl: '',
  license: '',
};

function extractIssues(err: unknown): PluginIssue[] {
  if (!(err instanceof ApiError)) return [];
  const data = err.details as { issues?: PluginIssue[] } | undefined;
  return Array.isArray(data?.issues) ? data.issues : [];
}

/** 更新已有插件时沿用的展示信息 */
export interface ExistingPluginInfo {
  pluginKey: string;
  summary: string;
  descriptionMd: string;
  repoUrl: string;
  license: string;
  tags: string[];
}

/** 投稿页类型 */
export type PluginSubmitMode = 'tool' | 'player';

const submitTypeOptions: {
  value: PluginSubmitMode;
  label: string;
  icon: typeof Package;
}[] = [
  {
    value: 'tool',
    label: 'Tool 插件',
    icon: Package,
  },
  {
    value: 'player',
    label: 'AMLL Player 插件',
    icon: Puzzle,
  },
];

/** 插件投稿表单 */
export function PluginSubmitForm({
  onSuccess,
  existingPlugin,
  mode = 'tool',
  showTypeSelector = false,
}: {
  onSuccess: () => void;
  /** 传入后为「更新插件」模式：展示信息回填原有资料，可修改后随新版本一起提交 */
  existingPlugin?: ExistingPluginInfo;
  mode?: PluginSubmitMode;
  /** 独立投稿时展示插件类型选择（Tool / AMLL Player）；更新已有插件时按原通道固定 */
  showTypeSelector?: boolean;
}) {
  const versionOnly = Boolean(existingPlugin);
  const requiresTypeSelection = showTypeSelector && !versionOnly;
  const [selectedMode, setSelectedMode] = useState<PluginSubmitMode | null>(
    requiresTypeSelection ? null : mode
  );
  useEffect(() => {
    if (versionOnly) setSelectedMode(mode);
  }, [versionOnly, mode]);
  const activeMode = versionOnly ? mode : selectedMode;
  const isPlayerMode = activeMode === 'player';
  const isKindAllowed = (channel: PluginChannel | '') => {
    if (!channel || !activeMode) return false;
    return isPlayerMode ? channel === 'amll-player' : channel !== 'amll-player';
  };
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { restored: draft, set: setDraft, clearDraft } = useFormDraft<DraftState>('plugin-submit');

  const [file, setFile] = useState<File | null>(null);
  // 预校验通过后后端缓存的包 sha256：提交时复用它，不再重复上传几十 MB 的 ZIP
  const [validatedSha, setValidatedSha] = useState('');
  const [form, setForm] = useState<FormState>({
    summary: existingPlugin?.summary ?? draft?.summary ?? '',
    descriptionMd: existingPlugin?.descriptionMd ?? draft?.descriptionMd ?? '',
    repoUrl: existingPlugin?.repoUrl ?? draft?.repoUrl ?? '',
    license: existingPlugin?.license ?? draft?.license ?? '',
  });
  const [tags, setTags] = useState<string[]>(existingPlugin?.tags ?? draft?.tags ?? []);
  const [dragging, setDragging] = useState(false);
  const [issues, setIssues] = useState<PluginIssue[]>([]);
  const [manifest, setManifest] = useState<Record<string, unknown> | null>(null);
  const [kind, setKind] = useState<PluginChannel | ''>('');
  const [iconDetected, setIconDetected] = useState(false);
  const [iconPreview, setIconPreview] = useState('');
  const [submitMsg, setSubmitMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // 更新模式不复用「新投稿」草稿，避免两边互相覆盖
  const saveDraft = (next: DraftState) => {
    if (!versionOnly) setDraft(next);
  };

  const updateForm = (patch: Partial<FormState>) => {
    const next = { ...form, ...patch };
    setForm(next);
    saveDraft({ ...next, tags });
  };

  // TagInput 粘贴「流行,摇滚」时会连续调用 onAdd，此刻组件还没重渲染、props.tags 是旧值，
  // 直接用闭包里的 tags 累积会导致只剩最后一个标签。用 ref 记住最新一次结果。
  const tagsRef = useRef(tags);
  tagsRef.current = tags;

  const addTag = (tag: string) => {
    if (tagsRef.current.includes(tag)) return;
    const next = [...tagsRef.current, tag];
    tagsRef.current = next;
    setTags(next);
    saveDraft({ ...form, tags: next });
  };

  const removeTag = (tag: string) => {
    const next = tagsRef.current.filter((t) => t !== tag);
    tagsRef.current = next;
    setTags(next);
    saveDraft({ ...form, tags: next });
  };

  const buildForm = (targetFile?: File | null, omitFile = false) => {
    const fd = new FormData();
    const upload = targetFile === undefined ? file : targetFile;
    if (!omitFile && upload) fd.append('file', upload);
    if (omitFile && validatedSha) fd.append('sha256', validatedSha);
    if (existingPlugin) fd.append('target_plugin_key', existingPlugin.pluginKey);
    fd.append('summary', form.summary);
    fd.append('description_md', form.descriptionMd);
    fd.append('repo_url', form.repoUrl);
    fd.append('license', form.license);
    fd.append('tags', JSON.stringify(tags));
    return fd;
  };

  const validateMutation = useMutation({
    mutationFn: (targetFile?: File | null) =>
      api.pluginStore.validateSubmission(buildForm(targetFile)),
    onMutate: () => setSubmitMsg(null),
    onSuccess: (result) => {
      setIssues(result.issues ?? []);
      setManifest(result.manifest);
      setKind(result.kind);
      setIconDetected(Boolean(result.iconDetected));
      setIconPreview(result.iconPreview ?? '');
      if (result.ok && !isKindAllowed(result.kind)) {
        setValidatedSha('');
        const detectedLabel = result.kind ? channelLabel(result.kind) : '未知类型';
        const requiredLabel = isPlayerMode ? 'AMLL Player 插件' : 'Tool 插件';
        setSubmitMsg({
          type: 'error',
          text: `这是 ${detectedLabel}，请将投稿类型切换为「${requiredLabel}」后重新选择文件`,
        });
        return;
      }
      setValidatedSha(result.ok && result.sha256 ? result.sha256 : '');
      if (result.ok) {
        setSubmitMsg({
          type: 'success',
          text: versionOnly ? '包校验通过，可以提交更新' : '包校验通过，可以填写展示信息',
        });
      } else {
        setSubmitMsg({ type: 'error', text: '包校验未通过，请根据下方问题修改后重新选择文件' });
      }
    },
    onError: (err) => {
      setIssues(extractIssues(err));
      setSubmitMsg({ type: 'error', text: err instanceof Error ? err.message : '校验失败' });
    },
  });

  const submitMutation = useMutation({
    mutationFn: () => api.pluginStore.createSubmission(buildForm(undefined, Boolean(validatedSha))),
    onMutate: () => setSubmitMsg(null),
    onSuccess: (result) => {
      // 更新已有插件时不清除「新投稿」草稿
      if (!versionOnly) clearDraft();
      const baseText = versionOnly
        ? `插件已更新：${result.pluginKey} v${result.version}，等待审核`
        : `投稿成功：${result.pluginKey} v${result.version}，等待审核`;
      setSubmitMsg({
        type: result.iconUploadFailed ? 'error' : 'success',
        text: result.iconUploadFailed
          ? `${baseText}，但包内图标写入失败，请检查图标后重新提交`
          : baseText,
      });
      setFile(null);
      setIssues([]);
      setManifest(null);
      setKind('');
      setIconDetected(false);
      setIconPreview('');
      setValidatedSha('');
      window.setTimeout(onSuccess, result.iconUploadFailed ? 3000 : 600);
    },
    onError: (err) => {
      setIssues(extractIssues(err));
      setSubmitMsg({ type: 'error', text: err instanceof Error ? err.message : '投稿失败' });
      // 复用缓存包失败（例如预校验缓存已过期）：清掉 sha，重试时回退为直接上传本地文件
      if (validatedSha) setValidatedSha('');
    },
  });

  const pickFile = (picked: File | null | undefined) => {
    if (!picked) return;
    if (picked.size > MAX_ARTIFACT_BYTES) {
      setSubmitMsg({ type: 'error', text: `插件包超过 ${formatBytes(MAX_ARTIFACT_BYTES)}` });
      return;
    }
    setFile(picked);
    setIssues([]);
    setManifest(null);
    setKind('');
    setIconDetected(false);
    setIconPreview('');
    setValidatedSha('');
    setSubmitMsg(null);
    validateMutation.reset();
    // 与歌词投稿一致：选包后自动校验，通过后才展开展示信息
    validateMutation.mutate(picked);
  };

  const reset = () => {
    setFile(null);
    setValidatedSha('');
    if (existingPlugin) {
      // 更新模式：重置回插件原有资料
      setForm({
        summary: existingPlugin.summary,
        descriptionMd: existingPlugin.descriptionMd,
        repoUrl: existingPlugin.repoUrl,
        license: existingPlugin.license,
      });
      tagsRef.current = existingPlugin.tags;
      setTags(existingPlugin.tags);
    } else {
      setForm(emptyForm);
      setTags([]);
      clearDraft();
    }
    setIssues([]);
    setManifest(null);
    setKind('');
    setIconDetected(false);
    setIconPreview('');
    setSubmitMsg(null);
    validateMutation.reset();
  };

  // 切换投稿类型后清空已选包与校验结果，避免沿用另一类型的文件
  const switchMode = (next: PluginSubmitMode) => {
    if (next === selectedMode) return;
    setSelectedMode(next);
    setFile(null);
    setIssues([]);
    setManifest(null);
    setKind('');
    setIconDetected(false);
    setIconPreview('');
    setValidatedSha('');
    setSubmitMsg(null);
    validateMutation.reset();
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const busy = validateMutation.isPending || submitMutation.isPending;
  const formReady =
    Boolean(file && validateMutation.data?.ok && isKindAllowed(validateMutation.data.kind ?? '')) &&
    !validateMutation.isPending;
  const canSubmit = formReady && !busy;
  const canValidate = Boolean(file) && !busy;
  const fileAccept = isPlayerMode
    ? '.js,text/javascript,application/javascript'
    : '.zip,application/zip';

  const manifestText = (key: string) => {
    const value = manifest?.[key];
    return typeof value === 'string' && value.trim() ? value : '';
  };

  return (
    <motion.div
      variants={staggerContainer}
      initial="hidden"
      animate="show"
      className="min-w-0 space-y-5"
    >
      {/* 插件类型 */}
      {showTypeSelector && !existingPlugin && (
        <motion.div variants={fadeUp}>
          <label className="mb-1.5 block text-sm font-medium text-ink-2">插件类型</label>
          <div role="radiogroup" aria-label="插件类型" className="grid gap-3 sm:grid-cols-2">
            {submitTypeOptions.map((option) => {
              const active = selectedMode === option.value;
              const Icon = option.icon;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => switchMode(option.value)}
                  className={cn(
                    'flex items-center gap-3 rounded-md border p-3 text-left transition-colors',
                    active
                      ? 'border-primary bg-primary-soft'
                      : 'border-line bg-surface-2 hover:border-primary/50'
                  )}
                >
                  <span
                    className={cn(
                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-md border',
                      active
                        ? 'border-primary/40 bg-card text-primary'
                        : 'border-line bg-card text-ink-3'
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                      {option.label}
                      {active && <CheckCircle2 className="h-3.5 w-3.5 text-primary" />}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          {!activeMode && (
            <p className="mt-2 text-xs text-ink-3">请先选择插件类型，再上传对应的插件包。</p>
          )}
        </motion.div>
      )}

      {/* 插件包：显式选择类型后才展示上传区域 */}
      {activeMode && (
        <motion.div variants={fadeUp}>
          <label className="mb-1.5 block text-sm font-medium text-ink-2">
            {isPlayerMode ? '插件包 (js)' : '插件包 (ZIP)'}
          </label>

          {!file && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                pickFile(e.dataTransfer.files?.[0]);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed py-12 transition-colors ${
                dragging
                  ? 'border-primary bg-primary-soft'
                  : 'border-line bg-surface-2 hover:border-primary/50'
              }`}
            >
              <CloudUpload className="h-8 w-8 text-ink-3" />
              <p className="text-sm text-ink-2">
                {isPlayerMode
                  ? '拖拽 .js 到此处，或点击选择'
                  : '拖拽 ZIP 插件包到此处，或点击选择'}
              </p>
              <p className="text-xs text-ink-3">
                {isPlayerMode
                  ? '读取文件头 // @id / @version / @icon 元数据，上限'
                  : 'id / name / version / channel 从包内 manifest 读取，上限'}{' '}
                {formatBytes(MAX_ARTIFACT_BYTES)}
              </p>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept={fileAccept}
            className="hidden"
            onChange={(e) => pickFile(e.target.files?.[0])}
          />

          {file && (
            <div className="rounded-md border border-line bg-surface-2 p-4">
              <div className="flex items-center justify-between">
                <div className="flex min-w-0 items-center gap-2">
                  <FileArchive className="h-4 w-4 shrink-0 text-primary" />
                  <span className="truncate text-sm text-foreground">{file.name}</span>
                  <span className="shrink-0 text-xs text-ink-3">{formatBytes(file.size)}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setFile(null);
                    setIssues([]);
                    setManifest(null);
                    setKind('');
                    setIconDetected(false);
                    setSubmitMsg(null);
                  }}
                  className="shrink-0 rounded p-1 text-ink-3 hover:bg-surface-2 hover:text-foreground"
                  aria-label="移除文件"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {manifest && kind && (
                <>
                  <p className="mt-3 flex items-center gap-1.5 text-sm text-primary">
                    <CheckCircle2 className="h-4 w-4" />
                    已识别为 {channelLabel(kind)}
                  </p>
                  <div className="mt-2 grid gap-x-6 gap-y-1.5 border-t border-line pt-3 text-sm sm:grid-cols-2">
                    <p>
                      <span className="text-ink-3">插件 ID：</span>
                      <span className="break-all font-mono">{manifestText('id') || '—'}</span>
                    </p>
                    <p>
                      <span className="text-ink-3">名称：</span>
                      <span className="text-foreground">{manifestText('name') || '—'}</span>
                    </p>
                    <p>
                      <span className="text-ink-3">版本：</span>
                      <span className="font-mono">
                        {manifestText('version') ? `v${manifestText('version')}` : '—'}
                      </span>
                    </p>
                    <p>
                      <span className="text-ink-3">Channel：</span>
                      <span className="font-mono">{manifestText('channel') || kind || '—'}</span>
                    </p>
                  </div>
                  {iconDetected && (
                    <div className="mt-2 flex items-center gap-3 border-t border-line pt-3">
                      {iconPreview && (
                        <img
                          src={iconPreview}
                          alt="插件图标"
                          width={48}
                          height={48}
                          className="h-12 w-12 shrink-0 rounded-md border border-line object-cover"
                        />
                      )}
                      <p className="text-sm text-ink-2">已检测到包内图标，将作为插件图标。</p>
                    </div>
                  )}
                </>
              )}

              {validateMutation.isPending && (
                <p className="mt-3 flex items-center gap-1.5 text-sm text-ink-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  正在校验插件包…
                </p>
              )}

              {!validateMutation.isPending &&
                validateMutation.data &&
                !validateMutation.data.ok && (
                  <div className="mt-3 flex items-center gap-2">
                    <span className="text-sm text-error">校验未通过，请参考下方问题</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!canValidate}
                      onClick={() => validateMutation.mutate(file)}
                    >
                      重新校验
                    </Button>
                  </div>
                )}
            </div>
          )}
        </motion.div>
      )}

      {(formReady || versionOnly) && (
        <>
          {/* 展示信息（更新模式回填已有资料，可直接修改或提交） */}
          <motion.div variants={fadeUp} className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm sm:col-span-2">
              <span className="text-ink-2">简介</span>
              <Input
                value={form.summary}
                maxLength={512}
                placeholder="一句话介绍这个插件"
                onChange={(e) => updateForm({ summary: e.target.value })}
              />
            </label>
            <label className="grid gap-1.5 text-sm sm:col-span-2">
              <span className="text-ink-2">详情（Markdown）</span>
              <Textarea
                rows={7}
                value={form.descriptionMd}
                placeholder="详细说明功能、使用方式、注意事项"
                onChange={(e) => updateForm({ descriptionMd: e.target.value })}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              <span className="text-ink-2">仓库地址</span>
              <Input
                value={form.repoUrl}
                placeholder="https://github.com/..."
                onChange={(e) => updateForm({ repoUrl: e.target.value })}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              <span className="text-ink-2">许可证</span>
              <Input
                value={form.license}
                maxLength={128}
                placeholder="MIT / Apache-2.0"
                onChange={(e) => updateForm({ license: e.target.value })}
              />
            </label>
          </motion.div>

          {/* 标签 */}
          <motion.div variants={fadeUp}>
            <label className="mb-1.5 block text-sm font-medium text-ink-2">标签（可选）</label>
            <TagInput
              tags={tags}
              onAdd={addTag}
              onRemove={removeTag}
              maxTags={12}
              hint="最多 12 个标签，每个标签最长 32 个字符"
            />
          </motion.div>
        </>
      )}

      {/* 校验问题 */}
      {issues.length > 0 && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>校验未通过（{issues.length} 项）</AlertTitle>
          <AlertDescription>
            <ul className="space-y-1">
              {issues.map((issue, i) => (
                <li key={`${issue.path}-${i}`} className="break-all">
                  <code className="font-mono">{issue.path || '/'}</code>：{issue.message}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {/* 提交消息 */}
      {submitMsg && (
        <Alert variant={submitMsg.type === 'success' ? 'success' : 'destructive'}>
          <AlertDescription>{submitMsg.text}</AlertDescription>
        </Alert>
      )}

      {/* 操作按钮 */}
      {formReady && (
        <motion.div variants={fadeUp} className="flex items-center justify-between gap-3 pt-2">
          <button
            type="button"
            onClick={reset}
            disabled={busy}
            className="inline-flex h-11 items-center justify-center rounded-md border border-input bg-card px-5 text-sm font-medium text-ink-2 transition-colors hover:bg-surface-2 disabled:opacity-50"
          >
            重置
          </button>
          <motion.button
            type="button"
            onClick={() => submitMutation.mutate()}
            disabled={!canSubmit}
            {...buttonTap}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-50"
          >
            {submitMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            提交审核
          </motion.button>
        </motion.div>
      )}
    </motion.div>
  );
}
