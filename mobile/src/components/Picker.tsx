import { Redirect, router } from 'expo-router'
import { type ReactNode, useEffect, useId, useState, useSyncExternalStore } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import BottomSheet, { SHEET_GAP, SheetList, useSheet } from '@/components/BottomSheet'
import Icon from '@/components/Icon'
import { Text, TextInput } from '@/components/Text'
import { haptics } from '@/lib/feedback'
import { monoFont, noFocusRing, ROW_HEIGHT, useColors } from '@/lib/theme'

/*
 * Pickers (Harness, Model, Environment, Branch…): a bottom sheet over the screen,
 * app/picker.tsx. A menu has one page, or several behind a first page that lists
 * them with what's picked, as web's nested menu. The screen that opens it keeps
 * publishing its menu while it's open, so what's in the sheet is always current
 * (a model list that just loaded, the efforts of the model just picked).
 */

export interface Choice {
  id: string
  label: string
  icon?: ReactNode
  /** At the right: "Add key", "default". */
  hint?: string
  hintColor?: string
  /** A line under the label. */
  detail?: string
  /** A heading above it. */
  section?: string
  disabled?: boolean
}

export interface PickerPage {
  key: string
  label: string
  /** What's picked, on the first page. */
  value?: string
  icon?: ReactNode
  choices: Choice[]
  selected?: string
  /** What it gives back runs once the sheet has closed (to open another screen). */
  onPick: (id: string) => void | (() => void)
  /** The page a pick leads to instead of closing (Model → Effort), when the menu has it. */
  next?: string
  disabled?: boolean
  mono?: boolean
  /** Rows under the choices: "New environment", "New branch…". */
  actions?: { label: string; icon: ReactNode; onPress: () => void }[]
  /** Under the list: "Finding this account's models…". */
  note?: string
}

export interface PickerMenu {
  title: string
  pages: PickerPage[]
  /** The sheet's, as BottomSheet takes it. As tall as its choices without it. */
  height?: number
}

type Open = PickerMenu & { owner: string; start: string | null; opening: number }

let current: Open | null = null
let openings = 0
const listeners = new Set<() => void>()
const publish = (next: Open | null) => {
  current = next
  for (const listener of listeners) listener()
}

const ROW = ROW_HEIGHT + 6
const SEARCH_PAST = 8

/** Gives a function that opens the menu, on its first page or on the page named. */
export function usePicker(menu: PickerMenu) {
  const owner = useId()
  // Open: what it shows follows the screen. After every render, as the menu is made anew in each.
  useEffect(() => {
    if (current?.owner === owner) publish({ ...menu, owner, start: current.start, opening: current.opening })
  })
  return (start?: string) => {
    publish({ ...menu, owner, start: start ?? (menu.pages.length === 1 ? menu.pages[0]!.key : null), opening: ++openings })
    router.navigate('/picker')
  }
}

/** The sheet, on the page it's at. */
export function PickerSheet() {
  const menu = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current,
    () => null,
  )
  const [at, setAt] = useState(menu?.start ?? null)
  // Not the menu of a sheet opened since.
  const [opening] = useState(menu?.opening)
  useEffect(
    () => () => {
      if (current?.opening === opening) publish(null)
    },
    [opening],
  )
  // Its address opened by hand, with nothing to pick.
  if (!menu) return <Redirect href="/" />

  const page = at === null ? undefined : menu.pages.find((p) => p.key === at)
  return (
    <BottomSheet
      title={page?.label ?? menu.title}
      height={menu.height}
      onBack={page && menu.start === null ? () => setAt(null) : undefined}
    >
      {page ? (
        <Choices key={page.key} page={page} onNext={menu.pages.some((p) => p.key === page.next) ? () => setAt(page.next!) : undefined} />
      ) : (
        <Contents menu={menu} onOpen={setAt} />
      )}
    </BottomSheet>
  )
}

/** The first page of a menu with several: each setting and what it's on. */
function Contents({ menu, onOpen }: { menu: PickerMenu; onOpen: (key: string) => void }) {
  const c = useColors()
  return (
    <View style={styles.rows}>
      {menu.pages.map((page) => (
        <Pressable
          key={page.key}
          accessibilityRole="button"
          accessibilityState={{ disabled: !!page.disabled }}
          disabled={page.disabled}
          onPress={() => onOpen(page.key)}
          style={({ pressed }) => [styles.row, page.disabled && { opacity: 0.55 }, pressed && { backgroundColor: c.washStrong }]}
        >
          <Text style={[styles.label, { color: c.foreground }]}>{page.label}</Text>
          <View style={styles.value}>
            {page.icon}
            <Text numberOfLines={1} style={[styles.hint, styles.valueText, { color: c.fgSubtle }]}>
              {page.value ?? ''}
            </Text>
          </View>
          <Icon ios="chevron.right" md="chevron_right" size={13} color={c.fgFaint} />
        </Pressable>
      ))}
    </View>
  )
}

