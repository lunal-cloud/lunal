// Hat graduation (hat-graduation) — Jiggicons, https://jiggicons.com
// Part of the paid Jiggicons set: licensed to the key holder, not for redistribution.
import type { JiggiconData } from 'jiggicons'
const hatGraduation: JiggiconData = {
  v: 1,
  id: 'hat-graduation',
  name: 'Hat graduation',
  category: 'Home & objects',
  svg: {
    outline: {
      markup:
        '<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 83.33%"><path d="M6 11.91L6 16.5Q6 16.95 6.14 17.39Q6.28 17.81 6.54 18.19Q6.79 18.55 7.14 18.87Q7.47 19.18 7.89 19.44Q8.3 19.69 8.78 19.89Q9.25 20.09 9.77 20.22Q10.29 20.36 10.85 20.43A9.19 9.19 0 0 0 13.15 20.43Q13.71 20.36 14.23 20.22Q14.75 20.09 15.22 19.89Q15.7 19.69 16.11 19.44Q16.53 19.18 16.86 18.87Q17.21 18.55 17.46 18.19Q17.72 17.81 17.86 17.39Q18 16.95 18 16.5L18 11.91L16.5 12.64L16.5 16.5Q16.5 16.93 16.22 17.34Q16.07 17.56 15.85 17.77Q15.62 17.98 15.32 18.16Q15.01 18.35 14.65 18.5Q14.27 18.66 13.85 18.77Q13.42 18.88 12.96 18.94A7.69 7.69 0 0 1 11.04 18.94Q10.58 18.88 10.15 18.77Q9.73 18.66 9.35 18.5Q8.99 18.35 8.68 18.16Q8.38 17.98 8.15 17.77Q7.93 17.56 7.78 17.34Q7.5 16.93 7.5 16.5L7.5 12.64L6 11.91Z" fill="currentColor" stroke="none" fill-rule="evenodd"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 83.33%"><path d="M11.56 4.71A1 1 0 0 1 12.44 4.71L19.44 8.13A1.25 1.25 0 0 1 19.44 10.37L12.44 13.79A1 1 0 0 1 11.56 13.79L4.56 10.37A1.25 1.25 0 0 1 4.56 8.13Z"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 83.33%"><path d="M12 9.25L3.9 9.9"/></g><g data-rig-layer="0" style="transform-box:view-box;transform-origin:50% 83.33%"><g data-rig-layer="1" style="transform-box:view-box;transform-origin:16.25% 41.25%"><path d="M3.9 9.9L3.9 15.25"/><path d="M2.7 16.25A1.2 1.2 0 0 1 5.1 16.25A1.2 1.2 0 0 1 2.7 16.25Z" fill="currentColor" stroke="none"/></g></g></g>',
      mass: [
        [11.78, 11.79, 258.9],
        [3.9, 13.59, 13.25],
      ],
    },
  },
  motion: {
    ms: 1300,
    sound: [
      { m: 'air', t: 0.1, v: 0.35 },
      { m: 'cloth', t: 0.46, v: 1, p: 0.95 },
    ],
    outline: [
      [
        -1,
        12,
        20,
        {
          y: {
            push: [
              [0.5, 0, 0.08],
              [-3.2, 0.06, 0.4],
            ],
            spring: [5.6, 0.6],
          },
          r: {
            push: [
              [-12, 0.08, 0.34],
              [4, 0.36, 0.52],
            ],
            spring: [4.6, 0.4],
          },
          sq: {
            push: [
              [0.06, 0, 0.08],
              [-0.05, 0.08, 0.2],
              [0.09, 0.42, 0.54],
            ],
            spring: [7, 0.42],
          },
        },
      ],
      [0, 3.9, 9.9, { r: { follow: [0, 'y'], gain: -6, spring: [3.4, 0.25] } }],
    ],
    dir: [0, -1],
  },
}
export default hatGraduation
