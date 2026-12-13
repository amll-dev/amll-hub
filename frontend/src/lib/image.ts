import imageCompression from 'browser-image-compression';

/** 只放行 GIF：canvas 重绘会丢掉动图帧，SVG 则一律拒绝（见 compressAvatar / compressBanner） */
const PASSTHROUGH_TYPES = new Set(['image/gif']);

/** 解码后的像素上限。createImageBitmap 按原始尺寸分配内存，
 *  10000×10000 的解码结果约 400MB，足够把标签页卡死；超限直接拒绝。
 */
const MAX_DECODE_PIXELS = 40_000_000;

/** 头像目标：正方形边长与体积上限 */
const AVATAR_SIZE = 512;
const AVATAR_MAX_SIZE_MB = 0.4;

/** 主页背景图目标尺寸（8:1 宽幅横幅，与主页展示高度一致）与体积上限 */
const BANNER_WIDTH = 1600;
const BANNER_HEIGHT = 200;
const BANNER_MAX_SIZE_MB = 0.6;

export interface CompressAvatarOptions {
  /** 输出边长（像素），默认 512 */
  size?: number;
  /** 体积上限（MB），默认 0.4 */
  maxSizeMB?: number;
}

export interface CompressBannerOptions {
  /** 输出宽高（像素），默认 1600×200（8:1） */
  width?: number;
  height?: number;
  /** 体积上限（MB），默认 0.6 */
  maxSizeMB?: number;
}

/** 任意矩形裁切区域（原图像素坐标） */
export interface CropArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CompressAreaOptions {
  /** 输出最长边上限（像素），默认 1200 */
  maxWidthOrHeight?: number;
  /** 体积上限（MB），默认 0.6 */
  maxSizeMB?: number;
  /** 初始质量，默认 0.9 */
  initialQuality?: number;
}

/** 固定输出尺寸的裁切压缩参数 */
export interface CompressFixedAreaOptions {
  /** 输出宽度（像素） */
  width: number;
  /** 输出高度（像素） */
  height: number;
  /** 体积上限（MB），默认 0.8 */
  maxSizeMB?: number;
  /** 初始质量，默认 0.9 */
  initialQuality?: number;
}

/** 裁切压缩参数 */
interface CropCompressOptions {
  width: number;
  height: number;
  maxSizeMB: number;
  initialQuality: number;
  /** 日志标签 */
  label: string;
  /** SVG / GIF 是否原样返回 */
  passthrough: boolean;
}

/** 解码为位图，createImageBitmap 能按 EXIF 摆正方向 */
async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // 部分格式（如某些 svg）会失败，退回 <img> 解码
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = url;
    });
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type));
}

function replaceExt(name: string, ext: string): string {
  const base = name.replace(/\.[^.]+$/, '');
  return `${base || 'image'}${ext}`;
}

/**
 * 按目标宽高比居中裁切、按 zoom 放大，再压缩为 WebP。
 * SVG 由调用方决定是否放行；其余无法解码的情况原样返回。
 */
async function compressCropped(file: File, zoom: number, opts: CropCompressOptions): Promise<File> {
  if (opts.passthrough && PASSTHROUGH_TYPES.has(file.type)) return file;
  if (!file.type.startsWith('image/')) return file;

  let bitmap: ImageBitmap | HTMLImageElement;
  try {
    bitmap = await loadBitmap(file);
  } catch {
    return file;
  }

  const sw = 'naturalWidth' in bitmap ? bitmap.naturalWidth : bitmap.width;
  const sh = 'naturalHeight' in bitmap ? bitmap.naturalHeight : bitmap.height;
  if (!sw || !sh) return file;
  // 抛错而不是原样返回：这类图上传上去后端也压不动/渲染不动，越早拒绝反馈越明确
  if (sw * sh > MAX_DECODE_PIXELS) {
    // 先释放已经解码出来的大位图再抛：否则这块内存要等 GC，用户可能连续重试几次
    if ('close' in bitmap) bitmap.close();
    throw new Error('图片分辨率过高（超过 4000 万像素），请先缩小后再上传');
  }

  // 先按目标比例铺满，超出目标比例时改按高度铺满
  const targetRatio = opts.width / opts.height;
  let cw = sw;
  let ch = sw / targetRatio;
  if (ch > sh) {
    ch = sh;
    cw = sh * targetRatio;
  }

  // zoom 越大，可见区域越小（相当于把画面放大）
  const scale = 1 / Math.max(1, zoom);
  cw *= scale;
  ch *= scale;

  const canvas = document.createElement('canvas');
  canvas.width = opts.width;
  canvas.height = opts.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return file;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, opts.width, opts.height);
  if ('close' in bitmap) bitmap.close();

  // 中间产物用 png（无损、带透明），避免二次编码前就丢质量
  return encodeCanvas(canvas, file.name, file, {
    maxSizeMB: opts.maxSizeMB,
    maxWidthOrHeight: Math.max(opts.width, opts.height),
    initialQuality: opts.initialQuality,
    label: opts.label,
  });
}

