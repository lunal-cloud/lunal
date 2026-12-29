import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg'
import Icon from '@/components/Icon'
import { Text } from '@/components/Text'
import { useColors } from '@/lib/theme'

/*
 * An iPhone to show things on, as in the App Store screenshots (app-store/frame.py).
 * Its body and wallpaper are the same in every theme, as a real one's are: these are
 * the only colors here that don't come from it.
 */
const METAL = ['#5c5c62', '#c4c4c9', '#808086']
const BEZEL = '#050506'
const LENS = ['#0c0d14', '#171a2b', '#2c3355']
const WALLPAPER = { base: '#160c17', glow: '#e8628d', haze: '#7a4a8f', deep: '#0c0810' }
/** On the wallpaper. */
export const ON_WALLPAPER = {
  text: '#ffffff',
  muted: 'rgba(255,255,255,0.74)',
  glass: 'rgba(255,255,255,0.15)',
  edge: 'rgba(255,255,255,0.2)',
}

const SCREEN = 308
const EDGE = 11
const WIDTH = SCREEN + 2 * EDGE
/** All of it, in the proportions of the largest iPhone. */
const LENGTH = Math.round((SCREEN * 2868) / 1320) + 2 * EDGE
/** One of that iPhone's points, here. */
const PT = SCREEN / 440
const RADIUS = 47

/** As much of it as `height` has room for, from its top or its bottom, the rest running out into the page. */
export default function Phone({ height, end, children }: { height: number; end: 'top' | 'bottom'; children: ReactNode }) {
  const c = useColors()
  const seen = Math.min(height, 560)
  const ring = (inset: number) => ({ flex: 1, borderRadius: RADIUS + EDGE - inset, borderCurve: 'continuous' as const })
  return (
    <View style={[styles.window, { height: seen }]}>
      <View style={[styles.body, end === 'top' ? { top: 0 } : { bottom: 0 }]}>
        {BUTTONS.map(({ side, at, long }) => (
          <View key={at} style={[styles.button, { [side]: -2, top: at, height: long, backgroundColor: METAL[2] }]} />
        ))}
        <View style={[ring(0), { backgroundColor: METAL[0], padding: 0.7 }]}>
          <View style={[ring(0.7), { backgroundColor: METAL[1], padding: 0.8 }]}>
            <View style={[ring(1.5), { backgroundColor: METAL[2], padding: 1.5 }]}>
              <View style={[ring(3), { backgroundColor: BEZEL, padding: EDGE - 3 }]}>
                <View style={[ring(EDGE), styles.screen, { backgroundColor: c.background }]}>{children}</View>
              </View>
            </View>
          </View>
        </View>
        <View style={styles.island}>
          <View style={[styles.lens, { backgroundColor: LENS[0] }]}>
            <View style={[styles.iris, { backgroundColor: LENS[1] }]}>
              <View style={[styles.glint, { backgroundColor: LENS[2] }]} />
            </View>
          </View>
        </View>
      </View>
      <Svg style={[styles.fade, end === 'top' ? { bottom: 0 } : { top: 0 }]} width="100%" height={FADE}>
        <Defs>
          <LinearGradient id="out" x1="0" y1={end === 'top' ? '0' : '1'} x2="0" y2={end === 'top' ? '1' : '0'}>
            <Stop offset={0} stopColor={c.background} stopOpacity={0} />
            <Stop offset={0.55} stopColor={c.background} stopOpacity={0.72} />
            <Stop offset={1} stopColor={c.background} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height={FADE} fill="url(#out)" />
      </Svg>
    </View>
  )
}

const FADE = 120

const BUTTONS: { side: 'left' | 'right'; at: number; long: number }[] = [
  { side: 'left', at: 113, long: 21 },
  { side: 'left', at: 156, long: 40 },
  { side: 'left', at: 208, long: 40 },
  { side: 'right', at: 173, long: 66 },
]

