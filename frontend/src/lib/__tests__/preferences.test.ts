import { describe, expect, it } from 'vitest';
import {
  DEFAULT_USER_PREFERENCES,
  isDefaultSpringParams,
  normalizeUserPreferences,
} from '@/lib/preferences';
import type { UserPreferences } from '@/lib/types';

const defaults = DEFAULT_USER_PREFERENCES;

/** 服务端可能返回缺字段的老数据，类型上按 Partial 处理 */
const partial = (data: unknown) => data as Partial<UserPreferences>;

describe('normalizeUserPreferences', () => {
  it('嵌套分组缺失时铺默认值', () => {
    const prefs = normalizeUserPreferences(partial({ amll: { renderer: 'titanium' } }));
    expect(prefs.amll.renderer).toBe('titanium');
    expect(prefs.amll.titanium).toEqual(defaults.amll.titanium);
    expect(prefs.amll.isolation).toEqual(defaults.amll.isolation);
    expect(prefs.amll.posYSpring).toEqual(defaults.amll.posYSpring);
    expect(prefs.amll.scaleSpring).toEqual(defaults.amll.scaleSpring);
  });

  it('嵌套分组只覆盖出现过的字段', () => {
    const prefs = normalizeUserPreferences(partial({ amll: { titanium: { grain: 0.3 } } }));
    expect(prefs.amll.titanium.grain).toBe(0.3);
    expect(prefs.amll.titanium.sparkle).toBe(defaults.amll.titanium.sparkle);
    expect(prefs.amll.titanium.crestShiftMs).toBe(defaults.amll.titanium.crestShiftMs);
  });

  it('空数据回落到完整默认值', () => {
    expect(normalizeUserPreferences(null)).toEqual(defaults);
  });
});

describe('isDefaultSpringParams', () => {
  it('参数与默认值一致时判定为默认', () => {
    expect(isDefaultSpringParams({ ...defaults.amll.posYSpring }, defaults.amll.posYSpring)).toBe(
      true
    );
  });

  it('任一字段改动后判定为自定义', () => {
    const params = { ...defaults.amll.posYSpring, stiffness: 120 };
    expect(isDefaultSpringParams(params, defaults.amll.posYSpring)).toBe(false);
  });
});
