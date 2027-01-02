/** The text if it fits in `max`, else as much of its start as fits with ".." after it. */
export const cutText = (text: string, max: number, widthOf: (text: string) => number) => {
  if (widthOf(text) <= max) return text
  const letters = Array.from(text)
  let fits = 1
  let over = letters.length
  while (over - fits > 1) {
    const middle = (fits + over) >> 1
    if (widthOf(`${letters.slice(0, middle).join('')}..`) <= max) fits = middle
    else over = middle
  }
  return `${letters.slice(0, fits).join('').trimEnd()}..`
}
