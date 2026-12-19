// SPDX-License-Identifier: MPL-2.0
/** Who makes an application (store/appMaker.ts), wherever it shows: a Community mark and its
 * developer under another developer's application, NBTFoundry on our own application's page,
 * and on the pages where its problems come up, a note sending them to its developer. */
import { Linking, StyleSheet, Text, View } from 'react-native';
import { issuesUrl, type AppMaker } from '../store/appMaker';
import { t } from '../i18n';
import { Body, Button, Panel, useColors, useStyles } from './kit';

const NBTFOUNDRY = 'NBTFoundry';

/** Under an application's name. NBTFoundry's own say so only with `ours` (its page); lists mark
 * the others alone. */
export function MakerLine({ maker, ours }: { maker: AppMaker | undefined; ours?: boolean }) {
  const styles = useStyles(makeStyles);
  if (!maker || (!maker.community && !ours)) return null;
  const by = maker.community ? maker.developer : NBTFOUNDRY;
  const label = [maker.community ? t('maker.community') : '', by ? t('maker.by', { developer: by }) : '']
    .filter(Boolean).join(', ');
  return (
    <View style={styles.line} accessible accessibilityLabel={label}>
      {maker.community ? <Text style={styles.mark}>{t('maker.community')}</Text> : null}
      {by ? <Text numberOfLines={1} style={styles.by}>{t('maker.by', { developer: by })}</Text> : null}
    </View>
  );
}

/** Another developer's application: whose it is, that its problems are theirs, and where to
 * report them (its repository's issues). Nothing for NBTFoundry's own. */
export function CommunityNote({ maker }: { maker: AppMaker | undefined }) {
  if (!maker?.community) return null;
  const { developer, source } = maker;
  return (
    <Panel>
      <MakerLine maker={maker} />
      <Body>{t('maker.note')}</Body>
      {developer && source ? <Button label={t('maker.report', { developer })} kind="secondary"
        onPress={() => void Linking.openURL(issuesUrl(source)).catch(() => undefined)} /> : null}
    </Panel>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  // The list's tag (kit.tsx) in the status colour that asks for attention, not alarm.
  mark: { color: colors.warn, borderColor: colors.warn, borderWidth: 1, borderRadius: Math.min(colors.corner, 10),
    fontSize: 11, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', paddingHorizontal: 7,
    paddingVertical: 1, overflow: 'hidden' },
  by: { color: colors.muted, fontSize: 13, flexShrink: 1 },
});
