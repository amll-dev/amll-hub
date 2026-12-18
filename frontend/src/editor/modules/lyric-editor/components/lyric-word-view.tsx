/*
 * Copyright 2023-2026 Steve Xiao (stevexmh@qq.com) and contributors.
 *
 * 本源代码文件是属于 AMLL TTML Tool 项目的一部分。
 * This source code file is a part of AMLL TTML Tool project.
 * 本项目的源代码的使用受到 GNU GENERAL PUBLIC LICENSE version 3 许可证的约束，具体可以参阅以下链接。
 * Use of this source code is governed by the GNU GPLv3 license that can be found through the following link.
 *
 * https://github.com/amll-dev/amll-ttml-tool/blob/main/LICENSE
 */

import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Columns2,
  ListChecks,
  Scissors,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { type Atom, atom, useAtomValue, useSetAtom, useStore } from 'jotai';
import { useSetImmerAtom } from 'jotai-immer';
import {
  type ComponentPropsWithoutRef,
  type FC,
  memo,
  type PointerEvent as ReactPointerEvent,
  type PropsWithChildren,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LyricLineMenu } from '$/components/Menus/lyric-line-menu.tsx';
import { audioEngine } from '$/modules/audio/audio-engine.ts';
import {
  displayRomanizationInSyncAtom,
  highlightActiveWordAtom,
  highlightErrorsAtom,
  LayoutMode,
  layoutModeAtom,
  showTimestampsAtom,
} from '$/modules/settings/states/index.ts';
import { visualizeTimestampUpdateAtom } from '$/modules/settings/states/sync.ts';
import { splitWordDialogAtom } from '$/states/dialogs.ts';
import {
  editingWordStateAtom,
  lyricLinesAtom,
  selectedLinesAtom,
  selectedWordsAtom,
  showEndTimeAsDurationAtom,
  ToolMode,
  toolModeAtom,
} from '$/states/main.ts';
import { type LyricLine, type LyricWord, newLyricWord } from '$/types/ttml.ts';
import { formatDurationMs, msToTimestamp, parseTimespan } from '@/lib/format';
import { containsRadicalChar } from '$/utils/detect-radical.ts';
import {
  cancelRadixLongPress,
  hapticFeedback,
  LONG_PRESS_MOVE_TOLERANCE,
  LONG_PRESS_MS,
  openContextMenuAt,
} from '$/utils/touch.ts';
import { normalizeLineTime } from '../utils/normalize-line-time.ts';
import { buildRubySelectionId } from '../utils/lyric-states.ts';
import styles from './index.module.css';
import { LyricWordMenu } from './lyric-word-menu';
import { RubyEditor } from '../tools/RubyEditor.tsx';

const isDraggingAtom = atom(false);

const useWordBlank = (word: string) =>
  useMemo(() => word.length === 0 || (word.length > 0 && word.trim().length === 0), [word]);

const parseRubyShortcut = (value: string) => {
  if (value.endsWith('|')) {
    return {
      word: value.slice(0, -1),
      enableRuby: true,
    };
  }
  return {
    word: value,
    enableRuby: false,
  };
};

const getDisplayWordText = (
  word: string,
  isWordBlank: boolean,
  romanWord?: string,
  displayRomanizationInSync?: boolean
) => {
  if (displayRomanizationInSync && romanWord && romanWord.trim() !== '') return romanWord;
  if (word === '') return '空白';
  if (isWordBlank) return `空格 x${word.length}`;
  return word;
};

type LyricWordViewEditProps = {
  wordAtom: Atom<LyricWord>;
  wordIndex: number;
  line: LyricLine;
  lineIndex: number;
};

