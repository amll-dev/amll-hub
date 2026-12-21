import type { LyricLine, TTMLLyric } from '$/types/ttml';
import type { LinePropertyChange, LinePropertyKey } from './types';

type LinePropertySpec = {
  property: LinePropertyKey;
  label: string;
};

const LINE_PROPERTY_SPECS: LinePropertySpec[] = [
  { property: 'isBG', label: '背景歌词' },
  { property: 'isDuet', label: '对唱歌词' },
  { property: 'ignoreSync', label: '忽略同步' },
  { property: 'vocal', label: '音色标签' },
  { property: 'songPart', label: '歌曲段落' },
  { property: 'agent', label: '演唱角色' },
];

const formatBool = (value: boolean | undefined) => (value ? '是' : '否');
const formatOptionalText = (value: string | undefined) => value?.trim() || '（无）';

const normalizeVocalIds = (vocal: string[] | undefined) =>
  Array.from(new Set((vocal ?? []).map((id) => id.trim()).filter(Boolean))).sort();

/** 把某个歌词属性的当前值格式化为报告可展示的文本 */
export function formatLinePropertyValue(
  property: LinePropertyKey,
  line: LyricLine,
  lyric?: TTMLLyric
): string {
  switch (property) {
    case 'isBG':
      return formatBool(line.isBG);
    case 'isDuet':
      return formatBool(line.isDuet);
    case 'ignoreSync':
      return formatBool(line.ignoreSync);
    case 'songPart':
      return formatOptionalText(line.songPart);
    case 'agent':
      return formatOptionalText(line.agent);
    case 'vocal': {
      const ids = normalizeVocalIds(line.vocal);
      if (ids.length === 0) return '（无）';
      const tagNames = new Map((lyric?.vocalTags ?? []).map((tag) => [tag.key, tag.value]));
      return ids.map((id) => tagNames.get(id) || id).join('、');
    }
  }
}

const isSamePropertyValue = (
  property: LinePropertyKey,
  freezeLine: LyricLine,
  stagedLine: LyricLine
) => {
  switch (property) {
    case 'isBG':
      return Boolean(freezeLine.isBG) === Boolean(stagedLine.isBG);
    case 'isDuet':
      return Boolean(freezeLine.isDuet) === Boolean(stagedLine.isDuet);
    case 'ignoreSync':
      return Boolean(freezeLine.ignoreSync) === Boolean(stagedLine.ignoreSync);
    case 'vocal':
      return (
        normalizeVocalIds(freezeLine.vocal).join('\u0000') ===
        normalizeVocalIds(stagedLine.vocal).join('\u0000')
      );
    case 'songPart':
      return (freezeLine.songPart ?? '').trim() === (stagedLine.songPart ?? '').trim();
    case 'agent':
      return (freezeLine.agent ?? '').trim() === (stagedLine.agent ?? '').trim();
  }
};

/** 收集一行歌词的属性（背景/对唱/忽略同步/音色/歌曲段落/演唱角色）变化 */
export function collectLinePropertyChanges(
  freezeLine: LyricLine,
  stagedLine: LyricLine,
  freeze: TTMLLyric,
  staged: TTMLLyric
): LinePropertyChange[] {
  const changes: LinePropertyChange[] = [];
  for (const spec of LINE_PROPERTY_SPECS) {
    if (isSamePropertyValue(spec.property, freezeLine, stagedLine)) continue;
    changes.push({
      property: spec.property,
      label: spec.label,
      oldValue: formatLinePropertyValue(spec.property, freezeLine, freeze),
      newValue: formatLinePropertyValue(spec.property, stagedLine, staged),
    });
  }
  return changes;
}
