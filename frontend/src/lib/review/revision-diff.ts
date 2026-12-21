import type { LyricLine, Syllable, TTMLMetadata, TTMLResult } from '@/lib/ttml-processor';

export type LineChangeKind = 'unchanged' | 'modified' | 'added' | 'removed';

/** 单行时间戳偏移（毫秒） */
export interface TimingShift {
  kind: 'line' | 'word';
  /** 时间轴边缘；旧快照缺省视为起始 */
  edge?: 'start' | 'end';
  /** 是否属于背景歌词的时间轴 */
  background?: boolean;
  /** 字序号，line 级为 -1 */
  index: number;
  text: string;
  from: number;
  to: number;
  /** to - from，正数表示延后 */
  delta: number;
}

/** 行级结构变化（翻译 / 音译 / 背景歌词 / 对唱）的结构化描述 */
export interface FeatureChange {
  kind: 'translation' | 'romanization' | 'background' | 'duet';
  /** 中文标签，用于报告模板与可视化 */
  label: string;
  before: string;
  after: string;
}

/** 单行差异 */
export interface LineDiff {
  kind: LineChangeKind;
  /** 原稿行号，added 时为 -1 */
  originalIndex: number;
  /** 修订稿行号，removed 时为 -1 */
  revisedIndex: number;
  originalText: string;
  revisedText: string;
  originalStart: number;
  revisedStart: number;
  /** 原稿行结束时间 */
  originalEnd: number;
  /** 修订稿行结束时间 */
  revisedEnd: number;
  /** 行起点偏移（ms） */
  startShift: number;
  /** 文本是否改动 */
  textChanged: boolean;
  /** 时间轴是否改动 */
  timingChanged: boolean;
  /** 逐字偏移明细（仅timingChanged 时非空） */
  shifts: TimingShift[];
  /** metadata 之外的结构变化：翻译/音译/背景歌词/对唱 */
  featureChanges: string[];
  /** 与 featureChanges 一一对应的结构化明细 */
  featureDetails: FeatureChange[];
  /** 逐字文本（仅 textChanged 时填充），供报告生成逐字定位 */
  originalWords?: string[];
  revisedWords?: string[];
  /** 背景歌词改动前后的文本（无背景时为 undefined） */
  backgroundText?: { before: string; after: string };
  /** 对唱归属改动前后的值（agentId 或「背景歌词」） */
  agentText?: { before: string; after: string };
}

/** 元数据字段差异 */
export interface MetadataDiff {
  field: string;
  label: string;
  before: string;
  after: string;
}

/** 整体 diff 结果 */
export interface RevisionDiff {
  lines: LineDiff[];
  metadata: MetadataDiff[];
  stats: {
    originalLines: number;
    revisedLines: number;
    addedLines: number;
    removedLines: number;
    modifiedLines: number;
    unchangedLines: number;
    textChangedLines: number;
    timingChangedLines: number;
    /** 所有逐字偏移的平均绝对值（ms），仅统计有偏移的字 */
    meanAbsWordShift: number;
    /** 单字最大绝对偏移（ms） */
    maxAbsWordShift: number;
    /** 偏移超过阈值的字数 */
    shiftedWordCount: number;
    totalWordCount: number;
    /** 存在逻辑问题的行（时间倒序、无逐字时间轴等） */
    problemLineCount: number;
    problems: LineProblem[];
  };
}

export interface LineProblem {
  lineIndex: number;
  text: string;
  kind: 'reversed' | 'missing-words' | 'negative-time' | 'overlap' | 'no-translation';
  message: string;
}

/** 落库的差异快照 */
export interface RevisionDiffSnapshot extends RevisionDiff {
  target?: {
    songId?: number;
    rawLyricFile?: string;
    title?: string;
    artist?: string;
  };
}

export function buildDiffSnapshot(
  diff: RevisionDiff,
  target?: RevisionDiffSnapshot['target']
): RevisionDiffSnapshot {
  return {
    ...diff,
    lines: diff.lines.filter((line) => line.kind !== 'unchanged'),
    target,
  };
}

