import * as crypto from 'crypto';
import sharp from 'sharp';
import { measureImage, qualityProblems, sniff } from './document-checks';

const CONFIG = { minWidth: 800, minHeight: 600, minBrightness: 40, maxBrightness: 225, minSharpness: 40, checkQuality: true };
const m = (over = {}) => ({ width: 1000, height: 800, brightness: 128, sharpness: 500, ...over });
const noise = (w: number, h: number) => sharp(crypto.randomBytes(w * h * 3), { raw: { width: w, height: h, channels: 3 } });
const flat = (v: number, w = 900, h = 700) => sharp(Buffer.alloc(w * h * 3, v), { raw: { width: w, height: h, channels: 3 } });

describe('document file type', () => {
  it('reads the type from the bytes, not the name', async () => {
    expect(sniff(await noise(10, 10).jpeg().toBuffer())).toBe('image/jpeg');
    expect(sniff(await noise(10, 10).png().toBuffer())).toBe('image/png');
    expect(sniff(Buffer.from('%PDF-1.7\n...'))).toBe('application/pdf');
    expect(sniff(Buffer.from('GIF89a......'))).toBeNull();
  });
});

describe('image quality rules (REQ-1.1-005)', () => {
  it('a sharp, well-lit image of at least 800 × 600 in either orientation passes', () => {
    expect(qualityProblems(m(), CONFIG)).toEqual([]);
    expect(qualityProblems(m({ width: 600, height: 800 }), CONFIG)).toEqual([]);
  });

  it('too small, too dark, too bright, blurry', () => {
    expect(qualityProblems(m({ width: 799, height: 600 }), CONFIG)).toEqual(['TOO_SMALL']);
    expect(qualityProblems(m({ brightness: 20, sharpness: 1 }), CONFIG)).toEqual(['TOO_DARK']);
    expect(qualityProblems(m({ brightness: 240, sharpness: 1 }), CONFIG)).toEqual(['TOO_BRIGHT']);
    expect(qualityProblems(m({ sharpness: 10 }), CONFIG)).toEqual(['BLURRY']);
    expect(qualityProblems(m({ width: 400, height: 300, sharpness: 10 }), CONFIG)).toEqual(['TOO_SMALL', 'BLURRY']);
  });
});

describe('measuring an image', () => {
  it('size as shown (EXIF rotation), brightness, and sharpness that tells a sharp photo from a blurred one', async () => {
    const sharpPhoto = await measureImage(await noise(1000, 800).jpeg().toBuffer());
    expect(sharpPhoto).toMatchObject({ width: 1000, height: 800 });
    expect(sharpPhoto.brightness).toBeGreaterThan(100);
    expect(sharpPhoto.brightness).toBeLessThan(155);
    expect(sharpPhoto.sharpness).toBeGreaterThan(CONFIG.minSharpness);

    const soft = await measureImage(await noise(1000, 800).blur(12).jpeg().toBuffer());
    expect(soft.sharpness).toBeLessThan(CONFIG.minSharpness);

    expect((await measureImage(await flat(10).jpeg().toBuffer())).brightness).toBeLessThan(CONFIG.minBrightness);
    expect((await measureImage(await flat(250).png().toBuffer())).brightness).toBeGreaterThan(CONFIG.maxBrightness);

    const rotated = await measureImage(await noise(1000, 800).jpeg().withMetadata({ orientation: 6 }).toBuffer());
    expect(rotated).toMatchObject({ width: 800, height: 1000 });
  });

  it('refuses bytes that are not an image', async () => {
    await expect(measureImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]))).rejects.toThrow();
  });
});
