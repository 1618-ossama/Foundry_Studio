// 16px stroke icons, one visual weight.
const P = {
  coin: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM6.5 5.2v5.6M6.5 5.4h2.2a1.3 1.3 0 0 1 0 2.6H6.5h2.5a1.4 1.4 0 0 1 0 2.8H6.5M7.6 4.4v1M7.6 10.8v1',
  play: 'M5 3.5v9l7-4.5z', stop: 'M4 4h8v8H4z', check: 'M3 8.5l3.2 3L13 4.5', cross: 'M4 4l8 8M12 4l-8 8', warning: 'M8 2.5L14.5 13.5h-13zM8 6.5v3M8 11.6v.1',
  file: 'M4 1.8h5l3 3v9.4H4zM9 1.8v3h3', folder: 'M1.8 3.5h4l1.4 1.6h7v7.4H1.8z', folderOpen: 'M1.8 12.5V3.5h4l1.4 1.6h6v1.8M1.8 12.5l2-5.6h11l-2 5.6z', plus: 'M8 3v10M3 8h10', trash: 'M3 4.5h10M6 4.5V2.8h4v1.7M4.2 4.5l.6 9h6.4l.6-9', edit: 'M3 13l.6-2.8L10.8 3 13 5.2 5.8 12.4z',
  refresh: 'M13 8a5 5 0 1 1-1.6-3.7M13 2v3h-3', search: 'M7 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zM10.3 10.3L14 14', code: 'M5.5 4L1.8 8l3.7 4M10.5 4l3.7 4-3.7 4', eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  flask: 'M6.2 2h3.6M6.8 2v4.2L3 13.5h10L9.2 6.2V2M4.8 10h6.4', beaker: 'M4 2v9.5A2.5 2.5 0 0 0 6.5 14h3a2.5 2.5 0 0 0 2.5-2.5V2M3 2h10M4 8h8', book: 'M2 3h4.5A1.5 1.5 0 0 1 8 4.5V13a1.5 1.5 0 0 0-1.5-1.2H2zM14 3H9.5A1.5 1.5 0 0 0 8 4.5V13a1.5 1.5 0 0 1 1.5-1.2H14z', gear: 'M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6L5 5M11 11l1.4 1.4M12.4 3.6L11 5M5 11l-1.4 1.4',
  node: 'M2.5 3h11v4h-11zM2.5 9h11v4h-11zM5 5h.1M5 11h.1', chain: 'M1.5 5.5h4v5h-4zM10.5 5.5h4v5h-4zM5.5 8h5', bug: 'M5 6.5a3 3 0 0 1 6 0v3a3 3 0 0 1-6 0zM5 8H2M14 8h-3M5.5 11L3 13M10.5 11l2.5 2M5.5 5L3.5 3M10.5 5l2-2', terminal: 'M2 3h12v10H2zM4.5 6l2 2-2 2M8.5 10h3', graph: 'M3 3h3v3H3zM10 3h3v3h-3zM6.5 10h3v3h-3zM4.5 6v2h7V6M8 8v2', gas: 'M3 13.5V3h6v10.5M2 13.5h8M4.8 5h2.4M9 8h1.5v3a1.2 1.2 0 0 0 2.4 0V6L11 4',
  shield: 'M8 1.8l5 2v4c0 3.2-2.2 5.4-5 6.4-2.8-1-5-3.2-5-6.4v-4z', stepIn: 'M8 2v7M5 6.5L8 9.5l3-3M8 13v.1', stepOver: 'M2.5 8a5.5 5.5 0 0 1 11 0M13.8 4.8V8h-3.2M8 12v.1', stepBack: 'M10.5 3.5L5 8l5.5 4.5zM4 3.5v9', stepFwd: 'M5.5 3.5L11 8l-5.5 4.5zM12 3.5v9', pause: 'M5 3.5v9M11 3.5v9', copy: 'M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3', camera: 'M2 5h3l1-1.8h4L11 5h3v8H2zM8 11a2.2 2.2 0 1 0 0-4.4A2.2 2.2 0 0 0 8 11z',
  chevron: 'M6 3.5L10.5 8 6 12.5', swap: 'M2 5.5h11M10.5 3L13 5.5 10.5 8M14 10.5H3M5.5 8L3 10.5 5.5 13', drop: 'M8 2s4.5 4.8 4.5 7.8a4.5 4.5 0 0 1-9 0C3.5 6.8 8 2 8 2z', home: 'M2 8l6-5.5L14 8M4 6.8v6.7h8V6.8', save: 'M2.5 2.5h9l2 2v9h-11zM5 2.5v4h5v-4M5 13.5v-4h6v4', layers: 'M8 2l6 3.2-6 3.2-6-3.2zM2 8.2l6 3.2 6-3.2M2 11l6 3.2L14 11', clock: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 4.8V8l2.4 1.6',
} as const
export type IconName = keyof typeof P
export const Icon = ({ name, size = 16 }: { name: IconName; size?: number }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[name]} /></svg>
)
