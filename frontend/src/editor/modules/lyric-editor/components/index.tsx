/*
 * Copyright 2023-2025 Steve Xiao (stevexmh@qq.com) and contributors.
 *
 * 本源代码文件是属于 AMLL TTML Tool 项目的一部分。
 * This source code file is a part of AMLL TTML Tool project.
 * 本项目的源代码的使用受到 GNU GENERAL PUBLIC LICENSE version 3 许可证的约束，具体可以参阅以下链接。
 * Use of this source code is governed by the GNU GPLv3 license that can be found through the following link.
 *
 * https://github.com/amll-dev/amll-ttml-tool/blob/main/LICENSE
 */

import { LayoutGroup } from 'framer-motion';
import { atom, useAtomValue, useSetAtom, useStore } from 'jotai';
import { splitAtom } from 'jotai/utils';
import { useSetImmerAtom } from 'jotai-immer';
import { focusAtom } from 'jotai-optics';
import { type FC, forwardRef, useCallback, useEffect, useMemo, useRef } from 'react';
import { ViewportList, type ViewportListRef } from 'react-viewport-list';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { useFileOpener } from '$/hooks/useFileOpener.ts';
import { audioEngine } from '$/modules/audio/audio-engine.ts';
import { useLyricListDrag } from '$/modules/lyric-drag/useLyricListDrag';
import {
  locateActionAtom,
  lyricLinesAtom,
  selectedLinesAtom,
  ToolMode,
  toolModeAtom,
} from '$/states/main.ts';
import { outlineJumpActionAtom } from '$/states/sidebar.ts';
import {
  playbackCurrentTimeAtom,
  playbackHighlightedLineIdAtom,
  playbackLocatedLineIndexAtom,
} from '../utils/playback-locate';
import { type LyricLine, newLyricLine } from '$/types/ttml.ts';
import { createLogger } from '$/utils/logger.ts';
import styles from './index.module.css';
import { LyricLineView } from './lyric-line-view';

const lyricLinesViewLogger = createLogger('LyricLinesView');

const lyricLinesOnlyAtom = splitAtom(focusAtom(lyricLinesAtom, (o) => o.prop('lyricLines')));

const findCurrentLineIndex = (lines: LyricLine[], currentTime: number) => {
  const scan = (predicate?: (line: LyricLine) => boolean) => {
    let previousIndex = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (predicate && !predicate(line)) continue;
      if (line.endTime <= line.startTime) continue;
      if (currentTime < line.startTime) {
        return previousIndex !== -1 ? previousIndex : i;
      }
      if (currentTime >= line.startTime && currentTime <= line.endTime) {
        return i;
      }
      previousIndex = i;
    }
    return previousIndex;
  };

  const mainIndex = scan((line) => !line.isBG);
  if (mainIndex !== -1) return mainIndex;
  return scan();
};

