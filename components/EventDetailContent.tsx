import { degrees } from '../lib/region';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  Platform,
  KeyboardAvoidingView,
  Keyboard,
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  ActionSheetIOS,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { supabase } from '../supabase';
import { useAuth } from '../lib/AuthContext';
import ShareInviteModal from './ShareInviteModal';
import EditEventModal, { EditableEvent } from './EditEventModal';
import NonAppInviteQueue, { QueueContact } from './NonAppInviteQueue';
import PhotoViewerModal from './PhotoViewerModal';
import Avatar from './Avatar';
import { colors, cardFrameGradient, EVENT_IMAGE_ASPECT_RATIO } from '../lib/theme';
import { notify } from '../lib/notify';
import { alertUnreachable, confirmDeleteEvent, deleteEvent } from '../lib/deleteEvent';
import { submitRsvp, RsvpStatus, findMySeriesInvites, submitSeriesRsvp, askRsvpScope, showRsvpError } from '../lib/rsvp';
import { removeEventFromDeviceCalendar, syncAcceptedEventToDeviceCalendar } from '../lib/pingCalendarSync';
import { scheduleEventReminder, cancelEventReminder, REMINDER_OPTIONS } from '../lib/eventReminders';
import { displayName } from '../lib/displayName';
import { formatEventDate, formatEventTime, isMultiDayEvent } from '../lib/eventDate';
import { timeInEventZone, zoneLabel } from '../lib/timeZones';
import { formatStopDay, parseStops } from '../lib/stops';
import { openInMaps } from '../lib/maps';
import { DailyWeather, fetchWeatherForEvents } from '../lib/eventWeather';
import { formatPrice } from '../lib/pricing';
import { startEventCheckout } from '../lib/discoverCheckout';
import { reportContent, blockUser } from '../lib/moderation';
import { goodMoment } from '../lib/review';
import { getHiddenEventIds, hiddenPingKey, hideEvent, unhideEvent } from '../lib/hiddenEvents';
import { toListingActivity, activityKey, fetchInterestedKeys, toggleInterest } from '../lib/discoverActivities';
import TicketModal from './TicketModal';
import BringItemAdder from './BringItemAdder';

// Matches a US phone number in free-form text, with or without a leading
// +1/1, and with dashes/dots/spaces/parens or none at all - descriptions
// are arbitrary host-typed text ("RSVP to Honey 208-570-3390"), not
// structured data, so this is the only way to make a number mentioned
// there actually tappable.
const PHONE_REGEX = /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g;

