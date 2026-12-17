type Rect = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

// 一条水平轨道只需比较屏幕中线和各个避让区的上下边界。
export function findChatLane(bounds: Rect, blocked: Rect[], height: number) {
  const midX = (bounds.left + bounds.right) / 2;
  const midY = (bounds.top + bounds.bottom - height) / 2;
  const screenWidth = bounds.right - bounds.left;
  const screenHeight = bounds.bottom - bounds.top;
  const rows = [midY, bounds.top, bounds.bottom - height, ...blocked.flatMap(r => [r.top - height, r.bottom])];
  const rects = [...blocked].sort((a, b) => a.left - b.left);
  rects.push({ ...bounds, left: bounds.right });
  let best: { left: number; top: number; width: number } | null = null;
  let bestScore = -Infinity;
  for (const top of rows) {
    if (top < bounds.top || top + height > bounds.bottom) continue;
    let left = bounds.left;
    for (const rect of rects) {
      if (rect.bottom <= top || rect.top >= top + height) continue;
      const right = Math.min(rect.left, bounds.right);
      const width = right - left;
      const score = Math.min(width / screenWidth, .72) - Math.abs(midY - top) / screenHeight * 1.5
        - Math.abs(midX - (left + right) / 2) / screenWidth * .35;
      if (width >= Math.min(140, screenWidth * .22) && score > bestScore) {
        best = { left, top, width };
        bestScore = score;
      }
      left = Math.max(left, rect.right);
    }
  }
  return best;
}

// 同一行同速，前一条的尾部进入后才放下一条。长文字按实测宽度延长时间。
export function chatFlight(laneWidth: number, textWidth: number, tail?: number, currentX = laneWidth) {
  const start = tail === undefined ? currentX : Math.max(currentX, tail + 24);
  const speed = Math.max(66, Math.min(155, laneWidth / 4.5));
  return { start, duration: Math.max(0, start + textWidth) / speed * 1000 };
}
