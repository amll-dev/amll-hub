import { atom } from 'jotai';
import { lyricLinesAtom } from '$/states/main.ts';
import type { LyricLine, LyricWord } from '$/types/ttml';

export interface WordSegment extends LyricWord {
  type: 'word';
  isRuby?: boolean;
  parentId?: string;
  rubyIndex?: number;
  /** endTime <= startTime：频谱里渲染为可点击的细线，导出前会被拦截 */
  isInvalidTiming?: boolean;
}

export interface GapSegment {
  type: 'gap';
  id: string;
  startTime: number;
  endTime: number;
}

export type ProcessedSegment = WordSegment | GapSegment;

export interface ProcessedLyricLine extends Omit<LyricLine, 'words'> {
  segments: ProcessedSegment[];
}

export function processSingleLine(line: LyricLine): ProcessedLyricLine {
  const segments: ProcessedSegment[] = [];

  const rawWordSegments: WordSegment[] = line.words.flatMap((word): WordSegment[] => {
    if (word.ruby && word.ruby.length > 0) {
      return word.ruby.map((rubyWord, index) => ({
        type: 'word' as const,
        id: `${word.id}-ruby-${index}`,
        word: rubyWord.word,
        startTime: rubyWord.startTime,
        endTime: rubyWord.endTime,
        obscene: word.obscene,
        emptyBeat: word.emptyBeat,
        romanWord: '',
        isRuby: true,
        parentId: word.id,
        rubyIndex: index,
      }));
    }
    return [
      {
        ...word,
        type: 'word' as const,
      },
    ];
  });

  // 不静默过滤零时长词：保留并打上标记，频谱里渲染成可点击细线，
  // 导出时由 buildEditorTtml 拦截，避免「文件里有、界面看不见」。
  const validWords = rawWordSegments
    .map((w) => (w.endTime <= w.startTime ? { ...w, isInvalidTiming: true } : w))
    .sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);

  let cursor = line.startTime;

  for (const word of validWords) {
    if (word.startTime > cursor) {
      segments.push({
        type: 'gap',
        id: `${line.id}-gap-${cursor}`,
        startTime: cursor,
        endTime: word.startTime,
      });
    }

    segments.push({ ...word, type: 'word' });

    cursor = Math.max(cursor, word.endTime);
  }

  if (line.endTime > cursor) {
    segments.push({
      type: 'gap',
      id: `${line.id}-gap-end`,
      startTime: cursor,
      endTime: line.endTime,
    });
  }

  return {
    ...line,
    segments: segments,
  };
}

function createProcessedLyricLines(dirtyLines: LyricLine[]): ProcessedLyricLine[] {
  return dirtyLines.map(processSingleLine);
}

export const processedLyricLinesAtom = atom<ProcessedLyricLine[]>((get) => {
  const { lyricLines } = get(lyricLinesAtom);
  if (!lyricLines) return [];
  return createProcessedLyricLines(lyricLines);
});