const LyricWordViewEditSpan = ({
  wordAtom,
  wordIndex,
  line,
  lineIndex,
  className,
  children,
  onDoubleClick,
}: PropsWithChildren<
  LyricWordViewEditProps & {
    className?: string;
    onDoubleClick?: () => void;
  }
>) => {
  const word = useAtomValue(wordAtom);
  const store = useStore();
  const editLyricLines = useSetImmerAtom(lyricLinesAtom);
  const setSelectedLines = useSetImmerAtom(selectedLinesAtom);
  const isWordSelectedAtom = useMemo(
    () => atom((get) => get(selectedWordsAtom).has(get(wordAtom).id)),
    [wordAtom]
  );
  const isWordSelected = useAtomValue(isWordSelectedAtom);
  const setSelectedWords = useSetImmerAtom(selectedWordsAtom);
  const toolMode = useAtomValue(toolModeAtom);
  const blockDragRef = useRef(false);

  const touchDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    timer: number | null;
    active: boolean;
    dragging: boolean;
    cancelled: boolean;
    abort: AbortController | null;
  } | null>(null);
  const dropTargetRef = useRef<{
    el: HTMLElement;
    lineId: string;
    wordId: string;
    insertRight: boolean;
  } | null>(null);
  const lastTapRef = useRef<{ time: number; wordId: string } | null>(null);
  // 触控长按/拖动结束后浏览器仍可能补发 click/dblclick，短暂屏蔽避免重置选中集
  const suppressClickUntilRef = useRef(0);

  function onWordSelect(evt: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    if (evt.ctrlKey || evt.metaKey) {
      setSelectedWords((v) => {
        if (v.has(word.id)) {
          v.delete(word.id);
        } else {
          v.add(word.id);
        }
      });
    } else if (evt.shiftKey) {
      setSelectedWords((v) => {
        if (v.size > 0) {
          let minBoundry = Number.NaN;
          let maxBoundry = Number.NaN;
          line.words.forEach((word, i) => {
            if (v.has(word.id)) {
              if (Number.isNaN(minBoundry)) minBoundry = i;
              if (Number.isNaN(maxBoundry)) maxBoundry = i;

              minBoundry = Math.min(minBoundry, i, wordIndex);
              maxBoundry = Math.max(maxBoundry, i, wordIndex);
            }
          });
          for (let i = minBoundry; i <= maxBoundry; i++) {
            const w = line.words[i];
            if (w) v.add(w.id);
          }
        } else {
          v.add(word.id);
        }
      });
    } else {
      setSelectedLines((state) => {
        if (!state.has(line.id) || state.size !== 1) {
          state.clear();
          state.add(line.id);
        }
      });
      setSelectedWords((state) => {
        if (!state.has(word.id) || state.size !== 1) {
          state.clear();
          state.add(word.id);
        }
      });
    }
  }

  const performWordDrop = useCallback(
    (targetLineId: string, targetWordId: string, insertRight: boolean, isCopyingWords: boolean) => {
      // 只在拖拽发生时读一次选中集，不为此订阅整个 selectedWordsAtom：
      // 逐字组件数量与歌词字数成正比，全量订阅会让每次选词都重渲染所有字。
      const selectedWords = store.get(selectedWordsAtom);

      editLyricLines((state) => {
        let collectedWords: LyricWord[] = [];
        for (const line of state.lyricLines) {
          const words = line.words.filter((w) => selectedWords.has(w.id));
          collectedWords.push(...words);
          if (!isCopyingWords) {
            const firstWord = line.words[0];
            const lastWord = line.words[line.words.length - 1];
            const deletedAtBounds =
              !!firstWord &&
              !!lastWord &&
              (selectedWords.has(firstWord.id) || selectedWords.has(lastWord.id));
            line.words = line.words.filter((w) => !selectedWords.has(w.id));
            if (deletedAtBounds) normalizeLineTime(line);
          }
        }
        const targetLine = state.lyricLines.find(({ id }) => id === targetLineId);
        if (!targetLine) throw new Error('Target line not found');
        const targetIndex = targetLine.words.findIndex((w) => w.id === targetWordId);
        if (targetIndex < 0) throw new Error('Target word not found');
        if (isCopyingWords) {
          collectedWords = collectedWords.map((w) => ({
            ...w,
            id: newLyricWord().id,
          }));
          setSelectedWords((v) => {
            v.clear();
            for (const w of collectedWords) {
              v.add(w.id);
            }
          });
        }
        const insertPosition = targetIndex + (insertRight ? 1 : 0);
        const insertedAtBounds = insertPosition === 0 || insertPosition === targetLine.words.length;
        targetLine.words.splice(insertPosition, 0, ...collectedWords);
        if (insertedAtBounds) normalizeLineTime(targetLine);
      });
    },
    [editLyricLines, store, setSelectedWords]
  );

  const clearTouchGhost = useCallback(() => {
    store.set(isDraggingAtom, false);
    document.documentElement.style.removeProperty('--drag-ghost-opacity');
    document.documentElement.style.removeProperty('--drag-ghost-x');
    document.documentElement.style.removeProperty('--drag-ghost-y');
  }, [store]);

  // 卸载时清理触控拖拽残留的全局状态
  useEffect(
    () => () => {
      const state = touchDragRef.current;
      if (state) {
        if (state.timer !== null) window.clearTimeout(state.timer);
        state.abort?.abort();
      }
      touchDragRef.current = null;
      const target = dropTargetRef.current;
      if (target) {
        target.el.classList.remove(styles.dropLeft!);
        target.el.classList.remove(styles.dropRight!);
        dropTargetRef.current = null;
      }
      document.documentElement.style.removeProperty('--drag-ghost-opacity');
      document.documentElement.style.removeProperty('--drag-ghost-x');
      document.documentElement.style.removeProperty('--drag-ghost-y');
    },
    []
  );

  /**
   * 触控单词拖拽：长按后移动拖动所选单词，长按后原地松手弹右键菜单，
   * 轻点选中，短时间内连点两次进入文本编辑。
   */
  const handleTouchPointerDown = (evt: ReactPointerEvent<HTMLSpanElement>) => {
    if (evt.pointerType === 'mouse') return;
    if (toolMode !== ToolMode.Edit) return;
    const target = evt.target as HTMLElement | null;
    if (target?.closest("input, textarea, button, select, a, [contenteditable='true']")) return;

    // 不让歌词行的长按拖拽逻辑接管
    evt.stopPropagation();

    // 处理上一次未正常结束的触控拖拽
    const existing = touchDragRef.current;
    if (existing) {
      if (existing.timer !== null) window.clearTimeout(existing.timer);
      existing.abort?.abort();
      touchDragRef.current = null;
      const prevDrop = dropTargetRef.current;
      if (prevDrop) {
        prevDrop.el.classList.remove(styles.dropLeft!);
        prevDrop.el.classList.remove(styles.dropRight!);
        dropTargetRef.current = null;
      }
      clearTouchGhost();
    }

    const span = evt.currentTarget;
    const abort = new AbortController();
    const { signal } = abort;
    const state = {
      pointerId: evt.pointerId,
      startX: evt.clientX,
      startY: evt.clientY,
      timer: null as number | null,
      active: false,
      dragging: false,
      cancelled: false,
      abort,
    };
    touchDragRef.current = state;

    const finish = (upEvent: PointerEvent | null, cancelled: boolean) => {
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
        state.timer = null;
      }
      state.abort?.abort();
      const drop = dropTargetRef.current;
      if (drop) {
        drop.el.classList.remove(styles.dropLeft!);
        drop.el.classList.remove(styles.dropRight!);
        dropTargetRef.current = null;
      }

      if (state.dragging) {
        suppressClickUntilRef.current = performance.now() + 500;
        clearTouchGhost();
        if (!cancelled && drop && drop.lineId && drop.wordId) {
          performWordDrop(drop.lineId, drop.wordId, drop.insertRight, false);
        }
      } else if (state.active && !cancelled && upEvent) {
        suppressClickUntilRef.current = performance.now() + 500;
        openContextMenuAt(span, upEvent.clientX, upEvent.clientY);
      } else if (!state.active && !state.cancelled && !cancelled && upEvent) {
        const now = performance.now();
        const last = lastTapRef.current;
        if (last && last.wordId === word.id && now - last.time < 350) {
          lastTapRef.current = null;
          onDoubleClick?.();
        } else {
          lastTapRef.current = { time: now, wordId: word.id };
          onWordSelect(upEvent);
        }
      }
      if (touchDragRef.current === state) {
        touchDragRef.current = null;
      }
    };

    const handleMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== state.pointerId) return;
      const dx = moveEvent.clientX - state.startX;
      const dy = moveEvent.clientY - state.startY;
      const dist = Math.hypot(dx, dy);

      if (!state.active) {
        if (dist > LONG_PRESS_MOVE_TOLERANCE) {
          state.cancelled = true;
          if (state.timer !== null) {
            window.clearTimeout(state.timer);
            state.timer = null;
          }
        }
        return;
      }

      if (!state.dragging && dist > 4) {
        state.dragging = true;
        if (!isWordSelected) onWordSelect(moveEvent);
        store.set(isDraggingAtom, true);
        document.documentElement.style.setProperty('--drag-ghost-opacity', '1');
        hapticFeedback(10);
      }
      if (!state.dragging) return;

      document.documentElement.style.setProperty('--drag-ghost-x', `${moveEvent.clientX}px`);
      document.documentElement.style.setProperty('--drag-ghost-y', `${moveEvent.clientY}px`);

      const elUnder = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
      const targetSpan = elUnder?.closest<HTMLElement>('[data-word-id][data-line-id]');
      const selected = store.get(selectedWordsAtom);

      const prev = dropTargetRef.current;
      if (prev && prev.el !== targetSpan) {
        prev.el.classList.remove(styles.dropLeft!);
        prev.el.classList.remove(styles.dropRight!);
        dropTargetRef.current = null;
      }

      if (!targetSpan || selected.has(targetSpan.dataset.wordId ?? '')) return;

      const rect = targetSpan.getBoundingClientRect();
      const insertRight = moveEvent.clientX > rect.left + rect.width / 2;
      targetSpan.classList.toggle(styles.dropLeft!, !insertRight);
      targetSpan.classList.toggle(styles.dropRight!, insertRight);
      dropTargetRef.current = {
        el: targetSpan,
        lineId: targetSpan.dataset.lineId ?? '',
        wordId: targetSpan.dataset.wordId ?? '',
        insertRight,
      };
    };

    window.addEventListener('pointermove', handleMove, { signal });
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId === state.pointerId) finish(e, false);
      },
      { signal }
    );
    window.addEventListener(
      'pointercancel',
      (e) => {
        if (e.pointerId === state.pointerId) finish(null, true);
      },
      { signal }
    );
    // 长按激活后阻止页面滚动
    window.addEventListener(
      'touchmove',
      (e) => {
        if (state.active && e.cancelable) e.preventDefault();
      },
      { capture: true, passive: false, signal }
    );

    state.timer = window.setTimeout(() => {
      if (touchDragRef.current !== state || state.cancelled) return;
      state.timer = null;
      state.active = true;
      hapticFeedback(15);
      // 清掉 Radix ContextMenu 自带的 700ms 长按定时器，避免拖动中途弹出菜单
      cancelRadixLongPress(span, state.pointerId, state.startX, state.startY);
    }, LONG_PRESS_MS);
  };

  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) return;
        if (isWordSelected) return;
        setSelectedWords((state) => {
          state.clear();
          state.add(word.id);
        });
        setSelectedLines((state) => {
          state.clear();
          state.add(line.id);
        });
      }}
    >
      <ContextMenuTrigger>
        <span
          draggable={toolMode === ToolMode.Edit}
          data-word-id={word.id}
          data-line-id={line.id}
          onPointerDown={(evt) => {
            const target = evt.target as HTMLElement | null;
            blockDragRef.current =
              target?.tagName === 'INPUT' ||
              !!target?.closest("input, textarea, button, select, a, [contenteditable='true']");
            handleTouchPointerDown(evt);
          }}
          onPointerUp={() => {
            blockDragRef.current = false;
          }}
          onPointerCancel={() => {
            blockDragRef.current = false;
          }}
          onDragStart={(evt) => {
            if (blockDragRef.current) {
              blockDragRef.current = false;
              evt.preventDefault();
              evt.stopPropagation();
              return;
            }
            if (!isWordSelected) onWordSelect(evt);
            evt.dataTransfer.effectAllowed = 'copyMove';
            evt.dataTransfer.dropEffect = 'move';
            store.set(isDraggingAtom, true);
            evt.stopPropagation();
          }}
          onDragEnd={() => {
            store.set(isDraggingAtom, false);
            blockDragRef.current = false;
          }}
          onDragOver={(evt) => {
            if (!store.get(isDraggingAtom)) return;
            if (isWordSelected) return;
            evt.preventDefault();
            evt.dataTransfer.dropEffect = 'move';
            const rect = evt.currentTarget.getBoundingClientRect();
            const innerX = evt.clientX - rect.left;
            if (innerX < rect.width / 2) {
              evt.currentTarget.classList.add(styles.dropLeft!);
              evt.currentTarget.classList.remove(styles.dropRight!);
            } else {
              evt.currentTarget.classList.remove(styles.dropLeft!);
              evt.currentTarget.classList.add(styles.dropRight!);
            }
            const isCopyingWords = evt.ctrlKey || evt.metaKey;
            evt.dataTransfer.dropEffect = isCopyingWords ? 'copy' : 'move';
          }}
          onDrop={(evt) => {
            evt.currentTarget.classList.remove(styles.dropLeft!);
            evt.currentTarget.classList.remove(styles.dropRight!);
            if (!store.get(isDraggingAtom)) return;
            if (isWordSelected) return;

            const rect = evt.currentTarget.getBoundingClientRect();
            const innerX = evt.clientX - rect.left;
            const insertRight = innerX > rect.width / 2;

            const isCopyingWords = evt.ctrlKey || evt.metaKey;
            performWordDrop(line.id, word.id, insertRight, isCopyingWords);
          }}
          onDragLeave={(evt) => {
            evt.currentTarget.classList.remove(styles.dropLeft!);
            evt.currentTarget.classList.remove(styles.dropRight!);
          }}
          className={className}
          onDoubleClick={() => {
            if (performance.now() < suppressClickUntilRef.current) return;
            onDoubleClick?.();
          }}
          onClick={(evt) => {
            evt.stopPropagation();
            evt.preventDefault();
            if (performance.now() < suppressClickUntilRef.current) return;
            onWordSelect(evt);
          }}
        >
          {children}
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <LyricWordMenu wordAtom={wordAtom} wordIndex={wordIndex} lineIndex={lineIndex} />
        <LyricLineMenu lineIndex={lineIndex} />
      </ContextMenuContent>
    </ContextMenu>
  );
};

