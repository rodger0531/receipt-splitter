/** From 2 to 5 in the morning (local time) the splash asks what you are doing up, on a crumpled receipt. */
export function lateNight(d: Date): boolean {
  const h = d.getHours();
  return h >= 2 && h < 5;
}
