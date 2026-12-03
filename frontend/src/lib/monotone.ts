export type Point = [number, number];

/** Tangents that keep a curve through the points from overshooting them (Fritsch and Carlson). */
function tangents(points: Point[]): number[] {
  const slopes = points.slice(1).map(([x, y], i) => {
    const [px, py] = points[i] as Point;
    return (y - py) / (x - px);
  });
  const m = points.map((_, i) => {
    const before = slopes[i - 1];
    const after = slopes[i];
    if (before === undefined) return after ?? 0;
    if (after === undefined) return before;
    return before * after <= 0 ? 0 : (before + after) / 2;
  });
  slopes.forEach((slope, i) => {
    if (slope === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      return;
    }
    const a = (m[i] ?? 0) / slope;
    const b = (m[i + 1] ?? 0) / slope;
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * slope;
      m[i + 1] = t * b * slope;
    }
  });
  return m;
}

/** The cubic segments of a smooth curve through the points, without its starting move. */
export function monotoneSegments(points: Point[]): string {
  const m = tangents(points);
  return points
    .slice(1)
    .map(([x, y], i) => {
      const [px, py] = points[i] as Point;
      const third = (x - px) / 3;
      const c1 = `${px + third},${py + (m[i] ?? 0) * third}`;
      const c2 = `${x - third},${y - (m[i + 1] ?? 0) * third}`;
      return `C${c1} ${c2} ${x},${y}`;
    })
    .join("");
}

/** A smooth line through the points. */
export function monotonePath(points: Point[]): string {
  const [first] = points;
  return first ? `M${first[0]},${first[1]}${monotoneSegments(points)}` : "";
}

/** The band between a smooth upper and lower curve, for one layer of a stacked area. */
export function monotoneBand(upper: Point[], lower: Point[]): string {
  const reversed = lower.toReversed();
  const [start] = reversed;
  if (!start || upper.length === 0) return "";
  return `${monotonePath(upper)}L${start[0]},${start[1]}${monotoneSegments(reversed)}Z`;
}
