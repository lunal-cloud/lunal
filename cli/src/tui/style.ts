/*
 * Lunal's colors in a terminal. Text keeps the terminal's own color, so it
 * reads on any theme; the pink, and the washes behind rows, are Lunal's.
 */

const on = !process.env.NO_COLOR
const truecolor =
  /truecolor|24bit/i.test(process.env.COLORTERM ?? '') || /iTerm|WezTerm|ghostty|vscode|Hyper/i.test(process.env.TERM_PROGRAM ?? '')

/** A style that ends itself, and starts again after a style inside it ends. */
const style = (open: () => string) => (text: string) => {
  if (!on || !text) return text
  const code = `\x1b[${open()}m`
  return `${code}${text.replaceAll('\x1b[0m', `\x1b[0m${code}`)}\x1b[0m`
}
const color = (rgb: string, fallback: number, ground = false) => `${ground ? 48 : 38};${truecolor ? `2;${rgb}` : `5;${fallback}`}`

let light = false
/** What the terminal said its background is (OSC 11: "rgb:ffff/ffff/ffff"). True if that changed anything. */
export const setBackground = (answer: string) => {
  const [r = 0, g = 0, b = 0] = (answer.match(/[0-9a-f]{2,4}/gi) ?? []).map((part) => parseInt(part.slice(0, 2), 16))
  const was = light
  light = 0.299 * r + 0.587 * g + 0.114 * b > 128
  return light !== was
}
const COLORFGBG = /;(\d+)$/.exec(process.env.COLORFGBG ?? '')?.[1]
if (COLORFGBG === '7' || COLORFGBG === '15') light = true

export const bold = style(() => '1')
export const dim = style(() => '2')
export const italic = style(() => '3')
export const underline = style(() => '4')
export const inverse = style(() => '7')
export const strike = style(() => '9')
export const pink = style(() => (light ? color('201;44;105', 161) : color('240;98;146', 204)))
export const green = style(() => (light ? color('22;128;61', 28) : color('74;191;122', 77)))
export const red = style(() => (light ? color('200;40;40', 160) : color('240;100;100', 203)))
export const yellow = style(() => (light ? color('161;98;7', 130) : color('226;178;86', 179)))
export const blue = style(() => (light ? color('37;99;200', 26) : color('110;168;254', 75)))
export const purple = style(() => (light ? color('126;58;190', 91) : color('190;150;250', 141)))
/** Behind the selected row. */
export const selected = style(() => (light ? color('226;226;230', 254, true) : color('50;50;56', 237, true)))
/** Behind a message of yours, or a field. */
export const wash = style(() => (light ? color('240;240;243', 255, true) : color('34;34;38', 235, true)))
export const addedRow = style(() => (light ? color('222;246;229', 194, true) : color('22;48;32', 22, true)))
export const removedRow = style(() => (light ? color('252;228;228', 224, true) : color('62;28;32', 52, true)))

export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
export const spin = () => pink(SPINNER[Math.floor(Date.now() / 90) % SPINNER.length]!)
