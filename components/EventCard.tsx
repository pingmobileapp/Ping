import { degrees } from '../lib/region';
import React from 'react';
import { Alert, Linking, View, Text, Image, StyleSheet, TouchableOpacity } from 'react-native';
import { colors, EVENT_IMAGE_ASPECT_RATIO } from '../lib/theme';
import { formatEventDate, formatEventTime } from '../lib/eventDate';
import { DailyWeather } from '../lib/eventWeather';

export type PingEvent = {
  id: string;
  title: string;
  location: string;
  event_date: string;
  end_date?: string | null;
  is_all_day?: boolean;
  status?: 'sent' | 'draft';
  image_url?: string | null;
  // Set only when this occurrence is part of a series (see
  // CreateEventModal's batch-create) - every occurrence is otherwise a
  // fully independent row, this is purely a display hint.
  recurrence_id?: string | null;
  // Set when this Ping was created via a single selected group in
  // CreateEventModal - lets a group's own screen show its tagged events.
  group_id?: string | null;
  // From select('*') - used by Week view's drag-to-move (who may move it,
  // and its itinerary stops, which move with it).
  host_id?: string | null;
  stops?: unknown;
  // Set by Home: you host it and nobody else is on it, so Week view draws
  // it in the personal color rather than Ping red.
  personal?: boolean;
};

type RsvpStatus = 'pending' | 'accepted' | 'interested' | 'declined';

const RSVP_DOT_COLOR: Record<'accepted' | 'interested' | 'declined', string> = {
  accepted: colors.success,
  interested: colors.warning,
  declined: colors.danger,
};

type Props = {
  event: PingEvent;
  onPress?: (event: PingEvent) => void;
  highlight?: boolean;
  // Your own response, shown as a small badge so you don't have to open
  // the card just to remember what you already told the host.
  rsvpStatus?: RsvpStatus;
  // See lib/eventWeather.ts - null means resolved but unavailable
  // (forecast out of range, or no location to anchor it to at all),
  // undefined/omitted means not resolved yet.
  weather?: DailyWeather;
  // Jumps straight to this event's message thread instead of opening on
  // the normal detail face - see EventDetailModal's startOnMessages.
  onPressChat?: (event: PingEvent) => void;
  // Chat messages since this event's chat was last opened - shown as a red
  // count on the chat bubble. 0 hides it.
  unreadMessageCount?: number;
  onLongPress?: (event: PingEvent) => void;
  // What you've signed up to bring, already formatted - see index.tsx's
  // fetchMyBringing. Omitted when you haven't claimed anything.
  bringing?: string;
};

