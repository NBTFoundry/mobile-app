// SPDX-License-Identifier: MPL-2.0
/** An install's steps as the car's own screen names them (Receive, Unpack, Check), side by
 * side: each to come, under way, done (a tick) or failed (a cross). */
import { StyleSheet, Text, View } from 'react-native';
import { timelineOf, type StepState } from '../car/installSteps';
import { t, type Key } from '../i18n';
import type { ActivityPhase, InstallPlace, InstallStep } from '../store/activity';
import { Icon } from '../ui/icons';
import { useColors, useStyles } from '../ui/kit';

const NAMES: Record<InstallStep, Key> = {
  receive: 'step.receive', unpack: 'step.unpack', install: 'step.install', check: 'step.check',
};

function Marker({ state }: { state: StepState }) {
  const colors = useColors();
  const styles = useStyles(makeStyles);
  if (state === 'done') return <View style={[styles.marker, styles.markerDone]}><Icon name="tick" size={16} color={colors.fillText} /></View>;
  if (state === 'failed') return <View style={[styles.marker, styles.markerFailed]}><Icon name="close" size={14} color={colors.bad} /></View>;
  return <View style={[styles.marker, state === 'active' && styles.markerActive]}>
    {state === 'active' ? <View style={styles.dot} /> : null}
  </View>;
}

export function InstallTimeline({ place, phase }: { place: InstallPlace; phase: ActivityPhase }) {
  const styles = useStyles(makeStyles);
  const steps = timelineOf(place, phase);
  const now = steps.find(s => s.state === 'active' || s.state === 'failed');
  return (
    <View style={styles.row} accessible accessibilityRole="progressbar"
      accessibilityLabel={steps.map(s => t(NAMES[s.step])).join(', ')}
      accessibilityValue={{ min: 0, max: steps.length, now: steps.filter(s => s.state === 'done').length,
        text: now ? t(NAMES[now.step]) : undefined }}>
      {steps.map((s, index) => (
        <View key={s.step} style={styles.step}>
          <View style={styles.rail}>
            {/* The line to a step is drawn once the step before it is done. */}
            <View style={[styles.link, index === 0 ? styles.hidden : steps[index - 1]!.state === 'done' && styles.linkDone]} />
            <Marker state={s.state} />
            <View style={[styles.link, index === steps.length - 1 ? styles.hidden : s.state === 'done' && styles.linkDone]} />
          </View>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}
            style={[styles.name, s.state !== 'pending' && styles.nameReached, s.state === 'failed' && styles.nameFailed]}>
            {t(NAMES[s.step])}
          </Text>
        </View>
      ))}
    </View>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  row: { flexDirection: 'row' },
  step: { flex: 1, alignItems: 'center', gap: 6 },
  rail: { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch' },
  link: { flex: 1, height: 2, backgroundColor: colors.line },
  linkDone: { backgroundColor: colors.fill },
  hidden: { backgroundColor: 'transparent' },
  marker: { width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: colors.line,
    alignItems: 'center', justifyContent: 'center' },
  markerActive: { borderColor: colors.accent },
  markerDone: { borderColor: colors.fill, backgroundColor: colors.fill },
  markerFailed: { borderColor: colors.bad },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  name: { color: colors.muted, fontSize: 13, fontWeight: '600', textAlign: 'center', paddingHorizontal: 2 },
  nameReached: { color: colors.text },
  nameFailed: { color: colors.bad },
});
