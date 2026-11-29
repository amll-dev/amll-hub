import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { buttonTap, fadeUp, staggerContainer } from '@/lib/motion';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { LyricPlaceholderItemInput, LyricPlaceholderPayload } from '@/lib/types';

let rowSeq = 0;

interface FormRow extends LyricPlaceholderItemInput {
  key: string;
}

function newRow(id?: number, songName = '', artist = ''): FormRow {
  rowSeq += 1;
  return { key: `row-${rowSeq}`, id, songName, artist };
}

/** 创建 / 编辑歌词制作占位表单 */
export function PlaceholderForm({
  initial,
  submitLabel = '发布占位',
  submitting = false,
  onSubmit,
}: {
  initial?: Partial<LyricPlaceholderPayload>;
  submitLabel?: string;
  submitting?: boolean;
  onSubmit: (payload: LyricPlaceholderPayload) => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [rows, setRows] = useState<FormRow[]>(() => {
    const items = initial?.items ?? [];
    if (items.length === 0) return [newRow()];
    return items.map((it) => newRow(it.id, it.songName, it.artist));
  });
  const [error, setError] = useState<string | null>(null);

  const setRow = (key: string, field: 'songName' | 'artist', value: string) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
    if (error) setError(null);
  };

  const addRow = () => setRows((prev) => [...prev, newRow()]);

  const removeRow = (key: string) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.key !== key)));
    if (error) setError(null);
  };

  const handleSubmit = () => {
    const filled = rows.filter((r) => r.songName.trim() || r.artist.trim());
    if (filled.length === 0) {
      setError('请至少填写一首歌曲');
      return;
    }
    for (const [i, row] of filled.entries()) {
      if (!row.songName.trim()) {
        setError(`第 ${i + 1} 首歌缺少歌曲名称`);
        return;
      }
      if (!row.artist.trim()) {
        setError(`第 ${i + 1} 首歌缺少歌手`);
        return;
      }
    }
    onSubmit({
      title: title.trim(),
      note: note.trim(),
      items: filled.map((r) => ({
        id: r.id,
        songName: r.songName.trim(),
        artist: r.artist.trim(),
      })),
    });
  };

  const canSubmit = rows.some((r) => r.songName.trim() && r.artist.trim());

  return (
    <motion.div variants={staggerContainer} initial="hidden" animate="show" className="space-y-6">
      {/* 标题 */}
      <motion.div variants={fadeUp}>
        <label htmlFor="placeholder-title" className="mb-1.5 block text-sm font-medium text-ink-2">
          标题
        </label>
        <Input
          id="placeholder-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          placeholder="留空将自动使用歌曲名生成"
          className="h-11 bg-background px-4"
        />
        <p className="mt-1 text-xs text-ink-3">支持自定义标题，方便归类同一批待制作的歌曲</p>
      </motion.div>

      {/* 歌曲列表 */}
      <motion.div variants={fadeUp} className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-sm font-medium text-ink-2">
            歌曲列表 <span className="text-error">*</span>
          </span>
          <span className="text-xs text-ink-3">只需填写歌曲名和歌手，可添加多首</span>
        </div>

        <ul className="flex flex-col gap-2">
          <AnimatePresence initial={false}>
            {rows.map((row, index) => (
              <motion.li
                key={row.key}
                layout
                initial={{ opacity: 0, height: 0, y: -8 }}
                animate={{ opacity: 1, height: 'auto', y: 0 }}
                exit={{ opacity: 0, height: 0, y: -8 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
                className="overflow-hidden"
              >
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-background px-3 py-2 sm:flex-nowrap">
                  <span className="w-5 shrink-0 text-center text-xs text-ink-3">
                    {index + 1}
                  </span>
                  <Input
                    value={row.songName}
                    onChange={(e) => setRow(row.key, 'songName', e.target.value)}
                    maxLength={255}
                    placeholder="歌曲名"
                    className="h-9 min-w-0 flex-1 bg-surface-2"
                  />
                  <Input
                    value={row.artist}
                    onChange={(e) => setRow(row.key, 'artist', e.target.value)}
                    maxLength={255}
                    placeholder="歌手"
                    className="h-9 min-w-0 flex-1 bg-surface-2"
                  />
                  <button
                    type="button"
                    onClick={() => removeRow(row.key)}
                    disabled={rows.length <= 1}
                    className="shrink-0 rounded p-1.5 text-ink-3 transition-colors hover:bg-error/10 hover:text-error disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label={`删除第 ${index + 1} 首歌`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>

        <motion.button
          type="button"
          onClick={addRow}
          {...buttonTap}
          className="inline-flex items-center gap-1 rounded-md border border-dashed border-line px-3 py-1.5 text-xs text-ink-2 transition-colors hover:border-primary/40 hover:text-primary"
        >
          <Plus className="h-3.5 w-3.5" />
          添加歌曲
        </motion.button>
      </motion.div>

      {/* 备注 */}
      <motion.div variants={fadeUp}>
        <label htmlFor="placeholder-note" className="mb-1.5 block text-sm font-medium text-ink-2">
          备注
        </label>
        <Textarea
          id="placeholder-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={1000}
          rows={4}
          placeholder="补充说明，例如优先制作顺序、参考版本等"
          className="w-full bg-background px-4 py-3"
        />
        <p className="mt-1 text-right text-xs text-ink-3">{note.length} / 1000</p>
      </motion.div>

      {error && (
        <motion.div variants={fadeUp}>
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        </motion.div>
      )}

      <motion.div
        variants={fadeUp}
        className="flex items-center justify-start gap-3 border-t border-line pt-6"
      >
        <motion.button
          type="button"
          {...buttonTap}
          onClick={handleSubmit}
          disabled={submitting || !canSubmit}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-6 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {submitting ? '提交中...' : submitLabel}
        </motion.button>
      </motion.div>
    </motion.div>
  );
}
