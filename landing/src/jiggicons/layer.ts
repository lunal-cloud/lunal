// Layer (layer) — Jiggicons, https://jiggicons.com
// Part of the paid Jiggicons set: licensed to the key holder, not for redistribution.
import type { JiggiconData } from 'jiggicons'
const layer: JiggiconData = {
  v: 1,
  id: 'layer',
  name: 'Layer',
  category: 'Art & design',
  svg: {
    outline: {
      markup:
        '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g data-rig-layer="3" style="transform-box:view-box;transform-origin:50% 86.46%"><path d="M2.75 16L11.31 20.4A1.5 1.5 0 0 0 12.69 20.4L21.25 16"/></g><g data-rig-layer="2" style="transform-box:view-box;transform-origin:50% 69.79%"><path d="M2.75 12L11.31 16.4A1.5 1.5 0 0 0 12.69 16.4L21.25 12"/></g><g data-rig-layer="1" style="transform-box:view-box;transform-origin:50% 53.13%"><path d="M11.31 3.6A1.5 1.5 0 0 1 12.69 3.6L18.65 6.67A1.5 1.5 0 0 1 18.65 9.33L12.69 12.4A1.5 1.5 0 0 1 11.31 12.4L5.35 9.33A1.5 1.5 0 0 1 5.35 6.67Z"/></g></g>',
      mass: [
        [12, 12, 0],
        [12, 8, 112.83],
        [12, 14.23, 32.78],
        [12, 18.23, 32.78],
      ],
    },
  },
  motion: {
    ms: 1000,
    sound: [{ m: 'paper', t: 0.21, v: 0.9 }],
    outline: [
      [-1, 12, 20.75, {}],
      [
        -1,
        12,
        12.75,
        {
          y: {
            push: [
              [-2.2, 0, 0.18],
              [0.6, 0.18, 0.28],
            ],
            spring: [7, 0.5],
          },
        },
      ],
      [-1, 12, 16.75, { y: { push: [[0.75, 0.17, 0.29]], spring: [8, 0.45] } }],
      [-1, 12, 20.75, { y: { push: [[0.5, 0.21, 0.33]], spring: [8, 0.45] } }],
    ],
    dir: [0, 1],
  },
}
export default layer
