import React, { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, FlatList, Alert } from 'react-native';
import SheetModal from './SheetModal';
import { supabase } from '../supabase';
import { formatPhone, healContactLink, type MobileUpgrade } from '../lib/phone';
import { colors } from '../lib/theme';

// Settings -> Contacts -> "Use cell numbers from my phone". Imports used to
// take the first number on a phone contact, often an old home landline.
// Shows each contact whose card also has a mobile number, everyone checked,
// so a long list is fixed in one tap. Nothing is saved until they confirm.

type Props = {
  // null = closed
  upgrades: MobileUpgrade[] | null;
  onClose: () => void;
  onDone: () => void;
};

export default function MobileNumbersModal({ upgrades, onClose, onDone }: Props) {
  const [skippedIds, setSkippedIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setSkippedIds([]);
  }, [upgrades]);

  const chosen = (upgrades || []).filter((u) => !skippedIds.includes(u.id));

  const toggle = (id: string) =>
    setSkippedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const handleSave = async () => {
    setSaving(true);
    let failed = 0;
    for (const u of chosen) {
      try {
        const { error } = await supabase.from('contacts').update({ phone: u.newPhone }).eq('id', u.id);
        if (error) throw error;
      } catch (err) {
        console.error('Error switching contact to mobile number:', err);
        failed += 1;
        continue;
      }
      try {
        // The mobile number may be the one they signed up to Ping with.
        await healContactLink(supabase, { id: u.id, phone: u.newPhone, linked_user_id: null });
      } catch (err) {
        console.error('Error linking updated contact:', err);
      }
    }
    setSaving(false);
    onDone();
    if (failed > 0) {
      Alert.alert(
        "Some numbers weren't updated",
        `${failed} of ${chosen.length} couldn't be saved. Check your connection and try again.`
      );
    }
  };

  const close = () => {
    if (!saving) onClose();
  };

  return (
    <SheetModal visible={!!upgrades} animationType="slide" transparent onRequestClose={close}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <Text style={styles.header}>Switch to cell numbers</Text>
          <Text style={styles.helperText}>
            These people have a cell number in your phone, but Ping has a different one. Tap anyone you want to
            leave as is.
          </Text>
          <FlatList
            style={{ flex: 1 }}
            data={upgrades || []}
            keyExtractor={(u) => u.id}
            renderItem={({ item }) => {
              const checked = !skippedIds.includes(item.id);
              return (
                <TouchableOpacity
                  style={styles.row}
                  onPress={() => toggle(item.id)}
                  disabled={saving}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.name}>{item.name}</Text>
                    <Text style={styles.oldPhone}>Now: {formatPhone(item.oldPhone)}</Text>
                    <Text style={styles.newPhone}>Cell: {formatPhone(item.newPhone)}</Text>
                  </View>
                  <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
                    {checked && <Text style={styles.checkmark}>✓</Text>}
                  </View>
                </TouchableOpacity>
              );
            }}
          />
          <View style={styles.footer}>
            <TouchableOpacity style={[styles.button, styles.cancelButton]} onPress={close} disabled={saving}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, styles.saveButton, chosen.length === 0 && { opacity: 0.5 }]}
              onPress={handleSave}
              disabled={saving || chosen.length === 0}
            >
              <Text style={styles.saveText}>{saving ? 'Updating…' : `Update ${chosen.length}`}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(43,43,43,0.4)' },
  card: { height: '80%', backgroundColor: colors.background, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20 },
  header: { fontSize: 20, fontWeight: '700', color: colors.textPrimary, marginBottom: 8 },
  helperText: { color: colors.textSecondary, fontSize: 14, lineHeight: 20, marginBottom: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  name: { color: colors.textPrimary, fontSize: 16, fontWeight: '600' },
  oldPhone: { color: colors.textMuted, fontSize: 13, marginTop: 2 },
  newPhone: { color: colors.textPrimary, fontSize: 14, marginTop: 2 },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkmark: { color: colors.textOnPrimary, fontSize: 14, fontWeight: '700' },
  footer: { flexDirection: 'row', gap: 12, marginTop: 12 },
  button: { flex: 1, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  cancelButton: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  cancelText: { color: colors.textPrimary, fontWeight: '600', fontSize: 15 },
  saveButton: { backgroundColor: colors.primary },
  saveText: { color: colors.textOnPrimary, fontWeight: '700', fontSize: 15 },
});
