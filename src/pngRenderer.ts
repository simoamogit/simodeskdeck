import { PNG } from 'pngjs';

export interface SignatureOverlay {
  pngBuffer: Buffer;
  x: number; // fraction 0..1
  y: number; // fraction 0..1
  w: number; // fraction 0..1
}

function setPx(png: PNG, x: number, y: number, r: number, g: number, b: number, a = 255): void {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
  const idx = (png.width * y + x) << 2;
  if (a >= 255) {
    png.data[idx] = r;
    png.data[idx + 1] = g;
    png.data[idx + 2] = b;
    png.data[idx + 3] = 255;
  } else if (a > 0) {
    const alpha = a / 255;
    const inv = 1 - alpha;
    png.data[idx] = Math.round(png.data[idx] * inv + r * alpha);
    png.data[idx + 1] = Math.round(png.data[idx + 1] * inv + g * alpha);
    png.data[idx + 2] = Math.round(png.data[idx + 2] * inv + b * alpha);
    png.data[idx + 3] = 255;
  }
}

function fillRect(png: PNG, x0: number, y0: number, w: number, h: number, r: number, g: number, b: number, a = 255): void {
  const xEnd = Math.min(png.width, Math.round(x0 + w));
  const yEnd = Math.min(png.height, Math.round(y0 + h));
  const xStart = Math.max(0, Math.round(x0));
  const yStart = Math.max(0, Math.round(y0));
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      setPx(png, x, y, r, g, b, a);
    }
  }
}

/**
 * Renders a crisp A4 document page preview PNG and composites any signature PNGs placed on it.
 */