/** At the island's sides: the time, but not on the lock screen, and the signal, Wi-Fi and battery. */
export function StatusBar({ color, time }: { color: string; time?: boolean }) {
  return (
    <>
      {time && (
        <Text maxFontSizeMultiplier={1} style={[styles.time, { color }]}>
          9:41
        </Text>
      )}
      <View style={styles.status}>
        <Icon ios="cellularbars" md="signal_cellular_alt" size={13} color={color} />
        <Icon ios="wifi" md="wifi" size={13} color={color} />
        <Icon ios="battery.100percent" md="battery_full" size={18} color={color} />
      </View>
    </>
  )
}

/** Lunal's pink at the top right, fading to dark. */
export function Wallpaper() {
  return (
    <Svg style={StyleSheet.absoluteFill} width="100%" height="100%">
      <Defs>
        <RadialGradient id="glow" cx="82%" cy="4%" r="62%">
          <Stop offset={0} stopColor={WALLPAPER.glow} stopOpacity={0.95} />
          <Stop offset={0.5} stopColor={WALLPAPER.glow} stopOpacity={0.36} />
          <Stop offset={1} stopColor={WALLPAPER.glow} stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id="haze" cx="4%" cy="34%" r="66%">
          <Stop offset={0} stopColor={WALLPAPER.haze} stopOpacity={0.85} />
          <Stop offset={1} stopColor={WALLPAPER.haze} stopOpacity={0} />
        </RadialGradient>
        <LinearGradient id="deep" x1="0" y1="0" x2="0" y2="1">
          <Stop offset={0.3} stopColor={WALLPAPER.deep} stopOpacity={0} />
          <Stop offset={0.8} stopColor={WALLPAPER.deep} stopOpacity={0.85} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={WALLPAPER.base} />
      <Rect width="100%" height="100%" fill="url(#haze)" />
      <Rect width="100%" height="100%" fill="url(#glow)" />
      <Rect width="100%" height="100%" fill="url(#deep)" />
    </Svg>
  )
}

/** Locked: the date and the time on the wallpaper, then what's come in. */
export function LockScreen({ children }: { children: ReactNode }) {
  return (
    <>
      <Wallpaper />
      <StatusBar color={ON_WALLPAPER.text} />
      <Text maxFontSizeMultiplier={1} style={[styles.date, { color: ON_WALLPAPER.text }]}>
        Tuesday, June 9
      </Text>
      <Text maxFontSizeMultiplier={1} style={[styles.clock, { color: ON_WALLPAPER.text }]}>
        9:41
      </Text>
      {children}
    </>
  )
}

const styles = StyleSheet.create({
  // Wide enough for the buttons at its sides.
  window: { width: WIDTH + 8, alignItems: 'center', overflow: 'hidden' },
  body: { position: 'absolute', width: WIDTH, height: LENGTH },
  button: { position: 'absolute', width: 5, borderRadius: 1.5 },
  screen: { overflow: 'hidden' },
  island: {
    position: 'absolute',
    top: EDGE + 13 * PT,
    alignSelf: 'center',
    width: 125 * PT,
    height: 37 * PT,
    borderRadius: 19 * PT,
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingRight: 12 * PT,
    backgroundColor: '#000000',
  },
  lens: { width: 9, height: 9, borderRadius: 4.5, alignItems: 'center', justifyContent: 'center' },
  iris: { width: 5, height: 5, borderRadius: 2.5, alignItems: 'center', justifyContent: 'center' },
  glint: { width: 2, height: 2, borderRadius: 1 },
  fade: { position: 'absolute', left: 0 },
  status: { position: 'absolute', top: 14, right: 24, height: 18, flexDirection: 'row', alignItems: 'center', gap: 4 },
  time: { position: 'absolute', top: 14, left: 36, fontSize: 12.5, lineHeight: 18, fontWeight: '600' },
  date: { fontSize: 15, fontWeight: '500', textAlign: 'center', marginTop: 60 },
  clock: { fontSize: 78, lineHeight: 84, fontWeight: '600', letterSpacing: -3, textAlign: 'center', fontVariant: ['tabular-nums'] },
})
