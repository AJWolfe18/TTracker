import type { TrackerTally } from './timeline';

export interface TallyTile {
  n: string;
  label: string;
  bad?: boolean;
}

// A blank number keeps its line height, so the tile is already full size.
const PENDING = '\u00A0';

/**
 * The number row above the Tracker. While the tally is still loading (null),
 * every tile is there with its number blank: adding tiles when the numbers
 * arrive pushed the whole page down on phones. Once loaded, a tile without a
 * number is left out.
 */
export function buildTallyTiles(dayCount: number, tally: TrackerTally | null): TallyTile[] {
  const tiles: TallyTile[] = [{ n: String(dayCount), label: 'Days into term 2' }];
  // "Developments logged" is hidden for now (Josh, August 31, 2026) and may
  // return: tracker_stats still computes it as tally.developments.
  if (!tally || (tally.openFronts != null && tally.openFronts > 0)) {
    tiles.push({ n: tally ? String(tally.openFronts) : PENDING, label: 'Open fronts' });
  }
  if (!tally || tally.alarm5Last30 != null) {
    tiles.push({ n: tally ? String(tally.alarm5Last30) : PENDING, label: 'At alarm 5 · last 30 days', bad: true });
  }
  return tiles;
}
