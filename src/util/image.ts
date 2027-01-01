import { randomBytes } from 'node:crypto';
import sharp from 'sharp';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export type ImageType = 'png' | 'jpeg' | 'gif' | 'webp';

export class ImageError extends Error {
  constructor(public readonly userMessage: string) {
    super(userMessage);
  }
}

/** Identify the format by magic bytes. The content-type header is never trusted. */
export function sniffImageType(buf: Buffer): ImageType | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 6) {
    const h = buf.subarray(0, 6).toString('latin1');
    if (h === 'GIF87a' || h === 'GIF89a') return 'gif';
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

export interface ProcessedImage {
  data: Buffer;
  filename: string;
}

/**
 * Re-encode the image so no metadata (EXIF, GPS, ICC, XMP, comments) survives.
 * sharp drops all metadata unless `.withMetadata()`/`.keepMetadata()` is called,
 * and we never call it. Animation is preserved for GIF and WebP.
 */
export async function sanitizeImage(input: Buffer): Promise<ProcessedImage> {
  if (input.length > MAX_IMAGE_BYTES) throw new ImageError('Images must be 8 MB or smaller.');
  const type = sniffImageType(input);
  if (!type) throw new ImageError('Only PNG, JPEG, GIF and WebP images are allowed.');

  const animated = type === 'gif' || type === 'webp';
  let out: Buffer;
  try {
    const img = sharp(input, { animated, limitInputPixels: 40_000_000, failOn: 'error' });
    switch (type) {
      case 'png':
        out = await img.png().toBuffer();
        break;
      case 'jpeg':
        // Apply the EXIF orientation to the pixels before the EXIF block is dropped.
        out = await img.rotate().jpeg({ quality: 90, mozjpeg: true }).toBuffer();
        break;
      case 'gif':
        out = await img.gif().toBuffer();
        break;
      case 'webp':
        out = await img.webp({ quality: 90 }).toBuffer();
        break;
    }
  } catch {
    throw new ImageError('That image could not be processed. It may be corrupt or too large.');
  }
  if (out.length > MAX_IMAGE_BYTES) throw new ImageError('That image is too large after processing. Try a smaller one.');
  const ext = type === 'jpeg' ? 'jpg' : type;
  return { data: out, filename: `${randomBytes(12).toString('hex')}.${ext}` };
}
