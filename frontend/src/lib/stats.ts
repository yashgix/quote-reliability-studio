import type { Ratio } from "../api";

/** The 95% Wilson score interval of a proportion, as fractions; it stays inside 0 to 1 for small samples. */
export function wilson({ count, of }: Ratio, z = 1.96): [number, number] {
  if (of === 0) return [0, 1];
  const p = count / of;
  const z2 = z * z;
  const centre = p + z2 / (2 * of);
  const spread = z * Math.sqrt((p * (1 - p)) / of + z2 / (4 * of * of));
  const scale = 1 + z2 / of;
  return [Math.max(0, (centre - spread) / scale), Math.min(1, (centre + spread) / scale)];
}
