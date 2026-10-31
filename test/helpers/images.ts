// Real image files for the document checks (Phase 2 Stage C): every call returns a different file, so tests do not
// trip the duplicate check by accident.
import * as crypto from 'crypto';
import sharp from 'sharp';

/** A sharp, normally lit photo: random noise, 1000 × 800 by default. */
export async function photo(width = 1000, height = 800, format: 'jpeg' | 'png' = 'jpeg'): Promise<Buffer> {
  const img = sharp(crypto.randomBytes(width * height * 3), { raw: { width, height, channels: 3 } });
  return format === 'png' ? img.png().toBuffer() : img.jpeg({ quality: 80 }).toBuffer();
}

/** An even grey image (0 black … 255 white): dark, bright, or blurry (no edges) in the middle. */
export async function flat(value: number, width = 1000, height = 800): Promise<Buffer> {
  // one random pixel in a corner keeps each file unique without making it sharp
  const px = Buffer.alloc(width * height * 3, value);
  crypto.randomBytes(3).copy(px, 0);
  return sharp(px, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}

/** A photo out of focus: noise blurred hard. */
export async function blurred(width = 1000, height = 800): Promise<Buffer> {
  return sharp(await photo(width, height)).blur(12).jpeg({ quality: 90 }).toBuffer();
}

/** A minimal PDF (a scanned land certificate). */
export const pdf = (): Buffer => Buffer.from(`%PDF-1.4\n% ${crypto.randomBytes(16).toString('hex')}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`);
