import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { courtDay, fmtDate, relDate } from '@/lib/date-utils';

describe('fmtDate', () => {
  it('formats date-only ISO string', () => {
    expect(fmtDate('2026-04-14')).toBe('Apr 14, 2026');
  });

  it('formats full ISO datetime', () => {
    expect(fmtDate('2026-04-14T12:00:00Z')).toBe('Apr 14, 2026');
  });

  it('formats another date correctly', () => {
    expect(fmtDate('2026-01-01')).toBe('Jan 1, 2026');
  });
});

describe('courtDay (SCOTUS decisions, stored as midnight UTC)', () => {
  it.each(['2026-06-26T00:00:00+00:00', '2026-06-26'])('%s is June 26 for every reader', (decidedAt) => {
    const stored = courtDay(decidedAt);
    expect(fmtDate(stored)).toBe('Jun 26, 2026');
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 26, 7, 0));
    expect(relDate(stored)).toBe('today');
    vi.setSystemTime(new Date(2026, 5, 27, 20, 0));
    expect(relDate(stored)).toBe('yesterday');
    vi.useRealTimers();
  });

  it('no date stays empty', () => {
    expect(courtDay(null)).toBe('');
  });

  it('a story published at exactly midnight UTC is a moment: it keeps the reader\'s own day', () => {
    const local = new Date('2026-06-26T00:00:00Z').getDate();
    expect(fmtDate('2026-06-26T00:00:00+00:00')).toBe(`Jun ${local}, 2026`);
  });
});

describe('relDate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-17T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns today for current date', () => {
    expect(relDate('2026-05-17')).toBe('today');
  });

  it('returns yesterday', () => {
    expect(relDate('2026-05-16')).toBe('yesterday');
  });

  it.each([[0, 5], [11, 59], [12, 1], [23, 55]])('counts calendar days at %i:%i local time', (hour, minute) => {
    vi.setSystemTime(new Date(2026, 4, 17, hour, minute));
    expect(relDate('2026-05-17')).toBe('today');
    expect(relDate(new Date(2026, 4, 17, 0, 1).toISOString())).toBe('today');
    expect(relDate(new Date(2026, 4, 16, 23, 59).toISOString())).toBe('yesterday');
    expect(relDate('2026-05-16')).toBe('yesterday');
    expect(relDate('2026-05-11')).toBe('6d ago');
  });

  it('counts right across the clock changes, and never goes negative', () => {
    vi.setSystemTime(new Date(2026, 2, 9, 0, 30));
    expect(relDate('2026-03-07')).toBe('2d ago');
    vi.setSystemTime(new Date(2026, 10, 2, 23, 30));
    expect(relDate('2026-10-31')).toBe('2d ago');
    expect(relDate('2026-11-03')).toBe('today');
  });

  it('returns Xd ago for 3 days', () => {
    expect(relDate('2026-05-14')).toBe('3d ago');
  });

  it('returns Xd ago for 6 days', () => {
    expect(relDate('2026-05-11')).toBe('6d ago');
  });

  it('returns Xw ago for 2 weeks', () => {
    expect(relDate('2026-05-03')).toBe('2w ago');
  });

  it('returns Xmo ago for 2 months', () => {
    expect(relDate('2026-03-17')).toBe('2mo ago');
  });
});
