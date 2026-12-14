import 'fake-indexeddb/auto';
import { deleteDB, openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newLyricLine, newLyricWord, type TTMLLyric } from '$/types/ttml';

const DB_NAME = 'amll-autosave-db';
const LEGACY_PROJECT_ID = 'legacy_autosave_archive';

function makeLyric(text: string): TTMLLyric {
  const line = newLyricLine();
  const word = newLyricWord();
  word.word = text;
  line.words = [word];
  return {
    lyricLines: [line],
    metadata: [],
    vocalTags: [],
    agents: [],
  } as unknown as TTMLLyric;
}

/** 造一个 v1 库：只有 snapshots store，里面有两条旧快照 */
async function seedLegacySnapshots() {
  const db = await openDB(DB_NAME, 1, {
    upgrade(database) {
      database.createObjectStore('snapshots', { keyPath: 'id', autoIncrement: true });
    },
  });
  await db.add('snapshots', { timestamp: 1000, lyrics: makeLyric('旧一') });
  await db.add('snapshots', { timestamp: 2000, lyrics: makeLyric('旧二') });
  db.close();
}

describe('自动保存库 v1 → v2 迁移', () => {
  beforeEach(async () => {
    await deleteDB(DB_NAME);
    // 每次用例都重新加载模块，拿到独立的 dbPromise
    vi.resetModules();
  });

  it('把旧 snapshots 归档成 legacy 项目与历史版本，并删除旧 store', async () => {
    await seedLegacySnapshots();

    const mod = await import('../autosave');

    const latest = await mod.getProjectLatestState(LEGACY_PROJECT_ID);
    expect(latest?.lyricLines[0]?.words[0]?.word).toBe('旧二');

    const versions = await mod.getProjectVersions(LEGACY_PROJECT_ID);
    expect(versions.map((item) => item.data.lyricLines[0]?.words[0]?.word)).toEqual([
      '旧二',
      '旧一',
    ]);

    const summaries = await mod.getProjectSummaries();
    expect(summaries.find((item) => item.id === LEGACY_PROJECT_ID)?.name).toBe(
      'Legacy Snapshots Archive'
    );

    // 迁移后旧 store 应被删除，且 projects 里能读到预览文案
    const raw = await openDB(DB_NAME);
    expect(raw.objectStoreNames.contains('snapshots')).toBe(false);
    const project = await raw.get('projects', LEGACY_PROJECT_ID);
    expect(project?.preview).toBe('(来自旧版自动保存的历史数据)');
    raw.close();
  });
});
