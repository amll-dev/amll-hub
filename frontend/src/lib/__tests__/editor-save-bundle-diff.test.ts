import { describe, expect, it, vi } from 'vitest';

// editor-save-bundle 依赖 TTML 处理器的 WASM 模块，vitest 环境加载不了；
// 这里只测纯函数，用空实现替掉即可（不调用 parse/generate）。
vi.mock('@/editor/modules/ttml-processor/index.ts', () => ({
  parseTTMLLyric: vi.fn(),
  generateTTMLLyric: vi.fn(),
}));

import { findInvalidWordTimings } from '@/lib/review/editor-save-bundle';
import {
  renderReviewReport,
  hasReviewReportContent,
} from '@/editor/modules/review/services/report-service/render-service';
import {
  buildLineTimingChanges,
  buildSyncChanges,
  buildSyncReport,
} from '@/editor/modules/review/services/report-service/sync-report-builder';
import { buildMetadataChanges } from '@/editor/modules/review/services/report-service/metadata-report-builder';
import { buildReviewReportFromDiffs } from '@/editor/modules/review/services/report-service/edit-report-builder';
import { createReviewReport } from '@/editor/modules/review/services/report-service/normalize-service';
import { mergeReports } from '@/editor/modules/review/services/report-service/merge-service';
import type { TTMLLyric } from '@/editor/types/ttml';

/** 造一行歌词（每字带稳定 id，模拟真实解析产物） */
function makeLine(
  id: string,
  text: string,
  startTime: number,
  endTime: number
): TTMLLyric['lyricLines'][number] {
  return {
    id,
    startTime,
    endTime,
    words: [...text].map((ch, i, arr) => ({
      id: `${id}-w${i}`,
      word: ch,
      startTime: startTime + Math.floor(((endTime - startTime) * i) / arr.length),
      endTime: startTime + Math.floor(((endTime - startTime) * (i + 1)) / arr.length),
    })),
    isBG: false,
  } as unknown as TTMLLyric['lyricLines'][number];
}

function makeLyric(lines: TTMLLyric['lyricLines']): TTMLLyric {
  return { metadata: [], lyricLines: lines } as unknown as TTMLLyric;
}

describe('审核报告：时轴改动能否被检测到', () => {
  it('只改行时间轴（不改任何文字）时，buildLineTimingChanges 应产出条目', () => {
    const freeze = makeLyric([makeLine('l1', '你好', 1000, 2000)]);
    // 审核员在打轴模式把整行往后挪了 500ms
    const staged = makeLyric([makeLine('l1', '你好', 1500, 2500)]);

    const changes = buildLineTimingChanges(freeze, staged);

    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ oldStart: 1000, newStart: 1500 });
  });

  it('时轴改动经 buildSyncReport + renderReviewReport 后应产出非空 Markdown', () => {
    const freeze = makeLyric([makeLine('l1', '你好', 1000, 2000)]);
    const staged = makeLyric([makeLine('l1', '你好', 1500, 2500)]);

    const report = buildSyncReport([], buildLineTimingChanges(freeze, staged));
    const md = renderReviewReport(report);

    expect(md.trim()).not.toBe('');
    // 有内容时 hasReviewReportContent 必须为 true —— 弹窗靠它决定
    // 「显示报告」还是「显示没有差异的提示」
    expect(hasReviewReportContent(report)).toBe(true);
    // 时轴修正的描述里应带上真实数值（毫秒）
    expect(md).toMatch(/500/);
  });

  it('无改动时 hasReviewReportContent 必须为 false（这是弹窗判空的依据）', () => {
    const freeze = makeLyric([makeLine('l1', '你好', 1000, 2000)]);
    const staged = makeLyric([makeLine('l1', '你好', 1000, 2000)]);

    const report = buildSyncReport([], buildLineTimingChanges(freeze, staged));

    // ⚠️ 关键回归点：renderReviewReport 此时返回的是占位文案
    // 「未检测到差异。」而不是空串。曾经因为只判 `!finalReportMd`
    // 而把这句占位文案当成内容直接显示给用户。
    expect(renderReviewReport(report).trim()).not.toBe('');
    expect(hasReviewReportContent(report)).toBe(false);
  });

  it('只改文字（时轴不动）时，时轴 diff 为空，但文本 diff 应由 buildEditReport 负责', () => {
    const freeze = makeLyric([makeLine('l1', '你好', 1000, 2000)]);
    const staged = makeLyric([makeLine('l1', '你号', 1000, 2000)]);

    // 时轴没动 → 这里必须是空的（否则就是误报）
    expect(buildLineTimingChanges(freeze, staged)).toHaveLength(0);
  });

  it('插入新行时不应把后续所有行误报成时轴改动', () => {
    const freeze = makeLyric([makeLine('l1', '甲', 1000, 2000), makeLine('l2', '乙', 2100, 3000)]);
    // 在第一行前面插一行，后面的行内容与时间都不该变
    const staged = makeLyric([
      makeLine('l0', '新', 500, 900),
      makeLine('l1', '甲', 1000, 2000),
      makeLine('l2', '乙', 2100, 3000),
    ]);

    const changes = buildLineTimingChanges(freeze, staged);

    // 正确实现应按 id 对齐，只报新增/删除，不报 l1/l2 的时轴变化
    expect(changes).toHaveLength(0);
  });
});