/** 单字偏移超过该值（ms）计入「明显偏移」 */
const SHIFT_THRESHOLD_MS = 120;

/** 时间戳匹配容差（ms）：绝对值差小于此值视为同一时刻 */
const TIME_EPSILON = 5;

function timeClose(a: number, b: number): boolean {
  return Math.abs(a - b) <= TIME_EPSILON;
}

/** 对比用的中间行：保留原文件下标以及被折叠的独立背景人声行 */
type DiffLine = LyricLine & {
  sourceIndex?: number;
  foldedBackgroundLine?: LyricLine;
  foldedSourceIndex?: number;
};

function wordsOf(line: LyricLine | undefined): Syllable[] {
  return line?.words ?? [];
}

/** 有效背景人声：优先标准 backgroundVocal，其次折叠进来的独立背景行 */
function effectiveBackground(line: DiffLine | undefined): LyricLine['backgroundVocal'] {
  if (!line) return undefined;
  if (line.backgroundVocal) return line.backgroundVocal;
  const folded = line.foldedBackgroundLine;
  if (!folded) return undefined;
  return {
    text: folded.text,
    startTime: folded.startTime,
    endTime: folded.endTime,
    words: folded.words,
    translations: folded.translations,
    romanizations: folded.romanizations,
  };
}

function collectEdgeShifts(
  shifts: TimingShift[],
  kind: TimingShift['kind'],
  index: number,
  text: string,
  beforeStart: number,
  beforeEnd: number,
  afterStart: number,
  afterEnd: number,
  background = false
): void {
  const edges: Array<['start' | 'end', number, number]> = [
    ['start', beforeStart, afterStart],
    ['end', beforeEnd, afterEnd],
  ];
  for (const [edge, from, to] of edges) {
    if (timeClose(from, to)) continue;
    shifts.push({
      kind,
      edge,
      ...(background ? { background: true } : {}),
      index,
      text,
      from,
      to,
      delta: to - from,
    });
  }
}

/** 收集一行的时间轴偏移明细（含起始/结束，以及背景歌词时间轴） */
function collectShifts(before: DiffLine | undefined, after: DiffLine | undefined): TimingShift[] {
  const shifts: TimingShift[] = [];
  if (!before || !after) return shifts;

  collectEdgeShifts(
    shifts,
    'line',
    -1,
    after.text.slice(0, 20),
    before.startTime,
    before.endTime,
    after.startTime,
    after.endTime
  );

  // 逐字对比只在字数一致时可靠，否则视为整体重排，不逐字报偏移
  const beforeWords = wordsOf(before);
  const afterWords = wordsOf(after);
  if (beforeWords.length && beforeWords.length === afterWords.length) {
    for (let i = 0; i < afterWords.length; i++) {
      const b = beforeWords[i];
      const a = afterWords[i];
      if (!b || !a) continue;
      collectEdgeShifts(shifts, 'word', i, a.text, b.startTime, b.endTime, a.startTime, a.endTime);
    }
  }

  // 背景歌词（含旧写法中独立成行的背景人声）时间轴对比
  const beforeBg = effectiveBackground(before);
  const afterBg = effectiveBackground(after);
  if (beforeBg && afterBg) {
    collectEdgeShifts(
      shifts,
      'line',
      -1,
      afterBg.text.slice(0, 20),
      beforeBg.startTime,
      beforeBg.endTime,
      afterBg.startTime,
      afterBg.endTime,
      true
    );
    const beforeBgWords = beforeBg.words ?? [];
    const afterBgWords = afterBg.words ?? [];
    if (beforeBgWords.length && beforeBgWords.length === afterBgWords.length) {
      for (let i = 0; i < afterBgWords.length; i++) {
        const b = beforeBgWords[i];
        const a = afterBgWords[i];
        if (!b || !a) continue;
        collectEdgeShifts(
          shifts,
          'word',
          i,
          a.text,
          b.startTime,
          b.endTime,
          a.startTime,
          a.endTime,
          true
        );
      }
    }
  }
  return shifts;
}

