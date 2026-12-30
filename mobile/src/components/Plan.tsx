import { useEffect, useEffectEvent, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import Button, { ON_BRAND_BUTTON } from '@/components/Button'
import Icon from '@/components/Icon'
import { Text } from '@/components/Text'
import { type Billing, useBilling } from '@/hooks/useBilling'
import { type PurchaseResult, usePurchases } from '@/hooks/usePurchases'
import { haptics, notify } from '@/lib/feedback'
import { openPage, PRIVACY_URL, TERMS_URL } from '@/lib/legal'
import { STORE_ACCOUNT } from '@/lib/store'
import { useColors } from '@/lib/theme'

/*
 * The Self-host plan, bought through the App Store or Google Play: what its own screen (/plan)
 * and the end of onboarding both show.
 */

/** What the plan gives, as web lists it. */
const PERKS = [
  'Unlimited tasks',
  'Connect any coding agent',
  'Connect any sandbox provider',
  'Terminal, previews, computer use, etc.',
  'Work saved and restored',
  'Early access to new features',
  'Free lifetime updates',
  'Priority support',
]

/** What to say when it didn't end with the plan; closing the store's sheet needs nothing said. */
const SAID: Partial<Record<PurchaseResult, [title: string, message: string]>> = {
  pending: ['Waiting for approval', 'You’ll have the plan as soon as the purchase is approved.'],
  taken: ['Already used', `This ${STORE_ACCOUNT}’s purchase belongs to another Lunal account. Sign in to that one to use it.`],
  none: ['Nothing to restore', `This ${STORE_ACCOUNT} hasn’t bought the Self-host plan.`],
  failed: ['That didn’t go through', 'If you were charged, tap Restore purchase, or open the app again later. You won’t be charged twice.'],
}

type Action = 'buy' | 'redeem' | 'restore'

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: currency.toUpperCase(),
    maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  }).format(amount)

/**
 * The store's price, and the full one it's down from, as on the web. In another currency
 * than the web's, that's as much more as it is there. Without the store, the web's price.
 */
const priceOf = (product: { price?: number | null; currency: string; displayPrice: string } | undefined, billing: Billing | undefined) => {
  const web = billing?.price ? { amount: billing.price.amount / 100, currency: billing.price.currency.toUpperCase() } : null
  const amount = product?.price ?? web?.amount
  const currency = product?.currency.toUpperCase() ?? web?.currency
  const now = product?.displayPrice ?? (web ? money(web.amount, web.currency) : undefined)
  if (!web || !amount || !currency) return { now, off: 0 }
  const original = (billing?.originalPrice ?? 0) / 100
  const full = currency === web.currency ? original : Math.round((amount * original) / web.amount)
  return full > amount ? { now, full: money(full, currency), off: Math.round((1 - amount / full) * 100) } : { now, off: 0 }
}

/** Buying it, and `onLicensed` once they have it: bought, restored, or approved while this is open. */
export function usePlan(onLicensed: () => void) {
  const billing = useBilling().data
  const licensed = billing?.licensed
  const { canBuy, product, ...purchases } = usePurchases()
  const [busy, setBusy] = useState<Action | null>(null)

  const got = useEffectEvent(() => {
    haptics.success()
    onLicensed()
  })
  useEffect(() => {
    if (licensed) got()
  }, [licensed])

  const run = async (what: Action) => {
    setBusy(what)
    const result = await purchases[what]()
    // Done: the plan is on its way in, which closes this.
    if (result === 'done') return
    setBusy(null)
    const said = SAID[result]
    if (!said) return
    if (result !== 'pending') haptics.error()
    notify(...said)
  }

  return { shown: canBuy || !!busy || !!licensed, price: priceOf(product, billing), busy, run }
}
export type PlanState = ReturnType<typeof usePlan>

