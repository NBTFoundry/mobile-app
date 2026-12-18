// SPDX-License-Identifier: MPL-2.0
/** An application's screenshot, 8:3 as the car's screen: its place while it is fetched,
 * nothing when the catalog has none or it cannot be had (store/appCovers.ts). */
import { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { catalogCover, coverFile, type AppCover as Cover } from '../store/appCovers';
import { t } from '../i18n';
import { useColors, useStyles } from './theme';

export function AppCover({ cover, name }: { cover?: Cover; name: string }) {
  const styles = useStyles(makeStyles);
  /** What a fetch gave for which picture; `uri` undefined: it could not be had. */
  const [fetched, setFetched] = useState<{ sha256: string; uri?: string }>();
  useEffect(() => {
    let live = true;
    if (cover && !coverFile(cover)) {
      void catalogCover(cover).then(uri => { if (live) setFetched({ sha256: cover.sha256, uri }); });
    }
    return () => { live = false; };
  }, [cover]);
  if (!cover) return null;
  const mine = fetched?.sha256 === cover.sha256 ? fetched : undefined;
  const uri = mine?.uri ?? coverFile(cover);
  if (!uri) return mine ? null : <View style={styles.cover} />;
  return <Image source={{ uri }} style={styles.cover} resizeMode="cover"
    accessibilityLabel={t('store.screenshot', { app: name })} />;
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  cover: { width: '100%', aspectRatio: 8 / 3, borderRadius: colors.card, backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
});
