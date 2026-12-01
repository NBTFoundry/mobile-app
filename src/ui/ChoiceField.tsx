// SPDX-License-Identifier: MPL-2.0
/** A choice among declared values, in the field that fits them (fieldKind.ts): a switch, a
 * stepper, segments side by side, or a row that opens the list. Values are shown as given. */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { t } from '../i18n';
import { Dialog } from './Dialog';
import { fieldKind } from './fieldKind';
import { Row, Toggle, useStyles } from './kit';
import type { Palette } from './theme';

type Props = {
  label: string; value: string; choices: readonly string[]; disabled?: boolean; detail?: string;
  onChange: (value: string) => void;
};

function Stepper({ label, value, choices, disabled, onChange }: Props) {
  const styles = useStyles(makeStyles);
  const at = choices.indexOf(value);
  const step = (by: number, text: string, a11y: string) => {
    const off = disabled || at + by < 0 || at + by >= choices.length;
    return <Pressable accessibilityRole="button" accessibilityLabel={a11y} accessibilityState={{ disabled: off }}
      disabled={off} hitSlop={4} onPress={() => onChange(choices[at + by]!)}
      style={({ pressed }) => [styles.step, off && styles.off, pressed && styles.pressed]}>
      <Text style={styles.stepText}>{text}</Text>
    </Pressable>;
  };
  return <View style={styles.stepper}>
    {step(-1, '−', t('field.less', { label }))}
    <Text style={styles.stepValue} accessibilityLiveRegion="polite" numberOfLines={1}>{value}</Text>
    {step(1, '+', t('field.more', { label }))}
  </View>;
}

function Segments({ label, value, choices, disabled, onChange }: Props) {
  const styles = useStyles(makeStyles);
  return <View style={styles.segments} accessibilityRole="radiogroup" accessibilityLabel={label}>
    {choices.map(choice => {
      const on = choice === value;
      return <Pressable key={choice} accessibilityRole="radio" accessibilityState={{ checked: on, disabled }}
        disabled={disabled} onPress={() => { if (!on) onChange(choice); }}
        style={({ pressed }) => [styles.segment, on && styles.segmentOn, disabled && styles.off, pressed && styles.pressed]}>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}
          style={[styles.segmentText, on && styles.segmentTextOn]}>{choice}</Text>
      </Pressable>;
    })}
  </View>;
}

export function ChoiceField(props: Props) {
  const { label, value, choices, disabled, detail, onChange } = props;
  const [open, setOpen] = useState(false);
  switch (fieldKind(choices)) {
    case 'switch':
      return <Row title={label} detail={detail} onPress={disabled ? undefined : () => onChange(value === 'on' ? 'off' : 'on')}
        right={<Toggle on={value === 'on'} disabled={disabled} label={label} onChange={on => onChange(on ? 'on' : 'off')} />} />;
    case 'stepper':
      return <Row title={label} detail={detail} right={<Stepper {...props} />} />;
    case 'segments':
      return <Row title={label} detail={detail}><Segments {...props} /></Row>;
    case 'list':
      return <>
        <Row title={label} detail={detail} value={value} onPress={disabled ? undefined : () => setOpen(true)} />
        {open ? <Dialog title={label} onClose={() => setOpen(false)}>
          {choices.map(choice => <Row key={choice} title={choice} tag={choice === value ? t('common.selected') : undefined}
            onPress={() => { setOpen(false); if (choice !== value) onChange(choice); }} />)}
        </Dialog> : null}
      </>;
  }
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  step: { width: 48, height: 48, borderRadius: colors.corner, borderWidth: 1, borderColor: colors.line,
    alignItems: 'center', justifyContent: 'center' },
  stepText: { color: colors.accent, fontSize: 22, fontWeight: '600' },
  stepValue: { color: colors.text, fontSize: 16, fontWeight: '600', minWidth: 44, textAlign: 'center' },
  segments: { flexDirection: 'row', marginTop: 8, borderRadius: colors.corner, borderWidth: 1, borderColor: colors.line,
    overflow: 'hidden' },
  segment: { flex: 1, minHeight: 48, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  segmentOn: { backgroundColor: colors.fill },
  segmentText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  segmentTextOn: { color: colors.fillText },
  off: { opacity: 0.4 },
  pressed: { opacity: 0.75 },
});
