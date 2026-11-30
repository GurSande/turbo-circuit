// Track catalogue: layout (closed spline control points) + visual theme.
// Shared by the client (scenery, menus) and the server (the race runs on the same geometry).
// Every layout keeps the same start/finish arrangement: control point 0 = (0,-60) and point 1
// straight ahead along +z, so the grid, pits and grandstand fit the start straight.
//
// Geometry checks (dev-tooling/check-track.mjs): tightest corner radius >= 25 m, and any two
// non-neighbouring parts of the track >= 65 m apart (walls are 13 m from the centre line).

export const TRACKS = [
  {
    id: 'circuit',
    name: 'Turbo Circuit',
    place: 'Grand Prix Park',
    tagline: 'The classic: city skyline, grandstands and a fast back section.',
    time: 'Day',
    points: [
      [0, -60], [0, 100], [20, 220], [90, 280], [190, 270], [250, 200], [240, 110],
      [180, 60], [170, -10], [230, -70], [320, -90], [380, -160], [360, -250],
      [280, -290], [160, -280], [60, -260], [10, -220],
    ],
    minLap: 36,
    theme: {
      sky: { top: 0x2a66c9, horizon: 0xdbe6ef, bottom: 0xb7c6ad },
      fog: { color: 0xd6e2ec, near: 260, far: 1450 },
      hemi: { sky: 0xcfe0ff, ground: 0x56703a, intensity: 0.75 },
      sun: { color: 0xffe7c7, intensity: 2.6 },
      ground: 'grass', verge: 'mowed', buildings: 'city', trees: 'mixed',
      distant: [[620, 900, 70, 99, 0x4f8a3a, 0x6f9a4a, 18], [1000, 1450, 260, 7, 0x5d7f63, 0x9fb4c4, 60]],
      barrier: 'blue', banner: 'TURBO  CIRCUIT',
    },
  },
  {
    id: 'canyon',
    name: 'Red Rock Canyon',
    place: 'Desert',
    tagline: 'Long straights and fast sweepers between towering red mesas.',
    time: 'Afternoon',
    points: [
      [0, -60], [0, 120], [15, 260], [80, 330], [180, 340], [270, 300], [310, 220], [300, 120],
      [330, 30], [420, -20], [470, -110], [440, -220], [340, -270], [200, -250], [110, -300],
      [30, -280], [5, -200],
    ],
    minLap: 38,
    theme: {
      sky: { top: 0x3b7fd6, horizon: 0xf4dcc0, bottom: 0xc79466 },
      fog: { color: 0xecd3b4, near: 300, far: 1550 },
      hemi: { sky: 0xffe6c8, ground: 0x9a6a3e, intensity: 0.8 },
      sun: { color: 0xffd9a8, intensity: 2.9 },
      ground: 'sand', verge: 'sand', buildings: 'mesa', trees: 'desert',
      distant: [[620, 900, 90, 41, 0xb5683e, 0xcf8a52, 30], [1000, 1450, 300, 13, 0xa65a3a, 0xe0b18a, 70]],
      barrier: 'orange', banner: 'RED  ROCK  CANYON',
    },
  },
  {
    id: 'harbor',
    name: 'Sunset Harbor',
    place: 'Coast',
    tagline: 'Technical seaside circuit with tight hairpins and palm-lined straights.',
    time: 'Sunset',
    points: [
      [0, -60], [0, 90], [-20, 170], [-90, 200], [-150, 160], [-140, 80], [-200, 30], [-260, 60],
      [-300, 140], [-250, 230], [-150, 280], [-40, 300], [80, 270], [140, 190], [110, 100],
      [160, 20], [220, -60], [200, -160], [110, -200], [5, -200],
    ],
    minLap: 47,
    theme: {
      sky: { top: 0x3a4e9c, horizon: 0xffb27a, bottom: 0x6a7f9a },
      fog: { color: 0xf0b48c, near: 240, far: 1400 },
      hemi: { sky: 0xffc9a0, ground: 0x4a6a5a, intensity: 0.7 },
      sun: { color: 0xffb070, intensity: 2.4 },
      ground: 'tropical', verge: 'mowed', buildings: 'harbor', trees: 'palm', sea: true,
      distant: [[700, 950, 40, 61, 0x3f7a4a, 0x7a9a5a, 12], [1100, 1450, 180, 23, 0x4a5a7a, 0x9a8aa0, 40]],
      barrier: 'teal', banner: 'SUNSET  HARBOR',
    },
  },
  {
    id: 'alpine',
    name: 'Alpine Pass',
    place: 'Mountains',
    tagline: 'Flowing bends through snowy pines, with a tricky chicane before the line.',
    time: 'Winter',
    points: [
      [0, -60], [0, 140], [-30, 260], [-120, 330], [-230, 310], [-280, 210], [-220, 120],
      [-260, 30], [-340, -10], [-380, -110], [-320, -220], [-210, -270], [-130, -240],
      [-60, -280], [0, -240],
    ],
    minLap: 39,
    theme: {
      sky: { top: 0x4f86cf, horizon: 0xe8f0f8, bottom: 0xd8e2ec },
      fog: { color: 0xe4ecf4, near: 220, far: 1300 },
      hemi: { sky: 0xe0ecff, ground: 0x8a98a8, intensity: 0.9 },
      sun: { color: 0xfff4e6, intensity: 2.3 },
      ground: 'snow', verge: 'snow', buildings: 'chalet', trees: 'snowpine',
      distant: [[620, 900, 110, 17, 0x8d9aa8, 0xf2f6fa, 30], [1000, 1450, 380, 5, 0x6f7f92, 0xffffff, 80]],
      barrier: 'red', banner: 'ALPINE  PASS',
    },
  },
];

export const TRACK = Object.fromEntries(TRACKS.map((t) => [t.id, t]));
export const TRACK_IDS = TRACKS.map((t) => t.id);
export const DEFAULT_TRACK = 'circuit';
export const trackDef = (id) => TRACK[id] || TRACK[DEFAULT_TRACK];
