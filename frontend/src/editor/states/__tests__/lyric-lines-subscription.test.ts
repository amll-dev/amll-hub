import { createStore } from 'jotai';
import { describe, expect, it } from 'vitest';
import { lyricLinesAtom, undoableLyricLinesAtom } from '../main';
import { newLyricLine, newLyricWord } from '$/types/ttml';

describe('lyricLinesAtom 订阅', () => {
  it('经 undoableLyricLinesAtom 写入也能收到通知', () => {
    const store = createStore();
    let calls = 0;
    const unsub = store.sub(lyricLinesAtom, () => {
      calls += 1;
    });

    const line = newLyricLine();
    const word = newLyricWord();
    word.word = 'a';
    line.words = [word];

    store.set(undoableLyricLinesAtom, (prev) => ({ ...prev, lyricLines: [line] }));

    unsub();
    expect(calls).toBe(1);
  });
});