export function renderPdfPagePng(
  title: string,
  pageIndex: number,
  totalPages: number,
  targetWidth: number,
  overlays: SignatureOverlay[] = []
): Buffer {
  const width = Math.max(320, Math.min(1400, Math.round(targetWidth)));
  const height = Math.round(width * 1.414); // A4 aspect ratio
  const png = new PNG({ width, height });

  // White paper background
  fillRect(png, 0, 0, width, height, 252, 252, 250);

  const pad = Math.round(width * 0.085);
  const contentW = width - pad * 2;
  const s = width / 800; // scale factor relative to 800px base

  // Subtle top accent rule
  fillRect(png, pad, Math.round(52 * s), contentW, Math.max(2, Math.round(4 * s)), 45, 76, 138);

  // Document header block (simulated title + subtitle)
  const seed = title.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) + pageIndex * 31;
  fillRect(png, pad, Math.round(76 * s), Math.round(contentW * (0.48 + (seed % 20) / 100)), Math.round(18 * s), 30, 36, 48);
  fillRect(png, pad, Math.round(106 * s), Math.round(contentW * 0.35), Math.round(10 * s), 120, 128, 142);

  // Simulated paragraphs
  let y = Math.round(156 * s);
  const paragraphs = pageIndex === totalPages - 1 ? 4 : 6;
  for (let p = 0; p < paragraphs; p++) {
    // Paragraph heading on some blocks
    if (p % 2 === 0) {
      fillRect(png, pad, y, Math.round(contentW * (0.28 + ((seed + p * 7) % 18) / 100)), Math.round(12 * s), 52, 64, 84);
      y += Math.round(24 * s);
    }
    const lines = 4 + ((seed + p) % 3);
    for (let l = 0; l < lines; l++) {
      const isLast = l === lines - 1;
      const frac = isLast ? 0.45 + ((seed + l * 13) % 35) / 100 : 0.92 + ((seed + l * 5) % 8) / 100;
      fillRect(png, pad, y, Math.round(contentW * frac), Math.round(8 * s), 82, 90, 104);
      y += Math.round(19 * s);
    }
    y += Math.round(22 * s);
  }

  // Highlighted signature box on the last page
  if (pageIndex === totalPages - 1) {
    const boxY = Math.round(height * 0.74);
    const boxW = Math.round(contentW * 0.44);
    const boxX = width - pad - boxW;
    const boxH = Math.round(110 * s);
    fillRect(png, boxX, boxY, boxW, boxH, 243, 245, 249);
    // Dashed/thin border
    fillRect(png, boxX, boxY, boxW, Math.max(1, Math.round(2 * s)), 180, 190, 210);
    fillRect(png, boxX, boxY + boxH, boxW, Math.max(1, Math.round(2 * s)), 140, 152, 174);
    fillRect(png, boxX + Math.round(16 * s), boxY + boxH - Math.round(24 * s), boxW - Math.round(32 * s), Math.max(1, Math.round(1.5 * s)), 160, 168, 182);
  }

  // Footer rule & page indicator bars
  const footY = height - Math.round(52 * s);
  fillRect(png, pad, footY, contentW, Math.max(1, Math.round(1.5 * s)), 218, 222, 230);
  fillRect(png, pad, footY + Math.round(14 * s), Math.round(90 * s), Math.round(7 * s), 156, 163, 175);
  for (let i = 0; i < totalPages; i++) {
    const dotX = width - pad - (totalPages - i) * Math.round(14 * s);
    const active = i === pageIndex;
    fillRect(
      png,
      dotX,
      footY + Math.round(14 * s),
      Math.round(8 * s),
      Math.round(7 * s),
      active ? 75 : 205,
      active ? 107 : 210,
      active ? 225 : 220
    );
  }

  // Composite placed signatures onto the preview
  for (const ov of overlays) {
    try {
      const sigPng = PNG.sync.read(ov.pngBuffer);
      const drawW = Math.max(12, Math.round(ov.w * width));
      const drawH = Math.max(8, Math.round(drawW * (sigPng.height / sigPng.width)));
      const dx0 = Math.max(0, Math.min(width - drawW, Math.round(ov.x * width)));
      const dy0 = Math.max(0, Math.min(height - drawH, Math.round(ov.y * height)));

      for (let dy = 0; dy < drawH; dy++) {
        const sy = Math.min(sigPng.height - 1, Math.floor((dy / drawH) * sigPng.height));
        for (let dx = 0; dx < drawW; dx++) {
          const sx = Math.min(sigPng.width - 1, Math.floor((dx / drawW) * sigPng.width));
          const sIdx = (sigPng.width * sy + sx) << 2;
          const a = sigPng.data[sIdx + 3];
          if (a > 5) {
            setPx(png, dx0 + dx, dy0 + dy, sigPng.data[sIdx], sigPng.data[sIdx + 1], sigPng.data[sIdx + 2], a);
          }
        }
      }
    } catch {
      // Ignore malformed overlay PNG
    }
  }

  return PNG.sync.write(png);
}

/**
 * Generates vibrant album artwork PNGs for the Musica view so canvas accent extraction works natively.
 */
export function renderAlbumArtPng(
  c1: [number, number, number],
  c2: [number, number, number],
  c3: [number, number, number]
): Buffer {
  const size = 240;
  const png = new PNG({ width: size, height: size });
  const cx = size * 0.5;
  const cy = size * 0.5;

  for (let y = 0; y < size; y++) {
    const ty = y / size;
    for (let x = 0; x < size; x++) {
      const tx = x / size;
      const t = (tx * 0.6 + ty * 0.8) / 1.4;
      let r = c1[0] * (1 - t) + c2[0] * t;
      let g = c1[1] * (1 - t) + c2[1] * t;
      let b = c1[2] * (1 - t) + c2[2] * t;

      const dist = Math.hypot(x - cx, y - cy);
      if (dist < size * 0.34 && dist > size * 0.14) {
        const ring = 0.5 + 0.5 * Math.sin(dist * 0.18);
        r = r * (1 - ring * 0.45) + c3[0] * (ring * 0.45);
        g = g * (1 - ring * 0.45) + c3[1] * (ring * 0.45);
        b = b * (1 - ring * 0.45) + c3[2] * (ring * 0.45);
      } else if (dist <= size * 0.08) {
        r = c3[0];
        g = c3[1];
        b = c3[2];
      }

      setPx(png, x, y, Math.round(r), Math.round(g), Math.round(b), 255);
    }
  }

  return PNG.sync.write(png);
}