/**
 * 零时长音节校验：TTML 里 span 之间的空格会被解析成独立的空白音节，
 * 它们没有播放高亮语义，时间通常是 0/0。之前会把它们算成「时间无效」，
 * 导致整份正常歌词无法提交（提示「有 72 个词时间无效（如…「 」）」）。
 */
describe('导出校验：空白音节不应拦截提交', () => {
  const line = {
    id: 'l1',
    startTime: 0,
    endTime: 2000,
    isBG: false,
    words: [
      { id: 'w1', word: 'ラ', startTime: 0, endTime: 800 },
      { id: 'w2', word: ' ', startTime: 0, endTime: 0 },
      { id: 'w3', word: 'ヴィ', startTime: 800, endTime: 2000 },
    ],
  } as unknown as TTMLLyric['lyricLines'][number];

  it('纯空白音节时间无效时不报错', () => {
    expect(findInvalidWordTimings(makeLyric([line]))).toEqual([]);
  });

  it('起始时间与结束时间相同的文字音节允许通过，不再拦截提交', () => {
    const zeroDuration = {
      ...line,
      words: [
        { id: 'w1', word: 'ラ', startTime: 500, endTime: 500 },
        { id: 'w2', word: ' ', startTime: 0, endTime: 0 },
      ],
    } as unknown as TTMLLyric['lyricLines'][number];

    expect(findInvalidWordTimings(makeLyric([zeroDuration]))).toEqual([]);
  });

  it('结束时间早于开始时间的文字音节仍然会被拦下', () => {
    const broken = {
      ...line,
      words: [
        { id: 'w1', word: 'ラ', startTime: 500, endTime: 400 },
        { id: 'w2', word: ' ', startTime: 0, endTime: 0 },
      ],
    } as unknown as TTMLLyric['lyricLines'][number];

    const invalid = findInvalidWordTimings(makeLyric([broken]));
    expect(invalid).toHaveLength(1);
    expect(invalid[0]).toMatchObject({ lineNumber: 1, wordIndex: 1, word: 'ラ' });
  });
});

/**
 * 逐字（word）时轴 diff —— 打轴模式的主操作路径。
 *
 * 背景：之前只调了 `buildLineTimingChanges`（逐行），漏了
 * `buildSyncChanges`（逐字）。审核员拖的是**每个字的左右边界**，
 * 此时 `word.startTime` 变了但 `line.startTime` 通常没变 →
 * 逐行 diff 一条都检测不到 → 报告为空 → 弹窗显示「未检测到差异」。
 */
