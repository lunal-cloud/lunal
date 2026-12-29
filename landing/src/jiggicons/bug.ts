// Bug (bug) — Jiggicons, https://jiggicons.com
import type { JiggiconData } from 'jiggicons'
const bug: JiggiconData = {
  v: 1,
  id: 'bug',
  name: 'Bug',
  category: 'Interface',
  svg: {
    outline: {
      markup:
        '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><g data-rig-layer="7" style="transform-box:view-box;transform-origin:41.67% 28.13%"><path d="M10 6.75C9.75 5 9 3.9 7.5 3.25"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><g data-rig-layer="8" style="transform-box:view-box;transform-origin:58.33% 28.13%"><path d="M14 6.75C14.25 5 15 3.9 16.5 3.25"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><g data-rig-layer="1" style="transform-box:view-box;transform-origin:30.83% 41.67%"><path d="M7.4 10L3.75 7.75"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><g data-rig-layer="2" style="transform-box:view-box;transform-origin:30.21% 58.33%"><path d="M7.25 14L3.25 14"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><g data-rig-layer="3" style="transform-box:view-box;transform-origin:31.67% 73.96%"><path d="M7.6 17.75L3.75 20"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><g data-rig-layer="4" style="transform-box:view-box;transform-origin:69.17% 41.67%"><path d="M16.6 10L20.25 7.75"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><g data-rig-layer="5" style="transform-box:view-box;transform-origin:69.79% 58.33%"><path d="M16.75 14L20.75 14"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><g data-rig-layer="6" style="transform-box:view-box;transform-origin:68.33% 73.96%"><path d="M16.4 17.75L20.25 20"/></g></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><path d="M12 6.25A4.75 4.75 0 0 1 16.75 11L16.75 16A4.75 4.75 0 0 1 12 20.75A4.75 4.75 0 0 1 7.25 16L7.25 11A4.75 4.75 0 0 1 12 6.25Z"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><path d="M7.25 11L16.75 11"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 56.25%"><path d="M12 11L12 20.75"/></g></g>',
      mass: [
        [12, 13.49, 182.43],
        [5.58, 8.88, 8.19],
        [5.25, 14, 7.76],
        [5.67, 18.88, 8.45],
        [18.43, 8.88, 8.19],
        [18.75, 14, 7.76],
        [18.33, 18.88, 8.45],
        [9.01, 4.81, 8.55],
        [14.99, 4.81, 8.55],
      ],
    },
  },
  motion: {
    ms: 1000,
    sound: [
      { m: 'tick', t: 0.06, v: 0.3, p: 1.45 },
      { m: 'tick', t: 0.14, v: 0.24, p: 1.55 },
      { m: 'tick', t: 0.22, v: 0.24, p: 1.45 },
      { m: 'tick', t: 0.3, v: 0.24, p: 1.55 },
    ],
    outline: [
      [
        -1,
        12,
        13.5,
        {
          y: {
            push: [
              [-1.1, 0, 0.11],
              [-1.1, 0.08, 0.19],
              [-1.1, 0.16, 0.27],
              [-1.1, 0.24, 0.35],
            ],
            spring: [7, 0.55],
          },
          r: {
            push: [
              [7, 0, 0.09],
              [-7, 0.08, 0.17],
              [7, 0.16, 0.25],
              [-7, 0.24, 0.33],
              [4, 0.32, 0.41],
            ],
            spring: [9, 0.4],
          },
        },
      ],
      [
        0,
        7.4,
        10,
        {
          r: {
            push: [
              [10, 0, 0.09],
              [-10, 0.08, 0.17],
              [10, 0.16, 0.25],
              [-10, 0.24, 0.33],
            ],
            spring: [10, 0.45],
          },
        },
      ],
      [
        0,
        7.25,
        14,
        {
          r: {
            push: [
              [-10, 0, 0.09],
              [10, 0.08, 0.17],
              [-10, 0.16, 0.25],
              [10, 0.24, 0.33],
            ],
            spring: [10, 0.45],
          },
        },
      ],
      [
        0,
        7.6,
        17.75,
        {
          r: {
            push: [
              [10, 0, 0.09],
              [-10, 0.08, 0.17],
              [10, 0.16, 0.25],
              [-10, 0.24, 0.33],
            ],
            spring: [10, 0.45],
          },
        },
      ],
      [
        0,
        16.6,
        10,
        {
          r: {
            push: [
              [10, 0, 0.09],
              [-10, 0.08, 0.17],
              [10, 0.16, 0.25],
              [-10, 0.24, 0.33],
            ],
            spring: [10, 0.45],
          },
        },
      ],
      [
        0,
        16.75,
        14,
        {
          r: {
            push: [
              [-10, 0, 0.09],
              [10, 0.08, 0.17],
              [-10, 0.16, 0.25],
              [10, 0.24, 0.33],
            ],
            spring: [10, 0.45],
          },
        },
      ],
      [
        0,
        16.4,
        17.75,
        {
          r: {
            push: [
              [10, 0, 0.09],
              [-10, 0.08, 0.17],
              [10, 0.16, 0.25],
              [-10, 0.24, 0.33],
            ],
            spring: [10, 0.45],
          },
        },
      ],
      [0, 10, 6.75, { r: { follow: [0, 'r'], gain: 1.6, spring: [5, 0.25], relative: true } }],
      [0, 14, 6.75, { r: { follow: [0, 'r'], gain: 1.6, spring: [4.6, 0.25], relative: true } }],
    ],
    dir: [0, -1],
  },
}
export default bug
