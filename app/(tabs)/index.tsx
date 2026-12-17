import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import * as ScreenOrientation from "expo-screen-orientation";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  LayoutAnimation,
  LayoutChangeEvent,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isTwoPaneSize, tabBarBandStyle } from "../../components/ResponsiveContainer";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import AddPersonalItemModal from "../../components/AddPersonalItemModal";
import CalendarHeaderRow from "../../components/CalendarHeaderRow";
import CreateEventModal from "../../components/CreateEventModal";
import DayNoteChecklist from "../../components/DayNoteChecklist";
import DraftRow, { draftTitle } from "../../components/DraftRow";
import EventCard, { PingEvent } from "../../components/EventCard";
import EventDetailModal from "../../components/EventDetailModal";
import ExternalEventRow from "../../components/ExternalEventRow";
import GroupChatModal from "../../components/GroupChatModal";
import { CELL_HEIGHT } from "../../components/MonthDayCell";
import MonthGrid, { MonthGridHandle, MONTH_LABEL_HEIGHT, WEEKDAY_HEADER_HEIGHT } from "../../components/MonthGrid";
import PingLogoMenu from "../../components/PingLogoMenu";
import ProfileMenu from "../../components/ProfileMenu";
import FilterMenu, { HomeView, ListFilter, VIEW_LABELS } from "../../components/FilterMenu";
import AsyncStorage from "@react-native-async-storage/async-storage";
import AppTour, { Rect, TourStep } from "../../components/AppTour";
import { useAnyModalOpen } from "../../lib/modalPresence";
import { onInvitesLinked } from "../../lib/healInvites";
import { draftPhotoUri, EventDraft, getEventDrafts, removeEventDraft, stopDraftReminder } from "../../lib/eventDrafts";
import { AppTourMode, getAppTourMode, markAppTourDone } from "../../lib/appTour";
import ScheduleReviewModal from "../../components/ScheduleReviewModal";
import WeekGrid, { DaysVisible, WeekGridHandle } from "../../components/WeekGrid";
import { useAuth } from "../../lib/AuthContext";
import { useNotificationsContext } from "../../lib/NotificationsContext";
import { unreadWeight } from "../../lib/useNotifications";
import { colors } from "../../lib/theme";
import { formatDayRangeLabel, formatEventTime } from "../../lib/eventDate";
import { buildDayColumns, buildAllDayColumns, buildMonthDayBars, MonthDayBar } from "../../lib/weekTimeline";
import { externalItemDuplicatesPing } from "../../lib/eventDedup";
import {
  CalendarPermissionStatus,
  ExternalEvent,
  deleteCalendarEvent,
  getCalendarPermissionStatus,
  getUpcomingExternalEvents,
  moveCalendarEvent,
  requestCalendarAccess,
} from "../../lib/calendarConflicts";
import { notify } from "../../lib/notify";
import { parseStops, shiftStops } from "../../lib/stops";
import { refreshSyncedCopy } from "../../lib/pingCalendarSync";
import { getHiddenEventIds, hideEvent, hiddenKeyFor, hiddenPingKey, isHidden, onHiddenEventsChange, unhideEvent } from "../../lib/hiddenEvents";
import { getAllImportantItemIds, isImportantOccurrence, syncRemindersToEventTimes } from "../../lib/eventReminders";
import { fetchDayNotes, saveDayNote } from "../../lib/dayNotes";
import { DailyWeather, fetchWeatherForEvents } from "../../lib/eventWeather";
import InterestedActivityCard from "../../components/InterestedActivityCard";
import {
  InterestedActivity,
  fetchInterestedActivities,
  removeInterestByKey,
} from "../../lib/discoverActivities";
import { pickEventImage } from "../../lib/imagePicker";
import { extractScheduleEvents, ExtractedEvent, ScanError } from "../../lib/scheduleImport";
import { dismissProfilePrompt, useProfilePhone } from "../../lib/useProfilePhone";
import { supabase } from "../../supabase";

const toDateKey = (date: Date) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

// How far the drag sheet may rise, in either mode: it can cover the whole
// grid (MonthGrid or WeekGrid) down to just this many px from the top,
// leaving the title + nav arrows peeking above it.
const MIN_TOP_INSET = 52;
// Two-pane Home (see twoPane): the space between the calendar and Upcoming.
// 40pt is the iPhone Duo's fold band, so nothing sits on the crease.
const TWO_PANE_GAP = 40;
const TWO_PANE_SIDE_MARGIN = 12;
// Upcoming slid away to the right (see upcomingTucked): the strip left at
// the edge, holding the handle that brings it back.
const TUCKED_STRIP = 28;
const HANDLE_HEIGHT = 28;
// How much room to leave above the FAB when the handle is parked at its
// lowest resting position.
const FAB_CLEARANCE = 110;
const SPRING_CONFIG = { damping: 22, stiffness: 210, mass: 0.4 };

