import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  CloudUpload,
  FileText,
  Loader2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { buttonTap, fadeUp, staggerContainer } from '@/lib/motion';
import { useFormDraft } from '@/hooks/useFormDraft';
import { useUnrearrangedMode } from '@/hooks/useUnrearrangedMode';
import { useActiveRecruitment } from '@/hooks/useRecruitment';
import { TagInput } from '@/components/ui/tag-input';
import { detectLanguages, type LangCode } from '@/lib/lang-detect';
import { detectAutoTags } from '@/lib/auto-tags';
import { isRecruitmentTag, RECRUITMENT_TAG } from '@/lib/recruitment';
import {
  buildDiffSnapshot,
  computeRevisionDiff,
  type RevisionDiff,
} from '@/lib/review/revision-diff';
import type { SearchHit, SubmissionType, TtmlValidationResult } from '@/lib/types';
import { AudioSourcePicker } from '@/components/creator/AudioSourcePicker';
import { RevisionTargetPicker } from '@/components/creator/RevisionTargetPicker';
import { RevisionDiffPreview } from '@/components/creator/RevisionDiffPreview';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { UnrearrangedToggle } from '@/components/submission/UnrearrangedToggle';
import { ValidationErrors } from '@/components/submission/ValidationErrors';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

// 从 TTML 元数据自动推断语言代码（模块级常量，保持引用稳定）
const LANG_MAP: Record<string, LangCode> = {
  zh: 'zh',
  cn: 'zh',
  chs: 'zh',
  zh_cn: 'zh',
  'zh-CN': 'zh',
  'zh-Hans': 'zh',
  en: 'en',
  en_US: 'en',
  'en-US': 'en',
  ja: 'ja',
  jp: 'ja',
  ja_JP: 'ja',
  'ja-JP': 'ja',
  ko: 'ko',
  kr: 'ko',
  ko_KR: 'ko',
  'ko-KR': 'ko',
};

// 语言选项：value 为后端枚举代码，label 为中文
const LANG_OPTIONS: { value: LangCode; label: string }[] = [
  { value: 'zh', label: '汉语' },
  { value: 'en', label: '英语' },
  { value: 'ja', label: '日语' },
  { value: 'ko', label: '韩语' },
  { value: 'others', label: '其他' },
];

const LANG_LABELS = Object.fromEntries(LANG_OPTIONS.map((l) => [l.value, l.label])) as Record<
  string,
  string
>;

// 语言总上限与后端 model.MaxLanguages 保持一致
const MAX_LANGUAGES = 10;

// 提交类型选项
const SUBMIT_TYPES: { value: SubmissionType; label: string; description: string }[] = [
  { value: 'new', label: '新歌词提交', description: '提交一首曲库中还没有的歌词' },
  {
    value: 'revision',
    label: '修正已有歌词',
    description: '选择曲库现有歌词作为基准，提交修正版并生成差异',
  },
];

