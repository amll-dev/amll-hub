import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ImagePlus, Loader2 } from 'lucide-react';
import { DatePicker } from '@/components/DatePicker';
import { api } from '@/lib/api';
import { formatDateKey } from '@/lib/date';
import { queryKeys } from '@/lib/query';
import { insertMarkup, MARKUP_BUTTONS, parseMarkupText } from '@/lib/markup';
import { formatBytes } from '@/lib/format';
import { compressImageAreaTo } from '@/lib/image';
import { buttonTap, fadeUp, staggerContainer } from '@/lib/motion';
import { useFormDraft } from '@/hooks/useFormDraft';
import { MusicSearchPanel, type PickedSong } from '@/components/shared/MusicSearchPanel';
import { ImageCropDialog, type ImageCropResult } from '@/components/shared/ImageCropDialog';
import { qmCoverAbsolute, qmCoverProxy } from '@/lib/qm';
import type { MusicPlatform } from '@/lib/types';
import { Textarea } from '@/components/ui/textarea';
import { Progress } from '@/components/ui/progress';
import { Alert, AlertDescription } from '@/components/ui/alert';

/** 每日推荐投稿表单 */
export function DailyRecommendForm({ onSuccess }: { onSuccess?: (date: string) => void }) {
  const today = useMemo(() => new Date(), []);
  const todayKey = formatDateKey(today);

  // 表单字段（草稿自动保存：刷新/关页后恢复已填文字）
  const {
    restored: draft,
    set: setDraft,
    clearDraft,
  } = useFormDraft<{
    songName: string;
    artist: string;
    ncmId: string;
    qqId: string;
    comment: string;
  }>('daily-recommend');
  const [date, setDate] = useState(todayKey);
  const [songName, setSongName] = useState(draft?.songName ?? '');
  const [artist, setArtist] = useState(draft?.artist ?? '');
  const [ncmId, setNcmId] = useState(draft?.ncmId ?? '');
  const [qqId, setQqId] = useState(draft?.qqId ?? '');
  const [comment, setComment] = useState(draft?.comment ?? '');
  // 搜索结果选中后，递增 key 触发输入框文字淡入动画
  const [flashKey, setFlashKey] = useState(0);

  // 网易云 ID 解析路径的独立 loading
  const [parseSearching, setParseSearching] = useState(false);
  const [parseError, setParseError] = useState('');
  const ncmSearching = parseSearching;
  const [qmParsing, setQmParsing] = useState(false);

  // 封面上传
  const [cover, setCover] = useState<{
    file?: File;
    url: string;
    tempKey: string;
    progress: number;
    uploading: boolean;
    error: string;
  } | null>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  // 模拟上传进度的定时器：组件卸载时必须清掉，避免切页面后定时器继续 setState
  const coverProgressTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(
    () => () => {
      if (coverProgressTimerRef.current) clearInterval(coverProgressTimerRef.current);
    },
    []
  );
  const [coverDragOver, setCoverDragOver] = useState(false);
  // 待裁切的封面原图
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [cropProcessing, setCropProcessing] = useState(false);
  // 封面预览图加载状态
  const [coverImgLoaded, setCoverImgLoaded] = useState(false);
  useEffect(() => {
    setCoverImgLoaded(false);
  }, [cover?.url]);

  // 日期查重：随 date 变化自动请求（Query 去重，切回已查过的日期直接出结果）
  const dateQuery = useQuery({
    queryKey: queryKeys.dailyDateCheck(date),
    queryFn: () => api.checkDailyDate(date),
    enabled: !!date,
    staleTime: 10_000,
    retry: false,
  });
  // 旧行为：查重失败视为可用且不提示
  const dateStatus = {
    checking: !!date && dateQuery.isFetching,
    checked: dateQuery.isSuccess,
    available: dateQuery.isError ? true : (dateQuery.data?.available ?? true),
  };

  // 提交状态
  const [submitMsg, setSubmitMsg] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const submitMutation = useMutation({
    mutationFn: (vars: {
      songName: string;
      artist: string;
      coverTempKey: string;
      date: string;
      comment: string;
      ncmId?: string;
      qqId?: string;
    }) => api.createDailyRecommendation(vars),
    onMutate: () => setSubmitMsg(null),
    onSuccess: (_d, vars) => {
      setSubmitMsg({ type: 'success', text: '投稿成功！' });
      const submittedDate = vars.date;
      // 重置
      setDate(todayKey);
      setSongName('');
      setArtist('');
      setNcmId('');
      setQqId('');
      setComment('');
      removeCover();
      clearDraft();
      // 0.5s 后跳转到每日推荐页面对应日期
      setTimeout(() => {
        setSubmitMsg(null);
        onSuccess?.(submittedDate);
      }, 500);
    },
    onError: (err) => {
      setSubmitMsg({ type: 'error', text: err instanceof Error ? err.message : '投稿失败' });
    },
  });
  const submitting = submitMutation.isPending;

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 草稿自动保存：空表单不写
  useEffect(() => {
    if (!songName && !artist && !ncmId && !qqId && !comment) return;
    setDraft({ songName, artist, ncmId, qqId, comment });
  }, [songName, artist, ncmId, qqId, comment, setDraft]);

  // 从搜索结果中选中一首，回填表单
  const pickSong = (song: PickedSong, platform: MusicPlatform) => {
    setSongName(song.name);
    setArtist(song.artists);
    if (platform === 'ncm') setNcmId(song.id);
    else setQqId(song.id);
    setParseError('');
    setSubmitMsg(null);
    setFlashKey((k) => k + 1);
    // 自动下载并上传封面（QQ 的 cover 是同源代理地址，上传需还原成绝对 CDN 地址）
    if (song.cover) {
      void fetchCoverFromUrl(
        song.cover,
        platform === 'qq' ? qmCoverAbsolute(song.cover) : undefined
      );
    }
  };

  // 从输入中提取网易云音乐ID
  const parseNcmId = (input: string): string | null => {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const m = trimmed.match(/[?&]id=(\d+)/) || trimmed.match(/^(\d+)$/);
    return m?.[1] ?? null;
  };

  const fetchCoverFromUrl = async (url: string, uploadUrl?: string) => {
    if (cover) URL.revokeObjectURL(cover.url);
    // 用远程 URL 作为预览，后端只负责上传到临时区
    setCover({
      url,
      tempKey: '',
      progress: 5,
      uploading: true,
      error: '',
    });
    // 后端下载图片前端拿不到真实进度，按时间比例模拟进度爬升
    const startTime = Date.now();
    const minDuration = 900;
    const clearProgressTimer = () => {
      if (coverProgressTimerRef.current) {
        clearInterval(coverProgressTimerRef.current);
        coverProgressTimerRef.current = null;
      }
    };
    // 开始新一轮前先清掉可能残留的定时器（卸载清理见上方 effect）
    clearProgressTimer();
    coverProgressTimerRef.current = setInterval(() => {
      setCover((prev) => {
        if (!prev || !prev.uploading) return prev;
        const elapsed = Date.now() - startTime;
        const target = Math.min((elapsed / minDuration) * 85, 90);
        const next = Math.max(prev.progress, target);
        return next === prev.progress ? prev : { ...prev, progress: next };
      });
    }, 50);
    try {
      const { tempKey } = await api.uploadDailyCoverFromUrl(uploadUrl || url);
      const elapsed = Date.now() - startTime;
      if (elapsed < minDuration) {
        await new Promise((r) => setTimeout(r, minDuration - elapsed));
      }
      clearProgressTimer();
      setCover((prev) => (prev ? { ...prev, tempKey, uploading: false, progress: 100 } : prev));
    } catch (e) {
      clearProgressTimer();
      setCover((prev) =>
        prev
          ? {
              ...prev,
              uploading: false,
              error: e instanceof Error ? e.message : '上传失败',
            }
          : prev
      );
      setSubmitMsg({
        type: 'error',
        text: `封面自动载入失败：${e instanceof Error ? e.message : '未知错误'}，请手动上传`,
      });
    }
  };

  // 通过 ID 获取歌曲详情并回填
  const fetchNcmById = async () => {
    const id = parseNcmId(ncmId);
    if (!id) {
      setParseError('请输入有效的网易云ID或歌曲链接');
      return;
    }
    setParseSearching(true);
    setParseError('');
    try {
      const info = await api.parseNcmMusic(id, 'standard');
      if (info.name) setSongName(info.name);
      if (info.artists) setArtist(info.artists);
      setNcmId(id);
      setSubmitMsg(null);
      // 自动下载并上传封面
      if (info.cover) {
        fetchCoverFromUrl(info.cover);
      }
    } catch (e) {
      setParseError(e instanceof Error ? e.message : '解析失败');
    } finally {
      setParseSearching(false);
    }
  };

  // 通过 QQ 音乐 ID 获取歌曲详情并回填
  const fetchQmById = async () => {
    const id = qqId.trim();
    if (!/^\d+$/.test(id)) {
      setParseError('请输入 QQ 音乐的纯数字歌曲 ID');
      return;
    }
    setQmParsing(true);
    setParseError('');
    try {
      const info = await api.parseQmMusic(id);
      if (info.name) setSongName(info.name);
      if (info.artistName) setArtist(info.artistName);
      setSubmitMsg(null);
      if (info.cover) {
        void fetchCoverFromUrl(qmCoverProxy(info.cover, 800), qmCoverAbsolute(info.cover, 800));
      }
    } catch (e) {
      setParseError(e instanceof Error ? e.message : '解析失败');
    } finally {
      setQmParsing(false);
    }
  };

  // 封面上传到临时区
  const uploadCover = (file: File) => {
    if (!file.type.startsWith('image/')) {
      setSubmitMsg({ type: 'error', text: '请上传图片文件' });
      return;
    }
    // 清理旧 objectURL
    if (cover) URL.revokeObjectURL(cover.url);
    const url = URL.createObjectURL(file);
    setCover({ file, url, tempKey: '', progress: 0, uploading: true, error: '' });
    api
      .uploadDailyCover(file, (percent) => {
        setCover((prev) => (prev ? { ...prev, progress: percent } : prev));
      })
      .then(({ tempKey }) => {
        setCover((prev) => (prev ? { ...prev, tempKey, uploading: false, progress: 100 } : prev));
      })
      .catch((e) => {
        setCover((prev) =>
          prev
            ? {
                ...prev,
                uploading: false,
                error: e instanceof Error ? e.message : '上传失败',
              }
            : prev
        );
      });
  };

  const handleCoverInputChange = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setSubmitMsg({ type: 'error', text: '请上传图片文件' });
      return;
    }
    // GIF 裁切会丢帧，不裁直接上传
    if (file.type === 'image/gif') {
      uploadCover(file);
      return;
    }
    setCropFile(file);
  };

  /** 封面固定 1:1：裁切后再上传 */
  const handleCropConfirm = async ({ crop }: ImageCropResult) => {
    if (!cropFile || cropProcessing) return;
    setCropProcessing(true);
    try {
      const prepared = await compressImageAreaTo(cropFile, crop, {
        width: 1000,
        height: 1000,
        maxSizeMB: 0.8,
        initialQuality: 0.9,
      });
      setCropFile(null);
      uploadCover(prepared);
    } catch (err) {
      setSubmitMsg({ type: 'error', text: err instanceof Error ? err.message : '图片处理失败' });
    } finally {
      setCropProcessing(false);
    }
  };

  const removeCover = () => {
    if (cover) URL.revokeObjectURL(cover.url);
    setCover(null);
    if (coverInputRef.current) coverInputRef.current.value = '';
  };

  // 卸载时清理 objectURL
  const coverRef = useRef(cover);
  coverRef.current = cover;
  useEffect(() => {
    return () => {
      if (coverRef.current) URL.revokeObjectURL(coverRef.current.url);
    };
  }, []);

  // 实时预览
  const previewHtml = useMemo(() => parseMarkupText(comment), [comment]);

  const canSubmit =
    !!date &&
    !!songName.trim() &&
    !!artist.trim() &&
    !!comment.trim() &&
    !!cover &&
    !cover.uploading &&
    !cover.error &&
    !!cover.tempKey &&
    dateStatus.available &&
    !submitting;

  const handleSubmit = () => {
    if (!canSubmit || !cover) return;
    submitMutation.mutate({
      songName: songName.trim(),
      artist: artist.trim(),
      coverTempKey: cover.tempKey,
      date,
      comment,
      ncmId: ncmId.trim() || undefined,
      qqId: qqId.trim() || undefined,
    });
  };

  return (
    <motion.div variants={staggerContainer} initial="hidden" animate="show" className="space-y-6">
      {/* 从音乐平台搜索填表（网易云 / QQ 音乐切换） */}
      <motion.div variants={fadeUp}>
        <MusicSearchPanel onPick={pickSong} />
      </motion.div>

      {/* 网易云ID 解析 */}
      <motion.div variants={fadeUp}>
        <label className="mb-1.5 block text-sm font-medium text-ink-2">
          网易云ID <span className="text-xs text-ink-3">（可选）</span>
        </label>
        <div className="flex gap-2">
          <motion.input
            key={`ncmid-${flashKey}`}
            type="text"
            value={ncmId}
            onChange={(e) => setNcmId(e.target.value)}
            placeholder="歌曲ID 或歌曲链接"
            maxLength={50}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3 }}
            className="h-11 flex-1 rounded-md border border-input bg-background px-4 text-sm outline-none transition-colors duration-200 focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
          <motion.button
            type="button"
            {...buttonTap}
            onClick={fetchNcmById}
            disabled={ncmSearching || !ncmId.trim()}
            className="inline-flex h-11 items-center justify-center rounded-md border border-line bg-card px-4 text-sm font-medium text-ink-2 transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            解析
          </motion.button>
        </div>
      </motion.div>

      {/* QQ 音乐ID 解析 */}
      <motion.div variants={fadeUp}>
        <label className="mb-1.5 block text-sm font-medium text-ink-2">
          QQ 音乐ID <span className="text-xs text-ink-3">（可选）</span>
        </label>
        <div className="flex gap-2">
          <motion.input
            key={`qqid-${flashKey}`}
            type="text"
            value={qqId}
            onChange={(e) => setQqId(e.target.value)}
            placeholder="歌曲数字 ID"
            maxLength={50}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3 }}
            className="h-11 flex-1 rounded-md border border-input bg-background px-4 text-sm outline-none transition-colors duration-200 focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
          <motion.button
            type="button"
            {...buttonTap}
            onClick={fetchQmById}
            disabled={qmParsing || !qqId.trim()}
            className="inline-flex h-11 items-center justify-center rounded-md border border-line bg-card px-4 text-sm font-medium text-ink-2 transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {qmParsing ? <Loader2 className="h-4 w-4 animate-spin" /> : '解析'}
          </motion.button>
        </div>
      </motion.div>
      <AnimatePresence>
        {parseError && (
          <motion.p
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.2 }}
            className="mt-2 text-xs text-error"
          >
            {parseError}
          </motion.p>
        )}
      </AnimatePresence>

      {/* 音乐名称 */}
      <motion.div variants={fadeUp}>
        <label className="mb-1.5 block text-sm font-medium text-ink-2">
          音乐名称 <span className="text-error">*</span>
        </label>
        <motion.input
          key={`name-${flashKey}`}
          type="text"
          value={songName}
          onChange={(e) => setSongName(e.target.value)}
          maxLength={100}
          placeholder="请输入音乐名称"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.3 }}
          className="h-11 w-full rounded-md border border-input bg-background px-4 text-sm outline-none transition-colors duration-200 focus:border-primary focus:ring-2 focus:ring-primary/20"
        />
      </motion.div>

      {/* 歌手 */}
      <motion.div variants={fadeUp}>
        <label className="mb-1.5 block text-sm font-medium text-ink-2">
          歌手 <span className="text-error">*</span>
        </label>
        <motion.input
          key={`artist-${flashKey}`}
          type="text"
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
          maxLength={100}
          placeholder="请输入歌手"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.3 }}
          className="h-11 w-full rounded-md border border-input bg-background px-4 text-sm outline-none transition-colors duration-200 focus:border-primary focus:ring-2 focus:ring-primary/20"
        />
      </motion.div>

      {/* 封面 */}
      <motion.div variants={fadeUp}>
        <label className="mb-1.5 block text-sm font-medium text-ink-2">
          封面 <span className="text-error">*</span>
        </label>
        <input
          ref={coverInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            handleCoverInputChange(e.target.files);
            e.target.value = '';
          }}
        />
        <ImageCropDialog
          open={cropFile !== null}
          file={cropFile}
          pending={cropProcessing}
          onCancel={() => {
            if (!cropProcessing) setCropFile(null);
          }}
          onConfirm={(result) => void handleCropConfirm(result)}
          title="裁切封面"
          hint="拖动选区调整构图，比例固定 1:1"
          aspect={1}
        />
        {!cover ? (
          <div
            onClick={() => coverInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setCoverDragOver(true);
            }}
            onDragLeave={() => setCoverDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setCoverDragOver(false);
              handleCoverInputChange(e.dataTransfer.files);
            }}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed px-6 py-10 text-center transition-colors ${
              coverDragOver
                ? 'border-primary bg-primary/5'
                : 'border-line bg-background hover:bg-surface-2'
            }`}
          >
            <ImagePlus className="mb-2 h-8 w-8 text-ink-3" />
            <p className="text-sm text-ink-2">点击或拖拽上传封面图</p>
            <p className="mt-1 text-xs text-ink-3">支持 JPG/PNG/WebP，建议正方形</p>
          </div>
        ) : (
          <div className="rounded-md border border-line bg-background p-4">
            <div className="flex items-start gap-4">
              <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-md border border-line">
                {!coverImgLoaded && <div className="absolute inset-0 animate-pulse bg-surface-2" />}
                {/* 远程 CDN 封面常不返回 CORS 头，不加 crossOrigin，否则预览直接加载失败 */}
                <img
                  src={cover.url}
                  alt="封面预览"
                  width={96}
                  height={96}
                  onLoad={() => setCoverImgLoaded(true)}
                  onError={() => setCoverImgLoaded(true)}
                  className={`h-full w-full object-cover transition-opacity duration-300 ${
                    coverImgLoaded ? 'opacity-100' : 'opacity-0'
                  }`}
                />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-foreground">{cover.file?.name ?? '封面图片'}</p>
                {cover.file && (
                  <p className="mt-1 text-xs text-ink-3">{formatBytes(cover.file.size)}</p>
                )}
                <AnimatePresence mode="wait">
                  {cover.uploading ? (
                    <motion.div
                      key="uploading"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.2 }}
                    >
                      <Progress value={cover.progress} indicatorColor="success" className="mt-2" />
                      <p className="mt-1 text-xs text-ink-3">
                        {cover.file ? `上传中 ${cover.progress}%` : '上传中…'}
                      </p>
                    </motion.div>
                  ) : cover.error ? (
                    <motion.p
                      key="error"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.2 }}
                      className="mt-1 text-xs text-error"
                    >
                      {cover.error}
                    </motion.p>
                  ) : cover.tempKey ? (
                    <motion.p
                      key="done"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.2 }}
                      className="mt-1 inline-flex items-center gap-1 text-xs text-success"
                    >
                      <Check className="h-3 w-3" />
                      上传完成
                    </motion.p>
                  ) : null}
                </AnimatePresence>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => coverInputRef.current?.click()}
                    className="inline-flex h-8 items-center rounded-md border border-line bg-card px-3 text-xs text-ink-2 hover:bg-surface-2"
                  >
                    更换
                  </button>
                  <button
                    type="button"
                    onClick={removeCover}
                    className="inline-flex h-8 items-center rounded-md border border-line bg-card px-3 text-xs text-error hover:bg-error/5"
                  >
                    删除
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </motion.div>

      {/* 选择日期 */}
      <motion.div variants={fadeUp}>
        <label className="mb-1.5 block text-sm font-medium text-ink-2">
          选择日期 <span className="text-error">*</span>
        </label>
        <DatePicker value={date} onChange={setDate} placeholder="选择日期" />
        <AnimatePresence>
          {dateStatus.checking && (
            <motion.p
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className="mt-1 text-xs text-ink-3"
            >
              正在检查日期可用性...
            </motion.p>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {dateStatus.checked && !dateStatus.available && (
            <motion.p
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className="mt-1 text-xs text-error"
            >
              该日期已被占用，请选择其他日期
            </motion.p>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {dateStatus.checked && dateStatus.available && date && (
            <motion.p
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className="mt-1 text-xs text-success"
            >
              该日期可用
            </motion.p>
          )}
        </AnimatePresence>
      </motion.div>

      {/* 推荐语 + 标记工具栏 */}
      <motion.div variants={fadeUp}>
        <label className="mb-1.5 block text-sm font-medium text-ink-2">
          推荐语 <span className="text-error">*</span>
        </label>
        <div className="mb-2 flex flex-wrap gap-2">
          {MARKUP_BUTTONS.map((btn) => (
            <button
              key={btn.label}
              type="button"
              title={btn.title}
              onClick={() => {
                if (textareaRef.current) {
                  setComment(insertMarkup(textareaRef.current, btn.markup));
                }
              }}
              className="inline-flex h-8 items-center rounded-md border border-line bg-card px-3 text-xs text-ink-2 transition-colors hover:bg-surface-2 hover:text-foreground"
            >
              {btn.label}
            </button>
          ))}
        </div>
        <Textarea
          ref={textareaRef}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          maxLength={7000}
          rows={8}
          placeholder="输入推荐语，可使用上方标记按钮排版"
          className="w-full bg-background px-4 py-3"
        />
        <p className="mt-1 text-right text-xs text-ink-3">{comment.length} / 7000</p>

        {/* 实时预览 */}
        {comment.trim() && (
          <div className="mt-3">
            <p className="mb-2 text-xs font-medium text-ink-3">实时预览：</p>
            <div
              className="rounded-md border border-line bg-background p-4 text-sm leading-relaxed text-ink-2"
              dangerouslySetInnerHTML={{ __html: previewHtml }}
            />
          </div>
        )}
      </motion.div>

      {/* 协议声明 */}
      <motion.p variants={fadeUp} className="text-center text-xs text-ink-3">
        上传即表示同意
        <button type="button" className="text-primary hover:underline">
          《AMLL Hub使用协议》
        </button>
        与
        <button type="button" className="text-primary hover:underline">
          《社区公约》
        </button>
      </motion.p>

      {/* 提交提示 */}
      {submitMsg && (
        <motion.div variants={fadeUp}>
          <Alert variant={submitMsg.type === 'success' ? 'success' : 'destructive'}>
            <AlertDescription>{submitMsg.text}</AlertDescription>
          </Alert>
        </motion.div>
      )}

      {/* 底部操作 */}
      <motion.div
        variants={fadeUp}
        className="flex items-center justify-start gap-3 border-t border-line pt-6"
      >
        {/* 按产品口径：存草稿按钮暂保持现状（无 onClick），待草稿能力接入后再启用 */}
        <motion.button
          type="button"
          {...buttonTap}
          disabled={!canSubmit}
          className="inline-flex h-11 items-center justify-center rounded-md border border-line bg-card px-6 text-sm font-semibold text-ink-2 transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          存草稿
        </motion.button>
        <motion.button
          type="button"
          {...buttonTap}
          onClick={handleSubmit}
          disabled={!canSubmit}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-6 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {submitting ? '提交中...' : '立即投稿'}
        </motion.button>
      </motion.div>
    </motion.div>
  );
}