export default function HomeScreen() {
  const router = useRouter();
  const { session } = useAuth();
  const { shouldPrompt: shouldPromptPhone, refresh: refreshProfilePhone } = useProfilePhone(session?.user?.id);
  const [phoneBannerDismissed, setPhoneBannerDismissed] = useState(false);
  const [events, setEvents] = useState<PingEvent[]>([]);
  // Pings you co-host (event_hosts) - you can drag those in Week view too,
  // not just the ones where you're host_id.
  const [coHostEventIds, setCoHostEventIds] = useState<Set<string>>(new Set());
  const [weatherByEventId, setWeatherByEventId] = useState<Record<string, DailyWeather>>({});
  const [interestedActivities, setInterestedActivities] = useState<InterestedActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [eventsLoadError, setEventsLoadError] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [fabMenuVisible, setFabMenuVisible] = useState(false);
  // The header's "Create" opens the same three choices as the + button,
  // as a dropdown right under it (asked for 2026-10-22). Holds where to
  // draw it - the button's bottom-right corner on screen - while open.
  const [createMenuAt, setCreateMenuAt] = useState<{ top: number; right: number } | null>(null);
  const openCreateMenu = () => {
    tourRefs.create.current?.measureInWindow((x, y, w, h) => {
      setCreateMenuAt({ top: y + h + 6, right: Math.max(12, windowWidth - (x + w) - 8) });
    });
  };
  // Set only by long-pressing an empty Week-view slot (see
  // handleEmptySlotLongPress) - takes priority over selectedDate for the
  // create modals' initialDate below, without touching selectedDate itself
  // (which also drives the Upcoming list's day filter - a Week-view
  // long-press shouldn't jump that too).
  const [createPrefillDate, setCreatePrefillDate] = useState<string | null>(null);
  const [createPrefillMinutes, setCreatePrefillMinutes] = useState<number | null>(null);
  const [personalItemModalVisible, setPersonalItemModalVisible] = useState(false);
  const [editingPersonalEvent, setEditingPersonalEvent] = useState<ExternalEvent | null>(null);
  const [convertPrefill, setConvertPrefill] = useState<{
    title: string;
    startDate: Date;
    endDate: Date;
    isAllDay: boolean;
    location?: string;
    description?: string;
  } | null>(null);
  // The personal/synced calendar item being replaced by the Ping just
  // created from it - cleaned up in handleCreated once that succeeds, so
  // it doesn't keep showing up alongside its own replacement.
  // recurrenceRule/startDate are carried along purely so that cleanup can
  // compute the same per-occurrence hiddenKeyFor key (or, for a personal
  // item, tell deleteCalendarEvent to remove just this occurrence) rather
  // than acting on the whole series - see handleCreated below.
  const [convertSource, setConvertSource] = useState<{
    id: string;
    isPersonal: boolean;
    recurrenceRule: ExternalEvent['recurrenceRule'];
    startDate: Date;
  } | null>(null);
  // New Event forms that were never finished, saved on this phone as they
  // were typed (lib/eventDrafts.ts). Read again each time the form closes.
  const [eventDrafts, setEventDrafts] = useState<EventDraft[]>([]);
  const [openDraft, setOpenDraft] = useState<EventDraft | null>(null);
  const draftsUserId = session?.user?.id;
  useEffect(() => {
    if (modalVisible) return;
    if (!draftsUserId) {
      setEventDrafts([]);
      return;
    }
    let stale = false;
    getEventDrafts(draftsUserId).then((drafts) => {
      if (!stale) setEventDrafts(drafts);
    });
    return () => {
      stale = true;
    };
  }, [modalVisible, draftsUserId]);
  const draftToFinish = eventDrafts.find((d) => d.remind);
  const handleOpenDraft = async (draft: EventDraft) => {
    const [imageUri, originalImageUri] = await Promise.all([
      draftPhotoUri(draft.form.imageUri),
      draftPhotoUri(draft.form.originalImageUri),
    ]);
    setConvertPrefill(null);
    setConvertSource(draft.source);
    setOpenDraft({ ...draft, form: { ...draft.form, imageUri, originalImageUri } });
    setModalVisible(true);
  };
  const handleDeleteDraft = (draft: EventDraft) => {
    Alert.alert("Delete this draft?", `"${draftTitle(draft)}" hasn't been sent to anyone.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          setEventDrafts((prev) => prev.filter((d) => d.id !== draft.id));
          if (draftsUserId) removeEventDraft(draftsUserId, draft.id);
        },
      },
    ]);
  };
  const handleDismissDraftCard = (draft: EventDraft) => {
    setEventDrafts((prev) => prev.map((d) => (d.id === draft.id ? { ...d, remind: false } : d)));
    if (draftsUserId) stopDraftReminder(draftsUserId, draft.id);
  };
  const [scanningSchedule, setScanningSchedule] = useState(false);
  const [scheduleReviewEvents, setScheduleReviewEvents] = useState<ExtractedEvent[] | null>(null);
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const [openViaMessages, setOpenViaMessages] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  // Which month the calendar is currently showing - the default Upcoming
  // list (no day picked) scopes itself to just this month rather than every
  // future event forever, and swiping the calendar to another month moves
  // the list along with it.
  const [visibleMonth, setVisibleMonth] = useState(() => {
    const d = new Date();
    d.setDate(1);
    d.setHours(0, 0, 0, 0);
    return d;
  });
  // MonthGrid reports whichever month the user has actually scrolled to
  // (see onVisibleMonthChange below) - visibleMonth just holds that latest
  // report, it's not something changeMonth sets directly the way it used
  // to when Month paged one at a time via a swipeable <Calendar>.
  const monthGridRef = useRef<MonthGridHandle>(null);
  const changeMonth = (delta: number) => {
    monthGridRef.current?.scrollByMonths(delta);
  };

  const [viewMode, setViewMode] = useState<"month" | "week">("week");
  const startOfWeek = (d: Date) => {
    const r = new Date(d);
    r.setHours(0, 0, 0, 0);
    r.setDate(r.getDate() - r.getDay());
    return r;
  };
  const [visibleWeekStart, setVisibleWeekStart] = useState(() => startOfWeek(new Date()));
  // The first day Week view has on screen - its title (see formatDayRangeLabel).
  const [visibleFirstDay, setVisibleFirstDay] = useState(() => new Date());
  // Where WeekGrid's pre-rendered day range is centered - set once when
  // entering Week mode, NOT updated by scrolling (visibleWeekStart is the
  // one that tracks scroll position, for the header title). Keeping these
  // separate avoids a feedback loop: if the range start moved every time
  // the visible week changed, WeekGrid would re-derive a new range (and
  // reset its scroll position) on every scroll event.
  const [weekGridAnchor, setWeekGridAnchor] = useState(() => startOfWeek(new Date()));
  const [weekGridPickedDay, setWeekGridPickedDay] = useState<Date | null>(null);

  // Turning a phone sideways in Week view shows just the week, full screen,
  // with wider day columns. Every other screen (and Month view) stays
  // portrait - rotation is only unlocked while Week view is on screen. iPad
  // ignores these locks (Apple requires all four orientations for iPad
  // multitasking, so it rotates freely as before), and its short side is
  // 600pt+, so it never gets this phone-only landscape layout.
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // Calendar on the left, Upcoming on the right, split down the middle -
  // the iPhone Duo opened up (the gap lands on its fold) and iPad. See
  // isTwoPaneSize. Folded, or a regular phone, it's the usual one column.
  const twoPane = isTwoPaneSize(windowWidth, windowHeight);
  const landscapeWeek =
    !twoPane && viewMode === "week" && windowWidth > windowHeight && Math.min(windowWidth, windowHeight) < 600;
  // Either way the calendar fills its whole area - no Upcoming sheet to
  // drag over it.
  const gridFillsArea = landscapeWeek || twoPane;
  const insets = useSafeAreaInsets();
  // Measured (see handleContentLayout): the app's root keeps clear of side
  // insets, so the window width alone would be too wide.
  const [contentWidth, setContentWidth] = useState<number | null>(null);
  const paneWidth = Math.max(0, ((contentWidth ?? windowWidth) - TWO_PANE_SIDE_MARGIN * 2 - TWO_PANE_GAP) / 2);
  // Upcoming slid away: the calendar takes all but the handle's strip.
  const tuckedCalendarWidth = Math.max(0, (contentWidth ?? windowWidth) - TWO_PANE_SIDE_MARGIN * 2 - TUCKED_STRIP);

  // New-user tour (components/AppTour.tsx, lib/appTour.ts). Each ref marks
  // something the tour points at; it's measured live when that step shows.
  const tourRefs = {
    root: useRef<View>(null),
    logo: useRef<View>(null),
    create: useRef<View>(null),
    profile: useRef<View>(null),
    calendar: useRef<View>(null),
    upcoming: useRef<View>(null),
    fab: useRef<View>(null),
  };
  const [tourVisible, setTourVisible] = useState(false);
  const [tourMode, setTourMode] = useState<AppTourMode>(null);
  const measureRef = (ref: React.RefObject<View | null>) => (done: (r: Rect | null) => void) => {
    if (!ref.current) return done(null);
    ref.current.measureInWindow((x, y, width, height) => done({ x, y, width, height }));
  };
  // The tab bar isn't part of this screen, but it sits directly below it,
  // split evenly into Home / Groups / Discover.
  const measureTab = (index: number, done: (r: Rect | null) => void) => {
    if (!tourRefs.root.current) return done(null);
    tourRefs.root.current.measureInWindow((x, y, width, height) =>
      done({ x: x + (width / 3) * index, y: y + height, width: width / 3, height: 49 })
    );
  };
  const tourSteps: TourStep[] = [
    tourMode === "offer"
      ? {
          title: "Want a quick tour? 👋",
          body: "Here's a 30-second look at where everything is in Ping, so you can get the most out of it.",
        }
      : {
          title: "Welcome to Ping 👋",
          body: "Ping makes it easy to plan get-togethers with family and friends. Here's a quick look around - it takes about 30 seconds.",
        },
    {
      title: "Your calendar",
      body: "Switch between Week and Month here, and use the arrows to move around. Tap any day to see what's happening.",
      measure: measureRef(tourRefs.calendar),
    },
    {
      title: "Notes & to-dos",
      body:
        viewMode === "week"
          ? 'Tap any day here, then "+ Note" to jot down a note or a to-do list for that day. Check things off as you go.'
          : 'In Week view, tap any day, then "+ Note" to jot down a note or a to-do list for that day. Check things off as you go.',
      // Day notes live in Week view, in the strip of days right under the
      // Week/Month bar (WeekGrid's day-label row, 36pt tall). In Month view
      // there's nothing to point at, so the bubble just shows centered.
      measure: (done) => {
        if (viewMode !== "week" || !tourRefs.calendar.current) return done(null);
        tourRefs.calendar.current.measureInWindow((x, y, width, height) =>
          done({ x, y: y + height, width, height: 36 })
        );
      },
    },
    {
      title: "Upcoming",
      body: "Everything you're invited to or hosting shows up here. Filter switches between just your shared events and All, which adds your phone's calendar too.",
      measure: measureRef(tourRefs.upcoming),
    },
    {
      title: "Add anything",
      body: "Tap + to start a new event - just for you, or invite people - or scan a photo of a schedule.",
      measure: measureRef(tourRefs.fab),
    },
    {
      title: "Invite people",
      body: "Create → New Event is the quickest way to invite people: add what, when, and who. Anyone who isn't on Ping yet gets a text invite.",
      measure: measureRef(tourRefs.create),
    },
    {
      title: "Groups",
      body: "Save the people you invite often, like family or a team, and invite everyone in one tap.",
      measure: (done) => measureTab(1, done),
    },
    {
      title: "Notifications & messages",
      body: "Tap the Ping logo for your notifications and message boards. It turns red when something new comes in.",
      measure: measureRef(tourRefs.logo),
    },
    {
      title: "Your menu",
      body: "Settings, your contacts, and views like Drafts and Declined live here. You can replay this tour from Settings any time.",
      measure: measureRef(tourRefs.profile),
    },
    {
      title: "Discover",
      body: "Find local events happening near you, and save the ones you're interested in.",
      measure: (done) => measureTab(2, done),
    },
  ];

  // Shown once to new accounts, or again after "Take the app tour" in
  // Settings. Waits until Home has loaded and nothing else is open, then
  // gives the layout a moment to settle so every target can be measured.
  useFocusEffect(
    useCallback(() => {
      const userId = session?.user?.id;
      if (!userId || loading || landscapeWeek || modalVisible || detailVisible) return;
      let cancelled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      getAppTourMode(userId, session?.user?.created_at).then((mode) => {
        if (!mode || cancelled) return;
        setTourMode(mode);
        timer = setTimeout(() => !cancelled && setTourVisible(true), 900);
      });
      return () => {
        cancelled = true;
        if (timer) clearTimeout(timer);
      };
    }, [session?.user?.id, session?.user?.created_at, loading, landscapeWeek, modalVisible, detailVisible]),
  );
  const finishTour = () => {
    setTourVisible(false);
    if (session?.user?.id) markAppTourDone(session.user.id);
  };
  const navigation = useNavigation();
  useFocusEffect(
    useCallback(() => {
const portrait = () => ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      if (viewMode === "week") ScreenOrientation.unlockAsync().catch(() => {});
      else portrait();
      return portrait;
    }, [viewMode]),
  );
  useEffect(() => {
    navigation.setOptions({
      tabBarStyle: landscapeWeek ? { display: "none" } : tabBarBandStyle(windowWidth, windowHeight),
    });
  }, [navigation, landscapeWeek, windowWidth, windowHeight]);
  const weekGridRef = useRef<WeekGridHandle>(null);
  const onSelectMonth = () => setViewMode("month");
  // Shared by the header's Week toggle and tapping a day in Month view -
  // switching viewMode remounts WeekGrid fresh (see the Month/Week ternary
  // below), which is what makes this anchor actually take effect via
  // WeekGrid's own mount-effect initial-scroll positioning.
  // picked: the anchor is a day the user chose (tapped in Month, or the
  // selected day) - 2 Days and Day open on it, not on its week's Sunday
  // (TestFlight feedback 78).
  const goToWeekFor = (anchor: Date, picked = false) => {
    const anchorWeekStart = startOfWeek(anchor);
    setVisibleWeekStart(anchorWeekStart);
    setWeekGridAnchor(anchorWeekStart);
    setWeekGridPickedDay(picked ? anchor : null);
    setViewMode("week");
  };
  // Strongest signal of "what the user's looking at" first: an explicitly
  // picked day, then today (if the month view is already showing the
  // current month), then just the visible month's start - avoids jumping
  // back to today's week if they'd already paged Month view elsewhere.
  // Week view's span - full week, 2 days, or 1 - like Apple Calendar.
  // Tapping "Week" while already in Week cycles through them; remembered
  // on this phone.
  const [daysVisible, setDaysVisible] = useState<DaysVisible>(7);
  const cycleDaysVisible = () => {
    const next: DaysVisible = daysVisible === 7 ? 2 : daysVisible === 2 ? 1 : 7;
    setDaysVisible(next);
    AsyncStorage.setItem("home.weekDaysVisible", String(next)).catch(() => {});
  };
  const weekLabel = daysVisible === 7 ? "Week" : daysVisible === 2 ? "2 Days" : "Day";

  // Two-pane Home only: Upcoming slid off to the right so the calendar gets
  // the whole width - tap or swipe the handle on the divider (2026-10-22).
  // Remembered on this device, like daysVisible.
  const [upcomingTucked, setUpcomingTucked] = useState(false);
  // Week view isn't drawn until both remembered settings above have loaded.
  // Drawing it at the default full-week width first, then switching to the
  // remembered 2 Days a moment later, could leave it scrolled to the old
  // offset at the new width - on iPad it opened on Oct 4-5 instead of
  // today (2026-10-24).
  const [viewPrefsLoaded, setViewPrefsLoaded] = useState(false);
  useEffect(() => {
    AsyncStorage.multiGet(["home.weekDaysVisible", "home.upcomingTucked"])
      .then(([[, days], [, tucked]]) => {
        if (days === "2" || days === "1") setDaysVisible(Number(days) as DaysVisible);
        setUpcomingTucked(tucked === "1");
      })
      .catch(() => {})
      .finally(() => setViewPrefsLoaded(true));
  }, []);
  const setTucked = (next: boolean) => {
    if (next === upcomingTucked) return;
    // The panes resize natively - no per-frame JS while the grid relayouts.
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setUpcomingTucked(next);
    AsyncStorage.setItem("home.upcomingTucked", next ? "1" : "0").catch(() => {});
  };
  const paneHandleGesture = Gesture.Exclusive(
    Gesture.Pan()
      .runOnJS(true)
      .activeOffsetX([-12, 12])
      .onEnd((e) => {
        if (e.translationX > 30) setTucked(true);
        else if (e.translationX < -30) setTucked(false);
      }),
    Gesture.Tap()
      .runOnJS(true)
      .onEnd(() => setTucked(!upcomingTucked)),
  );

  const onSelectWeek = () => {
    if (viewMode === "week") {
      cycleDaysVisible();
      return;
    }
    const today = new Date();
    const anchor = selectedDate
      ? (() => {
          const [y, m, d] = selectedDate.split("-").map(Number);
          return new Date(y, m - 1, d);
        })()
      : visibleMonth.getFullYear() === today.getFullYear() &&
          visibleMonth.getMonth() === today.getMonth()
        ? today
        : visibleMonth;
    goToWeekFor(anchor, !!selectedDate);
  };
  // Pings Only by default - All (with phone-calendar items) is one tap away
  // in Filter. Drafts/Declined/Hidden/Important Dates are views opened from
  // ProfileMenu that temporarily replace the list; leaving one returns to
  // whichever list filter was on before (see components/FilterMenu.tsx).
  const [listFilter, setListFilter] = useState<ListFilter>('pingsOnly');
  // Whatever someone last picked in Filter is their default from then on -
  // someone who prefers All kept getting reset to Pings Only every time
  // they reopened the app. Saved per account on this device; a missing or
  // unreadable value just falls back to Pings Only.
  const listFilterKey = session?.user?.id ? `home.listFilter.${session.user.id}` : null;
  useEffect(() => {
    if (!listFilterKey) return;
    AsyncStorage.getItem(listFilterKey)
      .then((saved) => {
        if (saved === 'all') setListFilter(null);
        else if (saved === 'pingsOnly') setListFilter('pingsOnly');
      })
      .catch(() => {});
  }, [listFilterKey]);
  const chooseListFilter = (filter: ListFilter) => {
    setListFilter(filter);
    if (listFilterKey) AsyncStorage.setItem(listFilterKey, filter ?? 'all').catch(() => {});
  };
  const [activeView, setActiveView] = useState<HomeView | null>(null);
  const activeFilter = activeView ?? listFilter;
  const showDraftsOnly = activeFilter === 'drafts';
  const showDeclinedOnly = activeFilter === 'declined';
  const showHiddenOnly = activeFilter === 'hidden';
  const showPingsOnly = activeFilter === 'pingsOnly';
  const showImportantOnly = activeFilter === 'important';
  const [hiddenEventIds, setHiddenEventIds] = useState<Set<string>>(new Set());
  const [importantItemIds, setImportantItemIds] = useState<Set<string>>(new Set());
  const [myRsvpByEvent, setMyRsvpByEvent] = useState<Record<string, string>>({});
  // What you've signed up to bring, per event, already formatted for the
  // card ("Chips, Salsa ×2") - so you can see it without opening the event.
  const [myBringingByEvent, setMyBringingByEvent] = useState<Record<string, string>>({});
  const [externalEvents, setExternalEvents] = useState<ExternalEvent[]>([]);
  const [calendarPermission, setCalendarPermission] = useState<CalendarPermissionStatus | null>(null);
  // Separate from calendarPermission on purpose - iOS grants calendar
  // access to the app+device pairing, not to whichever Ping account is
  // signed in, so a second account signing in on an already-permitted
  // phone would otherwise see calendarPermission as "granted" and start
  // syncing the real device calendar immediately, with no chance to
  // consent as that account. null means not loaded yet (never sync while
  // still unknown - see the gated effects below).
  const [calendarSyncEnabled, setCalendarSyncEnabled] = useState<boolean | null>(null);

  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [selectedGroupName, setSelectedGroupName] = useState<string | null>(
    null,
  );
  const [groupChatVisible, setGroupChatVisible] = useState(false);

  // Only Week mode's own drag-to-expand-hours gesture needs this now -
  // Month view is a plain scrolling page (see the viewMode==='month' JSX
  // branch below), so it no longer needs any measured height at all. Week's
  // sizing is deliberately independent of Month's own calendar height (see
  // weekGridBaseHeight below) - it used to reuse the Month grid's measured
  // height as a stand-in "reasonable panel size," which broke once Month's
  // grid became legitimately tall (event bars) for reasons that have
  // nothing to do with how many hours of a day is a sane default to show.
  const [totalHeight, setTotalHeight] = useState<number | null>(null);
  const [liveContentHeight, setLiveContentHeight] = useState<number | null>(null);

  const dragY = useSharedValue(0);
  const dragStart = useSharedValue(0);

  const {
    notifications,
    unreadMessageCount,
    unreadOtherCount,
    missedCount,
    refresh: refreshNotifications,
    pendingEventModal,
    clearEventModal,
    pendingGroupChat,
    clearGroupChat,
    popupEventId,
  } = useNotificationsContext();
  // An invite popup on screen blocks opening another sheet until it closes
  // (two Modals at once can freeze iOS - see lib/modalPresence.ts). When a
  // sheet is already open the popup itself waits instead, so this only
  // holds while the popup is actually showing.
  const anyModalOpen = useAnyModalOpen();
  const invitePopupShowing = !!popupEventId && !anyModalOpen;

  // Which events have an unread chat notification right now - drives the
  // red dot on EventCard's chat icon. MessageThread marks the underlying
  // notification read as soon as its event's messages are actually viewed
  // (by any path - this icon, a swipe, a push tap), and that update flows
  // back into `notifications` via useNotifications' own realtime
  // subscription, so this recomputes on its own with no extra wiring here.
  // Per event, how many chat messages arrived since the chat was last
  // opened - the number on the card's chat bubble (TestFlight feedback 83).
  const unreadMessagesByEvent = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of notifications) {
      if (n.type !== 'message' || !n.event_id || n.read_at) continue;
      map.set(n.event_id, (map.get(n.event_id) ?? 0) + unreadWeight(n));
    }
    return map;
  }, [notifications]);

  // visibleEvents' "is this event in the past" cutoff reads this instead of
  // calling Date.now() directly inside that useMemo - a plain Date.now()
  // call only gets re-evaluated when declinedFilteredEvents/selectedDate/
  // showDraftsOnly change, so an event that was still upcoming when the
  // list last computed kept showing as upcoming indefinitely if the app
  // just sat open/backgrounded without any of those changing (a real
  // report: a 7pm event was still showing the next morning).
  const [now, setNow] = useState(() => Date.now());

  useFocusEffect(
    useCallback(() => {
      refreshNotifications();
      // Picks up a phone number saved from Settings without needing a full
      // app relaunch - useProfilePhone only fetches once on mount otherwise,
      // so returning to Home kept showing the banner even after adding one.
      refreshProfilePhone();
      // Catches the common case (app backgrounded, then reopened) right
      // away - the interval below is just a backstop for a long
      // continuous foreground session.
      setNow(Date.now());
    }, [refreshNotifications, refreshProfilePhone]),
  );

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 5 * 60000);
    return () => clearInterval(interval);
  }, []);

  // Notifications, the invite popup's "View full details", and any other
  // in-app trigger all funnel through this instead of each pushing their
  // own full-page route - keeps every entry point landing on the same
  // flip-card modal.
  useEffect(() => {
    if (!pendingEventModal || invitePopupShowing) return;
    setSelectedEventId(pendingEventModal.eventId);
    setOpenViaMessages(pendingEventModal.startOnMessages);
    setDetailVisible(true);
    clearEventModal();
  }, [pendingEventModal, clearEventModal, invitePopupShowing]);

  // Same idea for group chats - the Groups screens have no chat UI of
  // their own, they just hand off to this same modal.
  useEffect(() => {
    if (!pendingGroupChat || invitePopupShowing) return;
    setSelectedGroupId(pendingGroupChat.groupId);
    setSelectedGroupName(pendingGroupChat.groupName ?? null);
    setGroupChatVisible(true);
    clearGroupChat();
  }, [pendingGroupChat, clearGroupChat, invitePopupShowing]);

  const fetchMyBringing = useCallback(async (myInviteeIds: string[]) => {
    if (myInviteeIds.length === 0) {
      setMyBringingByEvent({});
      return;
    }
    const { data, error } = await supabase
      .from("item_claims")
      .select("quantity, note, items(name, event_id, allow_custom)")
      .in("invitee_id", myInviteeIds);
    if (error) {
      console.error("Error fetching your claimed items:", error);
      return;
    }
    const labelsByEvent: Record<string, string[]> = {};
    (data || []).forEach((claim: any) => {
      const item = Array.isArray(claim.items) ? claim.items[0] : claim.items;
      if (!item?.event_id) return;
      // Open-ended items ("Bring a side") store what you typed in note.
      const label = item.allow_custom
        ? claim.note || item.name
        : claim.quantity > 1
          ? `${item.name} ×${claim.quantity}`
          : item.name;
      (labelsByEvent[item.event_id] ||= []).push(label);
    });
    const next: Record<string, string> = {};
    Object.entries(labelsByEvent).forEach(([eventId, labels]) => {
      next[eventId] = labels.join(", ");
    });
    setMyBringingByEvent(next);
  }, []);

  const fetchEvents = useCallback(async () => {
    if (!session?.user?.id) return;

    // Never let an unauthenticated read wipe the calendar. If the token
    // expired while backgrounded and the refresh on resume hasn't landed
    // yet, getSession() comes back null. Any query sent in that state goes
    // out as anon, RLS silently returns [] (200, not an error), and the code
    // below would have replaced every event with nothing. Keep what's on
    // screen instead. This callback is keyed on access_token, so once
    // TOKEN_REFRESHED arrives it gets a new identity and the focus effect
    // below re-runs it with a valid token.
    const { data: { session: liveSession } } = await supabase.auth.getSession();
    if (!liveSession?.access_token) return;

    // Visibility rule: you only see an event if you have an invitee row
    // for it. Hosting an event auto-creates that row (see
    // CreateEventModal), so this one check covers both "you're hosting"
    // and "you were invited." Also grabs your own rsvp_status so declined
    // events can be filtered out of the default views below.
    const { data: myInvites, error: inviteError } = await supabase
      .from("invitees")
      .select("id, event_id, rsvp_status")
      .eq("user_id", session.user.id);

    if (inviteError) {
      console.error("Error fetching invited events:", inviteError);
      setEventsLoadError(true);
      return;
    }

    const rsvpByEvent: Record<string, string> = {};
    (myInvites || []).forEach((i) => {
      if (i.event_id) rsvpByEvent[i.event_id] = i.rsvp_status;
    });
    setMyRsvpByEvent(rsvpByEvent);

    const invitedEventIds = Array.from(
      new Set((myInvites || []).map((i) => i.event_id)),
    );

    if (invitedEventIds.length === 0) {
      setEvents([]);
      setMyBringingByEvent({});
      setEventsLoadError(false);
      return;
    }

    // Not awaited - a failure here only loses the "You're bringing" line,
    // never the events themselves.
    fetchMyBringing((myInvites || []).map((i) => i.id));

    // Every invited event is fetched regardless of date - visibleEvents
    // below is what actually hides past events from the default Upcoming
    // view, so tapping a past day on the calendar can still reach that
    // day's event (and its conversation) instead of it never having been
    // loaded at all.
    // invitees(count) tells an event with guests from one that's just
    // you (your own invitee row is the only one) - Week view colors those
    // as personal, not as a red Ping (TestFlight feedback 73). Only
    // trusted for events you host, where you can see every guest row.
    const { data, error } = await supabase
      .from("events")
      .select("*, invitees(count)")
      .in("id", invitedEventIds)
      .order("event_date", { ascending: true });

    if (error) {
      console.error("Error fetching events:", error);
      setEventsLoadError(true);
      return;
    }
    setEvents(
      (data || []).map(({ invitees, ...ev }: any) => ({
        ...ev,
        personal: ev.host_id === session.user.id && (invitees?.[0]?.count ?? 0) <= 1,
      })) as PingEvent[],
    );
    setEventsLoadError(false);
    supabase
      .from("event_hosts")
      .select("event_id")
      .eq("user_id", session.user.id)
      .then(({ data: hostRows }) => {
        if (hostRows) setCoHostEventIds(new Set(hostRows.map((r) => r.event_id)));
      });
    // access_token on purpose: a token refresh changes it, which re-creates
    // this callback and re-triggers the useFocusEffect below, so a fetch
    // that was skipped above (or ran during a bad-token window) heals on its
    // own with no app restart.
  }, [session?.user?.id, session?.access_token]);

  // useFocusEffect (not a plain mount-only useEffect) so returning to Home
  // after anything that can change the signed-in user's own events -
  // completing a Discover purchase, responding to an invite from a
  // notification, accepting/declining elsewhere - actually shows up here
  // without needing a full remount (previously only a logout/login or app
  // restart would pick it up, since nothing else refetches this). Matches
  // the focus-refresh pattern every other per-visit fetch on this screen
  // already uses (notifications, profile phone, external calendar).
  // setLoading(false) on every focus is harmless once it's already false -
  // no spinner flash, just a silent background refresh after the first.
  useFocusEffect(
    useCallback(() => {
      fetchEvents().finally(() => setLoading(false));
    }, [fetchEvents]),
  );

  // An invite linked to this account after Home already loaded (a phone
  // number saved in Settings, or the launch-time heal finishing late) -
  // see lib/healInvites.ts.
  useEffect(() => onInvitesLinked(() => { fetchEvents(); }), [fetchEvents]);

  // Wide enough to cover anything the Upcoming list's own month/day
  // scoping might show - the memo below does the actual narrowing, same
  // as how externalEvents is fetched broadly and filtered per-view.
  const fetchInterested = useCallback(async () => {
    const rangeStart = new Date();
    const rangeEnd = new Date();
    rangeEnd.setDate(rangeEnd.getDate() + 90);
    setInterestedActivities(await fetchInterestedActivities(rangeStart, rangeEnd));
  }, []);

  useEffect(() => {
    fetchInterested();
  }, [fetchInterested]);

  // Refetch on return to Home - starring/unstarring happens on the
  // Discover screen, so without this, coming back wouldn't reflect a
  // change made there until some unrelated refresh happened to fire.
  useFocusEffect(
    useCallback(() => {
      fetchInterested();
    }, [fetchInterested]),
  );

  const handleUnstarInterested = async (activity: InterestedActivity) => {
    setInterestedActivities((prev) => prev.filter((a) => a.activityKey !== activity.activityKey));
    await removeInterestByKey(activity.activityKey);
  };

  // Only call once permission is confirmed granted - see the matching note
  // on getUpcomingExternalEvents.
  const fetchExternalEvents = useCallback(async () => {
    try {
      setExternalEvents(await getUpcomingExternalEvents());
    } catch (err) {
      console.error("Error fetching phone calendar events:", err);
    }
  }, []);

  // Checks silently on load (no prompt) so returning users who already
  // granted access get their phone-calendar events without an extra tap -
  // first-time users see an inline "undetermined" prompt instead (below).
  useEffect(() => {
    getCalendarPermissionStatus().then((status) => {
      setCalendarPermission(status);
      if (status === "granted" && calendarSyncEnabled) fetchExternalEvents();
    });
  }, [fetchExternalEvents, calendarSyncEnabled]);

  // Turned off in Settings (or access revoked in iPhone Settings): drop the
  // phone events already on screen instead of leaving a stale copy.
  useEffect(() => {
    if (calendarSyncEnabled === false || (calendarPermission !== null && calendarPermission !== "granted")) {
      setExternalEvents([]);
    }
  }, [calendarSyncEnabled, calendarPermission]);

  // Per-account opt-in (see calendarSyncEnabled above), separate from the
  // device-level OS permission. Both are re-read every time Home comes into
  // view, not just once, so turning phone calendar on or off in Settings
  // (components/CalendarSyncSetting.tsx) - or granting access in iPhone
  // Settings - shows up as soon as you're back here.
  useFocusEffect(
    useCallback(() => {
      if (!session?.user?.id) return;
      getCalendarPermissionStatus().then(setCalendarPermission);
      supabase
        .from("profiles")
        .select("calendar_sync_enabled")
        .eq("id", session.user.id)
        .maybeSingle()
        .then(({ data, error }) => {
          if (error) console.error("Error loading calendar sync preference:", error);
          setCalendarSyncEnabled(!!data?.calendar_sync_enabled);
        });
    }, [session?.user?.id]),
  );

  // Without this, anything written straight to the phone calendar from
  // somewhere other than this exact screen - Discover's "Add to My
  // Calendar", editing an event in the native Calendar app, Add Personal
  // Item's own onSaved covers itself but nothing covered arriving here from
  // elsewhere - stayed invisible in Upcoming until some unrelated action
  // happened to also call fetchExternalEvents (a pull-to-refresh). This is
  // what was behind "it says added, but I don't see it": the write itself
  // was succeeding, Home's cached externalEvents just hadn't been told to
  // refetch. Refetching on every focus resolves that the moment you come
  // back to this screen.
  useFocusEffect(
    useCallback(() => {
      if (calendarPermission === "granted" && calendarSyncEnabled) fetchExternalEvents();
    }, [calendarPermission, calendarSyncEnabled, fetchExternalEvents]),
  );

  const handleEnableExternalCalendar = async () => {
    // Already granted at the OS level from a different account on this
    // same device - no native dialog to show, just record that this
    // account itself has now opted in too.
    const granted = calendarPermission === "granted" ? true : await requestCalendarAccess();
    setCalendarPermission(granted ? "granted" : "denied");
    if (granted && session?.user?.id) {
      const { error } = await supabase
        .from("profiles")
        .update({ calendar_sync_enabled: true })
        .eq("id", session.user.id);
      if (error) console.error("Error saving calendar sync preference:", error);
      setCalendarSyncEnabled(true);
      await fetchExternalEvents();
    }
  };

  const handleDismissPhoneBanner = async () => {
    setPhoneBannerDismissed(true);
    if (session?.user?.id) await dismissProfilePrompt(session.user.id);
  };

  useEffect(() => {
    getHiddenEventIds().then(setHiddenEventIds);
    refreshImportantItemIds();
  }, []);
  // Picks up a hide/unhide made from the event screen's ••• menu.
  useEffect(() => onHiddenEventsChange(setHiddenEventIds), []);

  const refreshImportantItemIds = () => {
    getAllImportantItemIds().then(setImportantItemIds);
  };

  const handleHideEvent = async (event: ExternalEvent) => {
    setHiddenEventIds(await hideEvent(hiddenKeyFor(event)));
  };

  // "This and following events" - stored under the bare series id (no
  // instanceStartDate) rather than this occurrence's own hiddenKeyFor key,
  // since one occurrence's key can't stand in for every future one. See
  // isHidden, which checks both keys so either form of hiding is honored.
  const handleHideSeries = async (event: ExternalEvent) => {
    setHiddenEventIds(await hideEvent(event.id));
  };

  const handleUnhideEvent = async (event: ExternalEvent) => {
    // A hidden item may have been hidden either way (this occurrence only,
    // or the whole series) - clear both keys so "Unhide" always actually
    // un-hides it, regardless of which one applied.
    await unhideEvent(hiddenKeyFor(event));
    const next = await unhideEvent(event.id);
    setHiddenEventIds(next);
    // Nothing left to review - drop back to the normal Upcoming view
    // instead of leaving the user stranded on an empty "Hidden" screen.
    if (next.size === 0) setActiveView((v) => (v === 'hidden' ? null : v));
  };

  // Hiding a calendar item, from Week view's tap menu (handleWeekItemPress)
  // and the Upcoming list's long-press (ExternalEventRow's onLongPressHide)
  // - a recurring event gets the
  // this-occurrence/whole-series choice; a one-off event just confirms.
  const showHideOptions = (event: ExternalEvent) => {
    if (event.recurrenceRule) {
      Alert.alert("Hide which events?", undefined, [
        { text: "Cancel", style: "cancel" },
        { text: "This event only", onPress: () => handleHideEvent(event) },
        { text: "This and following events", onPress: () => handleHideSeries(event) },
      ]);
      return;
    }
    Alert.alert("Hide this event?", "You can bring it back later from Hidden in your profile menu.", [
      { text: "Cancel", style: "cancel" },
      { text: "Hide", onPress: () => handleHideEvent(event) },
    ]);
  };

  // Hiding a Ping is a personal display choice like hiding a calendar item -
  // it comes off this person's Week/Month calendar and Upcoming list, but
  // their RSVP and the event itself are untouched, and it can be brought
  // back from Hidden in your profile menu. Asked for on 1.1.1 after a long-press on
  // a Ping in Week view did nothing.
  const showPingHideOption = (event: PingEvent) => {
    Alert.alert(
      "Hide this event?",
      "It comes off your calendar and Upcoming list. Your RSVP doesn't change, and you can bring it back from Hidden in your profile menu.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Hide", onPress: async () => setHiddenEventIds(await hideEvent(hiddenPingKey(event.id))) },
      ],
    );
  };

  const handleUnhidePing = async (event: PingEvent) => {
    const next = await unhideEvent(hiddenPingKey(event.id));
    setHiddenEventIds(next);
    if (next.size === 0) setActiveView((v) => (v === 'hidden' ? null : v));
  };

  const handleGroupChatClose = useCallback(() => {
    setGroupChatVisible(false);
  }, []);

  const handleConvertToPing = (event: ExternalEvent) => {
    setPersonalItemModalVisible(false);
    setEditingPersonalEvent(null);
    setConvertPrefill({
      title: event.title,
      startDate: new Date(event.startDate),
      endDate: new Date(event.endDate),
      isAllDay: event.allDay,
      description: event.details || undefined,
    });
    setConvertSource({
      id: event.id,
      isPersonal: event.isPersonal,
      recurrenceRule: event.recurrenceRule,
      startDate: event.startDate,
    });
    setModalVisible(true);
  };

  const handleScanSchedule = async () => {
    const uri = await pickEventImage();
    if (!uri) return;

    setScanningSchedule(true);
    try {
      const { events, warning } = await extractScheduleEvents(uri);
      setScanningSchedule(false);
      if (warning === "no_events_found" || events.length === 0) {
        Alert.alert(
          "No events found",
          "Couldn't find any events in that photo. Try a clearer or closer photo.",
        );
        return;
      }
      setScheduleReviewEvents(events);
    } catch (err) {
      setScanningSchedule(false);
      console.error("Error scanning schedule:", err);
      Alert.alert(
        "Couldn't read that photo",
        err instanceof ScanError
          ? err.message
          : "Ping couldn't open that photo. If it's in iCloud, open it in Photos first so it downloads, then try again.",
      );
    }
  };

  const handleCreated = async (status: "sent" | "draft") => {
    setModalVisible(false);
    setOpenDraft(null);
    setConvertPrefill(null);
    if (convertSource) {
      const source = convertSource;
      setConvertSource(null);
      try {
        if (source.isPersonal) {
          // futureEvents: false - remove just the occurrence that got
          // converted, never the rest of the series, matching what
          // AddPersonalItemModal's own recurring-edit options do. Passing
          // no span at all for a recurring event is what let the original
          // occurrence silently survive the delete before (real reported
          // bug) - undefined here (non-recurring) keeps the original
          // one-off delete path exactly as it was.
          await deleteCalendarEvent(
            source.id,
            source.recurrenceRule ? false : undefined,
            source.recurrenceRule ? source.startDate : undefined
          );
        } else {
          setHiddenEventIds(await hideEvent(hiddenKeyFor(source)));
        }
        await fetchExternalEvents();
      } catch (err) {
        console.error("Error cleaning up converted calendar item:", err);
      }
    }
    await fetchEvents();
    setEvents((current) => {
      const newest = [...current].sort(
        (a, b) =>
          new Date(b.event_date).getTime() - new Date(a.event_date).getTime(),
      )[0];
      if (newest) {
        setJustCreatedId(newest.id);
        setTimeout(() => setJustCreatedId(null), 1500);
      }
      return current;
    });
  };

  const openEvent = (
    event: PingEvent,
    options?: { startOnMessages?: boolean },
  ) => {
    setSelectedEventId(event.id);
    setOpenViaMessages(!!options?.startOnMessages);
    setDetailVisible(true);
  };

  // Shared by Week view's timed blocks (Timeline's onEventPress) and its
  // all-day chip strip - same ping-/ext- id prefixes upcomingListItems
  // already uses, routed to the exact handlers the Upcoming list uses for
  // the same two item kinds.
  const formatExternalEventTime = (ext: ExternalEvent) => {
    const dateLabel = ext.startDate.toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
    if (ext.allDay) return `${dateLabel} · All day`;
    const startLabel = ext.startDate.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const endLabel = ext.endDate.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
    return `${dateLabel} · ${startLabel} – ${endLabel}`;
  };

  const handleWeekItemPress = (id: string) => {
    if (id.startsWith("int-")) {
      // A menu, not a straight jump to Discover: Discover only lists the
      // area you're in now, so a star saved on a trip (Boise, seen back in
      // Utah) had no listing to un-star it from (TestFlight 1.1.18,
      // 2026-11-02).
      const a = interestedActivities.find((x) => x.activityKey === id.slice(4));
      if (!a) return;
      Alert.alert(a.title, formatEventTime(a.startsAt, false, a.endsAt), [
        {
          text: "See in Discover",
          onPress: () => router.push({ pathname: "/explore", params: { date: toDateKey(new Date(a.startsAt)), activityKey: a.activityKey } }),
        },
        { text: "Remove from My Calendar", style: "destructive", onPress: () => handleUnstarInterested(a) },
        { text: "Cancel", style: "cancel" },
      ]);
      return;
    }
    if (id.startsWith("ping-")) {
      const p = declinedFilteredEvents.find((e) => e.id === id.slice(5));
      if (p) openEvent(p);
    } else if (id.startsWith("ext-")) {
      // Matched by hiddenKeyFor, not e.id - buildDayColumns/buildAllDayColumns
      // build this id the same way (see their own comments), since a bare id
      // would resolve to whichever occurrence of a recurring event happens
      // to come first in externalEvents rather than the one actually pressed.
      const ext = externalEvents.find((e) => hiddenKeyFor(e) === id.slice(4));
      if (!ext) return;
      const buttons: { text: string; style?: "cancel" | "destructive"; onPress?: () => void }[] = [];
      if (ext.editable) {
        buttons.push({ text: "Edit", onPress: () => setEditingPersonalEvent(ext) });
      }
      buttons.push({ text: "Invite People", onPress: () => handleConvertToPing(ext) });
      // Hide lives here, not on a long-press: holding an item in Week view
      // is for dragging it (TestFlight 1.1.12, 2026-10-22). A Ping's Hide is
      // on its event screen's ••• menu.
      buttons.push({ text: "Hide", onPress: () => showHideOptions(ext) });
      buttons.push({ text: "Cancel", style: "cancel" });
      Alert.alert(ext.title, formatExternalEventTime(ext), buttons);
    }
  };

  // Week view drag-to-move (hold an event, then drag it). Only things this
  // person can actually change: a Ping they host or co-host, or a phone
  // calendar item on a calendar that accepts edits. Never a multi-day one
  // - Week shows it as one block per day, and dragging one day's piece of
  // it has no clear meaning.
  const sameDay = (start: Date, end: Date) =>
    toDateKey(start) === toDateKey(new Date(end.getTime() - 1));
  // Worked out once per data load, not per block per render: Week view
  // draws ~210 days, so with a busy phone calendar that's thousands of
  // blocks, and a lookup over every calendar item for each one made a
  // single tap take seconds (TestFlight 1.1.10, 2026-10-22).
  const movableWeekItemIds = useMemo(() => {
    const ids = new Set<string>();
    for (const p of events) {
      if (p.is_all_day) continue;
      if (p.host_id !== session?.user?.id && !coHostEventIds.has(p.id)) continue;
      if (p.end_date && !sameDay(new Date(p.event_date), new Date(p.end_date))) continue;
      ids.add(`ping-${p.id}`);
    }
    for (const ext of externalEvents) {
      // Repeating ones too - dropping one asks which occurrences move.
      if (ext.editable && !ext.allDay && sameDay(ext.startDate, ext.endDate)) {
        ids.add(`ext-${hiddenKeyFor(ext)}`);
      }
    }
    return ids;
  }, [events, externalEvents, coHostEventIds, session?.user?.id]);
  const canMoveWeekItem = useCallback((id: string) => movableWeekItemIds.has(id), [movableWeekItemIds]);

  const handleWeekItemMove = (id: string, dayKey: string, startMinutes: number) => {
    const [y, m, d] = dayKey.split("-").map(Number);
    const newStart = new Date(y, m - 1, d, Math.floor(startMinutes / 60), startMinutes % 60);
    // Whole minutes, so a start that was saved with stray seconds (Create
    // stamps "now") doesn't leave the moved end at 7:44:07.
    const shifted = (from: Date, to: Date) =>
      new Date(newStart.getTime() + Math.round((to.getTime() - from.getTime()) / 60000) * 60000);
    const whenLabel = `${newStart.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} at ${newStart.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;

    if (id.startsWith("ext-")) {
      const ext = externalEvents.find((e) => hiddenKeyFor(e) === id.slice(4));
      if (!ext) return;
      const newEnd = shifted(ext.startDate, ext.endDate);
      const moved = { ...ext, startDate: newStart, endDate: newEnd };
      setExternalEvents((prev) => prev.map((e) => (e === ext ? moved : e)));
      const move = (futureEvents: boolean) =>
        moveCalendarEvent(ext, newStart, newEnd, futureEvents)
          .then(() => fetchExternalEvents())
          .catch((err) => {
            console.error("Error moving calendar item:", err);
            setExternalEvents((prev) => prev.map((e) => (e === moved ? ext : e)));
            Alert.alert("Couldn't move it", "Your phone calendar didn't accept the change.");
          });
      if (!ext.recurrenceRule) {
        move(false);
        return;
      }
      // A repeating item: Apple Calendar's own choice. Dragging these was
      // turned off until the occurrence lookup was patched, and reported
      // as "dragging doesn't work" (TestFlight 1.1.11, 2026-10-22).
      Alert.alert(`Move to ${whenLabel}?`, "This is a repeating event.", [
        { text: "Cancel", style: "cancel", onPress: () => setExternalEvents((prev) => prev.map((e) => (e === moved ? ext : e))) },
        { text: "This Event Only", onPress: () => move(false) },
        { text: "All Future Events", onPress: () => move(true) },
      ]);
      return;
    }

    if (!id.startsWith("ping-")) return;
    const p = events.find((e) => e.id === id.slice(5));
    if (!p) return;
    const oldStart = new Date(p.event_date);
    const newEnd = p.end_date ? shifted(oldStart, new Date(p.end_date)) : null;
    const updates = {
      event_date: newStart.toISOString(),
      end_date: newEnd ? newEnd.toISOString() : null,
      // Stops are tied to dates - they ride along with the Ping.
      stops: shiftStops(parseStops(p.stops), oldStart, newStart),
    };
    const moved = { ...p, ...updates };
    // Shown in its new spot right away; put back if it's cancelled or fails.
    setEvents((prev) => prev.map((e) => (e.id === p.id ? moved : e)));
    const putBack = () => setEvents((prev) => prev.map((e) => (e.id === p.id ? p : e)));

    const save = async (notifyGuests: boolean) => {
      const { error } = await supabase.from("events").update(updates).eq("id", p.id);
      if (error) {
        console.error("Error moving Ping:", error);
        putBack();
        Alert.alert("Couldn't move it", "Check your connection and try again.");
        return;
      }
      refreshSyncedCopy({
        id: p.id,
        title: p.title,
        event_date: updates.event_date,
        end_date: updates.end_date,
        is_all_day: !!p.is_all_day,
        location: p.location,
      }).catch((err) => console.error("Error updating phone calendar copy:", err));
      if (!notifyGuests) return;
      // Same audience as Edit's "Save & notify": everyone but you and
      // anyone who's already declined.
      const { data: invitees } = await supabase
        .from("invitees")
        .select("user_id, rsvp_status")
        .eq("event_id", p.id);
      const recipientIds = (invitees || [])
        .filter((i) => i.rsvp_status !== "declined")
        .map((i) => i.user_id)
        .filter((uid): uid is string => !!uid && uid !== session?.user?.id);
      await notify(recipientIds, `${p.title} was moved`, `It's now ${whenLabel}.`, {
        eventId: p.id,
        type: "event_updated",
      });
    };

    // A draft has no guests to tell yet.
    if (p.status === "draft") {
      save(false);
      return;
    }
    Alert.alert(`Move to ${whenLabel}?`, "Let the people you've invited know about the new time?", [
      { text: "Cancel", style: "cancel", onPress: putBack },
      { text: "Move silently", onPress: () => save(false) },
      { text: "Move & notify", onPress: () => save(true) },
    ]);
  };

  // Long-pressing empty grid space in Week view (see WeekGrid's pill,
  // onEmptySlotLongPress) opens New Event at that exact day/time - the one
  // way to make anything since 2026-10-22; with nobody invited it's just
  // yours. createPrefillDate
  // takes priority over selectedDate (see the modal's initialDate prop
  // below) so this doesn't also change what the Upcoming list is filtered
  // to, the way tapping a day on the Month calendar does.
  const handleEmptySlotLongPress = (dayKey: string, minutes: number) => {
    setCreatePrefillDate(dayKey);
    setCreatePrefillMinutes(minutes);
    setModalVisible(true);
  };

  // Long-pressing a day's header cell in Week view (see WeekGrid's
  // onDateHeaderLongPress) hands off to the Explore tab scoped to that
  // whole day, not a specific free-time gap.
  const handleDateHeaderLongPress = (dayKey: string) => {
    router.push({ pathname: "/explore", params: { date: dayKey } });
  };

  // Declined events are hidden from the calendar/lists by default (nothing
  // to act on there anymore) but never actually removed - toggling
  // showDeclinedOnly swaps to showing just those, so changing your mind is
  // still a normal RSVP change away, not a dead end.
  // Hidden Pings (see showPingHideOption) are left out here too, which
  // takes them off Week, Month, and Upcoming in one place - the Hidden
  // filter lists them separately (see upcomingListItems).
  // Moves any reminder whose event has moved since it was set - see
  // syncRemindersToEventTimes. Waits for the first load so a reminder
  // isn't matched against an empty list. Repeating phone-calendar items
  // share one id across occurrences, so they're left out.
  useEffect(() => {
    const userId = session?.user?.id;
    if (loading || !userId) return;
    const personalItems = externalEvents
      .filter((e) => !e.recurrenceRule)
      .map((e) => ({ id: e.id, title: e.title, startDate: e.startDate }));
    syncRemindersToEventTimes(userId, events, personalItems);
  }, [loading, events, externalEvents, session?.user?.id]);

  const declinedFilteredEvents = useMemo(() => {
    return events.filter((e) => {
      if (hiddenEventIds.has(hiddenPingKey(e.id))) return false;
      const isDeclined = myRsvpByEvent[e.id] === "declined";
      return showDeclinedOnly ? isDeclined : !isDeclined;
    });
  }, [events, myRsvpByEvent, showDeclinedOnly, hiddenEventIds]);

  // Same event set the month grid marks (declined-filtered Pings, non-
  // hidden external items) - Week view is another way of looking at the
  // calendar, not the filtered Upcoming list, so it doesn't respect the
  // Drafts/Declined/Pings Only/Hidden list toggles.
  const visibleExternalEvents = useMemo(
    () => externalEvents.filter((e) => !isHidden(e, hiddenEventIds)),
    [externalEvents, hiddenEventIds],
  );
  // WeekGrid's pre-rendered day range: a fixed 8-week (56-day) window
  // rather than infinite-scroll pagination (real added complexity - list
  // virtualization, re-centering to avoid unbounded growth). Scrolling
  // past either edge just stops, an honest disclosed limit rather than a
  // silent bug. Centered-ish on weekGridAnchor, biased forward since
  // people look ahead more than back - specifically needs to cover at
  // least 6 months forward (a real user request: someone needed to plan
  // further out than Week view let them see) - 189 days ≈ 6.2 months,
  // with a bit of margin. removeClippedSubviews (below, on the actual
  // ScrollViews) is what keeps rendering ~210 non-virtualized day columns
  // from being a real performance concern - it lets the native side drop
  // the ones currently scrolled far off-screen instead of keeping all of
  // them fully mounted natively at once.
  const WEEK_GRID_DAY_COUNT = 210;
  const WEEK_GRID_LOOKBACK_DAYS = 21;
  const weekGridRangeStart = useMemo(() => {
    const d = new Date(weekGridAnchor);
    d.setDate(d.getDate() - WEEK_GRID_LOOKBACK_DAYS);
    return d;
  }, [weekGridAnchor]);
  const weekGridRangeEnd = useMemo(() => {
    const d = new Date(weekGridRangeStart);
    d.setDate(d.getDate() + WEEK_GRID_DAY_COUNT);
    return d;
  }, [weekGridRangeStart]);
  const weekDayColumns = useMemo(
    () =>
      buildDayColumns(weekGridRangeStart, weekGridRangeEnd, declinedFilteredEvents, visibleExternalEvents, interestedActivities),
    [weekGridRangeStart, weekGridRangeEnd, declinedFilteredEvents, visibleExternalEvents, interestedActivities],
  );
  const weekAllDayColumns = useMemo(
    () => buildAllDayColumns(weekGridRangeStart, weekGridRangeEnd, declinedFilteredEvents, visibleExternalEvents),
    [weekGridRangeStart, weekGridRangeEnd, declinedFilteredEvents, visibleExternalEvents],
  );

  // Week view's per-day notes bar - loaded for the whole rendered range,
  // and again on focus so an edit made on another device shows up.
  const [dayNotes, setDayNotes] = useState<Record<string, string>>({});
  const [expandedNoteDay, setExpandedNoteDay] = useState<string | null>(null);
  useFocusEffect(
    useCallback(() => {
      fetchDayNotes(toDateKey(weekGridRangeStart), toDateKey(weekGridRangeEnd)).then(setDayNotes);
    }, [weekGridRangeStart, weekGridRangeEnd]),
  );
  // Checklist edits save shortly after the last change (so ticking off
  // several items in a row is one write), and immediately on close.
  const noteSaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const pendingNoteBodies = useRef<Record<string, string>>({});
  const flushDayNote = (key: string) => {
    clearTimeout(noteSaveTimers.current[key]);
    delete noteSaveTimers.current[key];
    const body = pendingNoteBodies.current[key];
    if (body === undefined) return;
    delete pendingNoteBodies.current[key];
    saveDayNote(key, body).then((ok) => {
      if (!ok) Alert.alert("Couldn't save note", "Check your connection and try again.");
    });
  };
  const handleDayNoteChange = (key: string, body: string) => {
    setDayNotes((prev) => {
      const next = { ...prev };
      if (body.trim()) next[key] = body;
      else delete next[key];
      return next;
    });
    pendingNoteBodies.current[key] = body;
    clearTimeout(noteSaveTimers.current[key]);
    noteSaveTimers.current[key] = setTimeout(() => flushDayNote(key), 800);
  };
  const handleNotePress = (key: string) => {
    if (expandedNoteDay) flushDayNote(expandedNoteDay);
    setExpandedNoteDay((prev) => (prev === key ? null : key));
  };
  const closeDayNote = () => {
    if (expandedNoteDay) flushDayNote(expandedNoteDay);
    setExpandedNoteDay(null);
  };
  // Calendar's own built-in header (title + arrows) is hidden below in
  // favor of CalendarHeaderRow (needs room for the Month/Week toggle too) -
  // this recreates just the title text it would otherwise have shown.
  const monthLabel = visibleMonth.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  // Used to also mark which days had a Ping (a circle/bar) or an external
  // item (a dot) - now that monthDayBars (below) renders every event as its
  // own titled colored bar via MonthDayCell, those would just double up
  // with the new bars, so this only carries the marks that are genuinely
  // independent of "does this day have an event": the tapped-day circle,
  // today's ring, and the "important" underline.
  const markedDates = useMemo(() => {
    const marks: Record<string, any> = {};
    // A personal item checked "Important" (AddPersonalItemModal) marks its
    // date on the month grid - additive on top of whatever that day already
    // has (the selected-day circle, today's ring below), never replacing
    // it. A plain boolean flag rather than a text-decoration style - a real
    // <View> bar (drawn by MonthDayCell, see `marking.important`) renders
    // far more reliably/visibly than CSS underline-on-a-number-glyph did.
    externalEvents.forEach((e) => {
      if (isHidden(e, hiddenEventIds) || !isImportantOccurrence(e, importantItemIds)) return;
      const key = toDateKey(e.startDate);
      marks[key] = { ...(marks[key] || {}), important: true };
    });
    if (selectedDate) {
      marks[selectedDate] = {
        ...(marks[selectedDate] || {}),
        selected: true,
        selectedColor: colors.primary,
        selectedTextColor: colors.textOnPrimary,
      };
    }
    // A hollow ring around today, layered on top of whatever else that day
    // already has (an event, or being the selected day) rather than
    // replacing it - customStyles is additive alongside selected/
    // selectedColor, it doesn't require switching those over.
    const todayKey = toDateKey(new Date());
    marks[todayKey] = {
      ...(marks[todayKey] || {}),
      customStyles: {
        container: { ...(marks[todayKey]?.customStyles?.container || {}), borderWidth: 2, borderColor: colors.warning },
        text: { ...(marks[todayKey]?.customStyles?.text || {}) },
      },
    };
    return marks;
  }, [externalEvents, selectedDate, hiddenEventIds, importantItemIds]);

  // MonthGrid's pre-rendered month range - same fixed-window idea as
  // WeekGrid's own 56-day range (see that comment above), just months
  // instead of days: real added complexity (virtualization, re-centering)
  // not worth it for a calendar people mostly look at a handful of months
  // around now. Fixed once at mount (not state) - unlike Week, nothing
  // external ever needs to re-center this on a specific month.
  const MONTH_GRID_MONTHS_BACK = 3;
  const MONTH_GRID_MONTHS_FORWARD = 15;
  const MONTH_GRID_MONTH_COUNT = MONTH_GRID_MONTHS_BACK + MONTH_GRID_MONTHS_FORWARD + 1;
  const monthGridRangeStart = useMemo(() => {
    const today = new Date();
    return new Date(today.getFullYear(), today.getMonth() - MONTH_GRID_MONTHS_BACK, 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const monthGridRangeEnd = useMemo(
    () => new Date(monthGridRangeStart.getFullYear(), monthGridRangeStart.getMonth() + MONTH_GRID_MONTH_COUNT, 1),
    [monthGridRangeStart],
  );
  // Per-day stacked event bars for Month view's cells (Apple-Calendar
  // style) - same declinedFilteredEvents/visibleExternalEvents pair Week's
  // own grid uses (see the comment above weekDayColumns), scoped to
  // MonthGrid's whole pre-rendered window rather than just one visible
  // month, since it's all real, simultaneously-mounted content now (no
  // more page-one-month-at-a-time swiping to re-trigger this).
  const monthDayBars = useMemo(
    () =>
      buildMonthDayBars(monthGridRangeStart, monthGridRangeEnd, declinedFilteredEvents, visibleExternalEvents, interestedActivities),
    [monthGridRangeStart, monthGridRangeEnd, declinedFilteredEvents, visibleExternalEvents, interestedActivities],
  );
  const onVisibleMonthChange = (monthStart: Date) => setVisibleMonth(monthStart);

  const visibleEvents = useMemo(() => {
    let result = declinedFilteredEvents;
    if (showDraftsOnly) {
      result = result.filter((e) => e.status === "draft");
    }
    if (selectedDate) {
      // Explicitly tapping a day - including a past one - always shows
      // what was (or is) there. Only the default Upcoming view (no day
      // picked) hides events once they're over.
      result = result.filter(
        (e) => toDateKey(new Date(e.event_date)) === selectedDate,
      );
    } else {
      result = result.filter(
        (e) =>
          e.status === "draft" ||
          new Date(e.end_date || e.event_date).getTime() >= now,
      );
    }
    return result;
  }, [declinedFilteredEvents, selectedDate, showDraftsOnly, now]);

  // Only the Upcoming list (not the Message Board, calendar dots, or drafts
  // view) mixes in phone-calendar events - they're not real Ping events, so
  // keeping them out of visibleEvents itself means nothing else downstream
  // has to know they exist.
  type UpcomingListItem =
    | { kind: "ping"; key: string; date: Date; event: PingEvent }
    | { kind: "external"; key: string; date: Date; event: ExternalEvent }
    | { kind: "interested"; key: string; date: Date; event: InterestedActivity };

  // Bounds of the calendar's currently displayed month, used below to cap
  // the default Upcoming list to one month at a time instead of every
  // future event forever. Only applies when browsing the plain default
  // view - a picked day or the Drafts/Declined toggles already scope
  // themselves and shouldn't also be squeezed into the visible month.
  const monthStart = visibleMonth;
  const monthEnd = useMemo(
    () => new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 1),
    [visibleMonth],
  );
  const inVisibleMonth = (start: Date, end: Date | null) =>
    start < monthEnd && (end ?? start) >= monthStart;

  const upcomingListItems = useMemo<UpcomingListItem[]>(() => {
    // key uses hiddenKeyFor, not a bare `ext-${e.id}`, here and in every
    // other external-item list below - EventKit really does hand back the
    // same e.id for more than one occurrence of a recurring event (seen
    // live: "Encountered two children with the same key" once a weekly
    // personal item had a few occurrences in range at once). Folding in
    // the occurrence's own startDate is the same fix isHidden already
    // relies on for hiding one occurrence without touching its siblings.
    //
    // Hidden is its own standalone view (hidden Pings and calendar items)
    // rather than another filter layered on top of the
    // normal list - showing what's hidden alongside what isn't would just
    // recreate the clutter hiding is meant to remove.
    if (showHiddenOnly) {
      // Today forward only - past hidden items aren't worth reviewing.
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      const hiddenPings: UpcomingListItem[] = events
        .filter(
          (e) =>
            hiddenEventIds.has(hiddenPingKey(e.id)) &&
            new Date(e.end_date || e.event_date) >= startOfToday,
        )
        .map((e) => ({ kind: "ping" as const, key: `ping-${e.id}`, date: new Date(e.event_date), event: e }));
      const hiddenExternal: UpcomingListItem[] = externalEvents
        .filter((e) => isHidden(e, hiddenEventIds) && (e.endDate ?? e.startDate) >= startOfToday)
        .map((e) => ({
          kind: "external" as const,
          key: `ext-${hiddenKeyFor(e)}`,
          date: e.startDate,
          event: e,
        }));
      return [...hiddenPings, ...hiddenExternal].sort((a, b) => a.date.getTime() - b.date.getTime());
    }

    // Same standalone-view idea as Hidden - "important date" only ever
    // applies to a personal/synced calendar item (see AddPersonalItemModal's
    // checkbox), never a Ping, so there's nothing to mix in from pingItems.
    if (showImportantOnly) {
      return externalEvents
        .filter((e) => isImportantOccurrence(e, importantItemIds))
        .map((e) => ({
          kind: "external" as const,
          key: `ext-${hiddenKeyFor(e)}`,
          date: e.startDate,
          event: e,
        }))
        .sort((a, b) => a.date.getTime() - b.date.getTime());
    }

    // Capping the default view to just the visible month only makes sense
    // in Month mode, where there's an actual "visible month" the calendar
    // behind the list is showing. Week mode deliberately shows ~6 months
    // forward now (see WEEK_GRID_DAY_COUNT) precisely so people can plan
    // further out - visibleMonth also isn't even kept up to date while in
    // Week mode (only MonthGrid's own scroll reports it), so applying this
    // cap there could scope the list to a stale month and made the whole
    // Upcoming list silently go empty, with no way to fix it short of
    // switching back to Month view and scrolling it - a real reported bug.
    const monthScoped =
      viewMode === "month" && !selectedDate && !showDraftsOnly && !showDeclinedOnly && !showPingsOnly
        ? visibleEvents.filter((e) =>
            inVisibleMonth(
              new Date(e.event_date),
              e.end_date ? new Date(e.end_date) : null,
            ),
          )
        : visibleEvents;

    const pingItems: UpcomingListItem[] = monthScoped.map((e) => ({
      kind: "ping",
      key: `ping-${e.id}`,
      date: new Date(e.event_date),
      event: e,
    }));

    if (showDraftsOnly || showDeclinedOnly || showPingsOnly) return pingItems;

    // Same rule Week view uses (lib/eventDedup.ts) - no stored link ties a
    // Ping to a same-named entry someone's synced calendar independently
    // picked up for the same real-world gathering, so both used to show up
    // here as separate rows. Compared against monthScoped (not all of
    // visibleEvents) since that's exactly the set of Pings actually being
    // shown alongside these external items.
    const pingEntriesForDedup = monthScoped.map((e) => ({ title: e.title, start: new Date(e.event_date) }));
    // Same "hide it once it's over, but only in the default view" rule
    // visibleEvents applies to Pings above - external items never had this
    // check at all, which went unnoticed as long as the calendar-item fetch
    // itself only ever looked forward from right now (see
    // getUpcomingExternalEvents' old windowStart). Now that it also looks
    // back (so a same-day item doesn't vanish from the calendar the moment
    // its own time passes), a genuinely past item can appear in
    // externalEvents, and without this it would leak into the default
    // Upcoming view the same way.
    const dayFiltered = (
      selectedDate
        ? externalEvents.filter((e) => toDateKey(e.startDate) === selectedDate)
        : externalEvents
            .filter((e) => viewMode !== "month" || inVisibleMonth(e.startDate, null))
            .filter((e) => (e.endDate ?? e.startDate).getTime() >= now)
    )
      .filter((e) => !isHidden(e, hiddenEventIds))
      .filter((e) => !externalItemDuplicatesPing(pingEntriesForDedup, { title: e.title, start: e.startDate }));

    const externalItems: UpcomingListItem[] = dayFiltered.map((e) => ({
      kind: "external",
      key: `ext-${hiddenKeyFor(e)}`,
      date: e.startDate,
      event: e,
    }));

    const interestedFiltered = selectedDate
      ? interestedActivities.filter((a) => toDateKey(new Date(a.startsAt)) === selectedDate)
      : interestedActivities.filter((a) => viewMode !== "month" || inVisibleMonth(new Date(a.startsAt), null));

    const interestedItems: UpcomingListItem[] = interestedFiltered.map((a) => ({
      kind: "interested",
      key: `interest-${a.activityKey}`,
      date: new Date(a.startsAt),
      event: a,
    }));

    return [...pingItems, ...externalItems, ...interestedItems].sort(
      (a, b) => a.date.getTime() - b.date.getTime(),
    );
  }, [
    events,
    visibleEvents,
    showHiddenOnly,
    hiddenEventIds,
    showImportantOnly,
    importantItemIds,
    externalEvents,
    interestedActivities,
    selectedDate,
    showDraftsOnly,
    showDeclinedOnly,
    showPingsOnly,
    monthStart,
    monthEnd,
    now,
    viewMode,
  ]);

  // Only Ping cards show weather (see EventCard) - external calendar rows
  // render as compact ExternalEventRow entries with no room for it. Keyed
  // on id+location+date rather than the whole item list, so switching
  // filters that don't change which Pings are visible (e.g. toggling
  // showHiddenOnly) doesn't trigger a redundant re-fetch.
  const pingWeatherKey = useMemo(
    () =>
      upcomingListItems
        .filter((item) => item.kind === "ping")
        .map((item) => `${item.event.id}|${item.event.location || ""}|${item.event.event_date}`)
        .join(","),
    [upcomingListItems],
  );

  useEffect(() => {
    const pingEvents = upcomingListItems
      .filter((item) => item.kind === "ping")
      .map((item) => item.event as PingEvent);
    if (pingEvents.length === 0) return;
    fetchWeatherForEvents(pingEvents).then((result) =>
      setWeatherByEventId((prev) => ({ ...prev, ...result })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pingWeatherKey]);

  const onDayPress = (dateKey: string) => {
    setSelectedDate((prev) => (prev === dateKey ? null : dateKey));
    // A day is easiest to actually look at in Week view - Month is for
    // orientation/picking a day, not reading it in detail.
    const [y, m, d] = dateKey.split("-").map(Number);
    goToWeekFor(new Date(y, m - 1, d), true);
  };

  const handleRefresh = useCallback(async () => {
    await fetchEvents();
    if (calendarPermission === "granted" && calendarSyncEnabled) await fetchExternalEvents();
  }, [fetchEvents, calendarPermission, calendarSyncEnabled, fetchExternalEvents]);

  const handleDetailClose = useCallback(async () => {
    setDetailVisible(false);
    await fetchEvents();
  }, [fetchEvents]);

  const ready = totalHeight !== null;
  // Week and Month modes each have their own drag-to-expand sizing, fully
  // independent of each other - they used to share one set of numbers
  // derived from <Calendar>'s measured height, which broke once Month's
  // calendar genuinely got taller (event bars) for reasons that have
  // nothing to do with how many hours of a day, or how many weeks of a
  // month, is a sane default to show. Both are based on totalHeight (this
  // screen's whole content area) instead: a fixed default size, then
  // however much room is left before crowding the FAB.
  const WEEK_DEFAULT_HOURS = 6;
  // ...or about half the screen when that's less: the folded iPhone Duo is
  // short enough (678pt) that 6 hours left Upcoming showing only its title.
  const weekGridBaseHeight = ready
    ? Math.min(WEEK_DEFAULT_HOURS * 60, Math.round(totalHeight! * 0.5))
    : WEEK_DEFAULT_HOURS * 60;
  const weekBottomLimit = ready
    ? Math.max(0, totalHeight! - MIN_TOP_INSET - weekGridBaseHeight - FAB_CLEARANCE)
    : 0;
  const weekGridMaxHeight = weekGridBaseHeight + weekBottomLimit;
  // Landscape Week view: the grid takes everything below the week header.
  // totalHeight is measured once, in portrait - rotating needs the live
  // height, or the grid is sized for the taller portrait screen and its
  // bottom hours end up off-screen, unreachable by scrolling.
  const landscapeGridHeight = Math.max(0, (liveContentHeight ?? totalHeight ?? 0) - MIN_TOP_INSET);
  // Resting (dragY=0) height sits halfway between the bare default and the
  // fully-dragged-down max, so the sheet visibly has room to move in both
  // directions from rest (up to fullscreen Upcoming, down to the fully
  // revealed grid) instead of resting almost on top of one of those
  // extremes. This used to be Math.min(280, weekBottomLimit) - fine when
  // bottomLimit comfortably exceeded 280, but on a typical device
  // bottomLimit itself lands well under 280, so that min() was a no-op and
  // the "default" and "fully expanded" states collapsed into nearly the
  // same position - a real reported bug (rest looked already-expanded).
  const weekDefaultExpansion = weekBottomLimit / 2;

  // Month's default (collapsed) height: the weekday-letter row + one
  // month's own label row + MONTH_DEFAULT_ROWS of day cells - computed
  // analytically (MonthGrid never needs to measure anything, see that
  // component's own header comment), roughly half a typical month.
  const MONTH_DEFAULT_ROWS = 3;
  const monthGridBaseHeight = WEEKDAY_HEADER_HEIGHT + MONTH_LABEL_HEIGHT + MONTH_DEFAULT_ROWS * CELL_HEIGHT;
  const monthBottomLimit = ready
    ? Math.max(0, totalHeight! - MIN_TOP_INSET - monthGridBaseHeight - FAB_CLEARANCE)
    : 0;
  const monthGridMaxHeight = monthGridBaseHeight + monthBottomLimit;
  // Same centered-rest reasoning as weekDefaultExpansion above.
  const monthDefaultExpansion = monthBottomLimit / 2;

  const gridBaseHeight = viewMode === "week" ? weekGridBaseHeight : monthGridBaseHeight;
  const gridBottomLimit = viewMode === "week" ? weekBottomLimit : monthBottomLimit;
  const topLimit = ready ? -gridBaseHeight : 0;

  // Follows every layout, so the calendar and Upcoming sheet are re-sized
  // after any rotation. This used to skip layouts it thought it had already
  // measured, keyed off useWindowDimensions - but during a rotation the
  // layout event can arrive before the new window size does, and that
  // stale key once kept the landscape height as the portrait one, leaving
  // the drag handle with no room to move after turning the phone back.
  const handleContentLayout = (e: LayoutChangeEvent) => {
    setLiveContentHeight(e.nativeEvent.layout.height);
    setContentWidth(e.nativeEvent.layout.width);
    setTotalHeight(e.nativeEvent.layout.height);
  };

  const pan = Gesture.Pan()
    .enabled(ready)
    .onBegin(() => {
      dragStart.value = dragY.value;
    })
    .onUpdate((e) => {
      const next = dragStart.value + e.translationY;
      dragY.value = Math.min(gridBottomLimit, Math.max(topLimit, next));
    })
    .onEnd(() => {
      // Snap purely by physical nearest-point — no velocity involved.
      // Velocity-based projection (even capped/direction-gated) kept
      // overshooting straight past the intended target to whichever
      // endpoint matched the direction of motion, regardless of how close
      // the actual release position was to a nearer point.
      const points = [topLimit, 0, gridBottomLimit];
      let target = points[0];
      let bestDist = Math.abs(points[0] - dragY.value);
      for (let i = 1; i < points.length; i++) {
        const dist = Math.abs(points[i] - dragY.value);
        if (dist < bestDist) {
          bestDist = dist;
          target = points[i];
        }
      }
      dragY.value = withSpring(target, SPRING_CONFIG);
    });

  // A guaranteed, tap-based way to snap the drag sheet back to rest (the
  // grid back to its default height, in whichever mode is active) -
  // doesn't depend on successfully grabbing and dragging the handle, which
  // has historically been the most fragile part of this screen.
  const collapseCalendar = () => {
    if (!ready) return;
    dragY.value = withSpring(0, SPRING_CONFIG);
  };

  // Cards sheet: top edge rises to cover the calendar, bottom edge always
  // pinned to the true screen bottom. Animating `top` (not a translateY
  // transform) so the box's real height always matches what's actually
  // visible — a transform only repaints the box shifted, it doesn't
  // resize it, so the FlatList inside kept thinking it had more room than
  // was actually on-screen and would scroll its last item into a clipped,
  // invisible strip past the true bottom edge. Same curve shape for both
  // modes - only which grid's own base/bottomLimit/defaultExpansion feeds
  // it differs.
  const animatedCardsSheetStyle = useAnimatedStyle(() => {
    const calBottom = MIN_TOP_INSET + gridBaseHeight;
    const bottomLimit = viewMode === "week" ? weekBottomLimit : monthBottomLimit;
    const defaultExpansion = viewMode === "week" ? weekDefaultExpansion : monthDefaultExpansion;
    // Downward drag grows the grid behind it (see weekGridMaxHeight /
    // monthGridMaxHeight) - Upcoming stays fully visible and just gets
    // pushed down to stay flush against the growing calendar. The rest
    // position (dragY=0) is itself boosted by defaultExpansion so the
    // default view opens already showing more than the bare minimum,
    // without giving up the topLimit/bottomLimit endpoints - only the
    // 0→bottomLimit segment's slope compresses slightly to make room for
    // that boosted starting point.
    if (bottomLimit <= 0) {
      return { opacity: 1, top: interpolate(dragY.value, [topLimit, 0], [MIN_TOP_INSET, calBottom], Extrapolation.CLAMP) };
    }
    return {
      opacity: 1,
      top: interpolate(
        dragY.value,
        [topLimit, 0, bottomLimit],
        [MIN_TOP_INSET, calBottom + defaultExpansion, calBottom + bottomLimit],
        Extrapolation.CLAMP,
      ),
    };
  });

  // The handle itself: tracks the exact same curve as
  // animatedCardsSheetStyle's `top`, so it always sits flush with the
  // sheet's actual top edge.
  const animatedHandleStyle = useAnimatedStyle(() => {
    const calBottom = MIN_TOP_INSET + gridBaseHeight;
    const bottomLimit = viewMode === "week" ? weekBottomLimit : monthBottomLimit;
    const defaultExpansion = viewMode === "week" ? weekDefaultExpansion : monthDefaultExpansion;
    if (bottomLimit <= 0) {
      return { transform: [{ translateY: interpolate(dragY.value, [topLimit, 0], [MIN_TOP_INSET, calBottom], Extrapolation.CLAMP) }] };
    }
    return {
      transform: [
        {
          translateY: interpolate(
            dragY.value,
            [topLimit, 0, bottomLimit],
            [MIN_TOP_INSET, calBottom + defaultExpansion, calBottom + bottomLimit],
            Extrapolation.CLAMP,
          ),
        },
      ],
    };
  });

  // Only back out of an EXPANDED calendar (dragY > 0), so the filtered
  // list becomes visible instead of staying hidden behind it. Previously
  // this collapsed unconditionally, including when the Upcoming list was
  // already pulled all the way up (dragY <= 0, list already fully visible)
  // - a real reported bug: picking a filter while the list was already at
  // the top bounced it back down to the default rest position for no
  // reason, undoing a drag the user had just done.
  const revealFilteredList = () => {
    if (dragY.value > 0) collapseCalendar();
  };
  const availableViews = (Object.keys(VIEW_LABELS) as HomeView[]).filter((view) =>
    // Always there, even when empty: someone who just lost an event needs to
    // find where it would be (2026-12-16).
    view === "drafts"
      ? true
      : view === "declined"
        ? events.some((e) => myRsvpByEvent[e.id] === "declined")
        : view === "hidden"
          ? hiddenEventIds.size > 0
          : [...importantItemIds].some((k) => !k.startsWith('!')),
  );

  const renderListHeader = (defaultTitle: string) => (
    <View style={styles.listHeaderRow} ref={tourRefs.upcoming} collapsable={false}>
      <Text style={styles.pageTitle}>
        {showHiddenOnly
          ? "Hidden"
          : showDraftsOnly
            ? "Drafts"
            : showDeclinedOnly
              ? "Declined"
              : showImportantOnly
                ? "Important Dates"
                : selectedDate
                  ? "On this day"
                  : defaultTitle}
      </Text>
      <View style={styles.listHeaderActions}>
        {selectedDate && (
          <TouchableOpacity onPress={() => setSelectedDate(null)}>
            <Text style={styles.clearFilterText}>Show all</Text>
          </TouchableOpacity>
        )}
        {activeView ? (
          <TouchableOpacity onPress={() => setActiveView(null)}>
            <Text style={styles.clearFilterText}>Done</Text>
          </TouchableOpacity>
        ) : (
          <FilterMenu
            active={listFilter}
            onSelect={(filter) => {
              chooseListFilter(filter);
              revealFilteredList();
            }}
          />
        )}
      </View>
    </View>
  );

  const emptyText = showHiddenOnly
    ? "Nothing hidden."
    : showDraftsOnly
      ? "No drafts right now. Events you start and don't finish are saved here."
      : showDeclinedOnly
        ? "No declined events."
        : showImportantOnly
          ? "No important dates marked yet."
          : selectedDate
            ? "No events on this day."
            : "No events yet — tap + to create one.";

  // Shared by both Month's (plain-scroll) and Week's (drag-sheet) FlatList
  // - the two views wrap this list very differently, but what's actually
  // inside it is identical either way.
  type UpcomingItem = (typeof upcomingListItems)[number];
  const renderUpcomingItem = ({ item }: { item: UpcomingItem }) =>
    item.kind === "ping" && showHiddenOnly ? (
      <View>
        <EventCard
          event={item.event}
          onPress={openEvent}
          rsvpStatus={myRsvpByEvent[item.event.id] as any}
          weather={weatherByEventId[item.event.id]}
          bringing={myBringingByEvent[item.event.id]}
        />
        <TouchableOpacity style={styles.unhidePingButton} onPress={() => handleUnhidePing(item.event)}>
          <Text style={styles.unhidePingText}>Unhide</Text>
        </TouchableOpacity>
      </View>
    ) : item.kind === "ping" ? (
      <EventCard
        event={item.event}
        highlight={item.event.id === justCreatedId}
        onPress={openEvent}
        onLongPress={showPingHideOption}
        rsvpStatus={myRsvpByEvent[item.event.id] as any}
        weather={weatherByEventId[item.event.id]}
        bringing={myBringingByEvent[item.event.id]}
        onPressChat={(e) => openEvent(e, { startOnMessages: true })}
        unreadMessageCount={unreadMessagesByEvent.get(item.event.id) ?? 0}
      />
    ) : item.kind === "interested" ? (
      <InterestedActivityCard
        activity={item.event}
        onPress={() =>
          router.push({
            pathname: "/explore",
            params: { date: toDateKey(item.date), activityKey: item.event.activityKey },
          })
        }
        onUnstar={handleUnstarInterested}
      />
    ) : showHiddenOnly ? (
      <ExternalEventRow event={item.event} onUnhide={() => handleUnhideEvent(item.event)} />
    ) : (
      <ExternalEventRow
        event={item.event}
        onEdit={item.event.editable ? () => setEditingPersonalEvent(item.event) : undefined}
        // Asks first (same as holding the row) - a stray tap on the ✕ used to
        // hide it instantly (TestFlight feedback, build 114).
        onHide={() => showHideOptions(item.event)}
        onLongPressHide={() => showHideOptions(item.event)}
      />
    );
  const upcomingEmptyComponent = !loading && !(showDraftsOnly && eventDrafts.length > 0) ? <Text style={styles.emptyText}>{emptyText}</Text> : null;

  // Unfinished forms come first in Drafts, whatever day is picked.
  const draftRows = showDraftsOnly ? (
    <>
      {eventDrafts.map((d) => (
        <DraftRow key={d.id} draft={d} onPress={() => handleOpenDraft(d)} onDelete={() => handleDeleteDraft(d)} />
      ))}
    </>
  ) : null;

  const upcomingBanners = (
    <>
      {draftToFinish && !activeView && (
        // The whole card is the button - a full-width one ended up under the
        // + button.
        <TouchableOpacity
          style={styles.phonePromptCard}
          onPress={() => handleOpenDraft(draftToFinish)}
          activeOpacity={0.8}
        >
          <View style={styles.phonePromptHeader}>
            <Text style={[styles.phonePromptTitle, { flex: 1 }]} numberOfLines={1}>
              📝 Finish "{draftTitle(draftToFinish)}"?
            </Text>
            <TouchableOpacity
              onPress={() => handleDismissDraftCard(draftToFinish)}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityLabel="Dismiss"
            >
              <Text style={styles.phonePromptDismiss}>✕</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.phonePromptBody}>It's saved as a draft. Tap to keep going.</Text>
        </TouchableOpacity>
      )}
      {eventsLoadError && (
        <TouchableOpacity style={styles.errorPromptRow} onPress={() => fetchEvents()}>
          <Text style={styles.errorPromptText}>⚠️ Couldn't load your events — tap to retry</Text>
        </TouchableOpacity>
      )}
      {(calendarPermission === "undetermined" ||
        (calendarPermission === "granted" && calendarSyncEnabled === false)) &&
        !showDraftsOnly &&
        !showDeclinedOnly && (
          <TouchableOpacity style={styles.calendarPromptRow} onPress={handleEnableExternalCalendar}>
            <Text style={styles.calendarPromptText}>📅 Show your phone calendar here too</Text>
          </TouchableOpacity>
        )}
      {shouldPromptPhone && !phoneBannerDismissed && !showDraftsOnly && !showDeclinedOnly && !showHiddenOnly && (
        // A full card rather than a one-line link - as a small line of text
        // it was easy to scroll past, and without a phone number, invites
        // people send to this person never reach them.
        <View style={styles.phonePromptCard}>
          <View style={styles.phonePromptHeader}>
            <Text style={styles.phonePromptTitle}>📱 Add your phone number</Text>
            <TouchableOpacity
              onPress={handleDismissPhoneBanner}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityLabel="Dismiss"
            >
              <Text style={styles.phonePromptDismiss}>✕</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.phonePromptBody}>
            It's how friends and family find you on Ping. Without it, invites sent to your number won't show up here.
          </Text>
          <TouchableOpacity style={styles.phonePromptButton} onPress={() => router.push("/settings")}>
            <Text style={styles.phonePromptButtonText}>Add phone number</Text>
          </TouchableOpacity>
        </View>
      )}
    </>
  );

  return (
    <View
      ref={tourRefs.root}
      collapsable={false}
      style={[
        styles.container,
        // Side insets are handled for every screen at the app's root.
        landscapeWeek && { paddingTop: 4, paddingBottom: insets.bottom },
      ]}
    >
      {!landscapeWeek && (
        <View style={styles.headerRow}>
          <View ref={tourRefs.logo} collapsable={false}>
            <PingLogoMenu
              missedCount={missedCount}
              hasUnreadMessages={unreadMessageCount > 0}
              hasUnreadNotifications={unreadOtherCount > 0}
            />
          </View>
          <View style={styles.headerActions}>
            <TouchableOpacity ref={tourRefs.create} onPress={openCreateMenu} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Text style={styles.createText}>Create ▾</Text>
            </TouchableOpacity>
            <View ref={tourRefs.profile} collapsable={false}>
              <ProfileMenu
                availableViews={availableViews}
                onSelectView={(view) => {
                  setActiveView(view);
                  revealFilteredList();
                }}
              />
            </View>
          </View>
        </View>
      )}

      <View
        style={[styles.contentArea, twoPane && styles.contentAreaTwoPane]}
        onLayout={handleContentLayout}
      >
        <View style={[styles.calendarWrapper, twoPane && { width: upcomingTucked ? tuckedCalendarWidth : paneWidth }]}>
          <View style={styles.calendarHeaderRow} ref={tourRefs.calendar} collapsable={false}>
            <CalendarHeaderRow
              title={viewMode === "month" ? monthLabel : formatDayRangeLabel(visibleFirstDay, daysVisible)}
              onPrev={() => (viewMode === "month" ? changeMonth(-1) : weekGridRef.current?.scrollByDays(-daysVisible))}
              onNext={() => (viewMode === "month" ? changeMonth(1) : weekGridRef.current?.scrollByDays(daysVisible))}
              viewMode={viewMode}
              weekLabel={weekLabel}
              onSelectMonth={onSelectMonth}
              onSelectWeek={onSelectWeek}
            />
          </View>
          {viewMode === "month" ? (
            <MonthGrid
              ref={monthGridRef}
              rangeStart={monthGridRangeStart}
              monthCount={MONTH_GRID_MONTH_COUNT}
              initialMonthIndex={MONTH_GRID_MONTHS_BACK}
              markedDatesByDay={markedDates}
              monthDayBars={monthDayBars}
              onDayPress={onDayPress}
              onVisibleMonthChange={onVisibleMonthChange}
              height={twoPane ? landscapeGridHeight : monthGridMaxHeight}
              dragY={dragY}
              visibleHeight={twoPane ? landscapeGridHeight : monthGridBaseHeight}
              maxExtraHeight={twoPane ? 0 : monthBottomLimit}
              defaultExpansion={twoPane ? 0 : monthDefaultExpansion}
            />
          ) : !viewPrefsLoaded ? null : (
            <WeekGrid
              // A new anchor is a new range - opened fresh on it, the same
              // as switching in from Month.
              key={weekGridAnchor.getTime()}
              ref={weekGridRef}
              daysVisible={daysVisible}
              rangeStart={weekGridRangeStart}
              dayCount={WEEK_GRID_DAY_COUNT}
              initialDayIndex={WEEK_GRID_LOOKBACK_DAYS}
              pickedDayIndex={
                weekGridPickedDay
                  ? Math.round((weekGridPickedDay.getTime() - weekGridRangeStart.getTime()) / 86400000)
                  : null
              }
              onTodayOutOfRange={() => goToWeekFor(new Date())}
              eventsByDay={weekDayColumns}
              allDayByDay={weekAllDayColumns}
              notesByDay={dayNotes}
              onNotePress={handleNotePress}
              expandedNoteDayKey={expandedNoteDay}
              notePanel={
                expandedNoteDay ? (
                  <DayNoteChecklist
                    dayKey={expandedNoteDay}
                    body={dayNotes[expandedNoteDay] ?? ""}
                    maxHeight={Math.max(200, (gridFillsArea ? landscapeGridHeight : weekGridBaseHeight) - 70)}
                    onChange={(body) => handleDayNoteChange(expandedNoteDay, body)}
                    onClose={closeDayNote}
                  />
                ) : null
              }
              height={gridFillsArea ? landscapeGridHeight : weekGridMaxHeight}
              initialWidth={twoPane ? (upcomingTucked ? tuckedCalendarWidth : paneWidth) : undefined}
              onEventPress={handleWeekItemPress}
              canMoveEvent={canMoveWeekItem}
              onEventMove={handleWeekItemMove}
              onVisibleWeekChange={setVisibleWeekStart}
              onVisibleDayChange={setVisibleFirstDay}
              onEmptySlotLongPress={handleEmptySlotLongPress}
              onDateHeaderLongPress={handleDateHeaderLongPress}
              dragY={dragY}
              visibleHeight={gridFillsArea ? landscapeGridHeight : weekGridBaseHeight}
              maxExtraHeight={gridFillsArea ? 0 : weekBottomLimit}
              defaultExpansion={gridFillsArea ? 0 : weekDefaultExpansion}
            />
          )}
        </View>

        {twoPane && (
          <>
            <GestureDetector gesture={paneHandleGesture}>
              <View
                style={[styles.paneDivider, upcomingTucked && { width: TUCKED_STRIP }]}
                accessibilityRole="button"
                accessibilityLabel={upcomingTucked ? "Show Upcoming" : "Hide Upcoming"}
              >
                <View style={styles.paneDividerLine} />
                <View style={styles.paneHandle}>
                  <Text style={styles.paneHandleChevron}>{upcomingTucked ? "‹" : "›"}</Text>
                </View>
              </View>
            </GestureDetector>
            {!upcomingTucked && (
            <View style={styles.upcomingPane}>
              {renderListHeader("Upcoming")}
              {upcomingBanners}
              <FlatList
                style={{ flex: 1 }}
                data={upcomingListItems}
                keyExtractor={(item) => item.key}
                extraData={myRsvpByEvent}
                refreshControl={<RefreshControl refreshing={loading} onRefresh={handleRefresh} tintColor={colors.primary} />}
                renderItem={renderUpcomingItem}
                ListHeaderComponent={draftRows}
              ListEmptyComponent={upcomingEmptyComponent}
                contentContainerStyle={{ paddingVertical: 12, paddingBottom: 120 }}
              />
            </View>
            )}
          </>
        )}

        {!gridFillsArea && (
          <>
          <Animated.View style={[styles.cardsSheet, ready && animatedCardsSheetStyle]}>
            <View style={styles.handleSpacer} />
            {renderListHeader("Upcoming")}
            {upcomingBanners}
            <FlatList
              style={{ flex: 1 }}
              data={upcomingListItems}
              keyExtractor={(item) => item.key}
              extraData={myRsvpByEvent}
              refreshControl={<RefreshControl refreshing={loading} onRefresh={handleRefresh} tintColor={colors.primary} />}
              renderItem={renderUpcomingItem}
              ListHeaderComponent={draftRows}
              ListEmptyComponent={upcomingEmptyComponent}
              contentContainerStyle={{ paddingVertical: 12, paddingBottom: 120 }}
            />
          </Animated.View>

          <Animated.View style={[styles.handleWrap, ready && animatedHandleStyle]}>
            <GestureDetector gesture={pan}>
              {/* Without hitSlop, a touch that starts a few px off this
                  28px-tall band misses the gesture entirely and can instead
                  land on the grid behind it - reported as "pulling down
                  works, but starting a fresh drag upward often doesn't."
                  EventDetailModal's own drag handle already needed the same
                  fix (see its hitSlop). */}
              <View style={styles.dragHandleArea} hitSlop={{ top: 16, bottom: 16, left: 40, right: 40 }}>
                <View style={styles.dragHandle} />
              </View>
            </GestureDetector>
          </Animated.View>
          </>
        )}
      </View>

      <AppTour
        visible={tourVisible}
        steps={tourSteps}
        onFinish={finishTour}
        firstSkipLabel={tourMode === "offer" ? "No thanks" : undefined}
      />

      <Modal visible={!!createMenuAt} transparent animationType="fade" onRequestClose={() => setCreateMenuAt(null)}>
        <Pressable style={styles.createMenuBackdrop} onPress={() => setCreateMenuAt(null)}>
          {createMenuAt && (
            <View style={[styles.createMenu, { top: createMenuAt.top, right: createMenuAt.right }]}>
              {[
                // One way to make anything: invite people, or nobody and
                // it's just yours (the separate Add Personal Item is gone).
                { label: "New Event", hint: "Just you, or invite people", run: () => setModalVisible(true) },
                { label: "Scan a Schedule", hint: "From a photo", run: handleScanSchedule },
              ].map((item, i) => (
                <TouchableOpacity
                  key={item.label}
                  style={[styles.createMenuRow, i > 0 && styles.createMenuRowBorder]}
                  onPress={() => {
                    setCreateMenuAt(null);
                    // Let the dropdown close before the next sheet opens -
                    // iOS won't present a modal while another is dismissing.
                    setTimeout(item.run, 250);
                  }}
                >
                  <Text style={styles.createMenuLabel}>{item.label}</Text>
                  <Text style={styles.createMenuHint}>{item.hint}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </Pressable>
      </Modal>

      {fabMenuVisible && (
        <Pressable
          style={styles.fabMenuBackdrop}
          onPress={() => setFabMenuVisible(false)}
        />
      )}

      {!landscapeWeek && (
        <TouchableOpacity
          ref={tourRefs.fab}
          style={styles.fab}
          onPress={() => setFabMenuVisible(true)}
          activeOpacity={0.85}
        >
          <Text style={styles.fabPlus}>+</Text>
        </TouchableOpacity>
      )}

      {fabMenuVisible && (
        <View style={styles.fabMenuItems} pointerEvents="box-none">
          <TouchableOpacity
            onPress={() => {
              setFabMenuVisible(false);
              handleScanSchedule();
            }}
          >
            <Text style={styles.fabMenuItemText}>Scan a Schedule</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              setFabMenuVisible(false);
              setModalVisible(true);
            }}
          >
            <Text style={styles.fabMenuItemText}>New Event</Text>
          </TouchableOpacity>
        </View>
      )}

      <CreateEventModal
        visible={modalVisible}
        draft={openDraft}
        convertSource={convertSource}
        onClose={() => {
          setModalVisible(false);
          setOpenDraft(null);
          setConvertPrefill(null);
          setConvertSource(null);
          setCreatePrefillDate(null);
          setCreatePrefillMinutes(null);
        }}
        onCreated={(status) => {
          setCreatePrefillDate(null);
          setCreatePrefillMinutes(null);
          handleCreated(status);
        }}
        onSavedToCalendar={async () => {
          setModalVisible(false);
          setOpenDraft(null);
          setCreatePrefillDate(null);
          setCreatePrefillMinutes(null);
          setCalendarPermission("granted");
          await fetchExternalEvents();
          refreshImportantItemIds();
        }}
        initialDate={createPrefillDate ?? selectedDate}
        initialMinutes={createPrefillMinutes}
        prefill={convertPrefill}
      />

      <AddPersonalItemModal
        visible={personalItemModalVisible || !!editingPersonalEvent}
        editingEvent={editingPersonalEvent}
        initialDate={createPrefillDate ?? selectedDate}
        initialMinutes={editingPersonalEvent ? null : createPrefillMinutes}
        onClose={() => {
          setPersonalItemModalVisible(false);
          setEditingPersonalEvent(null);
          setCreatePrefillDate(null);
          setCreatePrefillMinutes(null);
        }}
        onSaved={async () => {
          setPersonalItemModalVisible(false);
          setEditingPersonalEvent(null);
          setCreatePrefillDate(null);
          setCreatePrefillMinutes(null);
          setCalendarPermission("granted");
          await fetchExternalEvents();
          refreshImportantItemIds();
        }}
        onConvertToPing={handleConvertToPing}
      />

      {scanningSchedule && (
        <View style={styles.scanningOverlay} pointerEvents="auto">
          <ActivityIndicator color={colors.textOnPrimary} size="large" />
          <Text style={styles.scanningText}>Reading your schedule…</Text>
        </View>
      )}

      <ScheduleReviewModal
        visible={!!scheduleReviewEvents}
        extractedEvents={scheduleReviewEvents || []}
        onClose={() => setScheduleReviewEvents(null)}
        onSaved={async () => {
          setScheduleReviewEvents(null);
          setCalendarPermission("granted");
          await fetchExternalEvents();
        }}
        onCreatePing={(prefill) => {
          // Nothing was written to the personal calendar for this row -
          // just close the review sheet and open the same Ping-creation
          // flow AddPersonalItemModal's "Convert to Ping" uses, prefilled
          // straight from the scanned row instead of an already-saved
          // calendar event.
          setScheduleReviewEvents(null);
          setConvertPrefill(prefill);
          setConvertSource(null);
          setModalVisible(true);
        }}
      />

      <EventDetailModal
        visible={detailVisible}
        eventId={selectedEventId}
        startOnMessages={openViaMessages}
        onClose={handleDetailClose}
      />

      <GroupChatModal
        visible={groupChatVisible}
        groupId={selectedGroupId}
        groupName={selectedGroupName}
        onClose={handleGroupChatClose}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background, paddingTop: 60 },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginHorizontal: 20,
    marginBottom: 4,
  },
  headerActions: { flexDirection: "row", gap: 16, alignItems: "center" },
  createText: { color: colors.primary, fontSize: 14, fontWeight: "700" },
  createMenuBackdrop: { flex: 1, backgroundColor: "rgba(43,43,43,0.25)" },
  createMenu: {
    position: "absolute",
    width: 230,
    backgroundColor: colors.background,
    borderRadius: 14,
    paddingVertical: 4,
    shadowColor: colors.textPrimary,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 14,
    elevation: 10,
  },
  createMenuRow: { paddingHorizontal: 16, paddingVertical: 12 },
  createMenuRowBorder: { borderTopWidth: 1, borderTopColor: colors.divider },
  createMenuLabel: { color: colors.textPrimary, fontSize: 16, fontWeight: "600" },
  createMenuHint: { color: colors.textSecondary, fontSize: 12, marginTop: 1 },
  contentArea: { flex: 1, position: "relative", overflow: "hidden" },
  contentAreaTwoPane: { flexDirection: "row", paddingHorizontal: TWO_PANE_SIDE_MARGIN },
  // A hairline down the middle of the gap between the two panes - on the
  // iPhone Duo it sits on the fold.
  paneDivider: { width: TWO_PANE_GAP, alignItems: "center", justifyContent: "center" },
  paneDividerLine: { position: "absolute", top: 0, bottom: 0, width: 1, backgroundColor: colors.divider },
  // The grab tab on the divider that slides Upcoming away and back.
  paneHandle: {
    width: 22,
    height: 64,
    borderRadius: 11,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.divider,
    alignItems: "center",
    justifyContent: "center",
  },
  paneHandleChevron: { color: colors.textSecondary, fontSize: 20, fontWeight: "600", marginTop: -2 },
  upcomingPane: { flex: 1 },
  calendarWrapper: {},
  // Fixed to MIN_TOP_INSET so it's exactly the height that stays visible
  // when the Upcoming sheet is dragged all the way up, in both modes - see
  // the note on MIN_TOP_INSET above.
  calendarHeaderRow: { height: MIN_TOP_INSET },
  // Cards sheet: rises to cover the calendar as you drag up; pinned right
  // under it at rest. Reserves handleSpacer at the top so its content
  // doesn't render under the independently-floating handle.
  cardsSheet: {
    position: "absolute",
    left: 0,
    right: 0,
    top: MIN_TOP_INSET,
    bottom: 0,
    backgroundColor: colors.background,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  handleSpacer: { height: HANDLE_HEIGHT },
  // The floating handle: one persistent element positioned independently of
  // the calendar/Upcoming sheet beneath it, so the gesture stays bound to
  // the same view throughout the whole drag.
  handleWrap: { position: "absolute", left: 0, right: 0, top: 0 },
  dragHandleArea: {
    height: HANDLE_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  dragHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
  },
  listHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginHorizontal: 20,
    marginTop: 4,
  },
  listHeaderActions: { flexDirection: "row", gap: 16, alignItems: "center" },
  pageTitle: { color: colors.textPrimary, fontSize: 22, fontWeight: "700" },
  clearFilterText: { color: colors.primary, fontSize: 14, fontWeight: "600" },
  calendarPromptRow: {
    marginHorizontal: 20,
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
  },
  calendarPromptText: { color: colors.primaryDark, fontSize: 13 },
  unhidePingButton: { alignSelf: "flex-start", marginLeft: 28, marginTop: -2, marginBottom: 6, paddingVertical: 4 },
  unhidePingText: { color: colors.primary, fontSize: 15, fontWeight: "600" },
  phonePromptCard: {
    marginHorizontal: 20,
    marginTop: 10,
    padding: 16,
    borderRadius: 16,
    backgroundColor: "rgba(174, 225, 249, 0.35)",
  },
  phonePromptHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  phonePromptTitle: { color: colors.textPrimary, fontSize: 18, fontWeight: "700", flexShrink: 1 },
  phonePromptBody: { color: colors.textSecondary, fontSize: 15, lineHeight: 21, marginTop: 6 },
  phonePromptButton: {
    marginTop: 12,
    backgroundColor: colors.primary,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: "center",
  },
  phonePromptButtonText: { color: colors.textOnPrimary, fontSize: 16, fontWeight: "700" },
  phonePromptDismiss: { color: colors.textMuted, fontSize: 18, paddingLeft: 12 },
  errorPromptRow: {
    marginHorizontal: 20,
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
  },
  errorPromptText: { color: colors.danger, fontSize: 13, fontWeight: "600" },
  emptyText: {
    color: colors.textMuted,
    paddingHorizontal: 24,
    textAlign: "center",
    marginTop: 40,
    fontSize: 15,
  },
  fab: {
    position: "absolute",
    right: 24,
    bottom: 40,
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: colors.textPrimary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 6,
  },
  fabPlus: {
    color: colors.textOnPrimary,
    fontSize: 34,
    fontWeight: "400",
    marginTop: -2,
  },
  fabMenuBackdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(43,43,43,0.45)",
  },
  fabMenuItems: {
    position: "absolute",
    right: 24,
    bottom: 116,
    alignItems: "flex-end",
    gap: 20,
  },
  scanningOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(43,43,43,0.55)",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  scanningText: {
    color: colors.textOnPrimary,
    fontSize: 16,
    fontWeight: "600",
  },
  fabMenuItemText: {
    color: colors.textOnPrimary,
    fontSize: 17,
    fontWeight: "700",
    paddingVertical: 6,
    textShadowColor: "rgba(0,0,0,0.35)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
});
