// Keyboard (keyboard) — Jiggicons, https://jiggicons.com
// Part of the paid Jiggicons set: licensed to the key holder, not for redistribution.
import type { JiggiconData } from 'jiggicons'
const keyboard: JiggiconData = {
  v: 1,
  id: 'keyboard',
  name: 'Keyboard',
  category: 'Technology',
  svg: {
    outline: {
      markup:
        '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><path d="M5.75 5.25L18.25 5.25A3 3 0 0 1 21.25 8.25L21.25 15.75A3 3 0 0 1 18.25 18.75L5.75 18.75A3 3 0 0 1 2.75 15.75L2.75 8.25A3 3 0 0 1 5.75 5.25Z"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><g data-rig-layer="1" style="transform-box:view-box;transform-origin:28.13% 37.5%"><path d="M5.75 9A1 1 0 0 1 7.75 9A1 1 0 0 1 5.75 9Z" fill="currentColor" stroke="none"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><path d="M9.25 9A1 1 0 0 1 11.25 9A1 1 0 0 1 9.25 9Z" fill="currentColor" stroke="none"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><path d="M12.75 9A1 1 0 0 1 14.75 9A1 1 0 0 1 12.75 9Z" fill="currentColor" stroke="none"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><g data-rig-layer="3" style="transform-box:view-box;transform-origin:71.88% 37.5%"><path d="M16.25 9A1 1 0 0 1 18.25 9A1 1 0 0 1 16.25 9Z" fill="currentColor" stroke="none"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><path d="M5.75 12.25A1 1 0 0 1 7.75 12.25A1 1 0 0 1 5.75 12.25Z" fill="currentColor" stroke="none"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><g data-rig-layer="4" style="transform-box:view-box;transform-origin:42.71% 51.04%"><path d="M9.25 12.25A1 1 0 0 1 11.25 12.25A1 1 0 0 1 9.25 12.25Z" fill="currentColor" stroke="none"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><g data-rig-layer="2" style="transform-box:view-box;transform-origin:57.29% 51.04%"><path d="M12.75 12.25A1 1 0 0 1 14.75 12.25A1 1 0 0 1 12.75 12.25Z" fill="currentColor" stroke="none"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><path d="M16.25 12.25A1 1 0 0 1 18.25 12.25A1 1 0 0 1 16.25 12.25Z" fill="currentColor" stroke="none"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 81.25%"><g data-rig-layer="5" style="transform-box:view-box;transform-origin:50% 63.54%"><path d="M8.5 15.25L15.5 15.25"/></g></g></g>',
      mass: [
        [12, 11.94, 300.45],
        [6.75, 9, 3.13],
        [13.75, 12.25, 3.13],
        [17.25, 9, 3.13],
        [10.25, 12.25, 3.13],
        [12, 15.25, 12.26],
      ],
    },
  },
  motion: {
    ms: 1000,
    sound: [
      { m: 'plastic', t: 0.07, v: 0.45, p: 1.35 },
      { m: 'plastic', t: 0.16, v: 0.45, p: 1.42 },
      { m: 'plastic', t: 0.25, v: 0.45, p: 1.3 },
      { m: 'plastic', t: 0.46, v: 0.9, p: 1.05 },
    ],
    outline: [
      [
        -1,
        12,
        19.5,
        {
          y: {
            push: [
              [0.3, 0.03, 0.11],
              [0.3, 0.12, 0.2],
              [0.3, 0.21, 0.29],
              [0.3, 0.3, 0.38],
              [0.6, 0.41, 0.51],
            ],
            spring: [11, 0.55],
          },
          r: {
            push: [
              [-1.6, 0.03, 0.11],
              [1.6, 0.12, 0.2],
              [1.6, 0.21, 0.29],
              [-1.6, 0.3, 0.38],
            ],
            spring: [10, 0.5],
          },
          sq: { push: [[0.045, 0.42, 0.52]], spring: [9, 0.45] },
        },
      ],
      [0, 6.75, 9, { y: { push: [[0.5, 0.03, 0.11]], spring: [12, 0.55] }, s: { push: [[-0.5, 0.03, 0.11]], spring: [12, 0.5] } }],
      [0, 13.75, 12.25, { y: { push: [[0.5, 0.12, 0.2]], spring: [12, 0.55] }, s: { push: [[-0.5, 0.12, 0.2]], spring: [12, 0.5] } }],
      [0, 17.25, 9, { y: { push: [[0.5, 0.21, 0.29]], spring: [12, 0.55] }, s: { push: [[-0.5, 0.21, 0.29]], spring: [12, 0.5] } }],
      [0, 10.25, 12.25, { y: { push: [[0.5, 0.3, 0.38]], spring: [12, 0.55] }, s: { push: [[-0.5, 0.3, 0.38]], spring: [12, 0.5] } }],
      [0, 12, 15.25, { y: { push: [[0.55, 0.41, 0.5]], spring: [11, 0.55] }, sq: { push: [[0.1, 0.41, 0.5]], spring: [11, 0.5] } }],
    ],
  },
}
export default keyboard
