import sharp from 'sharp';
import type { DocumentChecksConfig } from '../../config/configuration';

/**
 * Farmer document checks (REQ-1.1-002 / REQ-1.1-005): real file type (from the bytes, not the browser's claim),
 * minimum resolution, and image quality — too dark, too bright, blurry. Measuring is separate from judging, so the
 * thresholds (configuration) are unit-tested without images.
 */

export const DOCUMENT_TYPES = ['PHOTO', 'NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'LAND_CERTIFICATE', 'KEBELE_ID', 'OTHER', 'EVIDENCE'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** Types a farmer has one of: a new upload replaces the earlier one (a land certificate: one per farm). */
export const SINGLE_TYPES: readonly DocumentType[] = ['PHOTO', 'NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'KEBELE_ID', 'LAND_CERTIFICATE'];

/** A scanned land certificate is often a PDF; every other document is a photo (JPEG / PNG only). */
export const PDF_TYPES: readonly DocumentType[] = ['LAND_CERTIFICATE'];

/** Version of the consent text the DA reads to the farmer; stored with every document (bump when the text changes). */
export const CONSENT_TEXT_VERSION = 'FARMER-DOCS-2026-10';

export type FileKind = 'image/jpeg' | 'image/png' | 'application/pdf';

export interface ImageMeasure {
  width: number;
  height: number;
  /** mean greyscale value 0–255 */
  brightness: number;
  /** variance of the Laplacian (edge strength); low = blurry */
  sharpness: number;
}

export type QualityProblem = 'TOO_SMALL' | 'TOO_DARK' | 'TOO_BRIGHT' | 'BLURRY';

export const QUALITY_MESSAGES: Record<QualityProblem, string> = {
  TOO_SMALL: 'The image is too small: at least 800 × 600 pixels are needed. Take the photo again closer, or use the camera instead of a screenshot.',
  TOO_DARK: 'The image is too dark. Take the photo again in daylight or with more light.',
  TOO_BRIGHT: 'The image is too bright (overexposed). Take the photo again out of direct sunlight and without the flash.',
  BLURRY: 'The image is blurry. Hold the phone still, let it focus, and take the photo again.'
};

/** The file type the bytes really are (JPEG, PNG or PDF), or null. */
export function sniff(buf: Buffer): FileKind | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

/**
 * Size, brightness and sharpness of an image. The image is turned upright (EXIF), made greyscale and reduced to at most
 * 1024 px, so the sharpness of a large photo and a small one compare. Throws when the bytes are not a readable image.
 */
export async function measureImage(buf: Buffer): Promise<ImageMeasure> {
  const meta = await sharp(buf).metadata();
  const swap = (meta.orientation ?? 1) >= 5; // EXIF orientations 5–8 are rotated by 90°
  const width = (swap ? meta.height : meta.width) ?? 0;
  const height = (swap ? meta.width : meta.height) ?? 0;
  const { data, info } = await sharp(buf)
    .rotate()
    .greyscale()
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const ch = info.channels;
  let sum = 0;
  for (let i = 0; i < data.length; i += ch) sum += data[i];
  const brightness = sum / (w * h);
  // variance of the 4-neighbour Laplacian over the inner pixels
  let n = 0;
  let mean = 0;
  let m2 = 0;
  const px = (x: number, y: number) => data[(y * w + x) * ch];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const v = px(x - 1, y) + px(x + 1, y) + px(x, y - 1) + px(x, y + 1) - 4 * px(x, y);
      n++;
      const d = v - mean;
      mean += d / n;
      m2 += d * (v - mean);
    }
  }
  return { width, height, brightness, sharpness: n > 1 ? m2 / (n - 1) : 0 };
}

/** What is wrong with an image, by the configured thresholds (the longer side against minWidth, either orientation). */
export function qualityProblems(m: ImageMeasure, c: DocumentChecksConfig): QualityProblem[] {
  const out: QualityProblem[] = [];
  if (Math.max(m.width, m.height) < c.minWidth || Math.min(m.width, m.height) < c.minHeight) out.push('TOO_SMALL');
  if (m.brightness < c.minBrightness) out.push('TOO_DARK');
  else if (m.brightness > c.maxBrightness) out.push('TOO_BRIGHT');
  // a nearly uniform dark or bright image is reported for its light, not also as blurry
  if (!out.includes('TOO_DARK') && !out.includes('TOO_BRIGHT') && m.sharpness < c.minSharpness) out.push('BLURRY');
  return out;
}
