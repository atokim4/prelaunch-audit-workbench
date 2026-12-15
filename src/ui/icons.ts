/** Consistent 1.5px-stroke inline SVG icons. Zero emoji or Unicode glyph stand-ins. */
const svg = (inner: string, size = 16): string =>
  `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

export const ICONS = {
  shieldLock: svg(
    `<path d="M10 2.5L16.5 5v4.8c0 4.1-2.7 6.9-6.5 8.2-3.8-1.3-6.5-4.1-6.5-8.2V5L10 2.5z"/><path d="M7.5 10.2l1.7 1.8 3.5-3.8"/>`,
  ),
  folder: svg(
    `<path d="M2.8 5.5a1.5 1.5 0 0 1 1.5-1.5h3.4l1.6 1.8h6.4a1.5 1.5 0 0 1 1.5 1.5v7.2a1.5 1.5 0 0 1-1.5 1.5H4.3a1.5 1.5 0 0 1-1.5-1.5V5.5z"/>`,
  ),
  archive: svg(
    `<rect x="2.8" y="3.5" width="14.4" height="3.2" rx="1"/><path d="M4 6.7v8.3a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V6.7"/><path d="M8.2 10.2h3.6"/>`,
  ),
  gitBranch: svg(
    `<circle cx="6" cy="5.5" r="2"/><circle cx="6" cy="14.5" r="2"/><circle cx="14" cy="7.5" r="2"/><path d="M6 7.5v5"/><path d="M14 9.5c0 2.5-2 3-8 3"/>`,
  ),
  code: svg(`<path d="M7 6.5L3.5 10 7 13.5"/><path d="M13 6.5L16.5 10 13 13.5"/><path d="M11.2 4.5l-2.4 11"/>`),
  play: svg(`<polygon points="6,4.2 15.8,10 6,15.8"/>`),
  verify: svg(`<circle cx="10" cy="10" r="7.2"/><path d="M6.8 10.2l2.1 2.2 4.4-4.6"/>`),
  print: svg(
    `<path d="M6 6.5V3.2h8v3.3"/><rect x="3.2" y="6.5" width="13.6" height="6.8" rx="1.2"/><path d="M6 11.5h8v5.3H6z"/>`,
  ),
  download: svg(`<path d="M10 3.5v9.2"/><path d="M6.5 9.5L10 13l3.5-3.5"/><path d="M4 16.2h12"/>`),
  external: svg(
    `<path d="M11.5 4h4.5v4.5"/><path d="M16 4L9.2 10.8"/><path d="M14.5 11.5v3.3a1.2 1.2 0 0 1-1.2 1.2H5.2A1.2 1.2 0 0 1 4 14.8V6.7a1.2 1.2 0 0 1 1.2-1.2h3.3"/>`,
    14,
  ),
  alert: svg(
    `<path d="M10 3.2L17.2 16H2.8L10 3.2z"/><path d="M10 8.2v3.6"/><circle cx="10" cy="14" r="0.6" fill="currentColor"/>`,
  ),
  database: svg(
    `<ellipse cx="10" cy="5" rx="6.2" ry="2.3"/><path d="M3.8 5v5c0 1.3 2.8 2.3 6.2 2.3s6.2-1 6.2-2.3V5"/><path d="M3.8 10v5c0 1.3 2.8 2.3 6.2 2.3s6.2-1 6.2-2.3v-5"/>`,
  ),
  fileText: svg(
    `<path d="M5.2 2.8h6.6l3.4 3.4v10.2a1 1 0 0 1-1 1H5.2a1 1 0 0 1-1-1V3.8a1 1 0 0 1 1-1z"/><path d="M11.6 2.8v3.6h3.6"/><path d="M7 10h6M7 13h4.5"/>`,
  ),
};
