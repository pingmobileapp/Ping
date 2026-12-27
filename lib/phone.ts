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

// Which of a phone contact's numbers to import. Invites go out by text, so a
// mobile number beats whichever happens to be listed first (often an old
// "home" landline). Otherwise keeps the phone's own order, with fax/pager
// last. Goes by the label only - a cell number saved as "home" looks like
// any other home number. Labels are free text and vary by platform
// ("mobile", "iPhone", "faxHome", "_$!<Mobile>!$_"), hence the loose match.
export function pickBestPhone(
  numbers: { number?: string; label?: string }[] | null | undefined
): string | null {
  const rank = (label?: string) => {
    if (/fax|pager/i.test(label || '')) return 2;
    return /mobile|cell|iphone/i.test(label || '') ? 0 : 1;
  };
  let best: { number: string; rank: number } | null = null;
  for (const n of numbers || []) {
    if (!n.number) continue;
    const r = rank(n.label);
    if (!best || r < best.rank) best = { number: n.number, rank: r };
  }
  return best?.number ?? null;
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