function WordEditField<F extends keyof LyricWord, V extends LyricWord[F]>({
  wordAtom,
  fieldName,
  formatter,
  parser,
  // textFieldStyle,
  leadingIcon,
  ...other
}: {
  wordAtom: Atom<LyricWord>;
  fieldName: F;
  formatter: (v: V) => string;
  parser: (v: string) => V;
  textFieldStyle?: React.CSSProperties;
  leadingIcon?: React.ReactNode;
} & ComponentPropsWithoutRef<'input'>) {
  const [fieldInput, setFieldInput] = useState<string | undefined>(undefined);
  const [fieldPlaceholder, setFieldPlaceholder] = useState<string>('');

  const editLyricLines = useSetImmerAtom(lyricLinesAtom);

  const currentValueAtom = useMemo(
    () =>
      atom((get) => {
        const word = get(wordAtom);
        return formatter(word[fieldName] as V);
      }),
    [fieldName, wordAtom, formatter]
  );
  const currentValue = useAtomValue(currentValueAtom);
  const store = useStore();

  const onInputFinished = useCallback(
    (rawValue: string) => {
      try {
        const thisWord = store.get(wordAtom);
        const { word: inputWord, enableRuby } =
          fieldName === 'word'
            ? parseRubyShortcut(rawValue)
            : { word: rawValue, enableRuby: false };
        const value =
          fieldName === 'word' ? (inputWord as unknown as V) : parser(inputWord as string);
        editLyricLines((state) => {
          for (const line of state.lyricLines) {
            for (const word of line.words) {
              if (thisWord.id === word.id) {
                word[fieldName] = value;
                if (fieldName === 'word' && enableRuby && !word.ruby) {
                  word.ruby = [];
                }
                break;
              }
            }
          }
          return state;
        });
      } catch {
        if (typeof currentValue === 'string') setFieldInput(currentValue);
      }
    },
    [wordAtom, store, editLyricLines, currentValue, fieldName, parser]
  );

  useLayoutEffect(() => {
    setFieldInput(currentValue);
    setFieldPlaceholder('');
  }, [currentValue]);

  return (
    <div className="relative flex min-w-0 items-center">
      {leadingIcon && (
        <span className="pointer-events-none absolute left-1.5 flex items-center text-ink-3 [&_svg]:size-3.5">
          {leadingIcon}
        </span>
      )}
      <Input
        value={fieldInput ?? ''}
        placeholder={fieldPlaceholder}
        disabled={fieldInput === undefined}
        onChange={(evt) => setFieldInput(evt.currentTarget.value)}
        onKeyDown={(evt) => {
          if (evt.key !== 'Enter') return;
          onInputFinished(evt.currentTarget.value);
        }}
        onBlur={(evt) => {
          if (evt.currentTarget.value === currentValue) return;
          onInputFinished(evt.currentTarget.value);
        }}
        className={cn('h-7 text-xs', leadingIcon && 'pl-6')}
        {...other}
      />
    </div>
  );
}