/** canvas → PNG 中间文件 → WebP 压缩；编码失败时回退为原文件 */
async function encodeCanvas(
  canvas: HTMLCanvasElement,
  originalName: string,
  fallback: File,
  opts: { maxSizeMB: number; maxWidthOrHeight: number; initialQuality: number; label: string }
): Promise<File> {
  const blob = await canvasToBlob(canvas, 'image/png');
  if (!blob) return fallback;
  const cropped = new File([blob], replaceExt(originalName, '.png'), { type: 'image/png' });

  // 编码压缩（worker 内自动降质到目标体积）
  try {
    const compressed = await imageCompression(cropped, {
      maxSizeMB: opts.maxSizeMB,
      maxWidthOrHeight: opts.maxWidthOrHeight,
      useWebWorker: true,
      // 源图可能是 png（带透明），统一转 webp；浏览器不支持时库会退回原格式
      fileType: 'image/webp',
      initialQuality: opts.initialQuality,
      preserveExif: false,
    });
    // 库不一定改文件后缀，这里按真实 MIME 补齐，避免出现「webp 内容 + .png 名」
    const ext = compressed.type === 'image/webp' ? '.webp' : '.jpg';
    if (!/\.webp$/i.test(compressed.name)) {
      return new File([compressed], replaceExt(originalName, ext), { type: compressed.type });
    }
    return compressed;
  } catch (err) {
    // 压缩失败不阻断上传：裁切后的图本身已在尺寸上限内
    console.warn(`[${opts.label}] 压缩失败，改用裁切后的原图上传`, err);
    return cropped;
  }
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * 按任意矩形区域裁切并压缩为 WebP
 */
export async function compressImageArea(
  file: File,
  area: CropArea,
  options: CompressAreaOptions = {}
): Promise<File> {
  if (file.type === 'image/svg+xml') throw new Error('不支持 SVG 格式');
  if (!file.type.startsWith('image/')) return file;

  let bitmap: ImageBitmap | HTMLImageElement;
  try {
    bitmap = await loadBitmap(file);
  } catch {
    return file;
  }

  const sw = 'naturalWidth' in bitmap ? bitmap.naturalWidth : bitmap.width;
  const sh = 'naturalHeight' in bitmap ? bitmap.naturalHeight : bitmap.height;
  if (!sw || !sh) return file;
  if (sw * sh > MAX_DECODE_PIXELS) {
    if ('close' in bitmap) bitmap.close();
    throw new Error('图片分辨率过高（超过 4000 万像素），请先缩小后再上传');
  }

  const x = clampNumber(Math.round(area.x), 0, sw - 1);
  const y = clampNumber(Math.round(area.y), 0, sh - 1);
  const width = clampNumber(Math.round(area.width), 1, sw - x);
  const height = clampNumber(Math.round(area.height), 1, sh - y);

  const maxDim = options.maxWidthOrHeight ?? 1200;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if ('close' in bitmap) bitmap.close();
    return file;
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height);
  if ('close' in bitmap) bitmap.close();

  return encodeCanvas(canvas, file.name, file, {
    maxSizeMB: options.maxSizeMB ?? 0.6,
    maxWidthOrHeight: Math.max(canvas.width, canvas.height),
    initialQuality: options.initialQuality ?? 0.9,
    label: 'image-area',
  });
}

/**
 * 按任意矩形区域裁切，并输出为固定尺寸（width×height）
 */
