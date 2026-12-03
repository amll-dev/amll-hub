import { atom } from 'jotai';

/**
 * 顶栏透明叠层状态。
 * 为 true 时顶栏不画底色、不做模糊，页面内容（如个人主页背景图）透过顶栏显示；
 * 由使用叠层的页面按滚动位置置回 false，离开页面时必须复位。
 */
export const headerTransparentAtom = atom(false);

/**
 * 顶栏文字是否转白。
 * 只有叠层内容本身是图片（深浅不可控）时才开启，兜底渐变/普通页面仍用主题色，
 * 避免白字压在浅色背景上看不清。
 */
export const headerLightTextAtom = atom(false);