/** 检测一行的结构变化（翻译/音译/背景歌词/对唱） */
function collectFeatureChanges(
  before: DiffLine | undefined,
  after: DiffLine | undefined
): { labels: string[]; details: FeatureChange[] } {
  const details: FeatureChange[] = [];
  if (!before || !after) return { labels: [], details };

  const beforeTrans = (before.translations ?? []).map((t) => t.text).join('|');
  const afterTrans = (after.translations ?? []).map((t) => t.text).join('|');
  if (beforeTrans !== afterTrans) {
    details.push({
      kind: 'translation',
      label: '翻译',
      before: beforeTrans,
      after: afterTrans,
    });
  }

  const beforeRoman = (before.romanizations ?? []).map((r) => r.text).join('|');
  const afterRoman = (after.romanizations ?? []).map((r) => r.text).join('|');
  if (beforeRoman !== afterRoman) {
    details.push({
      kind: 'romanization',
      label: '音译',
      before: beforeRoman,
      after: afterRoman,
    });
  }

  const beforeBg = effectiveBackground(before)?.text ?? '';
  const afterBg = effectiveBackground(after)?.text ?? '';
  if (beforeBg !== afterBg) {
    details.push({ kind: 'background', label: '背景歌词', before: beforeBg, after: afterBg });
  }

  if ((before.agentId ?? '') !== (after.agentId ?? '')) {
    details.push({
      kind: 'duet',
      label: '对唱归属',
      before: before.agentId ?? '',
      after: after.agentId ?? '',
    });
  } else {
    // 旧稿把背景人声写成独立对唱行，新稿合并成背景歌词（或反向）时，对唱归属也算有变化
    const beforeFoldedAgent = before.foldedBackgroundLine?.agentId ?? '';
    const afterFoldedAgent = after.foldedBackgroundLine?.agentId ?? '';
    const beforeFoldedIsDuet = !!beforeFoldedAgent && beforeFoldedAgent !== (before.agentId ?? '');
    const afterFoldedIsDuet = !!afterFoldedAgent && afterFoldedAgent !== (after.agentId ?? '');
    const bothHaveBg = !!effectiveBackground(before) && !!effectiveBackground(after);
    if (bothHaveBg && beforeFoldedIsDuet && !afterFoldedIsDuet) {
      details.push({
        kind: 'duet',
        label: '对唱归属',
        before: beforeFoldedAgent,
        after: '背景歌词',
      });
    } else if (bothHaveBg && afterFoldedIsDuet && !beforeFoldedIsDuet) {
      details.push({
        kind: 'duet',
        label: '对唱归属',
        before: '背景歌词',
        after: afterFoldedAgent,
      });
    }
  }

  // 兼容旧字段：纯文案列表，报告模板与旧测试都读它
  const labels = details.map((d) => {
    switch (d.kind) {
      case 'translation':
        return d.after ? '翻译已修改' : '翻译已删除';
      case 'romanization':
        return d.after ? '音译已修改' : '音译已删除';
      case 'background':
        return d.after ? '背景歌词已修改' : '背景歌词已删除';
      case 'duet':
        return '歌词属性调整';
    }
  });
  return { labels, details };
}

/** 归一化行文本：忽略空白与括号，便于识别背景人声内容 */
function compactLineText(text: string): string {
  return (text ?? '').replace(/[\s()（）]/g, '');
}

/**
 * 判断一行是否是紧邻主行的「独立成行背景人声」：
 * 起点落在主行时间区间内，且文本是主行文本的子串。
 * 部分工具会把背景人声导出成独立的 `<p>` 行，而标准 TTML 使用 `x-bg` span。
 */