// Splits a description into plain-string and phone-number chunks so the
// JSX can render the phone parts as their own tappable inline <Text>.
function splitTextWithPhones(text: string): Array<string | { phone: string }> {
  const parts: Array<string | { phone: string }> = [];
  let lastIndex = 0;
  for (const match of text.matchAll(PHONE_REGEX)) {
    const index = match.index ?? 0;
    if (index > lastIndex) parts.push(text.slice(lastIndex, index));
    parts.push({ phone: match[0] });
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}

type EventDetail = {
  id: string;
  title: string;
  location: string;
  event_date: string;
  end_date: string | null;
  is_all_day: boolean;
  host_id: string | null;
  is_public: boolean;
  discoverable: boolean;
  discover_category: string | null;
  capacity: number | null;
  accepted_count: number | null;
  price_cents: number | null;
  image_url: string | null;
  image_url_full: string | null;
  status: 'sent' | 'draft';
  description: string | null;
  recurrence_id: string | null;
  group_id: string | null;
  stops?: unknown;
  time_zone?: string | null;
};

type InviteeRow = {
  id: string;
  user_id: string | null;
  rsvp_status: RsvpStatus;
  reminder_minutes_before: number | null;
  invited_via: string | null;
  profiles: { full_name: string | null; email: string | null; avatar_url: string | null } | null;
  contacts: { name: string | null; phone: string | null } | null;
};

type HostProfile = { full_name: string | null; email: string | null; avatar_url: string | null };
type CoHostRow = { user_id: string; profiles: HostProfile | null };

type ClaimRow = { id: string; invitee_id: string; quantity: number; note: string | null };

type ItemRow = {
  id: string;
  name: string;
  quantity_needed: number;
  allow_custom: boolean;
  item_claims: ClaimRow[];
};

// Events whose "bring something" pop-up already showed since the app
// launched - once per event per launch, so reopening the same event doesn't
// nag, but it still comes back later if they never signed up.
const itemPromptShownFor = new Set<string>();

const RSVP_OPTIONS: { label: string; value: 'accepted' | 'declined' | 'interested' }[] = [
  { label: 'Accept', value: 'accepted' },
  { label: 'Interested', value: 'interested' },
  { label: 'Decline', value: 'declined' },
];

type Props = {
  eventId: string;
  onClose: () => void;
  variant?: 'modal' | 'page';
  onOpenMessages?: () => void;
};

export default function EventDetailContent({ eventId, onClose, variant = 'modal', onOpenMessages }: Props) {
  const { session } = useAuth();

  const [event, setEvent] = useState<EventDetail | null>(null);
  const [hostProfile, setHostProfile] = useState<HostProfile | null>(null);
  const [coHosts, setCoHosts] = useState<CoHostRow[]>([]);
  const [groupName, setGroupName] = useState<string | null>(null);
  const [invitees, setInvitees] = useState<InviteeRow[]>([]);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [weather, setWeather] = useState<DailyWeather>(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [addingItem, setAddingItem] = useState(false);
  const [customDraftByItem, setCustomDraftByItem] = useState<Record<string, string>>({});
  const [shareModalVisible, setShareModalVisible] = useState(false);
  const [editModalVisible, setEditModalVisible] = useState(false);
  const [photoViewerVisible, setPhotoViewerVisible] = useState(false);
  const [smsQueueVisible, setSmsQueueVisible] = useState(false);
  // Only meaningful for a paid Discover Ping's "Interested" button, which
  // is the Discover star (discover_interests) rather than an RSVP status -
  // see the comment by isPaidDiscoverEvent below for why.
  const [interestedStar, setInterestedStar] = useState(false);
  const [ticketModalVisible, setTicketModalVisible] = useState(false);

  const myInvitee = invitees.find((inv) => inv.user_id === session?.user?.id) || null;
  const coHostIds = coHosts.map((c) => c.user_id);
  const isHost = event?.host_id === session?.user?.id || coHostIds.includes(session?.user?.id || '');

  // Whether this person has hidden this Ping from their own calendar - see
  // the ••• menu below (handleMoreMenu).
  const [hiddenForMe, setHiddenForMe] = useState(false);
  useEffect(() => {
    getHiddenEventIds().then((ids) => setHiddenForMe(ids.has(hiddenPingKey(eventId))));
  }, [eventId]);
  const isAtCapacity =
    !!event && event.capacity != null && (event.accepted_count ?? 0) >= event.capacity;
  // Accept/Decline as a plain RSVP choice doesn't make sense once money is
  // involved - Decline is meaningless (nobody "declines" a ticket they'd
  // have to buy to hold in the first place) and Accept has to mean "pay"
  // rather than a free-form status flip. Interested becomes the Discover
  // star instead of an RSVP status for the same reason (see
  // handleToggleInterestStar) - it's scoped to discoverable+priced only,
  // not every Discover Ping, since a free Discover Ping's RSVP row still
  // works exactly like a normal invite.
  const isPaidDiscoverEvent = !!event && event.discoverable && event.price_cents != null && event.price_cents > 0;
  // Every host - primary or co-host - for notifications that should reach
  // whoever's actually responsible for the event, not just event.host_id.
  const allHostIds = [event?.host_id, ...coHostIds].filter((id): id is string => !!id);
  const unclaimedCount = items.filter(
    (item) => item.item_claims.reduce((sum, c) => sum + c.quantity, 0) < item.quantity_needed
  ).length;
  // unclaimedCount alone missed the actual point of the banner: it only
  // asks "does the event still need someone" - if other guests already
  // filled every item, this stayed 0 even for a guest who personally never
  // claimed anything, so they never got nudged. This tracks that instead.
  const myClaimedAnything = items.some((item) =>
    item.item_claims.some((c) => c.invitee_id === myInvitee?.id)
  );
  const scrollRef = useRef<ScrollView>(null);
  const itemsSectionY = useRef(0);
  const scrollToItems = () => scrollRef.current?.scrollTo({ y: itemsSectionY.current - 12, animated: true });

  // The "items still need someone" banner alone was too easy to miss
  // (TestFlight feedback, build 105), so a guest who's going or interested,
  // hasn't claimed anything, and is looking at an event that still needs
  // things gets asked directly. Also fires right after tapping Accept or
  // Interested, since that changes rsvp_status. Hosts and co-hosts never
  // see it - they're the ones who made the list.
  useEffect(() => {
    if (loading || !event || !myInvitee || isHost) return;
    if (myInvitee.rsvp_status !== 'accepted' && myInvitee.rsvp_status !== 'interested') return;
    if (unclaimedCount === 0 || myClaimedAnything) return;
    if (itemPromptShownFor.has(event.id)) return;
    // Let the card finish sliding in and the items section lay out first,
    // so "Show me" knows where to scroll. Marked as shown only when it
    // actually shows - a refetch inside this delay re-runs the effect and
    // cancels the timer, which would otherwise swallow the prompt.
    const timer = setTimeout(() => {
      itemPromptShownFor.add(event.id);
      Alert.alert(
        'Can you bring something?',
        unclaimedCount === 1
          ? `1 item for ${event.title} still needs someone.`
          : `${unclaimedCount} items for ${event.title} still need someone.`,
        [
          { text: 'Not now', style: 'cancel' },
          { text: 'Show me', onPress: scrollToItems },
        ]
      );
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, event?.id, myInvitee?.rsvp_status, unclaimedCount, myClaimedAnything, isHost]);
  // The "What to bring" inputs sit at the very bottom of this scroll, and
  // the modal variant had no keyboard handling at all, so the keyboard
  // covered whatever you were typing (TestFlight feedback, build 105).
  // KeyboardAvoidingView can't do it here: the modal's card is a
  // bottom-anchored, drag-translated sheet, and KAV measures its own frame
  // relative to that card rather than the screen, so it under-pads by the
  // card's top offset (ScrollView's scrollResponderScrollNativeHandleTo-
  // Keyboard has the same blind spot). Instead: pad the scroll content by
  // the keyboard's height so there's room, then scroll the focused input to
  // just above the keyboard. The target is computed from the input's
  // position inside the content rather than a tracked scroll offset, which
  // goes stale when the card is reopened (that overshot by a full scroll).
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const itemInputFocused = useRef(false);
  const markItemInputFocused = () => {
    itemInputFocused.current = true;
  };
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const show = Keyboard.addListener(showEvent, (e) => setKeyboardHeight(e.endCoordinates.height));
    const didShow = Keyboard.addListener('keyboardDidShow', (e) => {
      // Only for this screen's own inputs - the message thread's input
      // lives outside this ScrollView.
      if (!itemInputFocused.current) return;
      const input = TextInput.State.currentlyFocusedInput();
      const scroll = scrollRef.current;
      const scrollHost = scroll?.getNativeScrollRef();
      // getInnerViewRef exists at runtime but is missing from RN's
      // ScrollView typings; measureLayout needs this ref, not the numeric
      // getInnerViewNode() handle (rejected under the New Architecture).
      const content = (scroll as unknown as { getInnerViewRef(): View | null } | null)?.getInnerViewRef();
      if (!input || !scroll || !scrollHost || !content) return;
      const keyboardTop = e.endCoordinates.screenY;
      scrollHost.measureInWindow((_sx, scrollTop) => {
        input.measureLayout(content, (_x, inputY, _w, inputH) => {
          const visibleHeight = keyboardTop - scrollTop;
          const target = inputY + inputH + 24 - visibleHeight;
          if (target > 0) scroll.scrollTo({ y: target, animated: true });
        });
      });
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardHeight(0);
      itemInputFocused.current = false;
    });
    return () => {
      show.remove();
      didShow.remove();
      hide.remove();
    };
  }, []);

  // Invitees texted via the host's own Messages app (see NonAppInviteQueue)
  // have no reliable "was it actually sent" signal - closing that flow with
  // "Finish later" (or backgrounding mid-flow) just leaves these invitee
  // rows sitting here with no linked account. Surfacing them again on the
  // event itself is what makes "finish later" actually resumable, instead
  // of the reminder vanishing the moment that modal closes.
  const pendingSmsInvitees: QueueContact[] = invitees
    .filter((inv) => inv.invited_via === 'sms' && !inv.user_id && inv.contacts?.phone)
    .map((inv) => ({ inviteeId: inv.id, name: inv.contacts?.name || 'Guest', phone: inv.contacts!.phone! }));

  const inviteeName = (inv: InviteeRow) =>
    inv.profiles?.full_name || inv.contacts?.name || displayName(inv.profiles);

  const claimantName = (claim: ClaimRow) => {
    const invitee = invitees.find((inv) => inv.id === claim.invitee_id);
    return invitee ? inviteeName(invitee) : 'Someone';
  };

  // Who's bringing a counted item: "You", "Ruby Jane", or "Ruby Jane (2)"
  // when one person claimed several.
  const claimantsLabel = (claims: ClaimRow[]) =>
    claims
      .map((c) => {
        const name = c.invitee_id === myInvitee?.id ? 'You' : claimantName(c);
        return c.quantity > 1 ? `${name} (${c.quantity})` : name;
      })
      .join(', ');

  const myName = () => {
    const mine = invitees.find((inv) => inv.user_id === session?.user?.id);
    return mine ? inviteeName(mine) : 'Someone';
  };

  const fetchData = useCallback(async () => {
    const [
      { data: eventData, error: eventError },
      { data: inviteeData, error: inviteeError },
      { data: itemData, error: itemError },
      { data: coHostData, error: coHostError },
    ] = await Promise.all([
      supabase.from('events').select('*').eq('id', eventId).single(),
      supabase
        .from('invitees')
        .select('id, user_id, rsvp_status, reminder_minutes_before, invited_via, profiles(full_name, email, avatar_url), contacts(name, phone)')
        .eq('event_id', eventId),
      supabase
        .from('items')
        .select('id, name, quantity_needed, allow_custom, item_claims(id, invitee_id, quantity, note)')
        .eq('event_id', eventId),
      supabase.from('event_hosts').select('user_id, profiles(full_name, email, avatar_url)').eq('event_id', eventId),
    ]);

    if (eventError) console.error('Error fetching event:', eventError);
    if (inviteeError) console.error('Error fetching invitees:', inviteeError);
    if (itemError) console.error('Error fetching items:', itemError);
    if (coHostError) console.error('Error fetching co-hosts:', coHostError);

    setEvent(eventData as EventDetail);
    setInvitees((inviteeData as any[]) || []);
    setItems((itemData as any[]) || []);
    setCoHosts((coHostData as any[]) || []);

    if (eventData?.host_id) {
      const { data: hostData, error: hostError } = await supabase
        .from('profiles')
        .select('full_name, email, avatar_url')
        .eq('id', eventData.host_id)
        .maybeSingle();
      if (hostError) console.error('Error fetching host profile:', hostError);
      setHostProfile((hostData as HostProfile) || null);
    } else {
      setHostProfile(null);
    }

    if (eventData?.group_id) {
      const { data: groupData } = await supabase.from('groups').select('name').eq('id', eventData.group_id).maybeSingle();
      setGroupName(groupData?.name || null);
    } else {
      setGroupName(null);
    }
  }, [eventId]);

  useEffect(() => {
    setLoading(true);
    fetchData().finally(() => setLoading(false));
  }, [fetchData]);

  // Same weather lookup EventCard/Discover use - keyed on the specific
  // fields that'd actually change the result, not the whole event object
  // (which gets a new reference on every fetchData refresh).
  useEffect(() => {
    if (!event) return;
    fetchWeatherForEvents([{ id: event.id, location: event.location, event_date: event.event_date }]).then(
      (result) => setWeather(result[event.id] ?? null)
    );
  }, [event?.id, event?.location, event?.event_date]);

  // Checks this event's Discover star state - only used for a paid Discover
  // Ping's "Interested" button (see isPaidDiscoverEvent below), which reuses
  // Discover's own star mechanism instead of an RSVP status.
  useEffect(() => {
    if (!event) return;
    fetchInterestedKeys().then((keys) =>
      setInterestedStar(keys.has(activityKey({ title: event.title, startsAt: event.event_date })))
    );
  }, [event?.id, event?.title, event?.event_date]);

  // Without this, a host looking at the guest list has no way to see an
  // RSVP someone else just submitted short of closing and reopening the
  // event — this keeps it live the same way notifications already are.
  useEffect(() => {
    const channel = supabase
      .channel(`invitees-${eventId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'invitees', filter: `event_id=eq.${eventId}` },
        () => fetchData()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [eventId, fetchData]);

  // Backs every RSVP button for someone with no host invitation - reached
  // only from Discover, never from a real invite. Every option starts
  // unchecked (no row exists yet) rather than defaulting to "accepted" the
  // moment the event opens - self-joining only happens once they actually
  // tap a specific option, and it's inserted with exactly that status.
  const handleDiscoverJoin = async (status: 'accepted' | 'declined' | 'interested') => {
    if (!session?.user?.id || !event) return;
    setUpdating(true);

    // A priced event routes through Stripe Checkout instead of a direct
    // insert - discover-checkout does the actual capacity/host-readiness
    // checks and creates the invitee row itself once stripe-webhook
    // confirms payment, so there's nothing left to do here but open the
    // browser and refresh once it closes.
    if (status === 'accepted' && event.price_cents) {
      const { opened, error } = await startEventCheckout(event.id);
      if (!opened) Alert.alert('Could not start checkout', error || 'Something went wrong.');
      await fetchData();
      setTimeout(fetchData, 1500);
      setUpdating(false);
      return;
    }

    // myName() looks up the caller's own row in `invitees`, which doesn't
    // exist yet for a first-time self-join - it'd fall back to "Someone" in
    // the host's notification. Fetching the profile directly gets the real
    // name regardless.
    const { data: myProfile } = await supabase
      .from('profiles')
      .select('full_name, email, avatar_url')
      .eq('id', session.user.id)
      .maybeSingle();
    // Routed through the same submitRsvp both the normal RSVP row and
    // InvitePopup use - hand-rolling the insert here (as an earlier version
    // did) skipped its host-notification step entirely, so the host never
    // heard that anyone had joined.
    const { error, errorKind } = await submitRsvp({
      eventId,
      hostIds: allHostIds,
      eventTitle: event.title,
      userId: session.user.id,
      myInviteeId: null,
      responderName: displayName(myProfile),
      status,
      // Distinct from 'app' (used for a real host invite) so tapping the
      // same option again knows it's safe to fully un-join rather than
      // just clear a real invitee's response - see handlePressRsvpOption.
      invitedVia: 'discover',
    });
    if (error) {
      // Either the RLS capacity check (discover_capacity.sql) - someone else
      // filled the last spot since this screen loaded - or the request never
      // made it (no signal). showRsvpError tells the guest which.
      showRsvpError(errorKind);
      await fetchData();
      setUpdating(false);
      return;
    }
    await syncAcceptedEventToDeviceCalendar(event, status);
    await fetchData();
    setUpdating(false);
  };

  // Someone who only ever joined themselves via Discover (never actually
  // invited by the host) can tap their current selection again to undo it
  // completely - "as if they never responded" means no invitee row left
  // at all, not just clearing back to a lingering pending one, since the
  // host never invited them in the first place. Item claims/assignments
  // are cleaned up first (no ON DELETE CASCADE from either onto invitees),
  // same as the full-event delete flow in EditEventModal.
  const handleDiscoverLeave = async () => {
    if (!session?.user?.id || !event || !myInvitee) return;
    setUpdating(true);
    await supabase.from('item_claims').delete().eq('invitee_id', myInvitee.id);
    await supabase.from('items').update({ assigned_to: null }).eq('assigned_to', myInvitee.id);
    await cancelEventReminder(session.user.id, event.id);
    await removeEventFromDeviceCalendar(event.id);
    const { error } = await supabase.from('invitees').delete().eq('id', myInvitee.id);
    if (error) {
      console.error('Error leaving discoverable event:', error);
      Alert.alert('Error', 'Could not update your response.');
    } else {
      await fetchData();
    }
    setUpdating(false);
  };

  // Everything that isn't the event's main action lives behind one visible
  // ••• button, instead of a long-press nobody knows about: hiding it from
  // your own calendar (previously long-press only, and only in some views),
  // for hosts deleting it (TestFlight feedback 72 - it was only at the
  // bottom of Edit), and for guests reporting it.
  const handleDeleteFromMenu = () => {
    if (!event) return;
    const myUserId = session?.user?.id;
    confirmDeleteEvent(event, myUserId, async (choice) => {
      setUpdating(true);
      try {
        const unreachableNames = await deleteEvent(event, { ...choice, myUserId });
        alertUnreachable(unreachableNames, onClose);
      } catch (err) {
        console.error('Error deleting event:', err);
        Alert.alert('Error', 'Could not delete this event. Check your connection and try again.');
      } finally {
        setUpdating(false);
      }
    });
  };

  const handleMoreMenu = () => {
    if (!event) return;
    const toggleHidden = async () => {
      const key = hiddenPingKey(event.id);
      if (hiddenForMe) {
        await unhideEvent(key);
        setHiddenForMe(false);
        return;
      }
      await hideEvent(key);
      setHiddenForMe(true);
      Alert.alert('Hidden from your calendar', 'Bring it back anytime from Hidden in your profile menu (tap your picture on Home). Your RSVP is unchanged.');
    };
    const options: { label: string; destructive?: boolean; run: () => void }[] = [
      { label: hiddenForMe ? 'Unhide' : 'Hide from my calendar', run: toggleHidden },
    ];
    if (isHost) options.push({ label: 'Delete Event', destructive: true, run: handleDeleteFromMenu });
    else options.push({ label: 'Report', destructive: true, run: handleReportEvent });

    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...options.map((o) => o.label), 'Cancel'],
          cancelButtonIndex: options.length,
          destructiveButtonIndex: options.findIndex((o) => o.destructive),
        },
        (index) => options[index]?.run(),
      );
      return;
    }
    Alert.alert(event.title, undefined, [
      ...options.map((o) => ({ text: o.label, style: o.destructive ? ('destructive' as const) : undefined, onPress: o.run })),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  };

  // Apple's Guideline 1.2 review requires a way to flag/report content and
  // to block an abusive user, with blocking also notifying the developer
  // (see lib/moderation.ts) - this is the entry point for both, reachable
  // by anyone viewing an event they don't host.
  const handleReportEvent = () => {
    if (!session?.user?.id || !event) return;
    const reporterId = session.user.id;
    const hostName = displayName(hostProfile);
    Alert.alert('Report this event', 'Why are you reporting this?', [
      {
        text: 'Inappropriate content',
        onPress: () =>
          reportContent({
            reporterId,
            reportedUserId: event.host_id,
            contentType: 'event',
            contentId: event.id,
            eventId: event.id,
            reason: `Reported event "${event.title}": inappropriate content`,
          }),
      },
      {
        text: 'Spam',
        onPress: () =>
          reportContent({
            reporterId,
            reportedUserId: event.host_id,
            contentType: 'event',
            contentId: event.id,
            eventId: event.id,
            reason: `Reported event "${event.title}": spam`,
          }),
      },
      {
        text: `Block ${hostName}`,
        style: 'destructive',
        onPress: () => {
          Alert.alert('Block this host?', `You won't see events or messages from ${hostName} anymore.`, [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Block',
              style: 'destructive',
              onPress: async () => {
                if (!event.host_id) return;
                await blockUser({ blockerId: reporterId, blockedId: event.host_id, blockedName: hostName });
                await fetchData();
              },
            },
          ]);
        },
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  // A paid Discover Ping's "Interested" doesn't create/clear an invitee row
  // the way the free-event version does - a "maybe" on a ticketed event
  // shouldn't factor into capacity or the host's headcount at all, so this
  // is wired to the same discover_interests star Discover's own explore
  // cards use instead. Optimistic, same as explore.tsx's handleToggleInterest.
  const handleToggleInterestStar = async () => {
    if (!event) return;
    const wasInterested = interestedStar;
    setInterestedStar(!wasInterested);
    const ok = await toggleInterest(toListingActivity(event), !wasInterested);
    if (!ok) setInterestedStar(wasInterested);
  };

  const handlePressRsvpOption = (status: 'accepted' | 'declined' | 'interested') => {
    if (!isHost && !myInvitee) return handleDiscoverJoin(status);
    if (myInvitee?.invited_via === 'discover' && myInvitee.rsvp_status === status) return handleDiscoverLeave();
    return handleRsvp(status);
  };

  // Deliberately calls handleRsvp directly, not handlePressRsvpOption - a
  // Discover self-join tapping the same option twice normally triggers
  // handleDiscoverLeave (a hard delete of the invitee row, see above),
  // which would erase the record that this person paid. handleRsvp('declined')
  // is the plain status-update path (same one a real host invite's Decline
  // uses) - it never touches Stripe or discover_payments, only rsvp_status,
  // which is exactly "cancel my spot, no refund."
  const handleCantAttendPress = () => {
    Alert.alert(
      "Can't make it?",
      "This cancels your RSVP so the host knows your spot is open, but your payment is final and won't be refunded.",
      [
        { text: 'Keep my ticket', style: 'cancel' },
        { text: 'Cancel RSVP', style: 'destructive', onPress: () => handleRsvp('declined') },
      ]
    );
  };

  const handleRsvp = async (status: 'accepted' | 'declined' | 'interested') => {
    if (!session?.user?.id || !event) return;

    if (!isHost && !myInvitee) {
      Alert.alert("Can't RSVP", "You haven't been invited to this event.");
      return;
    }

    setUpdating(true);

    // Same Checkout redirect as handleDiscoverJoin, for a guest the host
    // directly invited rather than a Discover stranger - the host
    // themselves is exempt, since charging them to attend their own event
    // makes no sense.
    if (status === 'accepted' && event.price_cents && !isHost) {
      const { opened, error } = await startEventCheckout(event.id);
      if (!opened) Alert.alert('Could not start checkout', error || 'Something went wrong.');
      await fetchData();
      setTimeout(fetchData, 1500);
      setUpdating(false);
      return;
    }

    // A repeating Ping: offer to answer every upcoming date at once rather
    // than one date at a time (see submitSeriesRsvp in lib/rsvp.ts).
    if (event.recurrence_id) {
      const invites = await findMySeriesInvites(event.recurrence_id, event.event_date, session.user.id);
      if (invites.length > 1) {
        const scope = await askRsvpScope(invites.length);
        if (!scope) {
          setUpdating(false);
          return;
        }
        if (scope === 'all') {
          const updated = await submitSeriesRsvp({
            invites,
            hostIds: allHostIds,
            eventTitle: event.title,
            userId: session.user.id,
            responderName: myName(),
            status,
          });
          if (updated.length < invites.length) {
            Alert.alert(
              'Some dates are full',
              `Updated ${updated.length} of ${invites.length} dates. The rest have reached their limit on going.`
            );
          }
          for (const invite of updated) await syncAcceptedEventToDeviceCalendar(invite.event, status);
          await fetchData();
          setUpdating(false);
          return;
        }
      }
    }

    const { error, errorKind } = await submitRsvp({
      eventId,
      hostIds: allHostIds,
      eventTitle: event.title,
      userId: session.user.id,
      myInviteeId: myInvitee?.id || null,
      responderName: myName(),
      status,
    });

    if (error) {
      // A capacity refusal (invitees_update_self_or_host in
      // discover_capacity.sql) or a request that never arrived - this used
      // to call both "Event full", even on events with no limit.
      showRsvpError(errorKind);
      await fetchData();
      setUpdating(false);
      return;
    }

    // So an accepted Ping actually shows up somewhere you'll see it even
    // with the app closed - removes it again if you've switched away from
    // accepted.
    await syncAcceptedEventToDeviceCalendar(event, status);

    await fetchData();
    setUpdating(false);
    // Saying you're going is a good moment to ask for a rating.
    if (status === 'accepted') void goodMoment(2000);
  };

  const handleSetReminder = async (minutesBefore: number | null) => {
    if (!myInvitee || !event || !session?.user?.id) return;

    // Optimistic update - the button should flip the instant you tap it,
    // not wait on a network round-trip and then a full fetchData() re-fetch
    // of the entire event (all invitees, all items) just to reflect one
    // field changing on one invitee.
    const previousValue = myInvitee.reminder_minutes_before;
    const inviteeId = myInvitee.id;
    setInvitees((prev) =>
      prev.map((inv) => (inv.id === inviteeId ? { ...inv, reminder_minutes_before: minutesBefore } : inv))
    );

    const { error } = await supabase
      .from('invitees')
      // reminder_push false: the phone handles this reminder now, so a
      // reminder set earlier from an AI app (supabase/ai_reminders.sql)
      // isn't also sent by the server.
      .update({ reminder_minutes_before: minutesBefore, reminder_push: false })
      .eq('id', inviteeId);
    if (error) {
      console.error('Error updating reminder:', error);
      setInvitees((prev) =>
        prev.map((inv) => (inv.id === inviteeId ? { ...inv, reminder_minutes_before: previousValue } : inv))
      );
      return;
    }

    if (minutesBefore === null) {
      await cancelEventReminder(session.user.id, event.id);
    } else {
      await scheduleEventReminder(session.user.id, event.id, event.title, new Date(event.event_date), minutesBefore);
    }
  };

  const setInviteeRsvp = async (inviteeId: string, status: RsvpStatus) => {
    const previous = invitees;
    setInvitees((prev) =>
      prev.map((inv) => (inv.id === inviteeId ? { ...inv, rsvp_status: status } : inv))
    );

    const { error } = await supabase
      .from('invitees')
      .update({ rsvp_status: status, responded_at: status === 'pending' ? null : new Date().toISOString() })
      .eq('id', inviteeId);
    if (error) {
      console.error('Error updating RSVP:', error);
      setInvitees(previous);
      Alert.alert('Error', "Could not update that person's response.");
    }
  };

  // Only reachable for a non-app invitee (see hostCanSetRsvp) - someone
  // with a real account leaves on their own via the normal RSVP row, but a
  // contact-only invitee (added by name/number, possibly a typo'd number
  // that was never actually sent) has no such path, and until now there
  // was no way to remove them at all once added. Cleans up their item
  // claims first, same as the self-leave flow in handleDiscoverLeave, since
  // there's no ON DELETE CASCADE from either onto invitees.
  const handleRemoveInvitee = (inv: InviteeRow) => {
    Alert.alert(`Remove ${inviteeName(inv)}?`, 'This removes their invite from this event.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          await supabase.from('item_claims').delete().eq('invitee_id', inv.id);
          await supabase.from('items').update({ assigned_to: null }).eq('assigned_to', inv.id);
          const { error } = await supabase.from('invitees').delete().eq('id', inv.id);
          if (error) {
            console.error('Error removing invitee:', error);
            Alert.alert('Error', 'Could not remove this person.');
            return;
          }
          setInvitees((prev) => prev.filter((i) => i.id !== inv.id));
        },
      },
    ]);
  };

  const handleHostRsvpPress = (inv: InviteeRow) => {
    Alert.alert(
      inviteeName(inv),
      "This person doesn't have Ping — update their response based on what they told you.",
      [
        { text: 'Accepted', onPress: () => setInviteeRsvp(inv.id, 'accepted') },
        { text: 'Interested', onPress: () => setInviteeRsvp(inv.id, 'interested') },
        { text: 'Declined', onPress: () => setInviteeRsvp(inv.id, 'declined') },
        ...(inv.rsvp_status !== 'pending'
          ? [{ text: 'Reset to Pending', onPress: () => setInviteeRsvp(inv.id, 'pending' as RsvpStatus) }]
          : []),
        { text: 'Remove from event', style: 'destructive', onPress: () => handleRemoveInvitee(inv) },
        { text: 'Cancel', style: 'cancel' as const },
      ]
    );
  };

  const handleAddItem = async (name: string, qty: number, allowCustom: boolean) => {
    const { error } = await supabase.from('items').insert([
      {
        event_id: eventId,
        name,
        quantity_needed: qty,
        allow_custom: allowCustom,
      },
    ]);

    if (error) {
      Alert.alert('Error', 'Could not add item.');
      console.error(error);
      return;
    }

    Keyboard.dismiss();
    await fetchData();
  };

  // Items with a claim write still in flight. A ref, not state, so a second
  // tap in the same frame is already blocked - two quick taps on Claim used
  // to insert two rows and list the same person twice (TestFlight, build
  // 106). The database now also rejects duplicates and over-claims (see
  // supabase/item_claims_limits.sql); this just keeps those from surfacing.
  const claimsInFlight = useRef(new Set<string>());

  // Turns the database's refusals into something a guest understands.
  // Returns true when the write went through.
  const handleClaimError = async (item: ItemRow, error: { code?: string; message?: string } | null) => {
    if (!error) return true;
    if (error.message?.includes('item_full')) {
      Alert.alert('Already covered', `Someone else just signed up for "${item.name}".`);
    } else if (error.code !== '23505') {
      // 23505 is a repeat: the same specific item twice, or the same text
      // twice on a write-in list (supabase/item_claims_open_lists.sql) -
      // usually a double tap whose first write landed, so the refetch below
      // shows the right state.
      console.error('Error saving claim:', error);
    }
    await fetchData();
    return false;
  };

  const handleAddCustomClaim = async (item: ItemRow) => {
    if (!myInvitee) {
      Alert.alert('RSVP first', "Respond to the event before saying what you'll bring.");
      return;
    }
    const text = (customDraftByItem[item.id] || '').trim();
    if (!text) return;
    if (claimsInFlight.current.has(item.id)) return;
    claimsInFlight.current.add(item.id);

    const { error } = await supabase
      .from('item_claims')
      .insert([{ item_id: item.id, invitee_id: myInvitee.id, quantity: 1, note: text }]);
    claimsInFlight.current.delete(item.id);
    if (!(await handleClaimError(item, error))) return;

    setCustomDraftByItem((prev) => ({ ...prev, [item.id]: '' }));
    Keyboard.dismiss();
    await fetchData();
  };

  // A write-in list can hold several things from one person - this removes
  // just the one tapped.
  const handleRemoveCustomClaim = async (claimId: string) => {
    const { error } = await supabase.from('item_claims').delete().eq('id', claimId);
    if (error) console.error('Error removing claim:', error);
    await fetchData();
  };

  const handleClaim = async (item: ItemRow, delta: number) => {
    if (!myInvitee) {
      Alert.alert('RSVP first', 'Respond to the event before claiming an item.');
      return;
    }

    const myClaim = item.item_claims.find((c) => c.invitee_id === myInvitee.id);
    const claimedByOthers = item.item_claims
      .filter((c) => c.invitee_id !== myInvitee.id)
      .reduce((sum, c) => sum + c.quantity, 0);
    const remaining = item.quantity_needed - claimedByOthers;
    const prevQty = myClaim?.quantity || 0;
    const nextQty = prevQty + delta;

    if (nextQty > remaining) return;
    if (claimsInFlight.current.has(item.id)) return;
    claimsInFlight.current.add(item.id);

    let error: { code?: string; message?: string } | null = null;
    if (nextQty <= 0) {
      if (myClaim) {
        ({ error } = await supabase.from('item_claims').delete().eq('id', myClaim.id));
      }
    } else if (myClaim) {
      ({ error } = await supabase
        .from('item_claims')
        .update({ quantity: nextQty })
        .eq('id', myClaim.id));
    } else {
      ({ error } = await supabase
        .from('item_claims')
        .insert([{ item_id: item.id, invitee_id: myInvitee.id, quantity: nextQty }]));
    }
    claimsInFlight.current.delete(item.id);
    if (!(await handleClaimError(item, error))) return;

    if (nextQty > prevQty && !isHost && event && allHostIds.length > 0) {
      await notify(allHostIds, 'Someone is bringing something', `${myName()} is bringing "${item.name}" to ${event.title}`, {
        eventId,
        type: 'item_claimed',
      });
    }

    await fetchData();
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (!event) {
    return (
      <View style={styles.centered}>
        <Text style={styles.emptyText}>Event not found.</Text>
      </View>
    );
  }

  const dateLabel = formatEventDate(event.event_date, event.end_date, 'long');
  const stops = parseStops(event.stops);
  // A one-day Ping's stops are all on that day - the date is already right
  // above, so the per-day headings only show for a multi-day Ping.
  const showStopDays = isMultiDayEvent(event.event_date, event.end_date);
  const stopsByDay = stops.reduce<{ day: string; stops: typeof stops }[]>((acc, stop) => {
    const last = acc[acc.length - 1];
    if (last && last.day === stop.day) last.stops.push(stop);
    else acc.push({ day: stop.day, stops: [stop] });
    return acc;
  }, []);
  const timeLabel = formatEventTime(event.event_date, event.is_all_day, event.end_date);
  // Times above are on the viewer's clock; a Ping set in another zone also
  // says what that is there ("6:30 PM MST in Arizona").
  const zoneTime = event.is_all_day ? null : timeInEventZone(new Date(event.event_date), event.time_zone);

  // See EventCard.tsx's matching comment - same undocumented-but-commonly-
  // reported scheme, same graceful fallback if it can't be opened.
  const handleWeatherPress = () => {
    Linking.openURL('weather://').catch(() => {
      Alert.alert('Could not open Weather', "Your phone's Weather app couldn't be opened.");
    });
  };

  const handleOpenLocation = () => {
    if (event.location) openInMaps(event.location);
  };

  // A description is free-form host-typed text ("RSVP to Honey
  // 208-570-3390") - opening the Messages app pre-addressed to whatever
  // number was tapped is the "send a text really quick" the phone number
  // is there for in the first place.
  const handleDescriptionPhonePress = (phone: string) => {
    const digits = phone.replace(/\D/g, '');
    Linking.openURL(`sms:${digits}`).catch(() => {
      Alert.alert('Could not open Messages', "Your phone's Messages app couldn't be opened.");
    });
  };

  const counts = invitees.reduce(
    (acc, inv) => {
      acc[inv.rsvp_status] = (acc[inv.rsvp_status] || 0) + 1;
      return acc;
    },
    {} as Record<string, number>
  );

  return (
    <>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={variant === 'page' && Platform.OS === 'ios' ? 'padding' : undefined}
      >
      <ScrollView
        ref={scrollRef}
        style={variant === 'modal' ? styles.containerModal : styles.containerPage}
        contentContainerStyle={{ paddingBottom: 60 + (variant === 'modal' ? keyboardHeight : 0) }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.topRow}>
          <TouchableOpacity onPress={onClose} style={styles.backButton}>
            <Text style={styles.backText}>{variant === 'modal' ? '✕ Close' : '‹ Back'}</Text>
          </TouchableOpacity>
          <View style={styles.topActions}>
            {isHost && (
              <TouchableOpacity onPress={() => setEditModalVisible(true)}>
                <Text style={styles.editText}>Edit</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              onPress={handleMoreMenu}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityLabel={isHost ? 'More options' : 'More options, including Report'}
            >
              <Text style={styles.moreText}>•••</Text>
            </TouchableOpacity>
          </View>
        </View>

        {event.status === 'draft' && (
          <View style={styles.draftBanner}>
            <Text style={styles.draftBannerText}>
              This is a draft — only you can see it. Tap Edit to finish and send it.
            </Text>
          </View>
        )}

        {!!event.image_url && (
          <TouchableOpacity activeOpacity={0.85} onPress={() => setPhotoViewerVisible(true)}>
            <LinearGradient
              colors={cardFrameGradient}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.imageFrame}
            >
              <Image source={{ uri: event.image_url }} style={styles.image} resizeMode="cover" />
            </LinearGradient>
          </TouchableOpacity>
        )}

        <Text style={styles.title}>{event.title}</Text>
        {!!event.recurrence_id && <Text style={styles.meta}>↻ Part of a repeating series</Text>}
        {!!groupName && <Text style={styles.meta}>Part of the {groupName} group</Text>}
        <View style={styles.dateTimeRow}>
          <View style={{ flexShrink: 1 }}>
            <Text style={styles.meta}>{dateLabel}</Text>
            <Text style={styles.meta}>{timeLabel}</Text>
            {!!zoneTime && (
              <Text style={styles.metaSmall}>
                {zoneTime} in {zoneLabel(event.time_zone!)}
              </Text>
            )}
          </View>
          {!!weather && (
            <TouchableOpacity onPress={handleWeatherPress} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Text style={styles.weatherText}>
                {weather.icon} {degrees(weather.highF)}°/{degrees(weather.lowF)}°
              </Text>
            </TouchableOpacity>
          )}
        </View>
        {!!event.location && (
          <TouchableOpacity onPress={handleOpenLocation} hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}>
            <Text style={[styles.meta, styles.locationLink]}>{event.location}</Text>
          </TouchableOpacity>
        )}
        {!!event.description && (
          <Text style={styles.description}>
            {splitTextWithPhones(event.description).map((part, i) =>
              typeof part === 'string' ? (
                part
              ) : (
                <Text key={i} style={styles.phoneLink} onPress={() => handleDescriptionPhonePress(part.phone)}>
                  {part.phone}
                </Text>
              )
            )}
          </Text>
        )}

        {stopsByDay.length > 0 && (
          <View style={styles.itinerary}>
            <Text style={styles.sectionLabel}>Itinerary</Text>
            {stopsByDay.map((group) => (
              <View key={group.day} style={styles.itineraryDay}>
                {showStopDays && <Text style={styles.itineraryDayLabel}>{formatStopDay(group.day)}</Text>}
                {group.stops.map((stop) => (
                  <View key={stop.id} style={styles.itineraryStop}>
                    {!!stop.name && <Text style={styles.itineraryStopName}>{stop.name}</Text>}
                    {!!stop.address && (
                      <TouchableOpacity
                        onPress={() => openInMaps(stop.address)}
                        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                      >
                        <Text style={[styles.meta, styles.locationLink]}>{stop.address}</Text>
                      </TouchableOpacity>
                    )}
                    {!!stop.note && <Text style={styles.itineraryStopNote}>{stop.note}</Text>}
                  </View>
                ))}
              </View>
            ))}
          </View>
        )}

        {!!hostProfile && (
          <View style={styles.hostRow}>
            <Avatar url={hostProfile.avatar_url} name={displayName(hostProfile)} size={22} />
            <Text style={styles.hostText}>
              {coHosts.length > 0
                ? `Hosted by ${[
                    event.host_id === session?.user?.id ? 'you' : displayName(hostProfile),
                    ...coHosts.map((c) =>
                      c.user_id === session?.user?.id ? 'you' : displayName(c.profiles)
                    ),
                  ].join(', ')}`
                : `Added by ${isHost ? 'you' : displayName(hostProfile)}`}
            </Text>
          </View>
        )}

        <View style={styles.visibilityRow}>
          <View style={[styles.visibilityBadge, event.is_public ? styles.publicBadge : styles.privateBadge]}>
            <Text style={styles.visibilityBadgeText}>{event.is_public ? 'Shareable' : 'Private'}</Text>
          </View>
          {event.discoverable && (
            <View style={[styles.visibilityBadge, styles.publicBadge]}>
              <Text style={styles.visibilityBadgeText}>On Discover</Text>
            </View>
          )}
          {event.discoverable && event.price_cents != null && event.price_cents > 0 && (
            <View style={[styles.visibilityBadge, styles.publicBadge]}>
              <Text style={styles.visibilityBadgeText}>{formatPrice(event.price_cents)}</Text>
            </View>
          )}
          {event.is_public && (myInvitee || isHost) && (
            <TouchableOpacity onPress={() => setShareModalVisible(true)}>
              <Text style={styles.inviteOthersText}>+ Invite others</Text>
            </TouchableOpacity>
          )}
        </View>

        <View style={styles.rsvpSection}>
          <View style={styles.rsvpSectionHeaderRow}>
            <Text style={styles.sectionLabel}>Your response</Text>
            {event.capacity != null && (
              <Text style={[styles.capacityText, isAtCapacity && styles.capacityTextFull]}>
                {isAtCapacity ? 'Full' : `${event.accepted_count ?? 0}/${event.capacity} going`}
              </Text>
            )}
          </View>
          {isHost || myInvitee || event.discoverable ? (
            <View style={styles.rsvpRow}>
              {isPaidDiscoverEvent ? (
                (() => {
                  const acceptSelected = myInvitee?.rsvp_status === 'accepted';
                  // A guest who already paid taps this again for one reason
                  // only: to prove it. Routing that tap back through
                  // handlePressRsvpOption would either re-open Stripe
                  // Checkout for an already-paid ticket or, for a
                  // self-joined Discover stranger, silently delete their
                  // paid invitee row (handleDiscoverLeave's un-join, meant
                  // for a free RSVP, has no refund step) - showing the
                  // ticket instead is what this button should do once
                  // there's actually a ticket to show.
                  const alreadyPurchased = acceptSelected && !isHost;
                  const blockedByCapacity = !isHost && !acceptSelected && isAtCapacity;
                  return (
                    <>
                      <TouchableOpacity
                        style={[styles.rsvpButton, acceptSelected && styles.rsvpButtonSelected]}
                        onPress={() => (alreadyPurchased ? setTicketModalVisible(true) : handlePressRsvpOption('accepted'))}
                        disabled={updating || blockedByCapacity}
                      >
                        <Text
                          style={[
                            styles.rsvpButtonText,
                            acceptSelected && styles.rsvpButtonTextSelected,
                            blockedByCapacity && styles.rsvpButtonTextDisabled,
                          ]}
                        >
                          {blockedByCapacity ? 'Full' : alreadyPurchased ? 'View Ticket' : isHost ? 'Accept' : 'Buy'}
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.rsvpButton, interestedStar && styles.rsvpButtonSelected]}
                        onPress={handleToggleInterestStar}
                        disabled={updating}
                      >
                        <Text style={[styles.rsvpButtonText, interestedStar && styles.rsvpButtonTextSelected]}>
                          Interested
                        </Text>
                      </TouchableOpacity>
                    </>
                  );
                })()
              ) : (
                RSVP_OPTIONS.map((opt) => {
                  // False for every option until a real invitee row exists -
                  // a Discover viewer who hasn't tapped anything yet sees all
                  // three unchecked, never a default "accepted".
                  const selected = myInvitee?.rsvp_status === opt.value;
                  // Capacity only ever blocks a non-host trying to newly land
                  // on 'accepted' - already being accepted, picking a
                  // different status, or being the host is always allowed
                  // (matches the RLS check in discover_capacity.sql exactly).
                  const blockedByCapacity = !isHost && !selected && opt.value === 'accepted' && isAtCapacity;
                  return (
                    <TouchableOpacity
                      key={opt.value}
                      style={[styles.rsvpButton, selected && styles.rsvpButtonSelected]}
                      onPress={() => handlePressRsvpOption(opt.value)}
                      disabled={updating || blockedByCapacity}
                    >
                      <Text
                        style={[
                          styles.rsvpButtonText,
                          selected && styles.rsvpButtonTextSelected,
                          blockedByCapacity && styles.rsvpButtonTextDisabled,
                        ]}
                      >
                        {blockedByCapacity ? 'Full' : opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })
              )}
            </View>
          ) : (
            <Text style={styles.notInvitedText}>You haven't been invited to this event.</Text>
          )}
          {/* A paid ticket has no Decline button at all (see the
              isPaidDiscoverEvent branch above) - "View Ticket" is the only
              action once accepted, with no way to tell the host a spot has
              opened back up. This is a real, separate action from that:
              cancels the RSVP (frees the capacity slot, notifies the host
              via the same submitRsvp path a free decline uses) without
              ever touching the payment - sales are final, this only
              updates attendance status. */}
          {isPaidDiscoverEvent && !isHost && myInvitee?.rsvp_status === 'accepted' && (
            <TouchableOpacity onPress={handleCantAttendPress} disabled={updating}>
              <Text style={styles.cantAttendText}>Can't make it? Cancel your RSVP (no refund)</Text>
            </TouchableOpacity>
          )}
        </View>

        {myInvitee?.rsvp_status === 'accepted' && (
          <View style={styles.rsvpSection}>
            <Text style={styles.sectionLabel}>Remind me before</Text>
            <View style={styles.rsvpRow}>
              {REMINDER_OPTIONS.map((opt) => {
                const selected = (myInvitee.reminder_minutes_before ?? null) === opt.value;
                return (
                  <TouchableOpacity
                    key={opt.label}
                    style={[styles.rsvpButton, selected && styles.rsvpButtonSelected]}
                    onPress={() => handleSetReminder(opt.value)}
                    disabled={updating}
                  >
                    <Text style={[styles.rsvpButtonText, selected && styles.rsvpButtonTextSelected]}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}

        <View style={styles.summarySection}>
          <Text style={styles.sectionLabel}>
            {counts.accepted || 0} going · {counts.interested || 0} interested ·{' '}
            {counts.declined || 0} declined
          </Text>
        </View>

        {isHost && pendingSmsInvitees.length > 0 && (
          <TouchableOpacity style={styles.actionBanner} onPress={() => setSmsQueueVisible(true)}>
            <Text style={styles.actionBannerText}>
              {pendingSmsInvitees.length === 1
                ? `${pendingSmsInvitees[0].name} still needs a text invite`
                : `${pendingSmsInvitees.length} people still need a text invite`}
            </Text>
            <Text style={styles.actionBannerAction}>Send now</Text>
          </TouchableOpacity>
        )}

        {myInvitee && myInvitee.rsvp_status !== 'declined' && items.length > 0 && !myClaimedAnything && (
          <TouchableOpacity
            style={styles.actionBanner}
            onPress={scrollToItems}
          >
            <Text style={styles.actionBannerText}>
              {unclaimedCount > 0
                ? `🛒 ${unclaimedCount === 1 ? '1 item still needs someone' : `${unclaimedCount} items still need someone`}`
                : "🛒 You haven't picked something to bring yet"}
            </Text>
            <Text style={styles.actionBannerAction}>View</Text>
          </TouchableOpacity>
        )}

        <View style={styles.guestList}>
          {invitees.map((inv) => {
            // Invitees with no linked account can't RSVP in-app - they told
            // the host by whatever channel actually reached them (a text
            // back, in person, etc). Letting the host set it manually here
            // is the only way that answer ever gets reflected anywhere.
            const hostCanSetRsvp = isHost && !inv.user_id;
            return (
              <TouchableOpacity
                key={inv.id}
                style={styles.guestRow}
                activeOpacity={hostCanSetRsvp ? 0.6 : 1}
                disabled={!hostCanSetRsvp}
                onPress={() => handleHostRsvpPress(inv)}
              >
                <View style={styles.guestIdentity}>
                  <Avatar url={inv.profiles?.avatar_url} name={inviteeName(inv)} size={28} />
                  <Text style={styles.guestName}>{inviteeName(inv)}</Text>
                  {!!inv.user_id && coHostIds.includes(inv.user_id) && (
                    <Text style={styles.coHostBadge}>Co-host</Text>
                  )}
                </View>
                <View style={styles.guestStatusRow}>
                  <Text style={[styles.guestStatus, styles[`status_${inv.rsvp_status}` as const]]}>
                    {inv.rsvp_status}
                  </Text>
                  {hostCanSetRsvp && <Text style={styles.guestStatusEditIcon}>✎</Text>}
                </View>
              </TouchableOpacity>
            );
          })}
          {invitees.length === 0 && <Text style={styles.emptyText}>No responses yet.</Text>}
        </View>

        {(items.length > 0 || isHost) && (
        <View
          style={styles.itemsSection}
          onLayout={(e) => { itemsSectionY.current = e.nativeEvent.layout.y; }}
        >
          {(items.length > 0 || addingItem) && (
            <Text style={styles.sectionLabel}>What to bring</Text>
          )}

          {items.map((item) => {
            if (item.allow_custom) {
              // An open list: everyone adds what they're bringing, as many
              // things as they like, and can take back their own (2026-10-24).
              return (
                <View key={item.id} style={styles.customItemBlock}>
                  <Text style={styles.itemName}>{item.name}</Text>
                  <Text style={styles.itemMeta}>
                    {item.item_claims.length === 0
                      ? 'Nothing yet - add what you\'re bringing'
                      : 'Add what you\'re bringing - as many things as you like'}
                  </Text>

                  {item.item_claims.length > 0 && (
                    <View style={{ marginTop: 8, gap: 6 }}>
                      {item.item_claims.map((c) => {
                        const mine = c.invitee_id === myInvitee?.id;
                        return (
                          <View key={c.id} style={styles.customClaimRow}>
                            <Text style={[styles.customClaimText, { flex: 1 }]}>
                              • {c.note}{' '}
                              <Text style={styles.customClaimAuthor}>— {mine ? 'You' : claimantName(c)}</Text>
                            </Text>
                            {mine && (
                              <TouchableOpacity onPress={() => handleRemoveCustomClaim(c.id)} hitSlop={8}>
                                <Text style={styles.itemRemoveText}>Remove</Text>
                              </TouchableOpacity>
                            )}
                          </View>
                        );
                      })}
                    </View>
                  )}

                  <View style={styles.addItemRow}>
                    <TextInput
                      onFocus={markItemInputFocused}
                      style={[styles.input, { flex: 1 }]}
                      placeholder={
                        item.item_claims.some((c) => c.invitee_id === myInvitee?.id)
                          ? 'Add something else'
                          : 'e.g. "Mac & cheese"'
                      }
                      placeholderTextColor={colors.textMuted}
                      value={customDraftByItem[item.id] || ''}
                      onChangeText={(text) => setCustomDraftByItem((prev) => ({ ...prev, [item.id]: text }))}
                      returnKeyType="done"
                      onSubmitEditing={() => handleAddCustomClaim(item)}
                    />
                    <TouchableOpacity style={styles.addItemButton} onPress={() => handleAddCustomClaim(item)}>
                      <Text style={styles.addItemButtonText}>Add</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            }

            const claimedTotal = item.item_claims.reduce((sum, c) => sum + c.quantity, 0);
            const myClaim = item.item_claims.find((c) => c.invitee_id === myInvitee?.id);
            const isFull = claimedTotal >= item.quantity_needed && !myClaim;
            const claimedByOthers = item.item_claims
              .filter((c) => c.invitee_id !== myInvitee?.id)
              .reduce((sum, c) => sum + c.quantity, 0);
            const remaining = item.quantity_needed - claimedByOthers;
            const atMax = !!myClaim && myClaim.quantity >= remaining;

            return (
              <View key={item.id} style={styles.itemRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.itemName}>{item.name}</Text>
                  <Text style={styles.itemMeta} numberOfLines={2}>
                    {claimedTotal}/{item.quantity_needed} covered
                    {item.item_claims.length > 0 ? ` · ${claimantsLabel(item.item_claims)}` : ''}
                  </Text>
                </View>

                {myClaim ? (
                  <View style={styles.stepper}>
                    <TouchableOpacity style={styles.stepperButton} onPress={() => handleClaim(item, -1)}>
                      <Text style={styles.stepperButtonText}>–</Text>
                    </TouchableOpacity>
                    <Text style={styles.stepperValue}>{myClaim.quantity}</Text>
                    <TouchableOpacity
                      style={[styles.stepperButton, atMax && styles.stepperButtonDisabled]}
                      onPress={() => handleClaim(item, 1)}
                      disabled={atMax}
                    >
                      <Text style={[styles.stepperButtonText, atMax && styles.stepperButtonTextDisabled]}>+</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={[styles.claimButton, isFull && styles.claimButtonDisabled]}
                    onPress={() => handleClaim(item, 1)}
                    disabled={isFull}
                  >
                    <Text style={styles.claimButtonText}>{isFull ? 'Covered' : "I'll bring it"}</Text>
                  </TouchableOpacity>
                )}
              </View>
            );
          })}

          {isHost && (
            addingItem || items.length > 0 ? (
              <>
                {items.length === 0 && (
                  <Text style={styles.emptyText}>No items added yet.</Text>
                )}
                <BringItemAdder
                  onAdd={handleAddItem}
                  hasOpenList={items.some((it) => it.allow_custom)}
                  onInputFocus={markItemInputFocused}
                />
              </>
            ) : (
              <TouchableOpacity onPress={() => setAddingItem(true)}>
                <Text style={styles.addNewLinkText}>🍽️  Ask guests to bring something</Text>
              </TouchableOpacity>
            )
          )}
        </View>
        )}
      </ScrollView>
      </KeyboardAvoidingView>

      {onOpenMessages && (
        <TouchableOpacity style={styles.messageBubble} onPress={onOpenMessages} activeOpacity={0.8}>
          <Text style={styles.messageBubbleIcon}>💬</Text>
        </TouchableOpacity>
      )}

      <NonAppInviteQueue
        visible={smsQueueVisible}
        contacts={pendingSmsInvitees}
        eventTitle={event.title}
        eventDate={new Date(event.event_date)}
        location={event.location}
        isAllDay={!!event.is_all_day}
        onDone={() => setSmsQueueVisible(false)}
      />

      <ShareInviteModal
        visible={shareModalVisible}
        eventId={event.id}
        eventTitle={event.title}
        eventDate={event.event_date}
        location={event.location}
        isAllDay={!!event.is_all_day}
        onClose={() => setShareModalVisible(false)}
        onInvited={async () => {
          setShareModalVisible(false);
          await fetchData();
        }}
      />

      <EditEventModal
        visible={editModalVisible}
        event={
          {
            id: event.id,
            title: event.title,
            location: event.location,
            event_date: event.event_date,
            end_date: event.end_date,
            is_all_day: event.is_all_day,
            image_url: event.image_url,
            image_url_full: event.image_url_full,
            is_public: event.is_public,
            discoverable: event.discoverable,
            discover_category: event.discover_category,
            capacity: event.capacity,
            price_cents: event.price_cents,
            status: event.status,
            description: event.description,
            recurrence_id: event.recurrence_id,
            group_id: event.group_id,
            stops: event.stops,
            time_zone: event.time_zone ?? null,
          } as EditableEvent
        }
        onClose={() => setEditModalVisible(false)}
        onSaved={async () => {
          setEditModalVisible(false);
          await fetchData();
        }}
        onDeleted={() => {
          setEditModalVisible(false);
          // This modal is itself stacked on top of the event detail modal
          // (onClose here dismisses that outer one). Dismissing both native
          // <Modal>s in the same tick is what was actually behind the
          // "freezes, no crash log, force-quit" delete reports - the two
          // slide-down transitions colliding wedges the modal presentation
          // state. Letting this one finish first (its slide animation is
          // ~300ms) before dismissing the outer one avoids the collision.
          setTimeout(onClose, 350);
        }}
      />

      <PhotoViewerModal
        visible={photoViewerVisible}
        uri={event.image_url_full || event.image_url}
        onClose={() => setPhotoViewerVisible(false)}
      />

      <TicketModal
        visible={ticketModalVisible}
        onClose={() => setTicketModalVisible(false)}
        title={event.title}
        dateLabel={formatEventDate(event.event_date, event.end_date, 'long')}
        timeLabel={formatEventTime(event.event_date, event.is_all_day, event.end_date)}
        location={event.location}
        priceLabel={event.price_cents != null ? formatPrice(event.price_cents) : null}
        buyerName={myName()}
      />
    </>
  );
}

const styles = StyleSheet.create({
  containerModal: { flex: 1, paddingHorizontal: 4, marginBottom: 84 },
  containerPage: { flex: 1, backgroundColor: colors.background, padding: 20, paddingTop: 60 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 60 },
  messageBubble: {
    position: 'absolute',
    bottom: 24,
    right: 20,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.textPrimary,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 5,
  },
  messageBubbleIcon: { fontSize: 22 },
  backButton: {},
  backText: { color: colors.primary, fontSize: 16, fontWeight: '600' },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  editText: { color: colors.primary, fontSize: 16, fontWeight: '600' },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 22 },
  moreText: { color: colors.primary, fontSize: 20, fontWeight: '800', letterSpacing: 1 },
  draftBanner: { backgroundColor: colors.surfaceAlt, borderRadius: 10, padding: 12, marginBottom: 14 },
  draftBannerText: { color: colors.textSecondary, fontSize: 13 },
  imageFrame: { borderRadius: 18, padding: 3, marginBottom: 14 },
  image: { width: '100%', aspectRatio: EVENT_IMAGE_ASPECT_RATIO, borderRadius: 15 },
  title: { color: colors.textPrimary, fontSize: 26, fontWeight: '700', marginBottom: 8 },
  meta: { color: colors.textSecondary, fontSize: 15, marginBottom: 2 },
  metaSmall: { color: colors.textSecondary, fontSize: 13, marginBottom: 2 },
  locationLink: { color: colors.primary, textDecorationLine: 'underline' },
  itinerary: { marginTop: 16 },
  itineraryDay: { marginBottom: 12 },
  itineraryDayLabel: { color: colors.textPrimary, fontSize: 15, fontWeight: '700', marginBottom: 4 },
  itineraryStop: { paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: colors.border, marginBottom: 6 },
  itineraryStopName: { color: colors.textPrimary, fontSize: 15, marginBottom: 2 },
  itineraryStopNote: { color: colors.textSecondary, fontSize: 14, marginTop: 2 },
  dateTimeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  weatherText: { color: colors.textSecondary, fontSize: 15, fontWeight: '600' },
  description: { color: colors.textPrimary, fontSize: 15, lineHeight: 21, marginTop: 10 },
  phoneLink: { color: colors.primary, fontWeight: '600', textDecorationLine: 'underline' },
  hostRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  hostText: { color: colors.textSecondary, fontSize: 14 },
  visibilityRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 12 },
  visibilityBadge: { borderRadius: 6, paddingHorizontal: 10, paddingVertical: 4 },
  publicBadge: { backgroundColor: '#DFF3E0' },
  privateBadge: { backgroundColor: colors.surfaceAlt },
  visibilityBadgeText: { color: colors.textPrimary, fontSize: 12, fontWeight: '700' },
  inviteOthersText: { color: colors.primary, fontSize: 14, fontWeight: '600' },
  rsvpSection: { marginTop: 28 },
  rsvpSectionHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionLabel: { color: colors.textSecondary, fontSize: 13, marginBottom: 10, textTransform: 'uppercase' },
  capacityText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600', marginBottom: 10 },
  capacityTextFull: { color: colors.danger },
  addNewLinkText: { color: colors.primary, fontSize: 14, fontWeight: '600' },
  rsvpRow: { flexDirection: 'row', gap: 10 },
  rsvpButton: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: colors.surface,
  },
  rsvpButtonSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  rsvpButtonText: { color: colors.textSecondary, fontWeight: '600', fontSize: 14 },
  rsvpButtonTextDisabled: { color: colors.textMuted },
  rsvpButtonTextSelected: { color: colors.textOnPrimary },
  notInvitedText: { color: colors.textMuted, fontSize: 14, fontStyle: 'italic' },
  cantAttendText: { color: colors.danger, fontSize: 13, fontWeight: '600', marginTop: 10, textAlign: 'center' },
  summarySection: { marginTop: 28 },
  actionBanner: {
    marginTop: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: colors.surfaceAlt,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  actionBannerText: { flex: 1, color: colors.textPrimary, fontSize: 14, fontWeight: '600', marginRight: 12 },
  actionBannerAction: { color: colors.primary, fontSize: 14, fontWeight: '700' },
  guestList: { marginTop: 12, gap: 10 },
  guestRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  guestIdentity: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
  guestName: { color: colors.textPrimary, fontSize: 15, flexShrink: 1 },
  coHostBadge: {
    color: colors.primary,
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  guestStatusRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  guestStatus: { fontSize: 13, fontWeight: '600', textTransform: 'capitalize' },
  guestStatusEditIcon: { fontSize: 12, color: colors.textMuted },
  status_accepted: { color: colors.success },
  status_interested: { color: colors.warning },
  status_declined: { color: colors.danger },
  status_pending: { color: colors.textMuted },
  emptyText: { color: colors.textMuted, fontSize: 14, marginTop: 8 },
  itemsSection: { marginTop: 32 },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  itemName: { color: colors.textPrimary, fontSize: 15, fontWeight: '600' },
  itemMeta: { color: colors.textMuted, fontSize: 13, marginTop: 2 },
  claimButton: { backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 8 },
  claimButtonDisabled: { backgroundColor: colors.surfaceAlt },
  claimButtonText: { color: colors.textOnPrimary, fontWeight: '600', fontSize: 13 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stepperButton: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperButtonText: { color: colors.textPrimary, fontSize: 16, fontWeight: '700' },
  stepperButtonDisabled: { backgroundColor: colors.surfaceAlt, borderColor: colors.divider },
  stepperButtonTextDisabled: { color: colors.textMuted },
  stepperValue: { color: colors.textPrimary, fontSize: 15, fontWeight: '600', minWidth: 16, textAlign: 'center' },
  addItemRow: { flexDirection: 'row', gap: 8, marginTop: 16 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 10,
    fontSize: 14,
    color: colors.textPrimary,
    backgroundColor: colors.surface,
  },
  addItemButton: { backgroundColor: colors.primary, borderRadius: 10, paddingHorizontal: 16, justifyContent: 'center' },
  addItemButtonText: { color: colors.textOnPrimary, fontWeight: '600' },
  customItemBlock: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.divider },
  customClaimText: { color: colors.textPrimary, fontSize: 14 },
  customClaimAuthor: { color: colors.textMuted, fontSize: 12 },
  customClaimRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 },
  itemRemoveText: { color: colors.danger, fontSize: 13, fontWeight: '600' },
  customToggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16 },
  customToggleText: { color: colors.textSecondary, fontSize: 13, flex: 1 },
  checkbox: { width: 24, height: 24, borderRadius: 6, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  checkboxChecked: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkmark: { color: colors.textOnPrimary, fontSize: 14, fontWeight: '700' },
});
