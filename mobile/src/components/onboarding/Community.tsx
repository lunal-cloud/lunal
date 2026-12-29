import { Pressable, StyleSheet, View } from 'react-native'
import { PlaceIcon } from '@/components/BrandIcons'
import { Row, Section, Tile } from '@/components/Card'
import { DISCORD, FOLLOW, visit } from '@/lib/community'
import { useColors } from '@/lib/theme'

/** Under the star: Discord, and where else to follow Lunal. None of it is needed to finish. */
export default function Community() {
  const c = useColors()
  return (
    <View style={styles.box}>
      <Section>
        <Row
          first
          title="Join the Discord"
          line="Get help and share ideas."
          tile={
            <Tile>
              <PlaceIcon place="discord" color={c.foreground} />
            </Tile>
          }
          onPress={() => visit(DISCORD)}
        />
        <Row
          title="Follow Lunal"
          right={
            <View style={styles.places}>
              {FOLLOW.map(({ place, name, url }) => (
                <Pressable
                  key={place}
                  accessibilityRole="link"
                  accessibilityLabel={`Lunal on ${name}`}
                  hitSlop={{ top: 4, bottom: 4 }}
                  onPress={() => visit(url)}
                  style={({ pressed }) => [styles.place, pressed && { backgroundColor: c.washStrong }]}
                >
                  <PlaceIcon place={place} size={19} color={c.foreground} />
                </Pressable>
              ))}
            </View>
          }
        />
      </Section>
    </View>
  )
}

const styles = StyleSheet.create({
  box: { width: '100%', maxWidth: 480, alignSelf: 'center', paddingHorizontal: 24, paddingBottom: 8 },
  // The last mark lines up with the chevron above; each is 44 wide to touch.
  places: { flexDirection: 'row', marginRight: -13, marginVertical: -6 },
  place: { width: 44, height: 36, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
})
