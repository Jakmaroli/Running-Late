// Event storage rules:
//  - Each item keeps its original start and duration; they are never overwritten.
//  - Every save bumps `version`. A save based on an older version is rejected.
//  - Saves are serialised with a short-lived lock key, because KVS has no
//    compare-and-set for plain values.
//  - Before each Apply a snapshot is stored; Undo restores it, but only if
//    nothing else changed since that Apply.

import {
  applyReplan,
  applyRescueOption,
  buildSampleEvent,
  currentConflicts,
  findRescue,
  ItemStatus,
  minutesBehindPlan,
  replan,
  ReplanError,
  ReplanResult,
  RescueOption,
} from '../engine';
import type { ApplyResponse, EventState, StoredEvent } from '../shared/api';
import { EventInput, inputToStored, validateEventInput } from '../shared/eventInput';
import { AppError } from './errors';
import { Kv } from './kv';

export const ACTIVE_KEY = 'active-event';
export const eventKey = (id: string) => `event:${id}`;
export const undoKey = (id: string) => `undo:${id}`;
export const lockKey = (id: string) => `lock:${id}`;
const LOCK_TTL_SECONDS = 30;

interface UndoSnapshot {
  /** The event exactly as it was before the Apply. */
  event: StoredEvent;
  /** Undo is allowed only while the event is still at this version. */
  forVersion: number;
  label: string;
}

async function withLock<T>(kv: Kv, eventId: string, fn: () => Promise<T>): Promise<T> {
  if (!(await kv.tryLock(lockKey(eventId), LOCK_TTL_SECONDS))) {
    throw new AppError('BUSY', 'Someone else is saving this event right now. Try again in a moment.');
  }
  try {
    return await fn();
  } finally {
    await kv.unlock(lockKey(eventId));
  }
}

async function loadEvent(kv: Kv, eventId: string): Promise<StoredEvent> {
  const event = await kv.get<StoredEvent>(eventKey(eventId));
  if (!event) throw new AppError('NOT_FOUND', 'This event no longer exists. Reload the page.');
  return event;
}

function assertVersion(event: StoredEvent, expectedVersion: number): void {
  if (event.version !== expectedVersion) {
    throw new AppError(
      'VERSION_CONFLICT',
      'Someone else changed this event after you opened it. Reload to see their changes, then try again.',
    );
  }
}

function runReplan(event: StoredEvent, itemId: string, delayMin: number): ReplanResult {
  try {
    return replan(event, itemId, delayMin);
  } catch (err) {
    if (err instanceof ReplanError) throw new AppError('REPLAN_FAILED', err.message);
    throw err;
  }
}

async function stateOf(kv: Kv, event: StoredEvent | null): Promise<EventState> {
  if (!event) return { event: null, undo: null, behindPlanMin: 0, conflicts: [] };
  const snap = await kv.get<UndoSnapshot>(undoKey(event.id));
  let conflicts: EventState['conflicts'] = [];
  try {
    conflicts = currentConflicts(event);
  } catch {
    conflicts = [];
  }
  return {
    event,
    undo: snap && snap.forVersion === event.version ? { label: snap.label } : null,
    behindPlanMin: minutesBehindPlan(event),
    conflicts,
  };
}

export async function getState(kv: Kv): Promise<EventState> {
  const activeId = await kv.get<string>(ACTIVE_KEY);
  if (!activeId) return stateOf(kv, null);
  return stateOf(kv, (await kv.get<StoredEvent>(eventKey(activeId))) ?? null);
}

