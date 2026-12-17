import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { RecurrenceConfig } from './recurrence';
import { EventStop } from './stops';

// Unfinished New Event forms, kept on this phone as they're typed. The form
// used to live in memory only, so leaving Ping to look up an address in
// Messages lost all of it whenever iOS closed the app in the background, or
// the sheet got swiped down (reported 2026-12-16). Separate from "Save for
// later" drafts, which are real events rows: these need no title, no
// network, and remember who was picked.

// Everything the form holds. Dates are what the pickers show (the clock on
// the wall, no zone), so a draft reopened in another time zone still reads
// 6:00 PM. Photos are gallery URLs or file names in PHOTO_DIR.
export type EventDraftForm = {
  title: string;
  description: string;
  location: string;
  eventDate: string;
  endDate: string | null;
  isMultiDay: boolean;
  isAllDay: boolean;
  stops: EventStop[];
  recurrence: RecurrenceConfig | null;
  reminderMinutes: number | null;
  isImportantDate: boolean;
  timeZone: string;
  zoneFromLocation: boolean;
  zonePicked: boolean;
  isPublic: boolean;
  discoverable: boolean;
  discoverCategory: string;
  capacity: string;
  price: string;
  imageUri: string | null;
  originalImageUri: string | null;
  galleryImageUrl: string | null;
  contactIds: string[];
  coHostIds: string[];
  groupIds: string[];
  excludedGroupMemberIds: string[];
  items: { name: string; qty: string; allowCustom: boolean }[];
};

// The phone-calendar item a draft was started from ("Invite People" on
// one), so finishing the draft later still replaces it.
export type DraftSource = {
  id: string;
  isPersonal: boolean;
  recurrenceRule: any;
  startDate: Date;
};

export type EventDraft = {
  id: string;
  savedAt: number;
  // Home offers to pick it back up - on until the person finishes it,
  // dismisses that card, or chooses Save Draft themselves.
  remind: boolean;
  source: DraftSource | null;
  form: EventDraftForm;
};

const storageKey = (userId: string) => `ping.eventDrafts.${userId}`;
const PHOTO_DIR = FileSystem.documentDirectory ? `${FileSystem.documentDirectory}event-drafts/` : null;

export function toWallClock(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
}

export function fromWallClock(s: string): Date {
  const [y, mo, d, h, mi] = s.split(/[-T:]/).map(Number);
  return new Date(y, mo - 1, d, h, mi);
}

// Whether there's anything worth keeping. Just opening the form, or
// tapping a different day, isn't.
export function draftHasContent(form: EventDraftForm): boolean {
  return (
    [form.title, form.description, form.location].some((t) => t.trim() !== '') ||
    form.contactIds.length > 0 ||
    form.coHostIds.length > 0 ||
    form.groupIds.length > 0 ||
    form.items.length > 0 ||
    form.stops.length > 0 ||
    !!form.imageUri
  );
}

// Reads and writes run one at a time, in the order they were asked for, so
// a save already under way can't bring back a draft that was just finished.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job);
  queue = run.catch(() => {});
  return run;
}

async function read(userId: string): Promise<EventDraft[]> {
  const raw = await AsyncStorage.getItem(storageKey(userId));
  if (!raw) return [];
  const drafts: EventDraft[] = JSON.parse(raw);
  for (const d of drafts) {
    if (d.source) d.source.startDate = new Date(d.source.startDate);
    const end = d.form.recurrence?.end;
    if (end?.type === 'onDate') end.date = new Date(end.date);
  }
  return drafts;
}

const write = (userId: string, drafts: EventDraft[]) =>
  AsyncStorage.setItem(storageKey(userId), JSON.stringify(drafts));

const isRemote = (uri: string) => /^https?:/.test(uri);

// A picked photo sits in the cache, which iOS empties when it likes, so the
// draft keeps its own copy. Only the name is stored: the app's folder moves
// with every update.
async function keepPhoto(uri: string | null, draftId: string): Promise<string | null> {
  if (!uri || isRemote(uri) || !PHOTO_DIR) return uri && isRemote(uri) ? uri : null;
  const base = uri.split('/').pop()!;
  const name = base.startsWith(draftId) ? base : `${draftId}-${base}`;
  try {
    await FileSystem.makeDirectoryAsync(PHOTO_DIR, { intermediates: true });
    const { exists } = await FileSystem.getInfoAsync(PHOTO_DIR + name);
    if (!exists) await FileSystem.copyAsync({ from: uri, to: PHOTO_DIR + name });
    return name;
  } catch (err) {
    console.error('Error keeping a draft photo:', err);
    return null;
  }
}

// The photo to show when a draft is reopened, or null if it's gone.
export async function draftPhotoUri(stored: string | null): Promise<string | null> {
  if (!stored || isRemote(stored)) return stored;
  if (!PHOTO_DIR) return null;
  try {
    return (await FileSystem.getInfoAsync(PHOTO_DIR + stored)).exists ? PHOTO_DIR + stored : null;
  } catch {
    return null;
  }
}

// Newest first.
export async function getEventDrafts(userId: string): Promise<EventDraft[]> {
  try {
    const drafts = await inOrder(() => read(userId));
    return drafts.sort((a, b) => b.savedAt - a.savedAt);
  } catch (err) {
    console.error('Error reading event drafts:', err);
    return [];
  }
}

export async function saveEventDraft(userId: string, draft: Omit<EventDraft, 'savedAt'>): Promise<void> {
  try {
    await inOrder(async () => {
      const form = {
        ...draft.form,
        imageUri: await keepPhoto(draft.form.imageUri, draft.id),
        originalImageUri: await keepPhoto(draft.form.originalImageUri, draft.id),
      };
      const others = (await read(userId)).filter((d) => d.id !== draft.id);
      await write(userId, [...others, { ...draft, form, savedAt: Date.now() }]);
    });
  } catch (err) {
    console.error('Error saving event draft:', err);
  }
}

// Stops Home from bringing it up. It stays in Drafts.
export async function stopDraftReminder(userId: string, id: string): Promise<void> {
  try {
    await inOrder(async () =>
      write(userId, (await read(userId)).map((d) => (d.id === id ? { ...d, remind: false } : d)))
    );
  } catch (err) {
    console.error('Error updating event draft:', err);
  }
}

export async function removeEventDraft(userId: string, id: string): Promise<void> {
  try {
    await inOrder(async () => {
      const drafts = await read(userId);
      if (drafts.some((d) => d.id === id)) await write(userId, drafts.filter((d) => d.id !== id));
      if (!PHOTO_DIR || !(await FileSystem.getInfoAsync(PHOTO_DIR)).exists) return;
      const names = await FileSystem.readDirectoryAsync(PHOTO_DIR);
      await Promise.all(
        names.filter((n) => n.startsWith(id)).map((n) => FileSystem.deleteAsync(PHOTO_DIR + n, { idempotent: true }))
      );
    });
  } catch (err) {
    console.error('Error removing event draft:', err);
  }
}

// For account deletion.
export async function clearEventDrafts(userId: string): Promise<void> {
  for (const d of await getEventDrafts(userId)) await removeEventDraft(userId, d.id);
}