function isStandaloneBackgroundLine(main: LyricLine, candidate: LyricLine): boolean {
  if (candidate.startTime < main.startTime || candidate.startTime >= main.endTime) return false;
  const mainText = compactLineText(main.text);
  const candidateText = compactLineText(candidate.text);
  return candidateText.length > 0 && mainText.includes(candidateText);
}

/**
 * 把独立成行的背景人声挂到前一主行上，避免同一内容在对比时被误报为大量删除/新增。
 * 这里不直接写入 `backgroundVocal`，而是保留原始行，供后续识别「对唱 ↔ 背景歌词」变化
 * 以及对比背景歌词时间轴。
 */
function normalizeBackgroundLines(lines: LyricLine[]): DiffLine[] {
  const result: DiffLine[] = [];
  lines.forEach((line, index) => {
    const prev = result[result.length - 1];
    if (
      prev &&
      !prev.backgroundVocal &&
      !prev.foldedBackgroundLine &&
      isStandaloneBackgroundLine(prev, line)
    ) {
      result[result.length - 1] = {
        ...prev,
        foldedBackgroundLine: line,
        foldedSourceIndex: index,
      };
      return;
    }
    result.push({ ...line, sourceIndex: index });
  });
  return result;
}

/**
 * 行匹配：时间戳优先 → 文本次之→ 顺序兜底。
 *
 * 返回 [原稿行号, 修订行号] 配对数组，语义如下：
 *   [i, j]  两行配对
 *   [-1, j] 该修订行是新增（j 有效）
 *   [i, -1] 该原稿行被删除（i 有效）
 */
function pairLines(original: DiffLine[], revised: DiffLine[]): Array<[number, number]> {
  // 每个修订行先占位为「新增」，匹配成功后改写为真实原稿下标
  const pairs: Array<[number, number]> = revised.map((_, j) => [-1, j]);
  const usedOriginal = new Set<number>();

  // 第一轮：起点时间精确匹配
  const originalByTime = new Map<number, number[]>();
  original.forEach((line, i) => {
    const key = Math.round(line.startTime);
    const list = originalByTime.get(key) ?? [];
    list.push(i);
    originalByTime.set(key, list);
  });

  revised.forEach((line, j) => {
    const candidates = originalByTime.get(Math.round(line.startTime));
    if (!candidates) return;
    const free = candidates.find((i) => !usedOriginal.has(i));
    if (free === undefined) return;
    usedOriginal.add(free);
    pairs[j] = [free, j];
  });

  // 第二轮：剩余原稿按文本匹配
  const remaining = original.map((_, i) => i).filter((i) => !usedOriginal.has(i));
  const remainingByText = new Map<string, number[]>();
  for (const i of remaining) {
    const key = (original[i]?.text ?? '').trim();
    const list = remainingByText.get(key) ?? [];
    list.push(i);
    remainingByText.set(key, list);
  }

  revised.forEach((line, j) => {
    if (pairs[j]?.[0] !== -1) return;
    const key = (line.text ?? '').trim();
    const candidates = remainingByText.get(key);
    if (!candidates) return;
    const free = candidates.find((i) => !usedOriginal.has(i));
    if (free === undefined) return;
    usedOriginal.add(free);
    pairs[j] = [free, j];
  });

  // 第三轮：按剩余顺序兜底配对
  const freeOriginal = original.map((_, i) => i).filter((i) => !usedOriginal.has(i));
  let cursor = 0;
  revised.forEach((_, j) => {
    if (pairs[j]?.[0] !== -1) return;
    const i = freeOriginal[cursor++];
    if (i === undefined) return;
    usedOriginal.add(i);
    pairs[j] = [i, j];
  });

  // 未配对上的原稿行 =被删除
  for (const i of original.map((_, idx) => idx)) {
    if (!usedOriginal.has(i)) pairs.push([i, -1]);
  }
  return pairs;
}