function Choices({ page, onNext }: { page: PickerPage; onNext?: () => void }) {
  const c = useColors()
  const { close } = useSheet()
  const [search, setSearch] = useState('')
  /** How tall all of them are: the sheet stays that tall while a search leaves fewer. */
  const [all, setAll] = useState(0)
  const query = search.trim().toLowerCase()
  const shown = query
    ? page.choices.filter((choice) => `${choice.label} ${choice.detail ?? ''} ${choice.id}`.toLowerCase().includes(query))
    : page.choices
  const pick = (id: string) => {
    if (id !== page.selected) haptics.select()
    const after = page.onPick(id)
    if (!after && onNext) onNext()
    else close(after || undefined)
  }

  return (
    <>
      {page.choices.length > SEARCH_PAST && (
        <View style={[styles.search, { backgroundColor: c.wash, borderColor: c.border }]}>
          <Icon ios="magnifyingglass" md="search" size={16} color={c.fgSubtle} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search"
            placeholderTextColor={c.fgFaint}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            accessibilityLabel={`Search ${page.label.toLowerCase()}`}
            style={[styles.searchInput, { color: c.foreground }]}
          />
        </View>
      )}
      <SheetList
        data={shown}
        keyExtractor={(choice) => choice.id}
        initialNumToRender={20}
        ItemSeparatorComponent={Gap}
        style={query ? { height: all } : undefined}
        onContentSizeChange={(_, height) => {
          if (!query) setAll(height)
        }}
        renderItem={({ item }) => (
          <ChoiceRow
            choice={item}
            checked={item.id === page.selected}
            mono={page.mono}
            heading={query ? undefined : item.section}
            onPress={() => pick(item.id)}
          />
        )}
        ListEmptyComponent={
          query ? <Text style={[styles.note, { color: c.fgSubtle }]}>Nothing matches “{search.trim()}”.</Text> : undefined
        }
        ListFooterComponent={
          <>
            {page.note ? <Text style={[styles.note, { color: c.fgSubtle }]}>{page.note}</Text> : null}
            {page.actions?.length ? <View style={[styles.line, { backgroundColor: c.border }]} /> : null}
            {page.actions?.length ? (
              <View style={styles.rows}>
                {page.actions.map((action) => (
                  <Pressable
                    key={action.label}
                    accessibilityRole="button"
                    onPress={() => close(action.onPress)}
                    style={({ pressed }) => [styles.row, pressed && { backgroundColor: c.washStrong }]}
                  >
                    {action.icon}
                    <Text style={[styles.label, { color: c.foreground }]}>{action.label}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </>
        }
      />
    </>
  )
}

const Gap = () => <View style={styles.gap} />

function ChoiceRow({
  choice,
  checked,
  mono,
  heading,
  onPress,
}: {
  choice: Choice
  checked: boolean
  mono?: boolean
  heading?: string
  onPress: () => void
}) {
  const c = useColors()
  return (
    <>
      {heading ? <Text style={[styles.heading, { color: c.fgSubtle }]}>{heading}</Text> : null}
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked, disabled: !!choice.disabled }}
        disabled={choice.disabled}
        onPress={onPress}
        style={({ pressed }) => [styles.row, checked && { backgroundColor: c.wash }, pressed && { backgroundColor: c.washStrong }]}
      >
        <View style={[styles.rowBody, choice.disabled && { opacity: 0.55 }]}>
          {choice.icon}
          <View style={styles.rowText}>
            <Text numberOfLines={1} style={[styles.label, mono && styles.mono, { color: c.foreground }]}>
              {choice.label}
            </Text>
            {choice.detail ? (
              <Text numberOfLines={1} style={[styles.detail, { color: c.fgSubtle }]}>
                {choice.detail}
              </Text>
            ) : null}
          </View>
          {choice.hint ? (
            <Text numberOfLines={1} style={[styles.hint, { color: choice.hintColor ?? c.fgSubtle }]}>
              {choice.hint}
            </Text>
          ) : null}
        </View>
        {/* A row with a hint keeps the check's room, so the hints line up. */}
        {checked || choice.hint ? (
          <View style={styles.check}>{checked && <Icon ios="checkmark" md="check" size={16} color={c.foreground} />}</View>
        ) : null}
      </Pressable>
    </>
  )
}

const styles = StyleSheet.create({
  search: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    marginHorizontal: 8,
    marginTop: 12,
    marginBottom: 8,
  },
  searchInput: { flex: 1, height: 44, fontSize: 16, padding: 0, ...noFocusRing },
  heading: { fontSize: 12.5, fontWeight: '600', paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 },
  rows: { gap: SHEET_GAP },
  gap: { height: SHEET_GAP },
  check: { width: 18, alignItems: 'center' },
  row: { minHeight: ROW, flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 10, paddingHorizontal: 12 },
  rowBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowText: { flex: 1, gap: 1, paddingVertical: 6 },
  label: { fontSize: 15.5 },
  mono: { fontFamily: monoFont, fontSize: 14 },
  detail: { fontSize: 12.5 },
  hint: { fontSize: 13, flexShrink: 1, maxWidth: 170 },
  value: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 7 },
  valueText: { fontSize: 14.5, maxWidth: undefined },
  note: { fontSize: 13, paddingHorizontal: 12, paddingVertical: 12 },
  line: { height: StyleSheet.hairlineWidth, marginHorizontal: 12, marginVertical: 6 },
})
