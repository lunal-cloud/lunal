// Document text (document-text) — Jiggicons, https://jiggicons.com
// Part of the paid Jiggicons set: licensed to the key holder, not for redistribution.
import type { JiggiconData } from 'jiggicons'
const documentText: JiggiconData = {
  v: 1,
  id: 'document-text',
  name: 'Document text',
  category: 'Files & office',
  svg: {
    outline: {
      markup:
        '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 89.58%"><path d="M5.25 5.25A2.5 2.5 0 0 1 7.75 2.75L13.34 2.75A1 1 0 0 1 14.04 3.04L18.46 7.46A1 1 0 0 1 18.75 8.16L18.75 18.75A2.5 2.5 0 0 1 16.25 21.25L7.75 21.25A2.5 2.5 0 0 1 5.25 18.75Z"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 89.58%"><g data-rig-layer="1" style="transform-box:view-box;transform-origin:67.71% 21.88%"><path d="M13.75 2.75L13.75 6.25A1.5 1.5 0 0 0 15.25 7.75L18.75 7.75"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 89.58%"><g data-rig-layer="2" style="transform-box:view-box;transform-origin:36.46% 44.79%"><path d="M8.75 10.75L15.25 10.75"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 89.58%"><g data-rig-layer="3" style="transform-box:view-box;transform-origin:36.46% 59.38%"><path d="M8.75 14.25L15.25 14.25"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 89.58%"><g data-rig-layer="4" style="transform-box:view-box;transform-origin:36.46% 73.96%"><path d="M8.75 17.75L12.75 17.75"/></g></g></g>',
      mass: [
        [11.75, 12.36, 278.27],
        [15.23, 6.27, 15.8],
        [12, 10.75, 11.51],
        [12, 14.25, 11.51],
        [10.75, 17.75, 7.76],
      ],
    },
  },
  motion: {
    ms: 1100,
    sound: [
      { m: 'paper', t: 0.28, v: 1, p: 0.95 },
      { m: 'paper', t: 0.44, v: 0.3, p: 1.2 },
    ],
    outline: [
      [
        -1,
        12,
        21.5,
        {
          y: { push: [[-1.52, 0.02, 0.26]], spring: [6.4, 0.6] },
          r: {
            push: [
              [-2.08, 0.02, 0.16],
              [1.28, 0.17, 0.3],
            ],
            spring: [5.5, 0.4],
          },
          sq: {
            push: [
              [-0.04, 0.02, 0.16],
              [0.08, 0.21, 0.33],
            ],
            spring: [6.8, 0.42],
          },
        },
      ],
      [0, 16.25, 5.25, { s: { push: [[0.14, 0.22, 0.36]], spring: [7, 0.5] } }],
      [0, 8.75, 10.75, { x: { push: [[1.2, 0.26, 0.42]], spring: [8, 0.5] } }],
      [0, 8.75, 14.25, { x: { push: [[1.2, 0.305, 0.465]], spring: [8, 0.5] } }],
      [0, 8.75, 17.75, { x: { push: [[1.2, 0.35, 0.51]], spring: [8, 0.5] } }],
    ],
    dir: [0, 1],
  },
}
export default documentText