/** 歌词投稿表单 */
export function LyricSubmitForm({ onSuccess }: { onSuccess?: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const recruitment = useActiveRecruitment();
  const [participate, setParticipate] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [validation, setValidation] = useState<TtmlValidationResult | null>(null);
  const [validateError, setValidateError] = useState('');
  // 提交类型：new=新歌词提交，revision=修正已有歌词
  const [submitType, setSubmitType] = useState<SubmissionType>('new');
  const isRevision = submitType === 'revision';
  // 修正模式：要修正的原歌词、新稿原文、差异结果
  const [target, setTarget] = useState<SearchHit | null>(null);
  const [ttmlText, setTtmlText] = useState('');
  const [diff, setDiff] = useState<RevisionDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');
  // 表单草稿：刷新/关页后自动恢复（文件本体无法持久化，重选后需重新校验）
  const {
    restored: draft,
    set: setDraft,
    clearDraft,
  } = useFormDraft<{
    notes: string;
    languages: string[];
    otherLangs: string[];
    tags: string[];
    /** 语言是自动识别填进去的，下次选文件仍可重新识别 */
    langAuto?: boolean;
    /** 草稿里的自动标签，换文件时用来顶掉上一份文件的自动标签 */
    autoTags?: string[];
  }>('lyric-submit');
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [languages, setLanguages] = useState<string[]>(draft?.languages ?? []);
  // 「其他」里用户输入的自定义语言名，和内置枚举分开存，避免混淆
  const [otherLangs, setOtherLangs] = useState<string[]>(draft?.otherLangs ?? []);
  const [otherLangInput, setOtherLangInput] = useState('');
  const [tags, setTags] = useState<string[]>(draft?.tags ?? []);
  const [submitMsg, setSubmitMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [dragOver, setDragOver] = useState(false);
  const [showTtml, setShowTtml] = useState(false);
  // 原创/授权声明与投稿规范确认：不随草稿恢复，每次提交都需要重新勾选
  const [agreed, setAgreed] = useState(false);
  // 音源附件
  const [audioFiles, setAudioFiles] = useState<File[]>([]);
  const [audioProgress, setAudioProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  // 缓存「已上传成功但投稿创建失败」的 TTML。重试时直接复用同一个 fileName，
  // 不再上传第二份，避免每次重试都在 MinIO 里新增一个无引用对象（孤儿越积越多）。
  // 单个孤儿的最终回收需要后端 tempKey + TTL 清理任务配合，前端无法删除对象。
  const uploadedTtmlRef = useRef<{ file: File; fileName: string } | null>(null);

  // 已自动识别的语言（仅用于提示文案）；用户手动调整后清空
  const [autoLangs, setAutoLangs] = useState<string[]>([]);
  // 已自动添加的标签：和手输标签同在一个列表里，这里只记来源，便于换文件时替换
  const [autoTags, setAutoTags] = useState<string[]>(() => draft?.autoTags ?? []);
  const autoTagsRef = useRef<string[]>(autoTags);
  // 用户手动选过语言：草稿里带非自动填充的语言时也视作手选
  const langTouchedRef = useRef(
    (draft?.languages?.length ?? 0) > 0
      ? draft?.langAuto !== true
      : (draft?.otherLangs?.length ?? 0) > 0
  );
  // 识别来源优先级：2=文件元数据声明，1=正文推断；不覆盖更高优先级的已有结果
  const autoPriorityRef = useRef(0);
  // 连选文件时的异步竞态保护
  const loadSeqRef = useRef(0);

  const applyAutoLanguages = useCallback((codes: readonly LangCode[], priority: number) => {
    if (langTouchedRef.current || priority < autoPriorityRef.current) return;
    const next = codes.filter((code) => code in LANG_LABELS);
    if (next.length === 0) return;
    autoPriorityRef.current = priority;
    setLanguages(next);
    // 自动识别给不出自定义语言名，「其他」的输入留空由用户补
    setOtherLangs([]);
    setOtherLangInput('');
    setAutoLangs(next);
  }, []);

  // 应用自动标签：追加到标签列表并去重，手输标签原样保留
  const applyAutoTags = useCallback((next: string[]) => {
    autoTagsRef.current = next;
    setAutoTags(next);
    setTags((current) => [...current, ...next.filter((tag) => !current.includes(tag))]);
  }, []);

  // 选择文件后立即校验；seq 用于丢弃连选文件时旧文件的迟到结果
  const validateMutation = useMutation({
    mutationFn: async (params: { content: string; seq: number }) => ({
      seq: params.seq,
      result: await api.validateTtml(params.content),
    }),
    onSuccess: ({ seq, result }) => {
      if (seq !== loadSeqRef.current) return;
      setValidation(result);
    },
    onError: (err, vars) => {
      if (vars.seq !== loadSeqRef.current) return;
      setValidateError(err instanceof Error ? err.message : '校验请求失败');
    },
  });
  const validating = validateMutation.isPending;

  // 未重排模式：状态与提交门槛的派生逻辑
  const unrearranged = useUnrearrangedMode({
    metaResolved: validation !== null || validateError !== '',
    valid: validation?.valid === true,
  });
  const { isUnrearranged, reasonMissing } = unrearranged;
  // 表单主体是否展开：校验模式等 valid；未重排模式等元数据解析返回（不论 valid）
  const formReady = unrearranged.ready;

  // 修正模式自动匹配用的元数据（歌名 / 歌手 / 平台 ID）
  const autoMeta = useMemo(() => {
    const meta = validation?.metadata;
    return {
      title: meta?.title?.[0],
      artist: meta?.artist?.[0],
      platformIds: {
        ncm_music_id: meta?.platform_ids?.ncm_music_id ?? [],
        qq_music_id: meta?.platform_ids?.qq_music_id ?? [],
        apple_music_id: meta?.platform_ids?.apple_music_id ?? [],
        spotify_id: meta?.platform_ids?.spotify_id ?? [],
      },
    };
  }, [validation]);
  const autoQuery = useMemo(
    () => [autoMeta.title, autoMeta.artist].filter(Boolean).join(' '),
    [autoMeta]
  );

  // 歌词请愿联动
  const platformIdKey = useMemo(
    () =>
      [
        ...autoMeta.platformIds.ncm_music_id,
        ...autoMeta.platformIds.qq_music_id,
        ...autoMeta.platformIds.apple_music_id,
        ...autoMeta.platformIds.spotify_id,
      ].join('|'),
    [autoMeta]
  );
  const petitionMatchQuery = useQuery({
    queryKey: queryKeys.petitionMatch(platformIdKey),
    queryFn: () =>
      api.matchLyricRequests({
        ncm: autoMeta.platformIds.ncm_music_id,
        qq: autoMeta.platformIds.qq_music_id,
        apple: autoMeta.platformIds.apple_music_id,
        spotify: autoMeta.platformIds.spotify_id,
      }),
    enabled: !!platformIdKey,
    staleTime: 60_000,
  });
  const matchedPetitions = platformIdKey ? (petitionMatchQuery.data?.items ?? []) : [];
  // 默认全部勾选
  const [deselectedPetitions, setDeselectedPetitions] = useState<number[]>([]);
  useEffect(() => {
    setDeselectedPetitions([]);
  }, [platformIdKey]);
  const selectedPetitionIds = matchedPetitions
    .filter((p) => !deselectedPetitions.includes(p.id))
    .map((p) => p.id);

  // 歌词制作占位联动：按歌名 + 歌手匹配可绑定的占位条目
  // 元数据缺少歌名时与投稿标题保持一致，回退到文件名
  const placeholderSongName = useMemo(
    () => autoMeta.title ?? file?.name.replace(/\.[^.]+$/, '') ?? '',
    [autoMeta.title, file]
  );
  const placeholderMatchKey = useMemo(
    () => [placeholderSongName, autoMeta.artist].filter(Boolean).join('|'),
    [placeholderSongName, autoMeta.artist]
  );
  const placeholderMatchQuery = useQuery({
    queryKey: queryKeys.placeholderMatch(placeholderMatchKey),
    queryFn: () => api.matchLyricPlaceholders(placeholderSongName, autoMeta.artist ?? ''),
    // 歌手缺失时后端只按歌名匹配
    enabled: !!placeholderSongName,
    staleTime: 60_000,
  });
  const matchedPlaceholderItems = placeholderMatchKey
    ? (placeholderMatchQuery.data?.items ?? [])
    : [];
  // 默认全部勾选
  const [deselectedPlaceholderItems, setDeselectedPlaceholderItems] = useState<number[]>([]);
  useEffect(() => {
    setDeselectedPlaceholderItems([]);
  }, [placeholderMatchKey]);
  const selectedPlaceholderItemIds = matchedPlaceholderItems
    .filter((p) => !deselectedPlaceholderItems.includes(p.itemId))
    .map((p) => p.itemId);
  // 展示与落库共用的差异快照
  const diffSnapshot = useMemo(() => {
    if (!diff) return null;
    const songId = target && /^\d+$/.test(target.id) ? Number(target.id) : undefined;
    return buildDiffSnapshot(diff, {
      songId,
      rawLyricFile: target?.rawLyricFile,
      title: target?.musicNames[0],
      artist: target?.artists[0],
    });
  }, [diff, target]);

  // 拉取原歌词并与新稿对比
  useEffect(() => {
    if (!isRevision || !target || !ttmlText) {
      setDiff(null);
      setDiffError('');
      setDiffLoading(false);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    setDiffError('');
    void (async () => {
      try {
        const { parseTTML } = await import('@/lib/ttml-processor');
        const [originalText, revised] = await Promise.all([
          api.getRawLyricTtml(target.rawLyricFile),
          parseTTML(ttmlText),
        ]);
        const original = await parseTTML(originalText);
        if (cancelled) return;
        if (!original.success || !revised.success) {
          setDiff(null);
          setDiffError(
            revised.success ? '原歌词解析失败，无法生成差异' : '新稿解析失败，无法生成差异'
          );
          return;
        }
        setDiff(computeRevisionDiff(original.data, revised.data));
      } catch (err) {
        if (cancelled) return;
        setDiff(null);
        setDiffError(err instanceof Error ? err.message : '获取原歌词失败');
      } finally {
        if (!cancelled) setDiffLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isRevision, target, ttmlText]);

  // 上传文件并创建投稿（status: pending=提交审核 / draft=存草稿）
  const submitMutation = useMutation({
    mutationFn: async (params: { file: File; status: 'pending' | 'draft' }) => {
      if (participate && !recruitment.data?.active) {
        throw new Error('本期审核招募已结束，请取消参与审核招募后提交');
      }
      let fileName: string;
      const cached = uploadedTtmlRef.current;
      if (cached && cached.file === params.file) {
        // 上次上传成功但 createSubmission 失败，复用已上传的对象，不重复上传
        fileName = cached.fileName;
      } else {
        ({ fileName } = await api.uploadTtml(params.file, params.file.name));
        uploadedTtmlRef.current = { file: params.file, fileName };
      }
      // 元数据两种模式都从 /validate 的结果取；解析不到才退回文件名
      const title = validation?.metadata?.title?.[0] ?? params.file.name.replace(/\.[^.]+$/, '');
      const allLangs = [...languages, ...otherLangs];
      // 带上目标歌词与差异快照
      const revisionFields =
        isRevision && target
          ? {
              submissionType: 'revision' as const,
              targetSongId: diffSnapshot?.target?.songId,
              targetRawLyricFile: target.rawLyricFile,
              diffSnapshot: diffSnapshot ?? undefined,
            }
          : { submissionType: 'new' as const };
      const created = await api.createSubmission({
        title,
        metadata: (validation?.metadata ?? {}) as Record<string, unknown>,
        fileName,
        notes: notes.trim() || undefined,
        // 主语言仍传第一个，兼容后端老的单值筛选
        language: allLangs[0],
        languages: allLangs.length > 0 ? allLangs : undefined,
        ...unrearranged.submissionFields,
        ...revisionFields,
        tags: [
          ...tags.filter((tag) => !isRecruitmentTag(tag)),
          ...(participate && recruitment.data?.active ? [RECRUITMENT_TAG] : []),
        ],
        status: params.status,
        petitionIds: selectedPetitionIds.length > 0 ? selectedPetitionIds : undefined,
        placeholderItemIds:
          selectedPlaceholderItemIds.length > 0 ? selectedPlaceholderItemIds : undefined,
      });
      // 音源为可选附件，只能挂在已创建的投稿下：逐个上传，单个失败不影响投稿本身
      const audioFailures: string[] = [];
      for (const [i, audioFile] of audioFiles.entries()) {
        setAudioProgress({ current: i + 1, total: audioFiles.length });
        try {
          await api.uploadAudio(created.id, audioFile);
        } catch {
          audioFailures.push(audioFile.name);
        }
      }
      setAudioProgress(null);
      return {
        id: created.id,
        audioFailures,
        petitionLinkFailed: created.petitionLinkFailed,
        placeholderLinkFailed: created.placeholderLinkFailed,
      };
    },
    onMutate: () => setSubmitMsg(null),
    onSuccess: (result, { status }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.recruitmentRoot });
      reset();
      const warnings: string[] = [];
      if (result.audioFailures.length > 0) {
        warnings.push(
          `${result.audioFailures.length} 个音源上传失败（${result.audioFailures.join('、')}）`
        );
      }
      if (result.petitionLinkFailed) {
        warnings.push('歌词请愿关联失败');
      }
      if (result.placeholderLinkFailed) {
        warnings.push('歌词占位关联失败');
      }
      if (warnings.length > 0) {
        setSubmitMsg({
          type: 'error',
          text: `${status === 'draft' ? '草稿已保存' : '投稿已创建'}，但 ${warnings.join(
            '，'
          )}，可在详情页重试`,
        });
      } else {
        setSubmitMsg({
          type: 'success',
          text: status === 'draft' ? '草稿已保存，正在跳转…' : '投稿成功，正在跳转…',
        });
      }
      const delay = warnings.length > 0 ? 3000 : 1200;
      setTimeout(() => {
        setSubmitMsg(null);
        onSuccess?.();
        if (result?.id) {
          navigate(`/creator/lyrics/detail?id=${result.id}`, { replace: true });
        }
      }, delay);
    },
    onError: (err) => {
      setAudioProgress(null);
      setSubmitMsg({ type: 'error', text: err instanceof Error ? err.message : '提交失败' });
    },
  });
  const submitting = submitMutation.isPending;

  const reset = () => {
    // 让在途的本地解析 / 校验结果作废
    loadSeqRef.current++;
    // 投稿已成功结束（或用户主动重选），清掉 TTML 上传缓存
    uploadedTtmlRef.current = null;
    setFile(null);
    setValidation(null);
    setValidateError('');
    setTtmlText('');
    setSubmitType('new');
    setParticipate(false);
    setTarget(null);
    setDiff(null);
    setDiffError('');
    setDiffLoading(false);
    setSubmitMsg(null);
    setNotes('');
    setLanguages([]);
    setOtherLangs([]);
    setOtherLangInput('');
    setAutoLangs([]);
    langTouchedRef.current = false;
    autoPriorityRef.current = 0;
    unrearranged.reset();
    setTags([]);
    setAutoTags([]);
    autoTagsRef.current = [];
    setShowTtml(false);
    setAgreed(false);
    setAudioFiles([]);
    setAudioProgress(null);
    clearDraft();
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // 草稿自动保存：空表单不写
  useEffect(() => {
    const empty = !notes && languages.length === 0 && otherLangs.length === 0 && tags.length === 0;
    if (empty) return;
    setDraft({ notes, languages, otherLangs, tags, langAuto: autoLangs.length > 0, autoTags });
  }, [notes, languages, otherLangs, tags, autoLangs, autoTags, setDraft]);

  const addTag = (tag: string) => {
    setTags([...tags, tag]);
  };

  const removeTag = (t: string) => {
    setTags(tags.filter((x) => x !== t));
  };

  // 读文件 → 后端校验 + 本地解析推断语言/标签（两路互不阻塞）
  const loadFile = async (f: File) => {
    const seq = ++loadSeqRef.current;
    // 换文件后重新走一遍识别优先级（旧文件的元数据语言不再压制新文件）
    autoPriorityRef.current = 0;
    // 上一份文件的自动识别结果不保留，避免识别失败时留下别的歌的语言
    if (!langTouchedRef.current) {
      setLanguages([]);
      setOtherLangs([]);
      setAutoLangs([]);
    }
    // 上一份文件带来的自动标签先摘掉，避免换了歌还留着上一首的标签
    const previousAutoTags = autoTagsRef.current;
    if (previousAutoTags.length > 0) {
      setTags((current) => current.filter((tag) => !previousAutoTags.includes(tag)));
    }
    autoTagsRef.current = [];
    setAutoTags([]);
    let text: string;
    try {
      text = await f.text();
    } catch {
      setValidateError('文件读取失败，请重新选择');
      return;
    }
    if (seq !== loadSeqRef.current) return;
    // 读完后一次性置态，避免文件卡片先出现、校验态后到的闪烁
    setFile(f);
    setTtmlText(text);
    setValidation(null);
    setValidateError('');
    setSubmitMsg(null);
    validateMutation.mutate({ content: text, seq });

    // 语言 / 标签识别复用编辑器同款 wasm 解析；解析失败就只跳过自动填充
    const { parseTTML } = await import('@/lib/ttml-processor');
    const parsed = await parseTTML(text);
    if (seq !== loadSeqRef.current || !parsed.success) return;
    applyAutoLanguages(
      detectLanguages(parsed.data.lines).map((hit) => hit.code),
      1
    );
    applyAutoTags(detectAutoTags({ metadata: parsed.data.metadata, lines: parsed.data.lines }));
  };

  const handleFile = (f: File) => {
    if (!f.name.toLowerCase().endsWith('.ttml')) {
      setValidateError('请选择 .ttml 格式的文件');
      return;
    }
    void loadFile(f);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) handleFile(f);
  };

  // 文件元数据里显式声明了语言时以它为准，优先级高于正文推断
  useEffect(() => {
    const raw = validation?.metadata?.language?.trim();
    if (!raw) return;
    const matched = LANG_MAP[raw] ?? LANG_MAP[raw.toLowerCase()];
    if (matched) applyAutoLanguages([matched], 2);
  }, [validation, applyAutoLanguages]);

  const langCount = languages.length + otherLangs.length;

  // 用户一动语言就锁定为手选，不再被自动识别覆盖
  const markLangManual = () => {
    langTouchedRef.current = true;
    setAutoLangs([]);
  };

  const toggleLang = (v: string) => {
    markLangManual();
    setLanguages((prev) => {
      if (prev.includes(v)) {
        // 「其他」取消勾选时连带清掉已输入的自定义语言
        if (v === 'others') setOtherLangs([]);
        return prev.filter((x) => x !== v);
      }
      if (langCount >= MAX_LANGUAGES) return prev;
      return [...prev, v];
    });
  };

  const addOtherLang = () => {
    const t = otherLangInput.trim();
    if (!t) return;
    markLangManual();
    if (otherLangs.includes(t)) {
      setOtherLangInput('');
      return;
    }
    if (langCount >= MAX_LANGUAGES) return;
    setOtherLangs([...otherLangs, t]);
    setOtherLangInput('');
  };

  const removeOtherLang = (t: string) => {
    markLangManual();
    setOtherLangs(otherLangs.filter((x) => x !== t));
  };

  // 表单主体是否展开：校验模式等 valid；未重排模式等元数据解析返回（不论 valid）
  const revisionReady = !isRevision || (!!target && !!diff && !diffLoading && !diffError);
  const doSubmit = (status: 'pending' | 'draft') => {
    if (!file || submitting || !formReady || reasonMissing || !revisionReady) return;
    // 正式提交必须勾选原创/授权声明；存草稿不受此限制
    if (status === 'pending' && !agreed) return;
    submitMutation.mutate({ file, status });
  };

  const canSubmit = file !== null && formReady && !reasonMissing && !submitting && revisionReady;
  const canSubmitPending = canSubmit && agreed;

  // 元数据辅助
  const meta = validation?.metadata;
  const joinArr = (arr?: string[]) => arr?.filter(Boolean).join('、') || '—';
  const pid = (key: 'ncm_music_id' | 'qq_music_id' | 'spotify_id' | 'apple_music_id') =>
    joinArr(meta?.platform_ids?.[key]);

  return (
    <motion.div
      variants={staggerContainer}
      initial="hidden"
      animate="show"
      className="min-w-0 space-y-5"
    >
      {/* 提交类型 */}
      <motion.div variants={fadeUp}>
        <label className="mb-1.5 block text-sm font-medium text-ink-2">提交类型</label>
        <div className="grid gap-2 sm:grid-cols-2">
          {SUBMIT_TYPES.map((type) => {
            const active = submitType === type.value;
            return (
              <button
                key={type.value}
                type="button"
                disabled={submitting || (participate && type.value === 'revision')}
                onClick={() => setSubmitType(type.value)}
                className={`rounded-md border px-4 py-3 text-left transition-colors disabled:opacity-60 ${
                  active
                    ? 'border-primary bg-primary-soft'
                    : 'border-line bg-surface-2 hover:border-primary/40'
                }`}
              >
                <span
                  className={`block text-sm font-medium ${
                    active ? 'text-primary' : 'text-foreground'
                  }`}
                >
                  {type.label}
                </span>
                <span className="mt-0.5 block text-xs text-ink-3">{type.description}</span>
              </button>
            );
          })}
        </div>
        {(recruitment.data?.active || participate) && (
          <label
            className={`mt-3 flex items-start gap-3 rounded-md border px-4 py-3 transition-colors ${
              participate
                ? 'border-teal-500/60 bg-teal-50 dark:border-teal-500/40 dark:bg-teal-950/30'
                : 'border-line bg-surface-2 hover:border-teal-500/40 dark:hover:border-teal-500/50'
            } ${submitting ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
          >
            <input
              type="checkbox"
              checked={participate}
              disabled={submitting}
              onChange={(event) => {
                const checked = event.target.checked;
                setParticipate(checked);
                if (checked) setSubmitType('new');
              }}
              className="mt-0.5 h-4 w-4 shrink-0 accent-teal-500 dark:accent-teal-400"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">参与审核招募</span>
              <span className="mt-0.5 block text-xs text-ink-3">提交进入待审核队列后自动报名</span>
            </span>
          </label>
        )}
      </motion.div>

      {/* 未重排开关 */}
      <motion.div variants={fadeUp}>
        <UnrearrangedToggle
          mode={unrearranged}
          badge="原始文件直传"
          description="勾选后不做格式校验与自动重排，文件原样上传。详情页会醒目标注「未重排」，仅用于歌词确实无法接受重排的情况。"
        />
      </motion.div>

      {/* 文件上传区 */}
      <motion.div variants={fadeUp}>
        <label className="mb-1.5 block text-sm font-medium text-ink-2">歌词文件 (TTML)</label>

        {!file && !validating && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed py-12 transition-colors ${
              dragOver
                ? 'border-primary bg-primary-soft'
                : 'border-line bg-surface-2 hover:border-primary/50'
            }`}
          >
            <CloudUpload className="h-8 w-8 text-ink-3" />
            <p className="text-sm text-ink-2">拖拽 .ttml 文件到此处，或点击选择</p>
            <p className="text-xs text-ink-3">
              {isUnrearranged ? '仅解析元数据，文件原样上传（不做重排）' : '文件将自动校验并重排'}
            </p>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept=".ttml,text/xml,application/xml"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleFile(f);
          }}
        />

        {validating && (
          <div className="flex items-center gap-3 rounded-md border border-line bg-surface-2 px-4 py-8">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            <span className="text-sm text-ink-2">
              {isUnrearranged ? '正在解析元数据…' : '正在校验文件…'}
            </span>
          </div>
        )}

        {file && !validating && (
          <div className="rounded-md border border-line bg-surface-2 p-4">
            <div className="flex items-center justify-between">
              <div className="flex min-w-0 items-center gap-2">
                <FileText className="h-4 w-4 shrink-0 text-primary" />
                <span className="truncate text-sm text-foreground">{file.name}</span>
              </div>
              <button
                type="button"
                onClick={reset}
                className="shrink-0 rounded p-1 text-ink-3 hover:bg-surface-2 hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 未重排 */}
            {isUnrearranged && (
              <div className="mt-3 flex items-center gap-1.5 text-sm font-medium text-amber-600 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4" />
                未重排模式：元数据照常解析，文件原样上传
              </div>
            )}

            {/* 校验失败 */}
            {validateError && (
              <Alert variant="destructive" className="mt-3">
                <AlertDescription>{validateError}</AlertDescription>
              </Alert>
            )}

            {/* 校验失败：未重排模式下仍展示已解析出的元数据，只是校验不作为门槛 */}
            {validation && !validation.valid && (
              <Alert variant="destructive" className="mt-3">
                <AlertTitle>{isUnrearranged ? '格式校验未通过' : '校验未通过'}</AlertTitle>
                <AlertDescription>
                  {validation.parseError && <p className="text-xs">{validation.parseError}</p>}
                  <ValidationErrors errors={validation.errors} />
                </AlertDescription>
              </Alert>
            )}

            {/* 元数据：两种模式都会解析并填入投稿 */}
            {meta && Object.keys(meta).length > 0 && (
              <div className="mt-3 space-y-3">
                <div
                  className={`flex items-center gap-1.5 text-sm font-medium ${
                    isUnrearranged
                      ? 'text-ink-2'
                      : validation?.valid
                        ? 'text-green-600'
                        : 'text-ink-2'
                  }`}
                >
                  {isUnrearranged ? (
                    <>
                      <FileText className="h-4 w-4" />
                      已从文件解析元数据（未重排，原样上传）
                    </>
                  ) : validation?.valid ? (
                    <>
                      <Check className="h-4 w-4" />
                      校验通过，已自动填充元数据
                    </>
                  ) : (
                    <>
                      <FileText className="h-4 w-4" />
                      已从文件解析元数据
                    </>
                  )}
                </div>

                {/* 元数据预览 */}
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 break-words rounded bg-background px-3 py-3 text-sm">
                  <div>
                    <dt className="text-xs text-ink-3">标题</dt>
                    <dd className="text-foreground">{joinArr(meta.title)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">歌手</dt>
                    <dd className="text-foreground">{joinArr(meta.artist)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">专辑</dt>
                    <dd className="text-foreground">{joinArr(meta.album)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">词曲作者</dt>
                    <dd className="text-foreground">{joinArr(meta.songwriters)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">网易云 ID</dt>
                    <dd className="text-foreground">{pid('ncm_music_id')}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">QQ 音乐 ID</dt>
                    <dd className="text-foreground">{pid('qq_music_id')}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">Apple Music ID</dt>
                    <dd className="text-foreground">{pid('apple_music_id')}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-3">Spotify ID</dt>
                    <dd className="text-foreground">{pid('spotify_id')}</dd>
                  </div>
                  {meta.language && (
                    <div>
                      <dt className="text-xs text-ink-3">语言</dt>
                      <dd className="text-foreground">{meta.language}</dd>
                    </div>
                  )}
                  {meta.isrc?.length ? (
                    <div>
                      <dt className="text-xs text-ink-3">ISRC</dt>
                      <dd className="text-foreground">{joinArr(meta.isrc)}</dd>
                    </div>
                  ) : null}
                </dl>

                {/* TTML 预览 */}
                {!isUnrearranged && validation?.regeneratedTtml && (
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => setShowTtml(!showTtml)}
                      className="flex items-center gap-1 text-xs text-primary hover:underline"
                    >
                      <ChevronDown
                        className={`h-3 w-3 transition-transform ${showTtml ? 'rotate-180' : ''}`}
                      />
                      {showTtml ? '隐藏' : '查看'}重排后 TTML
                    </button>
                    <AnimatePresence initial={false}>
                      {showTtml && (
                        <motion.div
                          key="ttml-preview"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.2 }}
                          className="overflow-hidden"
                        >
                          <pre className="mt-2 max-h-96 overflow-auto overscroll-contain whitespace-pre-wrap break-all rounded bg-background p-3 text-xs leading-relaxed text-ink-2">
                            {validation.regeneratedTtml}
                          </pre>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </motion.div>

      {/* 修正已有歌词 */}
      {isRevision && file && (
        <motion.div variants={fadeUp} className="space-y-3">
          <RevisionTargetPicker
            value={target}
            onChange={setTarget}
            autoQuery={formReady ? autoQuery : ''}
            autoMeta={autoMeta}
            disabled={submitting}
          />
          {diffLoading && <p className="text-xs text-ink-3">正在生成歌词差异…</p>}
          {diffError && (
            <Alert variant="destructive">
              <AlertDescription>{diffError}</AlertDescription>
            </Alert>
          )}
          {diffSnapshot && <RevisionDiffPreview snapshot={diffSnapshot} />}
        </motion.div>
      )}

      {/* 音源（可选，多选） */}
      {formReady && (
        <motion.div variants={fadeUp}>
          <AudioSourcePicker files={audioFiles} onChange={setAudioFiles} disabled={submitting} />
        </motion.div>
      )}

      {/* 语言选择（多选） */}
      {formReady && (
        <motion.div variants={fadeUp}>
          <div className="mb-1.5 flex items-baseline justify-between">
            <label className="block text-sm font-medium text-ink-2">
              语言
              <span className="ml-1.5 text-xs font-normal text-ink-3">可多选</span>
            </label>
            {langCount > 0 && (
              <span className="text-xs text-ink-3">
                已选 {langCount}/{MAX_LANGUAGES}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {LANG_OPTIONS.map((lang) => {
              const active = languages.includes(lang.value);
              const full = !active && langCount >= MAX_LANGUAGES;
              return (
                <button
                  key={lang.value}
                  type="button"
                  disabled={full}
                  onClick={() => toggleLang(lang.value)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'border border-input bg-surface-2 text-ink-2 hover:text-foreground'
                  }`}
                >
                  {active && <Check className="h-3.5 w-3.5" />}
                  {lang.label}
                </button>
              );
            })}
          </div>

          {/* 「其他」展开自定义语言输入 */}
          {languages.includes('others') && (
            <div className="mt-3 rounded-md border border-line bg-surface-2 p-3">
              <label className="mb-1.5 block text-xs font-medium text-ink-2">
                其他语言（可多个，回车添加）
              </label>
              <input
                type="text"
                value={otherLangInput}
                maxLength={10}
                onChange={(e) => setOtherLangInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addOtherLang();
                  }
                }}
                placeholder="如：粤语、闽南语、俄语"
                className="h-10 w-full rounded-md border border-input bg-background px-4 text-sm outline-none focus:border-primary"
              />
              {otherLangs.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {otherLangs.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-3 py-1 text-xs text-primary"
                    >
                      {t}
                      <button
                        type="button"
                        onClick={() => removeOtherLang(t)}
                        className="text-primary/60 hover:text-primary"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 自动识别提示：用户一手动调整就消失 */}
          {autoLangs.length > 0 && (
            <p className="mt-2 flex items-start gap-1.5 text-xs text-ink-3">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
              <span>
                已根据歌词内容自动选择：{autoLangs.map((code) => LANG_LABELS[code]).join('、')}
                {autoLangs.includes('others') && '，请在「其他」中补充具体语言名'}
              </span>
            </p>
          )}
        </motion.div>
      )}

      {/* 备注 */}
      {formReady && (
        <motion.div variants={fadeUp}>
          <label className="mb-1.5 block text-sm font-medium text-ink-2">备注（可选）</label>
          <Textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            placeholder="给审核员的留言，如特殊处理说明等"
            className="w-full resize-none bg-surface-2 px-4 py-2.5"
          />
        </motion.div>
      )}

      {/* 标签 */}
      {formReady && (
        <motion.div variants={fadeUp}>
          <label className="mb-1.5 block text-sm font-medium text-ink-2">标签（可选）</label>
          <TagInput tags={tags} onAdd={addTag} onRemove={removeTag} autoTags={autoTags} />
        </motion.div>
      )}

      {/* 关联歌词请愿（仅识别到相关请愿时显示） */}
      {formReady && matchedPetitions.length > 0 && (
        <motion.div variants={fadeUp} className="rounded-md border border-line bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">关联歌词请愿</h3>
            <span className="text-xs text-ink-3">识别到 {matchedPetitions.length} 条相关请愿</span>
          </div>
          <p className="mt-1 text-xs text-ink-3">
            审核通过后，关联的请愿会自动标记为已完成，并通知请愿发起人与支持者。
          </p>
          <ul className="mt-3 space-y-2">
            {matchedPetitions.map((p) => {
              const checked = selectedPetitionIds.includes(p.id);
              return (
                <li key={p.id}>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line bg-background px-3 py-2 transition-colors hover:bg-surface-2">
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() =>
                        setDeselectedPetitions((prev) =>
                          prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id]
                        )
                      }
                      className="mt-0.5"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-foreground">{p.songName}</span>
                      <span className="block truncate text-xs text-ink-3">
                        {p.artist} · {p.supportCount} 人支持 · #{p.id}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </motion.div>
      )}

      {/* 关联歌词制作占位 */}
      {formReady && !!placeholderSongName && (
        <motion.div variants={fadeUp} className="rounded-md border border-line bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">关联歌词占位</h3>
            <span className="text-xs text-ink-3">
              {placeholderMatchQuery.isPending
                ? '正在匹配可绑定条目…'
                : placeholderMatchQuery.isError
                  ? '匹配失败'
                  : matchedPlaceholderItems.length > 0
                    ? `识别到 ${matchedPlaceholderItems.length} 个可绑定条目`
                    : '未匹配到可绑定条目'}
            </span>
          </div>
          <p className="mt-1 text-xs text-ink-3">
            绑定后，审核通过时对应条目会自动完成；占位内全部条目完成后会自动关闭。
          </p>
          {placeholderMatchQuery.isError ? (
            <p className="mt-3 text-xs text-error">
              占位匹配请求失败，请稍后重试；不影响正常投稿。
            </p>
          ) : placeholderMatchQuery.isPending ? (
            <p className="mt-3 text-xs text-ink-3">正在匹配可绑定条目…</p>
          ) : matchedPlaceholderItems.length === 0 ? (
            <p className="mt-3 text-xs text-ink-3">
              当前歌曲没有匹配到开放中的占位条目，可直接继续投稿；
              <Link
                to="/creator/placeholders"
                target="_blank"
                rel="noreferrer"
                className="text-primary hover:underline"
              >
                查看歌词占位
              </Link>
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {matchedPlaceholderItems.map((item) => {
                const checked = selectedPlaceholderItemIds.includes(item.itemId);
                return (
                  <li key={item.itemId}>
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line bg-background px-3 py-2 transition-colors hover:bg-surface-2">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() =>
                          setDeselectedPlaceholderItems((prev) =>
                            prev.includes(item.itemId)
                              ? prev.filter((x) => x !== item.itemId)
                              : [...prev, item.itemId]
                          )
                        }
                        className="mt-0.5"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-foreground">
                          {item.songName}
                        </span>
                        <span className="block truncate text-xs text-ink-3">
                          {item.artist} · 占位《{item.placeholderTitle}》
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </motion.div>
      )}

      {/* 提交消息 */}
      {submitMsg && (
        <Alert variant={submitMsg.type === 'success' ? 'success' : 'destructive'}>
          <AlertDescription>{submitMsg.text}</AlertDescription>
        </Alert>
      )}

      {/* 原创/授权声明 + 操作按钮 */}
      {formReady && (
        <motion.div variants={fadeUp} className="space-y-4 pt-2">
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line bg-surface-2 px-4 py-3 text-sm text-ink-2 transition-colors hover:border-primary/40">
            <Checkbox
              checked={agreed}
              onCheckedChange={setAgreed}
              className="mt-0.5"
              aria-label="我确认歌词为本人制作或已获授权，并同意投稿规范"
            />
            <span>
              我确认歌词为本人制作或已获授权，并同意
              <Link
                to="/docs/upload-guide"
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="font-medium text-primary underline-offset-2 hover:underline"
              >
                《投稿规范》
              </Link>
            </span>
          </label>

          {audioProgress && (
            <p className="text-xs text-ink-3">
              正在上传音源 {audioProgress.current}/{audioProgress.total}…
            </p>
          )}

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => doSubmit('draft')}
              disabled={!canSubmit}
              className="inline-flex h-11 items-center justify-center rounded-md border border-input bg-card px-5 text-sm font-medium text-ink-2 transition-colors hover:bg-surface-2 disabled:opacity-50"
            >
              存为草稿
            </button>
            <motion.button
              type="button"
              onClick={() => doSubmit('pending')}
              disabled={!canSubmitPending}
              {...buttonTap}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              提交审核
            </motion.button>
          </div>
        </motion.div>
      )}
    </motion.div>
  );
}
