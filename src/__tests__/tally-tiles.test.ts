import { describe, it, expect } from 'vitest';
import { buildTallyTiles } from '../lib/tally-tiles';

const labels = (tally: Parameters<typeof buildTallyTiles>[1]) => buildTallyTiles(702, tally).map(t => t.label);

describe('buildTallyTiles', () => {
  it('shows the same tiles while loading as once loaded, so nothing moves', () => {
    expect(labels(null)).toEqual(labels({ developments: 1, openFronts: 9, alarm5Last30: 0 }));
    expect(labels(null)).toHaveLength(3);
  });

  it('never shows a number it does not have yet', () => {
    expect(buildTallyTiles(702, null).map(t => t.n.trim())).toEqual(['702', '', '']);
  });

  it('drops the tiles without a number when the tally failed to load', () => {
    expect(labels({ developments: null, openFronts: null, alarm5Last30: null })).toEqual(['Days into term 2']);
  });

  it('shows zero severe developments but not zero open fronts', () => {
    expect(buildTallyTiles(702, { developments: null, openFronts: 0, alarm5Last30: 0 }).map(t => t.n)).toEqual(['702', '0']);
  });
});
