import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { Crop as CropIcon, Loader2 } from 'lucide-react';
import ReactCrop, { type Crop, type PixelCrop } from 'react-image-crop';
import 'react-image-crop/dist/ReactCrop.css';
import { buttonTap } from '@/lib/motion';
import { formatBytes } from '@/lib/format';
import type { CropArea } from '@/lib/image';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/** 裁切确认结果 */
export interface ImageCropResult {
  /** 原图像素坐标的选区 */
  crop: CropArea;
}

interface ImageCropDialogProps {
  open: boolean;
  /** 选中的原图，null 表示没有待裁切的文件 */
  file: File | null;
  /** 压缩 / 上传中：禁用交互并把「保存」切成加载态 */
  pending?: boolean;
  onCancel: () => void;
  onConfirm: (result: ImageCropResult) => void;
  /** 弹窗标题 */
  title?: string;
  /** 选区下方的补充说明 */
  hint?: string;
  /** 固定宽高比（宽 / 高）；不传时自由裁切 */
  aspect?: number;
}

/** 通用图片裁切弹窗：拖动 / 缩放选区，可锁定宽高比 */
export function ImageCropDialog({
  open,
  file,
  pending = false,
  onCancel,
  onConfirm,
  title = '裁切图片',
  hint,
  aspect,
}: ImageCropDialogProps) {
  const [preview, setPreview] = useState('');
  const [crop, setCrop] = useState<Crop>();
  const [completedCrop, setCompletedCrop] = useState<PixelCrop | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  // 每次换文件都回到默认状态，并重建 object URL（旧的必须 revoke）
  useEffect(() => {
    setCrop(undefined);
    setCompletedCrop(null);
    if (!file) {
      setPreview('');
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // 图片加载后给一个居中选区：锁定比例时尽量铺满，自由裁切时取中间 80%
  const handleImageLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    const width = image.width;
    const height = image.height;
    if (!width || !height) return;

    let cropWidth: number;
    let cropHeight: number;
    if (aspect && aspect > 0) {
      cropWidth = width;
      cropHeight = width / aspect;
      if (cropHeight > height) {
        cropHeight = height;
        cropWidth = height * aspect;
      }
    } else {
      cropWidth = width * 0.8;
      cropHeight = height * 0.8;
    }

    const initial: PixelCrop = {
      unit: 'px',
      x: (width - cropWidth) / 2,
      y: (height - cropHeight) / 2,
      width: cropWidth,
      height: cropHeight,
    };
    setCrop(initial);
    setCompletedCrop(initial);
  };

  const hasValidCrop = !!(completedCrop && completedCrop.width >= 1 && completedCrop.height >= 1);

  const handleConfirm = () => {
    const image = imgRef.current;
    if (!image || !completedCrop) return;
    // 渲染尺寸下的选区换算为原图像素坐标
    const scaleX = image.naturalWidth / image.width;
    const scaleY = image.naturalHeight / image.height;
    onConfirm({
      crop: {
        x: Math.round(completedCrop.x * scaleX),
        y: Math.round(completedCrop.y * scaleY),
        width: Math.round(completedCrop.width * scaleX),
        height: Math.round(completedCrop.height * scaleY),
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && onCancel()}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CropIcon className="h-4 w-4" />
            {title}
          </DialogTitle>
        </DialogHeader>

        <div className="flex max-h-[55vh] justify-center py-2">
          {preview ? (
            <ReactCrop
              crop={crop}
              aspect={aspect}
              ruleOfThirds
              className="max-w-full"
              style={{ maxHeight: '55vh' }}
              onChange={(pixelCrop) => {
                setCrop(pixelCrop);
                setCompletedCrop(pixelCrop);
              }}
              onComplete={(pixelCrop) => setCompletedCrop(pixelCrop)}
            >
              <img
                ref={imgRef}
                src={preview}
                alt="图片预览"
                onLoad={handleImageLoad}
                className="max-w-full"
                style={{ maxHeight: '55vh', maxWidth: '100%', width: 'auto', height: 'auto' }}
              />
            </ReactCrop>
          ) : (
            <div className="flex h-44 w-full items-center justify-center text-sm text-ink-3">
              加载中…
            </div>
          )}
        </div>

        {file && (
          <p className="text-center text-xs text-ink-3">
            {file.name} · {formatBytes(file.size)}
          </p>
        )}
        {hint && <p className="text-center text-xs text-ink-3">{hint}</p>}

        <DialogFooter>
          <Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>
            取消
          </Button>
          <Button
            type="button"
            {...buttonTap}
            disabled={pending || !file || !hasValidCrop}
            onClick={handleConfirm}
            className="min-w-20"
          >
            {pending && <Loader2 className="h-4 w-4 animate-spin" />}
            {pending ? '处理中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
