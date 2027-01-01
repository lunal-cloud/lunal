// Document edit (document-edit) — Jiggicons, https://jiggicons.com
// Part of the paid Jiggicons set: licensed to the key holder, not for redistribution.
import type { JiggiconData } from 'jiggicons'
const documentEdit: JiggiconData = {
  v: 1,
  id: 'document-edit',
  name: 'Document edit',
  category: 'Files & office',
  svg: {
    outline: {
      markup:
        '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 89.58%"><path d="M4.55 4.66Q4.5 4.95 4.5 5.25L4.5 18.75A3.24 3.24 0 0 0 7.75 22L14.92 22A2.39 2.39 0 0 1 14.05 20.61Q14.04 20.55 14.03 20.5L7.75 20.5A1.74 1.74 0 0 1 6 18.75L6 5.25A1.74 1.74 0 0 1 7.75 3.5L13.34 3.5A0.25 0.25 0 0 1 13.51 3.57L17.93 7.99A0.25 0.25 0 0 1 18 8.16L18 13.92Q18.19 13.79 18.41 13.7Q18.93 13.47 19.5 13.47L19.5 8.16A1.73 1.73 0 0 0 18.99 6.93L14.57 2.51A1.73 1.73 0 0 0 13.34 2L7.75 2A3.24 3.24 0 0 0 4.55 4.66Z" fill="currentColor" stroke="none" fill-rule="evenodd"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 89.58%"><g data-rig-layer="1" style="transform-box:view-box;transform-origin:67.71% 21.88%"><path d="M13.75 2.75L13.75 6.25A1.5 1.5 0 0 0 15.25 7.75L18.75 7.75"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 89.58%"><g data-rig-layer="2" style="transform-box:view-box;transform-origin:71.88% 71.88%"><path d="M18.96 15.7A0.8 0.8 0 0 1 20.09 15.7L20.8 16.41A0.8 0.8 0 0 1 20.8 17.54L18.73 19.6A0.4 0.4 0 0 1 18.59 19.69L16.54 20.48A0.4 0.4 0 0 1 16.02 19.96L16.81 17.91A0.4 0.4 0 0 1 16.9 17.77Z"/></g></g></g>',
      mass: [
        [11.75, 12.36, 278.27],
        [15.23, 6.27, 15.8],
        [18.49, 18.01, 26.22],
      ],
    },
  },
  motion: {
    ms: 1100,
    sound: [
      { m: 'paper', t: 0.28, v: 0.6, p: 0.95 },
      { m: 'paper', t: 0.4, v: 0.4, p: 1.28 },
      { m: 'paper', t: 0.5, v: 0.4, p: 1.32 },
      { m: 'paper', t: 0.6, v: 0.3, p: 1.28 },
    ],
    outline: [
      [
        -1,
        12,
        21.5,
        {
          y: { push: [[-0.95, 0.02, 0.26]], spring: [6.4, 0.6] },
          r: {
            push: [
              [-1.3, 0.02, 0.16],
              [0.8, 0.17, 0.3],
            ],
            spring: [5.5, 0.4],
          },
          sq: {
            push: [
              [-0.025, 0.02, 0.16],
              [0.05, 0.21, 0.33],
            ],
            spring: [6.8, 0.42],
          },
        },
      ],
      [0, 16.25, 5.25, { s: { push: [[0.1, 0.22, 0.36]], spring: [7, 0.5] } }],
      [
        0,
        17.25,
        17.25,
        {
          x: {
            push: [
              [0.5, 0.3, 0.4],
              [-0.4, 0.4, 0.5],
              [0.5, 0.5, 0.6],
              [-0.2, 0.6, 0.7],
            ],
            spring: [10, 0.45],
          },
          y: {
            push: [
              [-0.35, 0.3, 0.38],
              [0.35, 0.38, 0.46],
              [-0.35, 0.46, 0.54],
              [0.3, 0.54, 0.62],
            ],
            spring: [10, 0.45],
          },
          r: {
            push: [
              [-18, 0.3, 0.44],
              [14, 0.44, 0.6],
              [-6, 0.6, 0.72],
            ],
            spring: [8, 0.45],
          },
        },
      ],
    ],
  },
}
export default documentEdit