const LyricWordViewEditAdvance = ({
  wordAtom,
  wordIndex,
  line,
  lineIndex,
}: LyricWordViewEditProps) => {
  const store = useStore();
  const editLyricLines = useSetImmerAtom(lyricLinesAtom);
  const setOpenSplitWordDialog = useSetAtom(splitWordDialogAtom);
  const setSplitState = useSetAtom(editingWordStateAtom);
  const currentWord = useAtomValue(wordAtom);
  const toolMode = useAtomValue(toolModeAtom);
  const isWordSelectedAtom = useMemo(
    () => atom((get) => get(selectedWordsAtom).has(get(wordAtom).id)),
    [wordAtom]
  );
  const isWordSelected = useAtomValue(isWordSelectedAtom);

  const isWordBlank = useWordBlank(currentWord.word);
  const showRubyEditor = useMemo(() => currentWord.ruby !== undefined, [currentWord.ruby]);

  const hasError = useMemo(
    () => currentWord.startTime > currentWord.endTime,
    [currentWord.startTime, currentWord.endTime]
  );

  const hasRadical = useMemo(() => containsRadicalChar(currentWord.word), [currentWord.word]);

  const className = useMemo(
    () =>
      cn(
        styles.lyricWord,
        styles.edit,
        styles.advance,
        isWordSelected && styles.selected,
        isWordBlank && styles.blank,
        showRubyEditor && styles.rubyEnabled,
        hasError && toolMode === ToolMode.Edit && styles.error,
        hasRadical && styles.radical
      ),
    [isWordBlank, isWordSelected, showRubyEditor, hasError, toolMode, hasRadical]
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger>
        <LyricWordViewEditSpan
          wordAtom={wordAtom}
          wordIndex={wordIndex}
          lineIndex={lineIndex}
          className={className}
          line={line}
        >
          <WordEditField
            wordAtom={wordAtom}
            fieldName="startTime"
            formatter={msToTimestamp}
            parser={parseTimespan}
            style={{
              minWidth: '0',
            }}
            leadingIcon={<ArrowLeftToLine />}
          />
          <div className={styles.advanceBar}>
            <Button
              variant="secondary"
              size="icon"
              className="size-6 shrink-0"
              onClick={() => {
                setSplitState({
                  wordIndex,
                  lineIndex,
                  word: currentWord.word,
                });
                setOpenSplitWordDialog(true);
              }}
            >
              <Scissors className="size-3.5" />
            </Button>
            <WordEditField
              wordAtom={wordAtom}
              fieldName="word"
              formatter={String}
              parser={String}
              style={{
                minWidth: '0em',
              }}
            />
            <Button
              variant="secondary"
              size="icon"
              className="size-6 shrink-0"
              onClick={() => {
                editLyricLines((state) => {
                  const selectedWords = store.get(selectedWordsAtom);
                  for (const line of state.lyricLines) {
                    line.words = line.words.filter((w) => !selectedWords.has(w.id));
                  }
                });
              }}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
          <div className={styles.rubyAdvanceRow}>
            <RubyEditor
              wordAtom={wordAtom}
              forceShow
              showIcon
              className={styles.rubyEditorCompact}
            />
          </div>
          <WordEditField
            wordAtom={wordAtom}
            fieldName="endTime"
            formatter={msToTimestamp}
            parser={parseTimespan}
            style={{
              minWidth: '0',
            }}
            leadingIcon={<ArrowRightToLine />}
          />
          <div className={styles.advanceBar}>
            <WordEditField
              type="number"
              min={0}
              wordAtom={wordAtom}
              fieldName="emptyBeat"
              formatter={String}
              parser={Number.parseInt}
              style={{
                minWidth: '0',
              }}
              leadingIcon={<Columns2 />}
            />
            <Button
              variant="secondary"
              size="icon"
              className="size-6 shrink-0"
              onClick={() => {
                editLyricLines((state) => {
                  for (const line of state.lyricLines)
                    for (const word of line.words)
                      if (word.word === currentWord.word) word.emptyBeat = currentWord.emptyBeat;
                });
              }}
            >
              <ListChecks className="size-3.5" />
            </Button>
          </div>
        </LyricWordViewEditSpan>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <LyricWordMenu wordAtom={wordAtom} wordIndex={wordIndex} lineIndex={lineIndex} />
        <LyricLineMenu lineIndex={lineIndex} />
      </ContextMenuContent>
    </ContextMenu>
  );
};

