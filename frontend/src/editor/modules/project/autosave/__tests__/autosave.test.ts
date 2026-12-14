import 'fake-indexeddb/auto';
import { deleteDB } from 'idb';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  autoSaveProject,
  getProjectLatestState,
  getProjectSummaries,
  getProjectVersions,
} from '../autosave';
import { newLyricLine, newLyricWord, type TTMLLyric } from '$/types/ttml';

const DB_NAME = 'amll-autosave-db';

function makeLyric(text: string): TTMLLyric {
  const line = newLyricLine();
  const word = newLyricWord();
  word.word = text;
  line.words = [word];
  line.startTime = 0;
  line.endTime = 1000;
  return {
    lyricLines: [line],
    metadata: [{ key: 'musicName', value: ['テスト'] }],
    vocalTags: [],
    agents: [],
  } as unknown as TTMLLyric;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('自动保存', () => {
  beforeAll(async () => {
    // 模块里的 dbPromise 是懒创建的，这里删除后第一次调用会重新建库
    await deleteDB(DB_NAME);
  });

  it('内容不变不重复写版本，内容变化更新最新态并按上限裁剪历史', async () => {
    const projectId = 'autosave-test';
    const first = makeLyric('一');

    await autoSaveProject(projectId, first, 2, 0);
    expect(await getProjectLatestState(projectId)).toMatchObject({
      lyricLines: [{ words: [{ word: '一' }] }],
    });
    expect(await getProjectVersions(projectId)).toHaveLength(1);

    // 完全相同的内容（同一份对象）不应新增版本
    await autoSaveProject(projectId, first, 2, 0);
    expect(await getProjectVersions(projectId)).toHaveLength(1);

    await wait(5);
    await autoSaveProject(projectId, makeLyric('二'), 2, 0);
    await wait(5);
    await autoSaveProject(projectId, makeLyric('三'), 2, 0);

    const versions = await getProjectVersions(projectId);
    // limit = 2：只保留最近两个版本，最新的在前
    expect(versions).toHaveLength(2);
    expect(versions[0]?.data.lyricLines[0]?.words[0]?.word).toBe('三');
    expect(versions[1]?.data.lyricLines[0]?.words[0]?.word).toBe('二');

    expect(await getProjectLatestState(projectId)).toMatchObject({
      lyricLines: [{ words: [{ word: '三' }] }],
    });

    const summaries = await getProjectSummaries();
    expect(summaries.some((item) => item.id === projectId)).toBe(true);
  });
});
