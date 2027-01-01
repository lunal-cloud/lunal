import { router, Stack } from 'expo-router'
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { HeaderButton } from '@/components/AppHeader'
import EmptyState from '@/components/EmptyState'
import Icon from '@/components/Icon'
import Loader from '@/components/Loader'
import Page from '@/components/Page'
import { PlanBuy, PlanCard, PlanMore, usePlan } from '@/components/Plan'
import { STORE_NAME } from '@/lib/store'
import { useColors } from '@/lib/theme'

/** The Self-host plan, on its own. */
export default function Plan() {
  const c = useColors()
  const plan = usePlan(() => router.back())
  // The store takes a moment to answer, just after the app opens.
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), 8000)
    return () => clearTimeout(timer)
  }, [])

  return (
    <>
      <Stack.Screen
        options={{
          title: 'Self-host',
          headerLeft: () => (
            <HeaderButton label="Close" onPress={() => router.back()}>
              <Icon ios="xmark" md="close" size={17} color={c.foreground} />
            </HeaderButton>
          ),
        }}
      />
      {plan.shown ? (
        <Page>
          <PlanCard {...plan} />
          <View style={styles.actions}>
            <PlanBuy {...plan} />
            <PlanMore {...plan} />
          </View>
        </Page>
      ) : !waited ? (
        <Loader />
      ) : (
        <EmptyState
          ios="exclamationmark.circle"
          md="error"
          title="Not available now"
          line={`${STORE_NAME} can’t be reached. Try again later.`}
        />
      )}
    </>
  )
}

const styles = StyleSheet.create({ actions: { gap: 10 } })
