// Shared phone-matching utilities.
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 11 && digits.startsWith('1')) {
    return digits.slice(1);
  }
  return digits;
}

const labelRank = (label?: string) => {
  if (/fax|pager/i.test(label || '')) return 2;
  return /mobile|cell|iphone/i.test(label || '') ? 0 : 1;
};

// Which of a phone contact's numbers to import. Invites go out by text, so a
// mobile number beats whichever happens to be listed first (often an old
// "home" landline). Otherwise keeps the phone's own order, with fax/pager
// last. Goes by the label only - a cell number saved as "home" looks like
// any other home number. Labels are free text and vary by platform
// ("mobile", "iPhone", "faxHome", "_$!<Mobile>!$_"), hence the loose match.
export function pickBestPhone(
  numbers: { number?: string; label?: string }[] | null | undefined
): string | null {
  let best: { number: string; rank: number } | null = null;
  for (const n of numbers || []) {
    if (!n.number) continue;
    const r = labelRank(n.label);
    if (!best || r < best.rank) best = { number: n.number, rank: r };
  }
  return best?.number ?? null;
}

export const formatPhone = (phone: string | null) => {
  if (!phone) return null;
  const d = normalizePhone(phone);
  if (d && d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return phone;
};

// "David Hardy" and "Hardy David" are the same person to a human - phone
// imports sometimes flip first/last - so names compare by their words
// regardless of order.
export const nameKey = (name: string) =>
  name
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');

export type MobileUpgrade = { id: string; name: string; oldPhone: string; newPhone: string };

// Ping contacts saved with a landline whose card in the phone also has a
// mobile number (imports used to take the first number listed). A wrong
// number would text a stranger, so the card must match on both name and
// saved number, and anything ambiguous is left alone: cards that disagree on
// the mobile, or a mobile another contact already has. People already on
// Ping are skipped - invites reach them in the app.
export function findMobileUpgrades(
  contacts: { id: string; name: string; phone: string | null; linked_user_id: string | null }[],
  deviceContacts: { name?: string; phoneNumbers?: { number?: string; label?: string }[] }[]
): MobileUpgrade[] {
  const cardsByName = new Map<string, { phone: string | null; mobile: boolean }[][]>();
  for (const d of deviceContacts) {
    if (!d.name || !d.phoneNumbers?.length) continue;
    const numbers = d.phoneNumbers.map((n) => ({
      phone: normalizePhone(n.number),
      mobile: labelRank(n.label) === 0,
    }));
    const key = nameKey(d.name);
    cardsByName.set(key, [...(cardsByName.get(key) || []), numbers]);
  }

  const found: MobileUpgrade[] = [];
  for (const c of contacts) {
    const saved = normalizePhone(c.phone);
    if (!saved || c.linked_user_id) continue;
    const cards = (cardsByName.get(nameKey(c.name)) || []).filter((card) => card.some((n) => n.phone === saved));
    // Already a mobile number.
    if (cards.some((card) => card.some((n) => n.phone === saved && n.mobile))) continue;
    const mobiles = new Set<string>();
    for (const card of cards) {
      const mobile = card.find((n) => n.mobile && n.phone && n.phone.length >= 10)?.phone;
      if (mobile) mobiles.add(mobile);
    }
    if (mobiles.size !== 1) continue;
    found.push({ id: c.id, name: c.name, oldPhone: saved, newPhone: [...mobiles][0] });
  }

  const uses = new Map<string, number>();
  for (const p of [...contacts.map((c) => normalizePhone(c.phone)), ...found.map((f) => f.newPhone)]) {
    if (p) uses.set(p, (uses.get(p) || 0) + 1);
  }
  return found.filter((f) => uses.get(f.newPhone) === 1);
}

type SupabaseClient = any;

export type Contact = {
  id: string;
  owner_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  linked_user_id: string | null;
  removed_at?: string | null;
};

type MinimalContact = { id: string; phone: string | null; linked_user_id: string | null };

// A contact created before the other person had an account (or before
// they'd set this phone number) is stuck with linked_user_id: null forever
// otherwise, since linking only ran once at creation time. Re-check right
// before it matters (adding it, or sending an invite to it) so it self-heals
// the moment a matching profile shows up. Generic over T so each screen's
// own (slightly different) local Contact shape can be passed straight in.
export async function healContactLink<T extends MinimalContact>(supabase: SupabaseClient, contact: T): Promise<T> {
  if (contact.linked_user_id || !contact.phone) return contact;

  const { data: profileMatch } = await supabase
    .from('profiles')
    .select('id')
    .eq('phone', contact.phone)
    .maybeSingle();

  if (!profileMatch?.id) return contact;

  const { error } = await supabase.from('contacts').update({ linked_user_id: profileMatch.id }).eq('id', contact.id);

  return error ? contact : { ...contact, linked_user_id: profileMatch.id };
}

export async function findOrCreateContact(
  supabase: SupabaseClient,
  ownerId: string,
  name: string,
  rawPhone?: string | null
): Promise<{ contact: Contact; wasExisting: boolean }> {
  const phone = normalizePhone(rawPhone);

  if (phone) {
    const { data: existing } = await supabase
      .from('contacts')
      .select('*')
      .eq('owner_id', ownerId)
      .eq('phone', phone)
      // Active contact first if a removed one shares the number.
      .order('removed_at', { ascending: true, nullsFirst: true })
      .limit(1)
      .maybeSingle();

    if (existing) {
      // Removed from Settings -> Contacts earlier and now added/imported
      // again: bring it back rather than leaving it hidden (or creating a
      // second row with the same number).
      if ((existing as Contact).removed_at) {
        await supabase.from('contacts').update({ removed_at: null, name }).eq('id', existing.id);
        (existing as Contact).removed_at = null;
        (existing as Contact).name = name;
      }
      const healed = await healContactLink(supabase, existing as Contact);
      return { contact: healed, wasExisting: true };
    }
  }

  let linkedUserId: string | null = null;
  if (phone) {
    const { data: profileMatch } = await supabase
      .from('profiles')
      .select('id')
      .eq('phone', phone)
      .maybeSingle();
    linkedUserId = profileMatch?.id || null;
  }

  const { data: created, error } = await supabase
    .from('contacts')
    .insert([{ owner_id: ownerId, name, phone, linked_user_id: linkedUserId }])
    .select()
    .single();

  if (error) throw error;
  return { contact: created as Contact, wasExisting: false };
}

export async function getAlreadyInvitedPhones(
  supabase: SupabaseClient,
  eventId: string
): Promise<Set<string>> {
  const { data } = await supabase
    .from('invitees')
    .select('contacts(phone), profiles(phone)')
    .eq('event_id', eventId);

  const phones = new Set<string>();
  (data || []).forEach((row: any) => {
    const p = normalizePhone(row.contacts?.phone) || normalizePhone(row.profiles?.phone);
    if (p) phones.add(p);
  });
  return phones;
}

// invitees is unique on (event_id, user_id), and one duplicate fails the
// whole batch insert - nobody gets invited (TestFlight feedback 74/75: the
// host was in their own group, linked to their own account). Drops rows for
// anyone already on the event, or twice in the batch.
export async function dropAccountsAlreadyInvited<T extends { user_id: string | null }>(
  supabase: SupabaseClient,
  eventId: string,
  rows: T[]
): Promise<T[]> {
  const { data } = await supabase.from('invitees').select('user_id').eq('event_id', eventId);
  const onEvent = new Set((data || []).map((r: any) => r.user_id).filter(Boolean));
  return rows.filter((r) => {
    if (!r.user_id) return true;
    if (onEvent.has(r.user_id)) return false;
    onEvent.add(r.user_id);
    return true;
  });
}