export default function EventCard({
  event,
  onPress,
  highlight,
  rsvpStatus,
  weather,
  onPressChat,
  unreadMessageCount = 0,
  onLongPress,
  bringing,
}: Props) {
  const rsvpDotColor = rsvpStatus && rsvpStatus !== 'pending' ? RSVP_DOT_COLOR[rsvpStatus] : null;
  const dateLabel = formatEventDate(event.event_date, event.end_date, 'short');
  const timeLabel = formatEventTime(event.event_date, event.is_all_day, event.end_date);

  // Apple doesn't publish an official way for another app to deep-link
  // into its own Weather app (unlike Maps/Music) - this scheme is
  // commonly reported to work but isn't documented, so it's not
  // guaranteed across every iOS version. Falls back to a plain alert
  // rather than silently doing nothing if it can't be opened.
  const handleWeatherPress = () => {
    Linking.openURL('weather://').catch(() => {
      Alert.alert('Could not open Weather', "Your phone's Weather app couldn't be opened.");
    });
  };

  return (
    <TouchableOpacity
      style={[styles.wrapper, highlight && styles.wrapperHighlight]}
      activeOpacity={0.85}
      onPress={() => onPress?.(event)}
      onLongPress={onLongPress ? () => onLongPress(event) : undefined}
    >
      <View style={styles.inner}>
        {event.status === 'draft' && (
          <View style={styles.draftBadge}>
            <Text style={styles.draftBadgeText}>DRAFT</Text>
          </View>
        )}

        {!!event.image_url && (
          <Image source={{ uri: event.image_url }} style={styles.image} resizeMode="cover" />
        )}

        {/* RSVP dot sits at the end of the title row, above the chat bubble -
            in the card's corner it landed on top of the photo. */}
        <View style={styles.titleRow}>
          <Text style={styles.title} numberOfLines={1}>
            {event.title}
          </Text>
          {!!rsvpDotColor && <View style={[styles.rsvpDot, { backgroundColor: rsvpDotColor }]} />}
        </View>

        <View style={styles.statBar}>
          <View style={styles.statTopRow}>
            <Text style={styles.statText} numberOfLines={1}>
              {!!event.recurrence_id && '↻ '}
              {dateLabel} · {timeLabel}
            </Text>
            <View style={styles.rightStats}>
              {!!weather && (
                <TouchableOpacity onPress={handleWeatherPress} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <Text style={styles.weatherText}>
                    {weather.icon} {degrees(weather.highF)}°/{degrees(weather.lowF)}°
                  </Text>
                </TouchableOpacity>
              )}
              {!!onPressChat && (
                <TouchableOpacity
                  onPress={() => onPressChat(event)}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  style={styles.chatButton}
                  accessibilityRole="button"
                  accessibilityLabel={
                    unreadMessageCount > 0
                      ? `Chat, ${unreadMessageCount} new message${unreadMessageCount === 1 ? '' : 's'}`
                      : 'Chat'
                  }
                >
                  <Text style={styles.chatIcon}>💬</Text>
                  {unreadMessageCount > 0 && (
                    <View style={styles.unreadBadge}>
                      <Text style={styles.unreadBadgeText} numberOfLines={1}>
                        {unreadMessageCount > 99 ? '99+' : unreadMessageCount}
                      </Text>
                    </View>
                  )}
                </TouchableOpacity>
              )}
            </View>
          </View>
          {!!event.location && (
            <Text style={styles.statText} numberOfLines={1}>
              {event.location}
            </Text>
          )}
          {!!bringing && (
            <Text style={styles.bringingText} numberOfLines={2}>
              🛒 You’re bringing: <Text style={styles.bringingItems}>{bringing}</Text>
            </Text>
          )}
        </View>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  wrapper: { marginHorizontal: 20, marginVertical: 8, borderRadius: 20 },
  wrapperHighlight: {
    shadowColor: colors.primary,
    shadowOpacity: 0.6,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 0 },
    elevation: 8,
  },
  inner: {
    backgroundColor: colors.surfaceLight,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.primaryPale,
    padding: 12,
  },
  draftBadge: {
    position: 'absolute',
    top: 14,
    left: 14,
    zIndex: 2,
    backgroundColor: 'rgba(0,0,0,0.7)',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  draftBadgeText: { color: '#eee', fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  rsvpDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: colors.surfaceLight,
  },
  image: { width: '100%', aspectRatio: EVENT_IMAGE_ASPECT_RATIO, borderRadius: 12, marginBottom: 10 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  title: { flex: 1, color: colors.textPrimary, fontSize: 18, fontWeight: '800' },
  statBar: { borderTopWidth: 1, borderTopColor: colors.divider, paddingTop: 6, gap: 2 },
  statTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  statText: { color: colors.textSecondary, fontSize: 13, flexShrink: 1 },
  rightStats: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bringingText: { color: colors.primary, fontSize: 13, fontWeight: '600', marginTop: 4 },
  bringingItems: { fontWeight: '800' },
  weatherText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  // Bigger than the old 15pt so it reads as something to tap
  // (TestFlight feedback 83).
  chatButton: { position: 'relative', paddingHorizontal: 2 },
  chatIcon: { fontSize: 24, lineHeight: 30 },
  unreadBadge: {
    position: 'absolute',
    top: -6,
    right: -8,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    backgroundColor: colors.danger,
    borderWidth: 1.5,
    borderColor: colors.surfaceLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadBadgeText: { color: colors.white, fontSize: 11, fontWeight: '800', lineHeight: 13 },
});
