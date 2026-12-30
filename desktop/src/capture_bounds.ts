type Rect = { x: number; y: number; width: number; height: number };

/** capturePage takes device-independent pixels. Round inward so adjacent UI stays out. */
export function previewBounds(box: Rect, zoom: number, size: Rect): Rect {
  const x = Math.ceil(box.x * zoom), y = Math.ceil(box.y * zoom);
  const right = Math.floor((box.x + box.width) * zoom);
  const bottom = Math.floor((box.y + box.height) * zoom);
  if (![x, y, right, bottom].every(Number.isSafeInteger) || x < 0 || y < 0 || right > size.width ||
      bottom > size.height || x >= right || y >= bottom) throw new Error('Preview is outside the window.');
  return { x, y, width: right - x, height: bottom - y };
}