/** Replace the active event with a fresh sample, relative to `now`. */
export async function loadSample(kv: Kv, timezone: string, now: Date): Promise<EventState> {
  const fresh = buildSampleEvent(now, timezone);
  return withLock(kv, fresh.id, async () => {
    const existing = await kv.get<StoredEvent>(eventKey(fresh.id));
    const event: StoredEvent = {
      ...fresh,
      items: fresh.items.map((i) => ({
        ...i,
        originalStart: i.originalStart ?? i.plannedStart,
        originalDurationMin: i.originalDurationMin ?? i.durationMin,
      })),
      // Keep counting up so any tab still showing the old copy gets a conflict.
      version: (existing?.version ?? 0) + 1,
      updatedAt: now.toISOString(),
    };
    // If a different event (one the user created) was active, it is replaced and removed.
    const activeId = await kv.get<string>(ACTIVE_KEY);
    const replaced = activeId && activeId !== event.id ? [eventKey(activeId), undoKey(activeId)] : [];
    await kv.write([[eventKey(event.id), event], [ACTIVE_KEY, event.id]], [undoKey(event.id), ...replaced]);
    return stateOf(kv, event);
  });
}

export async function setStatus(
  kv: Kv,
  input: {
    eventId: string;
    itemId: string;
    status: ItemStatus;
    expectedVersion: number;
    /** When marking an item live, also mark this other live item in the same location done. */
    alsoDoneItemId?: string;
  },
  now: Date,
): Promise<EventState> {
  return withLock(kv, input.eventId, async () => {
    const event = await loadEvent(kv, input.eventId);
    assertVersion(event, input.expectedVersion);
    const target = event.items.find((i) => i.id === input.itemId);
    if (!target) {
      throw new AppError('NOT_FOUND', 'That item is no longer in this event. Reload the page.');
    }
    if (input.alsoDoneItemId !== undefined) {
      const other = event.items.find((i) => i.id === input.alsoDoneItemId);
      const sameRoom = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
      if (
        !other ||
        other.id === target.id ||
        other.status !== 'live' ||
        !sameRoom(other.location, target.location)
      ) {
        throw new AppError('INVALID_INPUT', 'The other item is no longer live in this location. Reload the page.');
      }
    }
    const next: StoredEvent = {
      ...event,
      items: event.items.map((i) => {
        if (i.id === input.itemId) return { ...i, status: input.status };
        if (i.id === input.alsoDoneItemId) return { ...i, status: 'done' as const };
        return i;
      }),
      version: event.version + 1,
      updatedAt: now.toISOString(),
    };
    await kv.write([[eventKey(next.id), next]]);
    return stateOf(kv, next);
  });
}

/** Read-only: what would happen if this item ran late. */
export async function previewDelay(
  kv: Kv,
  input: { eventId: string; itemId: string; delayMin: number },
): Promise<ReplanResult> {
  const event = await loadEvent(kv, input.eventId);
  return runReplan(event, input.itemId, input.delayMin);
}

export async function applyDelay(
  kv: Kv,
  input: { eventId: string; itemId: string; delayMin: number; expectedVersion: number },
  now: Date,
): Promise<Omit<ApplyResponse, 'comments'>> {
  return withLock(kv, input.eventId, async () => {
    const event = await loadEvent(kv, input.eventId);
    assertVersion(event, input.expectedVersion);
    // Recompute on the server from stored data; never trust a client preview.
    const result = runReplan(event, input.itemId, input.delayMin);
    const replanned = applyReplan(event, result) as StoredEvent;
    const next: StoredEvent = { ...replanned, version: event.version + 1, updatedAt: now.toISOString() };
    const title = event.items.find((i) => i.id === input.itemId)!.title;
    const snap: UndoSnapshot = { event, forVersion: next.version, label: `+${input.delayMin} min on "${title}"` };
    await kv.write([
      [eventKey(next.id), next],
      [undoKey(next.id), snap],
    ]);
    return { state: await stateOf(kv, next), result };
  });
}

/**
 * Apply one way of saving a fixed item. The options are worked out again here from the
 * stored event, so only a fix that still holds can be saved. Undo restores the plan before it.
 */
