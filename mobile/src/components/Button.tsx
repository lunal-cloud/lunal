import type { ReactNode } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import { Text } from '@/components/Text'
import { useColors } from '@/lib/theme'

/** On a `brand` button, in both modes, as on web: white is too faint on the pink. */
export const ON_BRAND_BUTTON = '#1a1a1a'

type Props = {
  label: string
  onPress: () => void
  /** `brand`: the plan's, in Lunal's pink. `soft`: a gray fill, for the other choices beside a primary one on a card. */
  variant?: 'primary' | 'brand' | 'secondary' | 'soft' | 'ghost' | 'danger'
  /** 32px tall, for a card or a row; still 44px to touch. */
  small?: boolean
  /** At least this wide, so the buttons of rows under each other match. */
  minWidth?: number
  loading?: boolean
  disabled?: boolean
  icon?: ReactNode
}

export default function Button({ label, onPress, variant = 'primary', small, minWidth, loading, disabled, icon }: Props) {
  const c = useColors()
  const inactive = disabled || loading
  const fill =
    variant === 'primary'
      ? c.foreground
      : variant === 'brand'
        ? c.brand
        : variant === 'secondary'
          ? c.surface
          : variant === 'soft'
            ? c.washStrong
            : variant === 'danger'
              ? c.dangerSoft
              : 'transparent'
  const text = variant === 'primary' ? c.background : variant === 'brand' ? ON_BRAND_BUTTON : variant === 'danger' ? c.danger : c.foreground
  return (
    <Pressable
      accessibilityRole="button"
      // Without its icon, which iOS would read out too.
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      onPress={onPress}
      disabled={inactive}
      hitSlop={small ? 6 : undefined}
      style={({ pressed }) => [
        styles.base,
        small && styles.small,
        { minWidth },
        { backgroundColor: fill, opacity: inactive ? 0.55 : pressed ? 0.8 : 1 },
        variant === 'secondary' && { borderWidth: StyleSheet.hairlineWidth, borderColor: c.border },
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={text} />
      ) : (
        <View style={styles.row}>
          {icon}
          <Text numberOfLines={1} style={[styles.label, small && styles.smallLabel, { color: text }]}>
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  base: { height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  small: { height: 34, borderRadius: 9, paddingHorizontal: 12 },
  smallLabel: { fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  label: { fontSize: 15, fontWeight: '500' },
})
