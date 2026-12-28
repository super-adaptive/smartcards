import { isColumnImage } from '../../shared/columns';

const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp'];
export const LOGO_ACCEPT = ACCEPTED.join(',');

/**
 * Turns an uploaded logo into a small inline image the board accepts: at most 96 px on its longest side (64 px if that
 * is still too big), re-encoded as WebP, or PNG where the browser cannot write WebP. SVG and other types are refused.
 */
export async function downscaleImage(file: File): Promise<string> {
  if (!ACCEPTED.includes(file.type)) throw new Error('Use a PNG, JPEG or WebP image.');
  const bitmap = await createImageBitmap(file);
  try {
    for (const max of [96, 64, 40]) {
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      let url = canvas.toDataURL('image/webp', 0.85);
      if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/png');
      if (isColumnImage(url)) return url;
    }
  } finally {
    bitmap.close();
  }
  throw new Error('That image is too detailed to use as a logo; try a simpler one.');
}
