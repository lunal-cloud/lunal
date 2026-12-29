// Cursor click (cursor-click) — Jiggicons, https://jiggicons.com
// Part of the paid Jiggicons set: licensed to the key holder, not for redistribution.
import type { JiggiconData } from 'jiggicons'
const cursorClick: JiggiconData = {
  v: 1,
  id: 'cursor-click',
  name: 'Cursor click',
  category: 'Interface',
  svg: {
    outline: {
      markup:
        '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g data-rig-layer="2" style="transform-box:view-box;transform-origin:37.5% 16.25%"><path d="M9 5L9 2.75"/></g><g data-rig-layer="3" style="transform-box:view-box;transform-origin:16.25% 37.5%"><path d="M5 9L2.75 9"/></g><g data-rig-layer="1" style="transform-box:view-box;transform-origin:22.5% 22.5%"><path d="M6.17 6.17L4.58 4.58"/></g><g data-rig-layer="4" style="transform-box:view-box;transform-origin:52.5% 22.5%"><path d="M11.83 6.17L13.42 4.58"/></g><g data-rig-layer="5" style="transform-box:view-box;transform-origin:22.5% 52.5%"><path d="M6.17 11.83L4.58 13.42"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:37.08% 37.08%"><path d="M8.85 9.75A0.7 0.7 0 0 1 9.75 8.85L20.16 12.71A0.98 0.98 0 0 1 20.2 14.53L16.47 16.09A0.7 0.7 0 0 0 16.09 16.47L14.53 20.2A0.98 0.98 0 0 1 12.71 20.16Z"/></g></g>',
      mass: [
        [14.12, 14.12, 96.81],
        [5.38, 5.37, 5.13],
        [9, 3.87, 5.14],
        [3.87, 9, 5.14],
        [12.63, 5.38, 5.13],
        [5.38, 12.63, 5.13],
      ],
    },
  },
  motion: {
    ms: 1000,
    sound: [
      { m: 'plastic', t: 0.16, v: 1, p: 1.15 },
      { m: 'blip', t: 0.24, v: 0.3, p: 1.3 },
    ],
    outline: [
      [
        -1,
        8.9,
        8.9,
        {
          x: {
            push: [
              [0.8, 0, 0.1],
              [-0.9, 0.08, 0.2],
            ],
            spring: [8, 0.5],
          },
          y: {
            push: [
              [0.8, 0, 0.1],
              [-0.9, 0.08, 0.2],
            ],
            spring: [8, 0.5],
          },
          s: { push: [[-0.14, 0.14, 0.26]], spring: [10, 0.45] },
        },
      ],
      [
        -1,
        5.4,
        5.4,
        {
          x: { push: [[-0.85, 0.14, 0.34]], spring: [8, 0.45] },
          y: { push: [[-0.85, 0.14, 0.34]], spring: [8, 0.45] },
          s: { push: [[0.3, 0.14, 0.32]], spring: [8, 0.45] },
        },
      ],
      [-1, 9, 3.9, { y: { push: [[-1.2, 0.16, 0.36]], spring: [8, 0.45] }, s: { push: [[0.3, 0.16, 0.34]], spring: [8, 0.45] } }],
      [-1, 3.9, 9, { x: { push: [[-1.2, 0.16, 0.36]], spring: [8, 0.45] }, s: { push: [[0.3, 0.16, 0.34]], spring: [8, 0.45] } }],
      [
        -1,
        12.6,
        5.4,
        {
          x: { push: [[0.85, 0.19, 0.39]], spring: [8, 0.45] },
          y: { push: [[-0.85, 0.19, 0.39]], spring: [8, 0.45] },
          s: { push: [[0.3, 0.19, 0.37]], spring: [8, 0.45] },
        },
      ],
      [
        -1,
        5.4,
        12.6,
        {
          x: { push: [[-0.85, 0.19, 0.39]], spring: [8, 0.45] },
          y: { push: [[0.85, 0.19, 0.39]], spring: [8, 0.45] },
          s: { push: [[0.3, 0.19, 0.37]], spring: [8, 0.45] },
        },
      ],
    ],
    dir: [-1, -1],
  },
}
export default cursorClick
