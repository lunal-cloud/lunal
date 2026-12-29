// Open (open) — Jiggicons, https://jiggicons.com
// Part of the paid Jiggicons set: licensed to the key holder, not for redistribution.
import type { JiggiconData } from 'jiggicons'
const open: JiggiconData = {
  v: 1,
  id: 'open',
  name: 'Open',
  category: 'Interface',
  svg: {
    outline: {
      markup:
        '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g data-rig-layer="1" style="transform-box:view-box;transform-origin:46.88% 53.13%"><path d="M11 5.25L6.75 5.25A3 3 0 0 0 3.75 8.25L3.75 17.25A3 3 0 0 0 6.75 20.25L15.75 20.25A3 3 0 0 0 18.75 17.25L18.75 13"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:70.83% 29.17%"><path d="M11.25 12.75L20.25 3.75M14.75 3.75L19.65 3.75A0.6 0.6 0 0 1 20.25 4.35L20.25 9.25"/></g></g>',
      mass: [
        [16.9, 7.1, 35.94],
        [9.54, 14.46, 62.72],
      ],
    },
  },
  motion: {
    ms: 1000,
    sound: [
      { m: 'air', t: 0.14, v: 0.8, p: 1.1 },
      { m: 'tick', t: 0.3, v: 0.3, p: 1.2 },
    ],
    outline: [
      [
        -1,
        17,
        7,
        {
          x: {
            push: [
              [-0.8, 0, 0.1],
              [2.2, 0.08, 0.32],
            ],
            spring: [7, 0.5],
          },
          y: {
            push: [
              [0.8, 0, 0.1],
              [-2.2, 0.08, 0.32],
            ],
            spring: [7, 0.5],
          },
          s: { push: [[0.08, 0.1, 0.3]], spring: [7, 0.45] },
        },
      ],
      [
        -1,
        11.25,
        12.75,
        { x: { follow: [0, 'x'], gain: -0.22, spring: [6, 0.45] }, y: { follow: [0, 'y'], gain: -0.22, spring: [6, 0.45] } },
      ],
    ],
    dir: [1, -1],
  },
}
export default open
