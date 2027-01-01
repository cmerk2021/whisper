import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { sanitizeImage, sniffImageType } from '../src/util/image.js';

describe('image sanitizing', () => {
  it('sniffs by magic bytes, not by name or header', () => {
    expect(sniffImageType(Buffer.from('GIF89a......'))).toBe('gif');
    expect(sniffImageType(Buffer.from('<svg></svg>'))).toBeNull();
  });

  it('strips EXIF metadata from JPEGs and renames randomly', async () => {
    const withExif = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f00' } })
      .jpeg()
      .withExif({ IFD0: { Artist: 'Secret Person', Copyright: 'gps-here' } })
      .toBuffer();
    expect((await sharp(withExif).metadata()).exif).toBeDefined();
    const out = await sanitizeImage(withExif);
    const meta = await sharp(out.data).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(out.data.includes(Buffer.from('Secret Person'))).toBe(false);
    expect(out.filename).toMatch(/^[0-9a-f]{24}\.jpg$/);
  });

  it('keeps animation for GIFs and WebP', async () => {
    const frame = (c: string) => sharp({ create: { width: 4, height: 4, channels: 4, background: c } }).png().toBuffer();
    const frames = await Promise.all([frame('#f00'), frame('#0f0'), frame('#00f')]);
    for (const fmt of ['gif', 'webp'] as const) {
      const anim = await sharp(frames, { join: { animated: true } })[fmt]().toBuffer();
      expect((await sharp(anim, { animated: true }).metadata()).pages).toBe(3);
      const out = await sanitizeImage(anim);
      expect(sniffImageType(out.data)).toBe(fmt);
      expect((await sharp(out.data, { animated: true }).metadata()).pages).toBe(3);
    }
  });

  it('rejects non-images', async () => {
    await expect(sanitizeImage(Buffer.from('hello world, definitely not an image'))).rejects.toThrow(/PNG, JPEG, GIF/);
  });
});