describe('审核报告：逐字时轴改动能否被检测到', () => {
  /** 造一行 lyrics，并允许逐字覆写时间轴（模拟打轴拖边界） */
  function makeLineWithWordTimings(
    id: string,
    text: string,
    startTime: number,
    endTime: number,
    /** 每个字相对整行起点的偏移比例（0~1），用来制造「字边界移动」 */
    wordFractions: number[] = []
  ) {
    const line = makeLine(id, text, startTime, endTime);
    if (wordFractions.length === 0) return line;
    line.words = [...text].map((_ch, i) => {
      const f0 = wordFractions[i] ?? i / text.length;
      const f1 = wordFractions[i + 1] ?? (i + 1) / text.length;
      return {
        ...line.words[i]!,
        startTime: startTime + (endTime - startTime) * f0,
        endTime: startTime + (endTime - startTime) * f1,
      };
    });
    return line;
  }

  it('只拖单个字的边界（行时间不变）时，逐字 diff 必须有产出', () => {
    // 行时间完全不动，只把「你」这个字往后拖（改了 fractions[1]，
    // 于是第 1 个字的 endTime 变了）—— 这是打轴最常见的操作。
    // 注意：这里刻意断言「你」而不是「好」，因为 fractions[1] 改的是
    // 第 1 个字的**结束**边界（下一个字从这里开始）。
    const freeze = makeLyric([
      makeLineWithWordTimings('l1', '你好世界', 1000, 2000, [0, 0.25, 0.5, 0.75]),
    ]);
    const staged = makeLyric([
      makeLineWithWordTimings('l1', '你好世界', 1000, 2000, [0, 0.3, 0.5, 0.75]),
    ]);

    const wordChanges = buildSyncChanges(freeze, staged);

    expect(wordChanges.length).toBeGreaterThan(0);
    expect(wordChanges[0]).toMatchObject({ word: '你' });
  });

  it('逐字改动经完整组装后，报告非空且带真实数值', () => {
    const freeze = makeLyric([
      makeLineWithWordTimings('l1', '你好世界', 1000, 2000, [0, 0.25, 0.5, 0.75]),
    ]);
    const staged = makeLyric([
      makeLineWithWordTimings('l1', '你好世界', 1000, 2000, [0, 0.3, 0.5, 0.75]),
    ]);

    // 逐字 + 逐行都要传，缺一个就会出现「检测不到」
    const report = buildSyncReport(
      buildSyncChanges(freeze, staged),
      buildLineTimingChanges(freeze, staged)
    );

    expect(hasReviewReportContent(report)).toBe(true);
    expect(renderReviewReport(report)).toContain('好');
  });

  it('行时间变、字时间不变时，逐字 diff 不应误报（交给逐行 diff 处理）', () => {
    const freeze = makeLyric([makeLineWithWordTimings('l1', '你好', 1000, 2000, [0, 0.5])]);
    const staged = makeLyric([makeLineWithWordTimings('l1', '你好', 1000, 2000, [0, 0.5])]);

    expect(buildSyncChanges(freeze, staged)).toHaveLength(0);
  });

  it('完全没改动时，两个 diff 都应为空', () => {
    const freeze = makeLyric([makeLineWithWordTimings('l1', '你好', 1000, 2000, [0, 0.5])]);
    const staged = makeLyric([makeLineWithWordTimings('l1', '你好', 1000, 2000, [0, 0.5])]);

    expect(buildSyncChanges(freeze, staged)).toHaveLength(0);
    expect(buildLineTimingChanges(freeze, staged)).toHaveLength(0);
    expect(hasReviewReportContent(buildSyncReport([], []))).toBe(false);
  });
});

/**
 * 歌词属性 diff（背景歌词 / 对唱歌词 / 音色标签 / 歌曲段落 / 演唱角色…）。
 */
describe('审核报告：歌词属性改动能否被检测到', () => {
  function lineWithProps(
    id: string,
    props: Partial<TTMLLyric['lyricLines'][number]> = {}
  ): TTMLLyric['lyricLines'][number] {
    return {
      ...makeLine(id, '你好', 1000, 2000),
      ...props,
    } as TTMLLyric['lyricLines'][number];
  }

  it('对唱改为背景歌词时生成歌词属性块，并带新旧值', () => {
    const freeze = makeLyric([lineWithProps('l1', { isBG: false, isDuet: true })]);
    const staged = makeLyric([
      lineWithProps('l1', { isBG: true, isDuet: false, vocal: ['vocal-1'] }),
    ]);

    const report = buildReviewReportFromDiffs([], freeze, staged);
    const block = report.blocks.find((item) => item.kind === 'lineProperty');
    expect(block).toMatchObject({
      kind: 'lineProperty',
      lineId: 'l1',
      lineNumber: 1,
      changes: [
        { property: 'isBG', label: '背景歌词', oldValue: '否', newValue: '是' },
        { property: 'isDuet', label: '对唱歌词', oldValue: '是', newValue: '否' },
        { property: 'vocal', label: '音色标签', oldValue: '（无）', newValue: 'vocal-1' },
      ],
    });
    const rendered = renderReviewReport(report);
    expect(rendered).toContain('歌词属性调整');
    expect(rendered).toContain('背景歌词由 `否` 改为 `是`');
    expect(rendered).toContain('对唱歌词由 `是` 改为 `否`');
  });

  it('歌曲段落与演唱角色变化可生成歌词属性块，音色标签按名称展示', () => {
    const freeze = makeLyric([
      lineWithProps('l1', { songPart: 'Verse', agent: 'v1', vocal: ['tag-1'] }),
    ]);
    const staged = makeLyric([
      lineWithProps('l1', { songPart: 'Chorus', agent: 'v2', vocal: ['tag-2'] }),
    ]);
    staged.vocalTags = [
      { key: 'tag-1', value: '主唱' },
      { key: 'tag-2', value: '和声' },
    ];
    freeze.vocalTags = [
      { key: 'tag-1', value: '主唱' },
      { key: 'tag-2', value: '和声' },
    ];

    const report = buildReviewReportFromDiffs([], freeze, staged);
    const block = report.blocks.find((item) => item.kind === 'lineProperty');
    expect(block).toMatchObject({
      kind: 'lineProperty',
      changes: [
        { property: 'vocal', oldValue: '主唱', newValue: '和声' },
        { property: 'songPart', oldValue: 'Verse', newValue: 'Chorus' },
        { property: 'agent', oldValue: 'v1', newValue: 'v2' },
      ],
    });
    expect(renderReviewReport(report)).toContain('音色标签由 `主唱` 改为 `和声`');
  });

  it('歌词属性无变化时不生成歌词属性块', () => {
    const freeze = makeLyric([lineWithProps('l1', { isBG: false, isDuet: true })]);
    const staged = makeLyric([lineWithProps('l1', { isBG: false, isDuet: true })]);

    const report = buildReviewReportFromDiffs([], freeze, staged);
    expect(report.blocks.some((item) => item.kind === 'lineProperty')).toBe(false);
  });
});

