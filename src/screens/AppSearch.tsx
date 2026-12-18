// SPDX-License-Identifier: MPL-2.0
/** The Apps tab's search field: what is typed narrows the tab to the applications it names
 * (store/appGroups.ts, `searchApps`). */
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Icon } from '../ui/icons';
import { useColors, useStyles } from '../ui/kit';
import { t } from '../i18n';

export function AppSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const colors = useColors();
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.field}>
      <Icon name="search" size={18} color={colors.muted} />
      <TextInput value={value} onChangeText={onChange} maxLength={40} placeholder={t('apps.search')}
        placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} returnKeyType="search"
        accessibilityLabel={t('apps.search')} style={styles.input} />
      {value ? <Pressable accessibilityRole="button" accessibilityLabel={t('apps.searchClear')} hitSlop={12}
        onPress={() => onChange('')}><Icon name="close" size={18} color={colors.muted} /></Pressable> : null}
    </View>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  field: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46, paddingHorizontal: 12,
    backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: Math.min(colors.corner, 12) },
  input: { flex: 1, color: colors.text, fontSize: 16, paddingVertical: 8 },
});
