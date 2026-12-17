import { describe, expect, it } from 'vitest';
import { isUuid, MAX_IMAGES, parseImages, titleFrom } from './chats.js';

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('parseImages', () => {
  it('sin imagenes devuelve lista vacia', () => {
    expect(parseImages(undefined)).toEqual({ images: [] });
    expect(parseImages([])).toEqual({ images: [] });
  });

  it('decodifica una imagen valida', () => {
    const r = parseImages([{ name: 'ref.png', mime: 'image/png', data: PNG_1PX }]);
    expect(r.error).toBeUndefined();
    expect(r.images[0].bytes.subarray(1, 4).toString()).toBe('PNG');
  });

  it('rechaza tipos que no son imagen (por ejemplo SVG o HTML)', () => {
    expect(parseImages([{ name: 'x.svg', mime: 'image/svg+xml', data: PNG_1PX }]).error).toMatch(/PNG, JPEG/);
    expect(parseImages([{ name: 'x.html', mime: 'text/html', data: PNG_1PX }]).error).toBeDefined();
  });

  it('rechaza base64 invalido, vacio y demasiadas imagenes', () => {
    expect(parseImages([{ name: 'x', mime: 'image/png', data: 'no es base64!!' }]).error).toBeDefined();
    expect(parseImages([{ name: 'x', mime: 'image/png', data: '' }]).error).toBeDefined();
    const many = Array.from({ length: MAX_IMAGES + 1 }, () => ({ name: 'x', mime: 'image/png', data: PNG_1PX }));
    expect(parseImages(many).error).toMatch(/Maximo/);
  });

  it('rechaza imagenes demasiado grandes', () => {
    const big = Buffer.alloc(3_100_000, 1).toString('base64');
    expect(parseImages([{ name: 'x', mime: 'image/jpeg', data: big }]).error).toMatch(/MB/);
  });
});

describe('helpers de conversacion', () => {
  it('titleFrom recorta y limpia espacios', () => {
    expect(titleFrom('  Un   tablero\nde ventas ')).toBe('Un tablero de ventas');
    expect(titleFrom('x'.repeat(200))).toHaveLength(70);
    expect(titleFrom('   ')).toBe('Conversacion nueva');
  });

  it('isUuid solo acepta UUID', () => {
    expect(isUuid('3f2b8c9e-1d4a-4b7e-9c3a-0e6f5a1b2c3d')).toBe(true);
    expect(isUuid("1'; DROP TABLE x;--")).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});
