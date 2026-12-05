// SPDX-License-Identifier: MPL-2.0
/** App-owned artwork, with the manager mark and a letter fallback. */
import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { MARK, MARK_ACCENT, MARK_INK } from './appIcons';
import { catalogIcon, iconFile, type AppArtwork } from '../store/appIcons';
import { useColors } from './theme';

/** A hue that stays the same for an application id. */
export function hueOf(id: string): number {
  let sum = 0;
  for (const ch of id) sum = (sum * 31 + ch.charCodeAt(0)) % 360;
  return sum;
}

export function Mark({ size }: { size: number }) {
  const colors = useColors();
  return <SvgXml width={size} height={size}
    xml={MARK.replaceAll(MARK_INK, colors.text).replaceAll(MARK_ACCENT, colors.accent)} />;
}

export function AppIcon({ id, name, size = 40, artwork, localKey }: {
  id: string; name?: string; size?: number; artwork?: AppArtwork; localKey?: string;
}) {
  const key = `${localKey ?? ''}:${artwork?.sha256 ?? ''}`;
  const [loaded, setLoaded] = useState<{ key: string; uri?: string }>(() => ({ key,
    uri: (localKey && iconFile(localKey)) || (artwork && iconFile(artwork.sha256)) || undefined }));
  const [failed, setFailed] = useState<string>();
  const local = localKey && iconFile(localKey);
  const uri = local || (loaded.key === key ? loaded.uri : artwork && iconFile(artwork.sha256));
  useEffect(() => {
    let live = true;
    if (!local && artwork) void catalogIcon(artwork).then(uri => { if (live) setLoaded({ key, uri }); });
    return () => { live = false; };
  }, [key, local, artwork]);
  if (id === 'manager') return <Mark size={size} />;
  if (uri && failed !== uri) return <Image source={{ uri }} style={{ width: size, height: size }}
    resizeMode="contain" onError={() => setFailed(uri)} />;
  const letter = (name ?? id).replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1).toUpperCase() || '?';
  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: size * 0.16,
      backgroundColor: `hsl(${hueOf(id)}, 42%, 34%)` }]}>
      <Text style={[styles.letter, { fontSize: size * 0.48 }]}>{letter}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { alignItems: 'center', justifyContent: 'center' },
  letter: { color: '#ffffff', fontWeight: '700' },
});
