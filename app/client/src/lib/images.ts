/** Imagenes adjuntas del chat: se reducen en el navegador antes de subirlas. */

import type { ImageUpload } from './api';

export const MAX_IMAGES = 4;
const MAX_SIDE = 1600;
const MAX_BYTES = 2_500_000;
const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export interface PendingImage extends ImageUpload {
  id: number;
  /** URL local para mostrar la miniatura. */
  preview: string;
}

let nextId = 1;

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === 'string' ? r.result : '');
    r.onerror = () => reject(new Error('No pude leer la imagen.'));
    r.readAsDataURL(blob);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('La imagen no se pudo abrir.'));
    img.src = src;
  });
}

const split = (dataUrl: string) => {
  const [head, data] = dataUrl.split(',');
  return { mime: /data:([^;]+)/.exec(head)?.[1] ?? 'image/jpeg', data };
};

/** Reduce a 1600 px y JPEG; las capturas de pantalla en PNG pasan de varios MB a unos cientos de KB. */
export async function prepareImage(file: File): Promise<PendingImage> {
  if (!ACCEPTED.includes(file.type)) throw new Error(`"${file.name}" no es PNG, JPEG, WebP ni GIF.`);
  const original = await readAsDataUrl(file);
  // Un GIF animado perderia la animacion al pasar por canvas; si ya es chico se manda tal cual.
  if (file.type === 'image/gif' && file.size <= MAX_BYTES) {
    return { id: nextId++, name: file.name, ...split(original), preview: original };
  }
  const img = await loadImage(original);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('El navegador no pudo procesar la imagen.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  for (const quality of [0.85, 0.7, 0.55]) {
    const out = canvas.toDataURL('image/jpeg', quality);
    const parts = split(out);
    if (parts.data.length * 0.75 <= MAX_BYTES) {
      const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
      return { id: nextId++, name, ...parts, preview: out };
    }
  }
  throw new Error(`"${file.name}" sigue pesando demasiado despues de comprimirla.`);
}