/** 元数据字段的中文标签 */
/**
 * 平台 ID 的中文标签。
 *
 * ⚠️ `platformIds` 与 `rawProperties` 是**嵌套对象**，不能作为整体参与 diff ——
 * 之前它们被 `stableField` 压成 `ncmMusicId=123; qqMusicId=456` 这样一行，
 * 审核报告里既看不出改了哪个平台，label 还只写「平台 ID」。
 * 现在把平台 ID **摊平成独立字段**逐个比较。
 */
const PLATFORM_LABELS: Record<string, string> = {
  ncmMusicId: '网易云音乐 ID',
  qqMusicId: 'QQ 音乐 ID',
  spotifyId: 'Spotify 音乐 ID',
  appleMusicId: 'Apple Music ID',
};

const METADATA_LABELS: Record<string, string> = {
  title: '标题',
  artist: '歌手',
  album: '专辑',
  songwriters: '词作者',
  isrc: 'ISRC',
  authorIds: '作者 GitHub',
  authorNames: '作者昵称',
  language: '语言',
  timingMode: '时间轴模式',
  agents: '对唱角色',
};

/** 稳定序列化数组字段，保证 diff 可比较 */
function stableField(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) return value.map((v) => String(v)).join('、');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${stableField(v)}`)
      .join('; ');
  }
  return String(value);
}

function diffMetadata(before: TTMLMetadata, after: TTMLMetadata): MetadataDiff[] {
  const result: MetadataDiff[] = [];
  const push = (key: string, label: string, b: string, a: string) => {
    if (b === a) return;
    result.push({ field: key, label, before: b || '（空）', after: a || '（空）' });
  };

  // 1) 扁平字段：直接比较
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const key of keys) {
    // 嵌套的两个单独处理（下面摊平），不在这里整体比较
    if (key === 'platformIds' || key === 'rawProperties') continue;
    push(
      key,
      METADATA_LABELS[key] ?? key,
      stableField((before as Record<string, unknown>)[key]),
      stableField((after as Record<string, unknown>)[key])
    );
  }

  // 2) 平台 ID：摊平成 `platformIds.ncmMusicId` 这样的独立字段，
  //    这样审核报告里能明确看出「网易云音乐 ID 由 A 改成 B」。
  const bPlat = before?.platformIds ?? {};
  const aPlat = after?.platformIds ?? {};
  for (const p of new Set([...Object.keys(bPlat), ...Object.keys(aPlat)])) {
    push(
      `platformIds.${p}`,
      PLATFORM_LABELS[p] ?? p,
      stableField((bPlat as Record<string, unknown>)[p]),
      stableField((aPlat as Record<string, unknown>)[p])
    );
  }

  // 3) 自定义键：同样摊平，label 用键名本身
  const bRaw = before?.rawProperties ?? {};
  const aRaw = after?.rawProperties ?? {};
  for (const p of new Set([...Object.keys(bRaw), ...Object.keys(aRaw)])) {
    push(
      `rawProperties.${p}`,
      p,
      stableField((bRaw as Record<string, unknown>)[p]),
      stableField((aRaw as Record<string, unknown>)[p])
    );
  }

  return result;
}

/** 检查修订稿的逻辑问题 */
function findProblems(lines: LyricLine[]): LineProblem[] {
  const problems: LineProblem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const label = `${i + 1}`;
    if (line.startTime < 0) {
      problems.push({
        lineIndex: i,
        text: line.text,
        kind: 'negative-time',
        message: `第 ${label} 行时间为负值`,
      });
    }
    if (line.endTime < line.startTime) {
      problems.push({
        lineIndex: i,
        text: line.text,
        kind: 'reversed',
        message: `第 ${label} 行结束时间早于开始时间`,
      });
    }
    // 相邻行时间重叠（对唱、背景人声、拖音延续等）在 TTML 中是合法写法，不视为问题。
    // 间隔行（`<p begin end></p>`）没有文本就没有「逐字时间轴」可缺，直接跳过。
    if (!line.text?.trim()) continue;
    if (!line.words?.length) {
      problems.push({
        lineIndex: i,
        text: line.text,
        kind: 'missing-words',
        message: `第 ${label} 行缺少逐字时间轴`,
      });
    }
  }
  return problems;
}

/**
 * 计算原始投稿与修订版的完整差异
 */
export function computeRevisionDiff(original: TTMLResult, revised: TTMLResult): RevisionDiff {
  const originalLines = normalizeBackgroundLines(original.lines ?? []);
  const revisedLines = normalizeBackgroundLines(revised.lines ?? []);
  const pairs = pairLines(originalLines, revisedLines);

  const lines: LineDiff[] = [];
  let addedLines = 0;
  let removedLines = 0;
  let modifiedLines = 0;
  let unchangedLines = 0;
  let textChangedLines = 0;
  let timingChangedLines = 0;
  let totalWordCount = 0;
  let shiftedWordCount = 0;
  let shiftSum = 0;
  let maxAbsShift = 0;

  const pushRemoved = (line: LyricLine, originalIndex: number) => {
    removedLines++;
    totalWordCount += wordsOf(line).length;
    lines.push({
      kind: 'removed',
      originalIndex,
      revisedIndex: -1,
      originalText: line.text,
      revisedText: '',
      originalStart: line.startTime,
      revisedStart: 0,
      originalEnd: line.endTime,
      revisedEnd: 0,
      startShift: 0,
      textChanged: true,
      timingChanged: false,
      shifts: [],
      featureChanges: [],
      featureDetails: [],
    });
  };

  const pushAdded = (line: LyricLine, revisedIndex: number) => {
    addedLines++;
    totalWordCount += wordsOf(line).length;
    const features = collectFeatureChanges(undefined, line);
    lines.push({
      kind: 'added',
      originalIndex: -1,
      revisedIndex,
      originalText: '',
      revisedText: line.text,
      originalStart: 0,
      revisedStart: line.startTime,
      originalEnd: 0,
      revisedEnd: line.endTime,
      startShift: 0,
      textChanged: true,
      timingChanged: false,
      shifts: [],
      featureChanges: features.labels,
      featureDetails: features.details,
      backgroundText:
        line.backgroundVocal?.text !== undefined
          ? { before: '', after: line.backgroundVocal.text }
          : undefined,
      originalWords: [],
      revisedWords: wordsOf(line).map((w) => w.text),
    });
  };

  for (const [oi, ri] of pairs) {
    // pairLines 保证 ri 与 oi 至少有一个有效下标，这里兜底防御
    if (oi === -1 && ri === -1) continue;
    const rawBefore = oi >= 0 ? originalLines[oi] : undefined;
    const rawAfter = ri >= 0 ? revisedLines[ri] : undefined;

    if (!rawBefore && rawAfter) {
      if (rawAfter.foldedBackgroundLine) {
        pushAdded(rawAfter.foldedBackgroundLine, rawAfter.foldedSourceIndex ?? ri);
      }
      pushAdded(rawAfter, rawAfter.sourceIndex ?? ri);
      continue;
    }
    if (rawBefore && !rawAfter) {
      pushRemoved(rawBefore, rawBefore.sourceIndex ?? oi);
      if (rawBefore.foldedBackgroundLine) {
        pushRemoved(
          rawBefore.foldedBackgroundLine,
          rawBefore.foldedSourceIndex ?? rawBefore.sourceIndex ?? oi
        );
      }
      continue;
    }
    if (!rawBefore || !rawAfter) continue;

    let before: DiffLine = rawBefore;
    let after: DiffLine = rawAfter;
    const beforeEffectiveBg = effectiveBackground(before);
    const afterEffectiveBg = effectiveBackground(after);
    // 一方是独立背景行、另一方完全没有背景歌词时，说明背景行确实被增删了，不能折叠吞掉
    const detachedBefore =
      before.foldedBackgroundLine && !afterEffectiveBg ? before.foldedBackgroundLine : undefined;
    const detachedAfter =
      after.foldedBackgroundLine && !beforeEffectiveBg ? after.foldedBackgroundLine : undefined;
    const detachedBeforeIndex = detachedBefore ? before.foldedSourceIndex : undefined;
    const detachedAfterIndex = detachedAfter ? after.foldedSourceIndex : undefined;

    if (detachedBefore) {
      before = { ...before };
      delete before.foldedBackgroundLine;
      delete before.foldedSourceIndex;
    }
    if (detachedAfter) {
      after = { ...after };
      delete after.foldedBackgroundLine;
      delete after.foldedSourceIndex;
    }

    const shifts = collectShifts(before, after);
    const features = collectFeatureChanges(before, after);
    const featureChanges = features.labels;
    const featureDetails = features.details;
    const textChanged = (before.text ?? '') !== (after.text ?? '');
    const timingChanged = shifts.length > 0;
    const kind: LineChangeKind =
      textChanged || timingChanged || featureChanges.length ? 'modified' : 'unchanged';

    if (kind === 'unchanged') unchangedLines++;
    else modifiedLines++;
    if (textChanged) textChangedLines++;
    if (timingChanged) timingChangedLines++;

    const beforeWordCount = wordsOf(before).length;
    const afterWordCount = wordsOf(after).length;
    totalWordCount += Math.max(beforeWordCount, afterWordCount);
    const shiftedKeys = new Set<string>();
    for (const s of shifts) {
      // 平均偏移只统计逐字：行级平移会被每个字重复计入，放进去会放大数值
      if (s.kind !== 'word') continue;
      const abs = Math.abs(s.delta);
      shiftSum += abs;
      if (abs > maxAbsShift) maxAbsShift = abs;
      if (abs > SHIFT_THRESHOLD_MS) shiftedKeys.add(`${s.background ? 'bg' : 'main'}:${s.index}`);
    }
    shiftedWordCount += shiftedKeys.size;

    const bgDetail = featureDetails.find((f) => f.kind === 'background');
    const duetDetail = featureDetails.find((f) => f.kind === 'duet');
    lines.push({
      kind,
      originalIndex: before.sourceIndex ?? oi,
      revisedIndex: after.sourceIndex ?? ri,
      originalText: before.text ?? '',
      revisedText: after.text ?? '',
      originalStart: before.startTime,
      revisedStart: after.startTime,
      originalEnd: before.endTime,
      revisedEnd: after.endTime,
      startShift: after.startTime - before.startTime,
      textChanged,
      timingChanged,
      shifts,
      featureChanges,
      featureDetails,
      originalWords: textChanged ? wordsOf(before).map((w) => w.text) : undefined,
      revisedWords: textChanged ? wordsOf(after).map((w) => w.text) : undefined,
      backgroundText: bgDetail ? { before: bgDetail.before, after: bgDetail.after } : undefined,
      agentText: duetDetail ? { before: duetDetail.before, after: duetDetail.after } : undefined,
    });

    if (detachedBefore) {
      pushRemoved(detachedBefore, detachedBeforeIndex ?? before.sourceIndex ?? oi);
    }
    if (detachedAfter) {
      pushAdded(detachedAfter, detachedAfterIndex ?? after.sourceIndex ?? ri);
    }
  }

  const problems = findProblems(revisedLines);
  const shiftedSamples = lines.reduce(
    (n, l) => n + l.shifts.filter((s) => s.kind === 'word').length,
    0
  );

  return {
    lines,
    metadata: diffMetadata(original.metadata ?? {}, revised.metadata ?? {}),
    stats: {
      originalLines: originalLines.length,
      revisedLines: revisedLines.length,
      addedLines,
      removedLines,
      modifiedLines,
      unchangedLines,
      textChangedLines,
      timingChangedLines,
      meanAbsWordShift: shiftedSamples > 0 ? Math.round(shiftSum / shiftedSamples) : 0,
      maxAbsWordShift: Math.round(maxAbsShift),
      shiftedWordCount,
      totalWordCount,
      problemLineCount: problems.length,
      problems,
    },
  };
}