export async function compressImageAreaTo(
  file: File,
  area: CropArea,
  options: CompressFixedAreaOptions
): Promise<File> {
  const { width, height, maxSizeMB = 0.8, initialQuality = 0.9 } = options;
  if (file.type === 'image/svg+xml') throw new Error('不支持 SVG 格式');
  if (!file.type.startsWith('image/')) return file;

  let bitmap: ImageBitmap | HTMLImageElement;
  try {
    bitmap = await loadBitmap(file);
  } catch {
    return file;
  }

  const sw = 'naturalWidth' in bitmap ? bitmap.naturalWidth : bitmap.width;
  const sh = 'naturalHeight' in bitmap ? bitmap.naturalHeight : bitmap.height;
  if (!sw || !sh) return file;
  if (sw * sh > MAX_DECODE_PIXELS) {
    if ('close' in bitmap) bitmap.close();
    throw new Error('图片分辨率过高（超过 4000 万像素），请先缩小后再上传');
  }

  const x = clampNumber(Math.round(area.x), 0, sw - 1);
  const y = clampNumber(Math.round(area.y), 0, sh - 1);
  const cw = clampNumber(Math.round(area.width), 1, sw - x);
  const ch = clampNumber(Math.round(area.height), 1, sh - y);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if ('close' in bitmap) bitmap.close();
    return file;
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, x, y, cw, ch, 0, 0, width, height);
  if ('close' in bitmap) bitmap.close();

  return encodeCanvas(canvas, file.name, file, {
    maxSizeMB,
    maxWidthOrHeight: Math.max(width, height),
    initialQuality,
    label: 'image-area-fixed',
  });
}

/**
 * 按目标宽高比居中裁切并压缩为固定尺寸，用于没有交互裁切步骤的场景
 */
export async function compressImageCentered(
  file: File,
  options: CompressFixedAreaOptions
): Promise<File> {
  const { width, height, maxSizeMB = 0.8, initialQuality = 0.9 } = options;
  if (file.type === 'image/svg+xml') throw new Error('不支持 SVG 格式');
  return compressCropped(file, 1, {
    width,
    height,
    maxSizeMB,
    initialQuality,
    label: 'image-centered',
    passthrough: false,
  });
}

/**
 * 把任意矩形裁切区域输出为固定尺寸的主页背景图（默认 1600×200）。
 *
 * 用于「拖动/缩放选区」的裁切方式：选区即最终构图，输出统一按目标分辨率重绘。
 */
export async function compressBannerArea(
  file: File,
  area: CropArea,
  options: CompressBannerOptions = {}
): Promise<File> {
  const { width = BANNER_WIDTH, height = BANNER_HEIGHT, maxSizeMB = BANNER_MAX_SIZE_MB } = options;
  return compressImageAreaTo(file, area, { width, height, maxSizeMB, initialQuality: 0.86 });
}

/**
 * 把头像图裁成居中正方形、按 zoom 放大后压缩为新的 File。
 *
 * - SVG 直接抛错：同源 SVG 可执行脚本，与 compressBanner 保持一致，
 *   不能因为头像上传入口校验宽松就原样放行
 * - GIF 原样返回（重绘会丢帧，且动图头像本身无裁切意义）
 *
 * @param file 原始图片
 * @param zoom 放大倍数，1 表示按最短边铺满正方形
 * @returns 压缩后的 File；无法处理时原样返回入参
 */
export async function compressAvatar(
  file: File,
  zoom = 1,
  options: CompressAvatarOptions = {}
): Promise<File> {
  const { size = AVATAR_SIZE, maxSizeMB = AVATAR_MAX_SIZE_MB } = options;
  if (file.type === 'image/svg+xml') throw new Error('不支持 SVG 格式');
  return compressCropped(file, zoom, {
    width: size,
    height: size,
    maxSizeMB,
    initialQuality: 0.92,
    label: 'avatar',
    passthrough: true,
  });
}

/**
 * 把任意图片按 8:1 居中裁切并按 zoom 放大后压缩为 WebP，用于主页背景图。
 *
 * - SVG 直接抛错：同源 SVG 可执行脚本，前后端都不接受
 * - 无法解码时原样返回，交由后端按魔数判定并拒绝
 *
 * @param zoom 放大倍数，1 表示按目标比例铺满（与头像的裁切逻辑一致）
 */
export async function compressBanner(
  file: File,
  zoom = 1,
  options: CompressBannerOptions = {}
): Promise<File> {
  const { width = BANNER_WIDTH, height = BANNER_HEIGHT, maxSizeMB = BANNER_MAX_SIZE_MB } = options;
  if (file.type === 'image/svg+xml') throw new Error('不支持 SVG 格式');
  return compressCropped(file, zoom, {
    width,
    height,
    maxSizeMB,
    initialQuality: 0.86,
    label: 'banner',
    passthrough: false,
  });
}