const LyricWorldViewEdit = ({ wordAtom, wordIndex, line, lineIndex }: LyricWordViewEditProps) => {
  const word = useAtomValue(wordAtom);
  const editLyricLines = useSetImmerAtom(lyricLinesAtom);
  const setSelectedLines = useSetImmerAtom(selectedLinesAtom);
  const isWordSelectedAtom = useMemo(
    () => atom((get) => get(selectedWordsAtom).has(get(wordAtom).id)),
    [wordAtom]
  );
  const isWordSelected = useAtomValue(isWordSelectedAtom);
  const setSelectedWords = useSetImmerAtom(selectedWordsAtom);
  const [editing, setEditing] = useState(false);
  const toolMode = useAtomValue(toolModeAtom);
  const isWordBlank = useWordBlank(word.word);
  const displayWord = getDisplayWordText(word.word, isWordBlank);
  const showRubyEditor = useMemo(() => word.ruby !== undefined, [word.ruby]);

  const hasError = useMemo(() => word.startTime > word.endTime, [word.startTime, word.endTime]);

  const hasRadical = useMemo(() => containsRadicalChar(word.word), [word.word]);

  const className = useMemo(
    () =>
      cn(
        styles.lyricWord,
        styles.edit,
        isWordSelected && styles.selected,
        isWordBlank && styles.blank,
        showRubyEditor && styles.rubyEnabled,
        hasError && toolMode === ToolMode.Edit && styles.error,
        hasRadical && styles.radical
      ),
    [isWordBlank, isWordSelected, showRubyEditor, hasError, toolMode, hasRadical]
  );

  const onEnter = useCallback(
    (evt: SyntheticEvent<HTMLInputElement>) => {
      setEditing(false);
      const { word: parsedWord, enableRuby } = parseRubyShortcut(evt.currentTarget.value);
      if (parsedWord !== word.word || enableRuby) {
        editLyricLines((state) => {
          const targetWord = state.lyricLines[lineIndex]?.words[wordIndex];
          if (!targetWord) return;
          targetWord.word = parsedWord;
          if (enableRuby && !targetWord.ruby) {
            targetWord.ruby = [];
          }
        });
      }
    },
    [editLyricLines, lineIndex, word.word, wordIndex]
  );

  return editing ? (
    <div className={className}>
      <span className={styles.wordEditRow}>
        <Input
          autoFocus
          defaultValue={word.word}
          onBlur={onEnter}
          onKeyDown={(evt) => {
            if (evt.key === 'Enter') onEnter(evt);
          }}
        />
        {showRubyEditor && <RubyEditor wordAtom={wordAtom} />}
      </span>
    </div>
  ) : (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) return;
        if (isWordSelected) return;
        setSelectedWords((state) => {
          state.clear();
          state.add(word.id);
        });
        setSelectedLines((state) => {
          state.clear();
          state.add(line.id);
        });
      }}
    >
      <ContextMenuTrigger>
        <LyricWordViewEditSpan
          wordAtom={wordAtom}
          wordIndex={wordIndex}
          lineIndex={lineIndex}
          className={className}
          line={line}
          onDoubleClick={() => {
            setEditing(true);
          }}
        >
          <span className={styles.wordEditRow}>
            {displayWord}
            {showRubyEditor && <RubyEditor wordAtom={wordAtom} />}
          </span>
        </LyricWordViewEditSpan>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <LyricWordMenu wordAtom={wordAtom} wordIndex={wordIndex} lineIndex={lineIndex} />
        <LyricLineMenu lineIndex={lineIndex} />
      </ContextMenuContent>
    </ContextMenu>
  );
};

