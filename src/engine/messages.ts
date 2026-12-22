// Short, copyable messages for the people affected by a replan. Pure.

import { formatClock, parseInstant } from './replan';
import { ReplanResult, RunEvent } from './types';

export interface PersonMessage {
  ownerName: string;
  itemIds: string[];
  text: string;
}

export interface Shortened {
  itemId: string;
  title: string;
  location: string;
  oldDurationMin: number;
  newDurationMin: number;
}

function span(startIso: string, endIso: string, tz: string): string {
  return `${formatClock(parseInstant(startIso, 'start'), tz)}–${formatClock(parseInstant(endIso, 'end'), tz)}`;
}

/** One message per person to tell, naming each of their items with old time, new time and location. */
export function notifyMessages(event: RunEvent, result: ReplanResult): PersonMessage[] {
  const tz = event.timezone;
  const items = new Map(event.items.map((i) => [i.id, i]));
  return result.notify.map((person) => {
    const lines = person.itemIds.map((id) => {
      const item = items.get(id)!;
      const where = item.location ? ` (${item.location})` : '';
      const conflict = result.conflicts.find((c) => c.itemId === id);
      if (conflict) {
        const at = formatClock(parseInstant(conflict.fixedStart, 'fixedStart'), tz);
        return `${item.title}${where} stays fixed at ${at}, but the item before it now finishes ${conflict.missedMin} min late.`;
      }
      const c = result.changes.find((x) => x.itemId === id)!;
      return `${item.title}${where} is now ${span(c.newStart, c.newEnd, tz)}, was ${span(c.oldStart, c.oldEnd, tz)}.`;
    });
    return {
      ownerName: person.ownerName,
      itemIds: person.itemIds,
      text: `Hi ${person.ownerName}, ${event.name} is running late. ${lines.join(' ')}`,
    };
  });
}

/** Flexible items (usually breaks) that were shortened to absorb the delay. */
export function shortenedItems(event: RunEvent, result: ReplanResult): Shortened[] {
  return result.changes
    .filter((c) => c.absorbedMin > 0)
    .map((c) => ({
      itemId: c.itemId,
      title: c.title,
      location: event.items.find((i) => i.id === c.itemId)?.location ?? '',
      oldDurationMin: c.oldDurationMin,
      newDurationMin: c.newDurationMin,
    }));
}
