// Sample event: a 24-hour college hackathon, generated relative to "now"
// so that one item is live, a few are done and the rest are upcoming,
// on any date. Pure: the caller passes the clock in.

import { EventItem, ItemStatus, RunEvent } from './types';

export const SAMPLE_EVENT_ID = 'sample-hackathon';

const MIN = 60_000;

interface Spec {
  id: string;
  title: string;
  /** Minutes from the start of the live item. Negative = earlier. */
  at: number;
  dur: number;
  min?: number;
  location: string;
  owner: string;
  fixed?: boolean;
  dependsOn?: string[];
}

const HALL = 'Main Hall';
const LAB = 'Lab';
const CAFE = 'Cafeteria';

// The live item is "workshop", starting at 0. The whole event runs from
// -150 to +1290 minutes: exactly 24 hours.
const SPECS: Spec[] = [
  { id: 'checkin', title: 'Check-in & registration', at: -150, dur: 60, location: HALL, owner: 'Ananya' },
  { id: 'opening', title: 'Opening ceremony', at: -90, dur: 30, location: HALL, owner: 'Rahul', dependsOn: ['checkin'] },
  { id: 'teams', title: 'Team formation', at: -60, dur: 45, location: HALL, owner: 'Rahul' },
  { id: 'workshop', title: 'Workshop: pitching your hack', at: 0, dur: 60, location: HALL, owner: 'Kavya' },
  { id: 'tea', title: 'Tea break', at: 60, dur: 30, min: 20, location: HALL, owner: 'Ananya' },
  { id: 'sponsor', title: 'Sponsor tech talk', at: 90, dur: 30, location: HALL, owner: 'Vikram' },
  { id: 'stream', title: 'Live stream: sponsor Q&A', at: 120, dur: 30, location: HALL, owner: 'Neha', fixed: true },
  { id: 'sprint1', title: 'Hacking sprint 1', at: 60, dur: 420, location: LAB, owner: 'Arjun', dependsOn: ['teams'] },
  { id: 'dinner', title: 'Dinner', at: 480, dur: 60, min: 40, location: CAFE, owner: 'Sana' },
  { id: 'sprint2', title: 'Hacking sprint 2 (overnight)', at: 540, dur: 540, location: LAB, owner: 'Arjun' },
  { id: 'breakfast', title: 'Breakfast', at: 1080, dur: 45, min: 30, location: CAFE, owner: 'Sana' },
  { id: 'demos', title: 'Demo presentations', at: 1140, dur: 60, location: HALL, owner: 'Kavya', dependsOn: ['sprint2'] },
  { id: 'judging', title: 'Final judging', at: 1200, dur: 60, location: HALL, owner: 'Dr. Iyer', fixed: true, dependsOn: ['demos'] },
  { id: 'awards', title: 'Awards & closing', at: 1260, dur: 30, location: HALL, owner: 'Rahul', dependsOn: ['judging'] },
];

/**
 * Build a fresh copy of the sample event.
 * The live item started 20 minutes before `now` (rounded down to 5 minutes).
 */
export function buildSampleEvent(now: Date, timezone: string): RunEvent {
  const fiveMin = 5 * MIN;
  const liveStart = Math.floor(now.getTime() / fiveMin) * fiveMin - 20 * MIN;

  const items: EventItem[] = SPECS.map((s) => {
    const start = new Date(liveStart + s.at * MIN).toISOString();
    const end = s.at + s.dur;
    const status: ItemStatus = s.id === 'workshop' ? 'live' : end <= 0 ? 'done' : 'upcoming';
    return {
      id: s.id,
      title: s.title,
      plannedStart: start,
      durationMin: s.dur,
      minDurationMin: s.min ?? s.dur,
      ownerName: s.owner,
      location: s.location,
      dependsOn: s.dependsOn ?? [],
      fixedStart: s.fixed ?? false,
      status,
      originalStart: start,
      originalDurationMin: s.dur,
    };
  });

  return { id: SAMPLE_EVENT_ID, name: 'Campus Hack 24', timezone, items };
}
