// Length patches on the pitch, in metres from the batter's stumps, shared by the 3D view
// and the little pitch map. Same thresholds as the length label on each clip.
export const LENGTH_ZONES = [
  { name: 'Yorker', from: 0, to: 1.5, rgb: '255,255,255' },
  { name: 'Full', from: 1.5, to: 5, rgb: '90,150,255' },
  { name: 'Good', from: 5, to: 8, rgb: '255,201,21' },
  { name: 'Short', from: 8, to: 13, rgb: '255,95,85' },
];

// the patch a ball pitched in, from its distance to the batter's stumps
export function zoneFor(m) {
  return LENGTH_ZONES.find(z => m >= z.from && m < z.to) || null;
}