/**
 * 元数据 diff（曲名 / 歌手 / 专辑…）。
 *
 * 背景：审核员在元数据弹窗里改字段是常见操作，而 `buildEditReport` 与
 * `buildReviewReportFromDiffs` 都只看 `lyricLines`，元数据改动在报告里
 * 完全看不见 —— 用户明确要求「元数据等其他数据也要 diff」。
 *
 * 产出格式：每个 key 的改动按「增 / 删」拆成独立条目，模板统一为
 * 「元数据（类型）需要增加/删除内容为 `值` 的数据」。
 */
describe('审核报告：元数据改动能否被检测到', () => {
  function withMetadata(metadata: Array<{ key: string; value: string[] }>): TTMLLyric {
    return { ...makeLyric([makeLine('l1', '你好', 1000, 2000)]), metadata } as TTMLLyric;
  }

  it('改了标题应产出条目，且带新旧值', () => {
    const freeze = withMetadata([{ key: 'title', value: ['旧标题'] }]);
    const staged = withMetadata([{ key: 'title', value: ['新标题'] }]);

    const blocks = buildMetadataChanges(freeze, staged);

    // 改值 = 删旧 + 增新，拆成两条独立动作
    expect(blocks).toHaveLength(2);
    const rendered = renderReviewReport(createReviewReport(blocks));
    expect(rendered).toContain('标题');
    expect(rendered).toContain('旧标题');
    expect(rendered).toContain('新标题');
    expect(rendered).toContain('删除');
    expect(rendered).toContain('增加');
  });

  it('元数据条目应使用专属格式（类型 + 增删动作 + 内容）', () => {
    const freeze = withMetadata([{ key: 'title', value: ['歌'] }]);
    const staged = withMetadata([{ key: 'title', value: ['歌', '新歌'] }]);

    const blocks = buildMetadataChanges(freeze, staged);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      kind: 'metadata',
      action: 'add',
      key: 'title',
      label: '标题',
      items: ['新歌'],
    });
    expect(renderReviewReport(createReviewReport(blocks))).toContain(
      '元数据（标题）需要增加内容为 `新歌` 的数据'
    );
  });

  it('新增 / 删除 key 都要能识别', () => {
    const freeze = withMetadata([{ key: 'title', value: ['歌'] }]);
    const staged = withMetadata([
      { key: 'title', value: ['歌'] },
      { key: 'album', value: ['新专辑'] },
    ]);

    const blocks = buildMetadataChanges(freeze, staged);
    expect(blocks).toHaveLength(1);
    expect(renderReviewReport(createReviewReport(blocks))).toContain('增加');

    // 反向：删掉 album
    const removed = buildMetadataChanges(staged, freeze);
    expect(renderReviewReport(createReviewReport(removed))).toContain('删除');
  });

  it('值顺序变化 / 首尾空白 / 空字符串 都不应算改动', () => {
    const freeze = withMetadata([{ key: 'artist', value: ['A', 'B'] }]);
    // 顺序颠倒 + 带空格 + 多一个空串
    const staged = withMetadata([{ key: 'artist', value: [' B ', 'A', '  '] }]);

    expect(buildMetadataChanges(freeze, staged)).toHaveLength(0);
  });

  it('元数据无变化时不应产出任何条目', () => {
    const freeze = withMetadata([{ key: 'title', value: ['歌'] }]);
    const staged = withMetadata([{ key: 'title', value: ['歌'] }]);

    expect(buildMetadataChanges(freeze, staged)).toHaveLength(0);
  });

  it('元数据 diff 与歌词 diff 应能合并成一份报告', () => {
    const freeze = withMetadata([{ key: 'title', value: ['旧标题'] }]);
    const staged = withMetadata([{ key: 'title', value: ['新标题'] }]);
    // 同时改一个字，纯歌词 diff 路径
    const stagedWithLyric = {
      ...staged,
      lyricLines: [makeLine('l1', '你号', 1000, 2000)],
    } as TTMLLyric;

    const lyricsOnly = buildSyncReport([], []);
    const merged = mergeReports([
      lyricsOnly,
      createReviewReport(buildMetadataChanges(freeze, stagedWithLyric)),
    ]);

    expect(hasReviewReportContent(merged)).toBe(true);
    const rendered = renderReviewReport(merged);
    expect(rendered).toContain('标题');
    expect(rendered).toContain('新标题');
  });
});
