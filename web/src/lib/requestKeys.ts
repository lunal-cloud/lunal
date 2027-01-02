import type { UserRequest } from '@lunal/shared'

/*
 * Answering what the agent asks from the keyboard. A key is only an answer
 * when it's plainly meant as one: the card is on screen, and the person is at
 * the chat, not pressing Enter for something else. An approval nobody meant
 * to give is worse than a key that did nothing.
 */

/** A card that just appeared isn't answered by a key already on its way down. */
const SETTLE_MS = 400

const CHAT = '[data-shortcut-area="chat"]'
/** What Enter presses by itself when it has focus. */
const CONTROL = 'button, a[href], summary, select, input, textarea, [role="button"], [role="menuitem"], [role="option"], [role="tab"]'

/**
 * Whether the last click or tap was in a chat: with nothing focused, it says
 * where the person is. Read as it happens, since what was pressed may be gone
 * after (the Allow of the card before this one).
 */
let pressedInChat = true
if (typeof window !== 'undefined')
  window.addEventListener('pointerdown', (event) => (pressedInChat = event.target instanceof Element && !!event.target.closest(CHAT)), true)

/** Whether the card can be seen: not in a part that's hidden or covered (a full screen panel, a dialog). */
const onScreen = (card: Element) => {
  if (card.closest('[inert]')) return false
  const { left, top, width, height } = card.getBoundingClientRect()
  if (!width || !height) return false
  const there = document.elementFromPoint(left + width / 2, top + height / 2)
  return !!there && card.contains(there)
}

/** Whether a key pressed now is for the card: the person is in its chat, and can see it. */
export const isForCard = (event: KeyboardEvent, card: Element, shownAt: number) => {
  if (Date.now() - shownAt < SETTLE_MS) return false
  const { target } = event
  const focused = target instanceof Element && target !== document.body && target !== document.documentElement
  const atChat = focused ? (card.closest(CHAT) ?? card).contains(target) : pressedInChat
  return atChat && onScreen(card)
}

/** What the focused element does with keys itself. */
export const focusOf = (target: EventTarget | null) => {
  const element = target instanceof HTMLElement ? target : null
  const field = element?.matches('input, textarea, select') && !(element as HTMLInputElement).disabled
  return { typing: !!element && (element.isContentEditable || !!field), control: !!element?.closest(CONTROL) }
}

type Key = Pick<KeyboardEvent, 'key' | 'repeat' | 'defaultPrevented' | 'isComposing' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>

/** What a key answers the request with: a permission's decision, or the option it picks. Null for a key that isn't an answer. */
export const answerFor = (
  key: Key,
  request: UserRequest,
  { typing, control }: { typing: boolean; control: boolean },
): 'allow' | 'deny' | { option: string } | null => {
  if (key.defaultPrevented || key.repeat || key.isComposing || typing) return null
  if (key.metaKey || key.ctrlKey || key.altKey || key.shiftKey) return null
  if (request.kind === 'permission') {
    // On a button, Enter is that button's: Deny denies.
    if (key.key === 'Enter') return control ? null : 'allow'
    return key.key === 'Escape' ? 'deny' : null
  }
  if (request.kind !== 'choice' || !/^[1-9]$/.test(key.key)) return null
  const option = request.options[Number(key.key) - 1]
  return option ? { option: option.id } : null
}
