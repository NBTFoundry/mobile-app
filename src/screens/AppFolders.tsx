// SPDX-License-Identifier: MPL-2.0
/** A section of the Apps tab folded by category (store/appGroups.ts): one line per category,
 * with its first icons, its applications' names and their count; a press shows its rows. */
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { AppGroup } from '../store/appGroups';
import type { AppItem } from '../store/appList';
import { useFolds, type FoldSection } from '../store/folds';
import { AppIcon } from '../ui/AppIcon';
import { Row, useColors, useStyles } from '../ui/kit';
import { t } from '../i18n';

/** The category's first four icons, as a folder shows them. */
function FolderTile({ items }: { items: AppItem[] }) {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.tile}>
      {items.slice(0, 4).map(item => <AppIcon key={item.id} id={item.id} name={item.name} size={15}
        artwork={item.artwork} localKey={item.iconKey} />)}
    </View>
  );
}

export function AppFolders({ section, groups, row }: {
  section: FoldSection; groups: AppGroup[]; row: (item: AppItem) => ReactNode;
}) {
  const styles = useStyles(makeStyles);
  const folds = useFolds();
  return groups.map(group => {
    const open = folds.open(section, group.category);
    return (
      <View key={group.category}>
        <Row icon={<FolderTile items={group.items} />} title={t(`category.${group.category}`)}
          detail={open ? undefined : group.items.map(item => item.name).join(', ')} detailLines={1}
          value={String(group.items.length)} expanded={open} onPress={() => folds.toggle(section, group.category)}
          right={<Text accessibilityElementsHidden importantForAccessibility="no"
            style={[styles.chevron, open && styles.chevronOpen]}>›</Text>} />
        {open ? <View style={styles.inside}>{group.items.map(row)}</View> : null}
      </View>
    );
  });
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  tile: { width: 40, height: 40, padding: 3, gap: 2, flexDirection: 'row', flexWrap: 'wrap', alignContent: 'flex-start',
    borderRadius: Math.min(colors.corner + 4, 12), backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  chevron: { color: colors.muted, fontSize: 24, width: 18, textAlign: 'center' },
  chevronOpen: { transform: [{ rotate: '90deg' }] },
  inside: { marginLeft: 4, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: colors.line },
});