export const LyricLinesView: FC = forwardRef<HTMLDivElement>((_props, ref) => {
  const editLyric = useAtomValue(lyricLinesOnlyAtom);
  const editLyricLines = useSetImmerAtom(lyricLinesAtom);
  // 行内容由 lyricLinesOnlyAtom 逐行提供；这里只在事件回调里按需读取整树，
  // 避免组件订阅 lyricLinesAtom 后每次击键都重渲染整个列表容器
  const store = useStore();
  const viewRef = useRef<ViewportListRef>(null);
  const viewElRef = useRef<HTMLDivElement>(null);
  const toolMode = useAtomValue(toolModeAtom);
  const playbackLocatedLineIndex = useAtomValue(playbackLocatedLineIndexAtom);
  const playbackHighlightedLineId = useAtomValue(playbackHighlightedLineIdAtom);
  const setPlaybackCurrentTime = useSetAtom(playbackCurrentTimeAtom);
  const { openFile } = useFileOpener();

  const handlePasteTTML = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return;
      const file = new File([text], 'lyric.ttml', {
        type: 'application/xml',
      });
      openFile(file, 'ttml');
    } catch (e) {
      lyricLinesViewLogger.error('读取剪贴板失败', e);
    }
  }, [openFile]);

  const handleNewLine = useCallback(() => {
    editLyricLines((state) => {
      state.lyricLines.push(newLyricLine());
    });
  }, [editLyricLines]);

  const scrollToIndexAtom = useMemo(
    () =>
      atom((get) => {
        if (toolMode !== ToolMode.Sync) return;
        const selectedLines = get(selectedLinesAtom);
        let scrollToIndex = Number.NaN;
        let i = 0;
        for (const lineAtom of editLyric) {
          const line = get(lineAtom);
          if (selectedLines.has(line.id)) {
            scrollToIndex = i;
            break;
          }

          i++;
        }
        if (Number.isNaN(scrollToIndex)) return;
        return scrollToIndex;
      }),
    [editLyric, toolMode]
  );
  const scrollToIndex = useAtomValue(scrollToIndexAtom);

  const scrollToLineIndex = useCallback((index: number) => {
    const viewEl = viewElRef.current;
    if (!viewEl) return;
    const viewContainerEl = viewEl.parentElement;
    if (!viewContainerEl) return;
    viewRef.current?.scrollToIndex({
      index,
      offset: viewContainerEl.clientHeight / -2 + 50,
    });
  }, []);

  useEffect(() => {
    if (scrollToIndex === undefined) return;
    scrollToLineIndex(scrollToIndex);
  }, [scrollToIndex, scrollToLineIndex]);

  useEffect(() => {
    if (playbackLocatedLineIndex === undefined) return;
    scrollToLineIndex(playbackLocatedLineIndex);
  }, [playbackLocatedLineIndex, scrollToLineIndex]);

  useEffect(() => {
    const updatePlaybackCurrentTime = (timeInSeconds: number) => {
      setPlaybackCurrentTime(timeInSeconds * 1000);
    };

    updatePlaybackCurrentTime(audioEngine.musicCurrentTime);
    audioEngine.onTimeUpdate(updatePlaybackCurrentTime);
    return () => audioEngine.offTimeUpdate(updatePlaybackCurrentTime);
  }, [setPlaybackCurrentTime]);

  const setSelectedLines = useSetAtom(selectedLinesAtom);

  const handleLocate = useCallback(() => {
    const currentTime = audioEngine.musicCurrentTime * 1000;
    const lines = store.get(lyricLinesAtom).lyricLines;
    const index = findCurrentLineIndex(lines, currentTime);
    if (index === -1) return;
    scrollToLineIndex(index);
    const targetLine = lines[index];
    if (targetLine) {
      setSelectedLines(new Set([targetLine.id]));
    }
  }, [store, scrollToLineIndex, setSelectedLines]);

  const locateAction = useAtomValue(locateActionAtom);
  useEffect(() => {
    if (locateAction > 0) {
      handleLocate();
    }
  }, [locateAction, handleLocate]);

  const jumpAction = useAtomValue(outlineJumpActionAtom);
  useEffect(() => {
    if (!jumpAction) return;
    const annotationLinePrefix = '__annotation_line__:';
    if (jumpAction.id.startsWith(annotationLinePrefix)) {
      const lineIndex = Number.parseInt(jumpAction.id.slice(annotationLinePrefix.length), 10);
      if (Number.isFinite(lineIndex) && lineIndex >= 0) {
        scrollToLineIndex(lineIndex);
      }
      return;
    }
    const targetIndex = store
      .get(lyricLinesAtom)
      .lyricLines.findIndex((l) => l.id === jumpAction.id);
    if (targetIndex !== -1) {
      scrollToLineIndex(targetIndex);
    }
  }, [jumpAction, store, scrollToLineIndex]);

  const { onPointerDown } = useLyricListDrag({
    containerRef: viewElRef,
    source: 'main',
    disableDrag: toolMode !== ToolMode.Edit,
  });

  const innerView =
    editLyric.length === 0 ? (
      <div
        className="flex h-full w-full flex-1 flex-col items-center justify-center gap-2"
        ref={ref}
      >
        <span className="text-ink-3">没有歌词行</span>
        <span className="text-ink-3">在顶部面板中添加新歌词行或从菜单栏打开 / 导入已有歌词</span>
      </div>
    ) : (
      <div className={`h-full w-full flex-1 ${styles.lyricLinesWrapper}`}>
        <div
          className="flex-1"
          style={{
            paddingTop: toolMode === ToolMode.Sync ? '20vh' : undefined,
            // 底部悬浮播放条的高度（编辑器写入的 CSS 变量），让歌词能滚到玻璃条下面
            paddingBottom: `calc(${
              toolMode === ToolMode.Sync ? '20vh' : '0px'
            } + var(--editor-bottom-inset, 0px))`,
            maxHeight: '100%',
            overflowY: 'auto',
            position: 'relative',
          }}
          ref={viewElRef}
        >
          <LayoutGroup id="lyric-playback-line-highlight">
            <div className={styles.dropIndicator} />
            <ViewportList overscan={10} items={editLyric} ref={viewRef} viewportRef={viewElRef}>
              {(lineAtom, i) => (
                <LyricLineView
                  // 行在虚拟列表里的位置就是身份；用 atom.toString() 只是实现细节
                  key={i}
                  lineAtom={lineAtom}
                  lineIndex={i}
                  playbackHighlightedLineId={playbackHighlightedLineId}
                  onPointerDown={onPointerDown}
                />
              )}
            </ViewportList>
          </LayoutGroup>
        </div>
      </div>
    );

  return (
    <ContextMenu>
      <ContextMenuTrigger
        className="flex min-h-0 w-full flex-1 flex-col"
        style={{ height: '100%' }}
      >
        {innerView}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={handlePasteTTML}>粘贴 TTML</ContextMenuItem>
        <ContextMenuItem onSelect={handleNewLine}>新建行</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});

export default LyricLinesView;