const LyricSyncWordView: FC<{
  syncId: string;
  line: LyricLine;
  startTime: number;
  endTime: number;
  displayWord: string;
  isWordBlank: boolean;
  word?: string;
}> = ({ syncId, line, startTime, endTime, displayWord, isWordBlank, word }) => {
  const isWordSelectedAtom = useMemo(
    () => atom((get) => get(selectedWordsAtom).has(syncId)),
    [syncId]
  );
  const isWordSelected = useAtomValue(isWordSelectedAtom);
  const setSelectedWords = useSetImmerAtom(selectedWordsAtom);
  const setSelectedLines = useSetImmerAtom(selectedLinesAtom);
  const visualizeTimestampUpdate = useAtomValue(visualizeTimestampUpdateAtom);
  const showTimestamps = useAtomValue(showTimestampsAtom);
  const showEndTimeAsDuration = useAtomValue(showEndTimeAsDurationAtom);
  const highlightErrors = useAtomValue(highlightErrorsAtom);
  const highlightActiveWord = useAtomValue(highlightActiveWordAtom);
  const toolMode = useAtomValue(toolModeAtom);

  const startTimeRef = useRef<HTMLDivElement>(null);
  const endTimeRef = useRef<HTMLDivElement>(null);

  const wordContainerRef = useRef<HTMLDivElement>(null);
  const isActiveRef = useRef(false);

  useEffect(() => {
    const updateActiveState = (timeInSeconds: number) => {
      if (!wordContainerRef.current) return;
      if (!highlightActiveWord) {
        if (isActiveRef.current) {
          isActiveRef.current = false;
          wordContainerRef.current.classList.remove(styles.active!);
        }
        return;
      }
      const currentMs = timeInSeconds * 1000;
      const isActive = currentMs >= startTime && currentMs < endTime;
      if (isActive !== isActiveRef.current) {
        isActiveRef.current = isActive;
        if (isActive) {
          wordContainerRef.current.classList.add(styles.active!);
        } else {
          wordContainerRef.current.classList.remove(styles.active!);
        }
      }
    };

    updateActiveState(audioEngine.musicCurrentTime);
    audioEngine.onTimeUpdate(updateActiveState);
    return () => audioEngine.offTimeUpdate(updateActiveState);
  }, [startTime, endTime, highlightActiveWord]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 用于呈现时间戳更新效果
  useEffect(() => {
    if (!visualizeTimestampUpdate) return;
    const animation = startTimeRef.current?.animate(
      [
        {
          backgroundColor: 'var(--green-a8)',
        },
        {
          backgroundColor: 'var(--green-a4)',
        },
      ],
      {
        duration: 500,
      }
    );

    return () => {
      animation?.cancel();
    };
  }, [startTime, visualizeTimestampUpdate]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 用于呈现时间戳更新效果
  useEffect(() => {
    if (!visualizeTimestampUpdate) return;
    const animation = endTimeRef.current?.animate(
      [
        {
          backgroundColor: 'var(--red-a8)',
        },
        {
          backgroundColor: 'var(--red-a4)',
        },
      ],
      {
        duration: 500,
      }
    );

    return () => {
      animation?.cancel();
    };
  }, [endTime, visualizeTimestampUpdate]);

  const hasError = useMemo(() => startTime > endTime, [startTime, endTime]);

  const hasRadical = useMemo(() => (word ? containsRadicalChar(word) : false), [word]);

  const className = useMemo(
    () =>
      cn(
        styles.lyricWord,
        styles.sync,
        isWordSelected && styles.selected,
        isWordBlank && styles.blank,
        hasError &&
          (toolMode === ToolMode.Edit ||
            (toolMode === ToolMode.Sync && showTimestamps && highlightErrors)) &&
          styles.error,
        hasRadical && styles.radical
      ),
    [isWordBlank, isWordSelected, hasError, toolMode, showTimestamps, highlightErrors, hasRadical]
  );

  return (
    <div
      ref={wordContainerRef}
      className={className}
      onClick={(evt) => {
        evt.stopPropagation();
        evt.preventDefault();
        setSelectedLines((state) => {
          state.clear();
          state.add(line.id);
        });
        setSelectedWords((state) => {
          state.clear();
          state.add(syncId);
        });
      }}
    >
      {showTimestamps && (
        <div className={cn(styles.startTime)} ref={startTimeRef}>
          {msToTimestamp(startTime)}
        </div>
      )}
      <div className={styles.displayWord}>{displayWord}</div>
      {showTimestamps && (
        <div className={cn(styles.endTime)} ref={endTimeRef}>
          {showEndTimeAsDuration
            ? `+${formatDurationMs(endTime - startTime, { suffix: true })}`
            : msToTimestamp(endTime)}
        </div>
      )}
    </div>
  );
};

const LyricWorldViewSync: FC<{
  wordAtom: Atom<LyricWord>;
  wordIndex: number;
  line: LyricLine;
  lineIndex: number;
}> = ({ wordAtom, line }) => {
  const word = useAtomValue(wordAtom);
  const displayRomanizationInSync = useAtomValue(displayRomanizationInSyncAtom);
  const isWordBlank = useWordBlank(word.word);
  const getDisplayWord = useCallback(
    (displayText: string, isBlank: boolean, romanWord?: string, showRomanization?: boolean) =>
      getDisplayWordText(displayText, isBlank, romanWord, showRomanization),
    []
  );

  if (word.ruby && word.ruby.length > 0) {
    return (
      <div className={styles.rubySyncRow}>
        {word.ruby.map((rubyWord, rubyIndex) => {
          const isRubyBlank =
            rubyWord.word.length === 0 ||
            (rubyWord.word.length > 0 && rubyWord.word.trim().length === 0);
          return (
            <LyricSyncWordView
              key={`${word.id}-ruby-${rubyIndex}`}
              syncId={buildRubySelectionId(word.id, rubyIndex)}
              line={line}
              startTime={rubyWord.startTime}
              endTime={rubyWord.endTime}
              displayWord={getDisplayWord(rubyWord.word, isRubyBlank)}
              isWordBlank={isRubyBlank}
              word={rubyWord.word}
            />
          );
        })}
      </div>
    );
  }

  return (
    <LyricSyncWordView
      syncId={word.id}
      line={line}
      startTime={word.startTime}
      endTime={word.endTime}
      displayWord={getDisplayWord(
        word.word,
        isWordBlank,
        word.romanWord,
        displayRomanizationInSync
      )}
      isWordBlank={isWordBlank}
      word={word.word}
    />
  );
};

export const LyricWordView: FC<{
  wordAtom: Atom<LyricWord>;
  wordIndex: number;
  line: LyricLine;
  lineIndex: number;
}> = memo(({ wordAtom, wordIndex, line, lineIndex }) => {
  const word = useAtomValue(wordAtom);
  const toolMode = useAtomValue(toolModeAtom);
  const layoutMode = useAtomValue(layoutModeAtom);

  const isWordBlank = useWordBlank(word.word);
  const hasRuby = word.ruby && word.ruby.length > 0;

  return (
    <div>
      {toolMode === ToolMode.Edit && layoutMode === LayoutMode.Simple && (
        <LyricWorldViewEdit
          wordAtom={wordAtom}
          line={line}
          lineIndex={lineIndex}
          wordIndex={wordIndex}
        />
      )}
      {toolMode === ToolMode.Edit && layoutMode === LayoutMode.Advance && (
        <LyricWordViewEditAdvance
          wordAtom={wordAtom}
          line={line}
          lineIndex={lineIndex}
          wordIndex={wordIndex}
        />
      )}
      {toolMode === ToolMode.Sync && (hasRuby || !isWordBlank) && (
        <LyricWorldViewSync
          wordAtom={wordAtom}
          line={line}
          lineIndex={lineIndex}
          wordIndex={wordIndex}
        />
      )}
    </div>
  );
});

export default LyricWordView;