export async function applyRescue(
  kv: Kv,
  input: { eventId: string; optionId: string; expectedVersion: number },
  now: Date,
): Promise<{ state: EventState; option: RescueOption }> {
  return withLock(kv, input.eventId, async () => {
    const event = await loadEvent(kv, input.eventId);
    assertVersion(event, input.expectedVersion);
    const option = findRescue(event)?.options.find((o) => o.id === input.optionId);
    if (!option) throw new AppError('NOT_FOUND', 'That fix no longer works for this plan. Reload the page.');
    const next: StoredEvent = {
      ...(applyRescueOption(event, option) as StoredEvent),
      version: event.version + 1,
      updatedAt: now.toISOString(),
    };
    const snap: UndoSnapshot = { event, forVersion: next.version, label: option.title };
    await kv.write([
      [eventKey(next.id), next],
      [undoKey(next.id), snap],
    ]);
    return { state: await stateOf(kv, next), option };
  });
}

export async function undo(
  kv: Kv,
  input: { eventId: string; expectedVersion: number },
  now: Date,
): Promise<EventState> {
  return withLock(kv, input.eventId, async () => {
    const event = await loadEvent(kv, input.eventId);
    assertVersion(event, input.expectedVersion);
    const snap = await kv.get<UndoSnapshot>(undoKey(event.id));
    if (!snap || snap.forVersion !== event.version) {
      throw new AppError('NOTHING_TO_UNDO', 'There is no change to undo. Undo only works right after Apply.');
    }
    // Restore the old content but keep the version moving forward.
    const restored: StoredEvent = { ...snap.event, version: event.version + 1, updatedAt: now.toISOString() };
    await kv.write([[eventKey(restored.id), restored]], [undoKey(restored.id)]);
    return stateOf(kv, restored);
  });
}

function assertValidInput(input: EventInput): void {
  const errors = validateEventInput(input);
  if (errors.length > 0) {
    throw new AppError('INVALID_INPUT', 'Fix the highlighted fields and save again.', errors);
  }
}

/**
 * Create a new event and make it the active one, replacing the current event.
 * `replacing` names the event (and version) the user saw when they chose to replace it;
 * if the active event has changed since, nothing is replaced.
 */
export async function createEvent(
  kv: Kv,
  input: EventInput,
  replacing: { eventId: string; version: number } | null,
  now: Date,
  newId: string,
): Promise<EventState> {
  assertValidInput(input);
  return withLock(kv, 'active', async () => {
    const activeId = await kv.get<string>(ACTIVE_KEY);
    const current = activeId ? await kv.get<StoredEvent>(eventKey(activeId)) : undefined;
    if (current && (!replacing || replacing.eventId !== current.id || replacing.version !== current.version)) {
      throw new AppError(
        'VERSION_CONFLICT',
        `“${current.name}” changed (or was replaced) after you opened this form. Reload to see it, then try again.`,
      );
    }
    const event = inputToStored(input, newId, 1, now);
    await kv.write(
      [
        [eventKey(event.id), event],
        [ACTIVE_KEY, event.id],
      ],
      current ? [eventKey(current.id), undoKey(current.id)] : [],
    );
    return stateOf(kv, event);
  });
}

/** Save edits to the event's details and rows. Clears Undo, because the plan itself was edited. */
export async function updateEvent(
  kv: Kv,
  input: { eventId: string; expectedVersion: number; event: EventInput },
  now: Date,
): Promise<EventState> {
  assertValidInput(input.event);
  return withLock(kv, input.eventId, async () => {
    const existing = await loadEvent(kv, input.eventId);
    assertVersion(existing, input.expectedVersion);
    // Changing the zone would silently move every start time, so it is fixed once the event exists.
    if (input.event.timezone !== existing.timezone) {
      throw new AppError('INVALID_INPUT', 'Fix the highlighted fields and save again.', [
        { row: null, field: 'timezone', message: 'The timezone can’t be changed after the event is created.' },
      ]);
    }
    const next = inputToStored(input.event, existing.id, existing.version + 1, now, existing);
    await kv.write([[eventKey(next.id), next]], [undoKey(next.id)]);
    return stateOf(kv, next);
  });
}