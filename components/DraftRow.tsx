import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { colors } from '../lib/theme';
import { EventDraft, fromWallClock } from '../lib/eventDrafts';

export const draftTitle = (draft: EventDraft) => draft.form.title.trim() || 'Untitled event';

type Props = { draft: EventDraft; onPress: () => void; onDelete: () => void };

// An unfinished New Event in the Drafts view (see lib/eventDrafts.ts).
export default function DraftRow({ draft, onPress, onDelete }: Props) {
  const start = fromWallClock(draft.form.eventDate);
  const day = start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const time = draft.form.isAllDay ? 'All day' : start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return (
    <TouchableOpacity style={styles.card} onPress={onPress} activeOpacity={0.7}>
      <Text style={styles.title} numberOfLines={1}>{draftTitle(draft)}</Text>
      <Text style={styles.meta} numberOfLines={1}>{day} · {time}</Text>
      {/* On the left: Home's + button sits over the right end of this row on
          shorter screens. */}
      <View style={styles.actions}>
        <Text style={styles.hint}>Tap to keep going</Text>
        <TouchableOpacity onPress={onDelete} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
          <Text style={styles.delete}>Delete</Text>
        </TouchableOpacity>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 20,
    marginBottom: 12,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.border,
  },
  title: { fontSize: 16, fontWeight: '700', color: colors.textPrimary },
  meta: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 28, marginTop: 8 },
  hint: { fontSize: 13, fontWeight: '600', color: colors.primary },
  delete: { fontSize: 13, color: colors.textMuted },
});