/** The plan, its price and what it gives, on one card, as web shows it. */
export function PlanCard({ price: { now, full, off } }: Pick<PlanState, 'price'>) {
  const c = useColors()
  return (
    <View style={[styles.card, { backgroundColor: c.brandSoft, borderColor: c.brandEdge }]}>
      <View style={styles.top}>
        <Icon ios="crown.fill" md="workspace_premium" size={18} color={c.brand} />
        <Text accessibilityRole="header" style={[styles.name, { color: c.foreground }]}>
          Self-host
        </Text>
        <View style={[styles.pill, { backgroundColor: c.brandSoft }]}>
          <Text style={[styles.pillText, { color: c.brand }]}>One-time</Text>
        </View>
      </View>
      {full ? (
        <View style={styles.was}>
          <Text accessibilityLabel={`Was ${full}`} style={[styles.full, { color: c.fgSubtle }]}>
            {full}
          </Text>
          <View style={[styles.pill, { backgroundColor: c.successSoft }]}>
            <Text style={[styles.pillText, { color: c.success }]}>{off}% off</Text>
          </View>
        </View>
      ) : null}
      <View style={[styles.price, !full && styles.alone]}>
        <Text style={[styles.amount, { color: c.foreground }]}>{now}</Text>
        <Text style={[styles.once, { color: c.fgMuted }]}>once</Text>
      </View>
      <Text style={[styles.line, { color: c.fgMuted }]}>
        {off > 0 ? (
          <>
            Get it at the <Text style={[styles.launch, { color: c.brand }]}>launch price</Text>, before it goes up.{' '}
          </>
        ) : null}
        Pay once, yours for good.
      </Text>
      <View style={[styles.perks, { borderTopColor: c.brandEdge }]}>
        {PERKS.map((perk) => (
          <View key={perk} style={styles.perk}>
            <Icon ios="checkmark" md="check" size={14} color={c.brand} />
            <Text style={[styles.perkText, { color: c.foreground }]}>{perk}</Text>
          </View>
        ))}
      </View>
    </View>
  )
}

export function PlanBuy({ busy, run }: PlanState) {
  return (
    <Button
      variant="brand"
      label="Get Self-host"
      icon={<Icon ios="crown.fill" md="workspace_premium" size={15} color={ON_BRAND_BUTTON} />}
      loading={busy === 'buy'}
      disabled={!!busy}
      onPress={() => void run('buy')}
    />
  )
}

/** The other ways to it, and what's agreed to. */
export function PlanMore({ busy, run }: PlanState) {
  const c = useColors()
  return (
    <>
      <View style={styles.ways}>
        <Button
          small
          label="Use a coupon code"
          variant="ghost"
          loading={busy === 'redeem'}
          disabled={!!busy}
          onPress={() => void run('redeem')}
        />
        <Button
          small
          label="Restore purchase"
          variant="ghost"
          loading={busy === 'restore'}
          disabled={!!busy}
          onPress={() => void run('restore')}
        />
      </View>
      <Text style={[styles.legal, { color: c.fgSubtle }]}>
        <Text accessibilityRole="link" style={styles.link} onPress={() => openPage(TERMS_URL)}>
          Terms
        </Text>
        {'  ·  '}
        <Text accessibilityRole="link" style={styles.link} onPress={() => openPage(PRIVACY_URL)}>
          Privacy Policy
        </Text>
      </Text>
    </>
  )
}

const styles = StyleSheet.create({
  card: { borderRadius: 20, borderCurve: 'continuous', borderWidth: 1, padding: 20 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flex: 1, fontSize: 18, fontWeight: '600', letterSpacing: -0.3 },
  pill: { height: 24, justifyContent: 'center', borderRadius: 12, paddingHorizontal: 10 },
  pillText: { fontSize: 12.5, fontWeight: '600' },
  was: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 16 },
  price: { flexDirection: 'row', alignItems: 'baseline', gap: 7, marginTop: 2 },
  alone: { marginTop: 14 },
  full: { fontSize: 19, fontWeight: '500', textDecorationLine: 'line-through' },
  amount: { fontSize: 42, lineHeight: 50, fontWeight: '700', letterSpacing: -1.3 },
  once: { fontSize: 15 },
  line: { fontSize: 14, lineHeight: 20, marginTop: 4 },
  launch: { fontWeight: '500' },
  perks: { gap: 12, borderTopWidth: StyleSheet.hairlineWidth, marginTop: 18, paddingTop: 18 },
  perk: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  perkText: { flexShrink: 1, fontSize: 15 },
  ways: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  legal: { fontSize: 12.5, textAlign: 'center' },
  link: { fontSize: 12.5, textDecorationLine: 'underline' },
})
