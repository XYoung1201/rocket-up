/** 控制台线形图标。路径均为内置常量，不接收服务端内容。 */
const paths = {
  camera:
    'M4.5 5.5h10A2.5 2.5 0 0 1 17 8v8a2.5 2.5 0 0 1-2.5 2.5h-10A2.5 2.5 0 0 1 2 16V8a2.5 2.5 0 0 1 2.5-2.5Z M17 10l5-3v10l-5-3z',
  edit: 'M14.4 5.6l4 4M4 20l4.5-1 12-12a1.5 1.5 0 0 0 0-2l-2-2a1.5 1.5 0 0 0-2 0l-12 12Z',
  down: 'M6 9l6 6 6-6',
  next: 'M9 5l7 7-7 7',
  land: 'M4 11a8 7 0 0116 0zM4 11l6 7M20 11l-6 7M10 18h4l1 3H9z',
  back: 'M19 12H4m7-7-7 7 7 7',
  speed: 'M3.4 18a10 10 0 1 1 17.2 0M12 13l4-5m-4 4a1.5 1.5 0 1 0 .01 3A1.5 1.5 0 0 0 12 12ZM3 13h1.5M19.5 13H21M12 4v1.5',
  settings:
    'M4 5.5h3m4 0h9M4 12h10m4 0h2M4 18.5h3m4 0h9M7 5.5a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM14 12a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM7 18.5a2 2 0 1 1 4 0 2 2 0 1 1-4 0Z',
  hide: 'M2.3 12s3.3-7 9.7-7 9.7 7 9.7 7-3.3 7-9.7 7-9.7-7-9.7-7ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z',
  full: 'M3.5 9V3.5H9M15 3.5h5.5V9M20.5 15v5.5H15M9 20.5H3.5V15',
  restore: 'M3.5 9H9V3.5M15 3.5V9h5.5M20.5 15H15v5.5M9 20.5V15H3.5',
  launch:
    'M20.8 3.2c-5.5-.6-9 1.9-11.3 5.7l-2.3 4 3.9 3.9 4-2.3c3.8-2.3 6.3-5.8 5.7-11.3ZM9.7 8.5 5.5 9 2.8 12l4.4.9m8.3 1.4-.5 4.2-3 2.7-.9-4.4m-4.8-.1-1.8 2.8 2.8-1.8M14 8.4a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z',
  menu: 'M3.5 6h17M3.5 12h17M3.5 18h17',
  close: 'M5.5 5.5l13 13M5.5 18.5l13-13',
  check: 'M5 12l4 4 10-10',
  orbit:
    'M8.5 12a3.5 3.5 0 1 1 7 0 3.5 3.5 0 1 1-7 0ZM6 9c-3.3 3.5-4.6 7.2-2.8 9.3 2.1 2.4 7.7 1.1 12.3-2.5s7-8.6 4.9-11c-1.9-2.2-6-1.1-9.9.9',
  point: 'M4 12a8 8 0 1 1 16 0 8 8 0 1 1-16 0ZM12 1v6M1 12h6M12 17v6M17 12h6M11 12h2',
  gauge: 'M2 12h4l3-7 4 14 3-10 2 3h4',
  map: 'M2 19.5v-15l6.5-2 7 2 6.5-2v15l-6.5 2-7-2ZM8.5 2.5v15m7-13v15',
  chart: 'M3 3.5v17h18M6.5 15.5l4.5-6 4 2.5L21 5',
  log: 'M8.5 6h12M8.5 12h12M8.5 18h12M3.5 6h.5m-.5 6h.5m-.5 6h.5',
  expand: 'M5 11l7-7 7 7M5 19l7-7 7 7',
  collapse: 'M5 5l7 7 7-7M5 13l7 7 7-7',
  download: 'M5 15v5h14v-5M12 3v12m-5-5 5 5 5-5',
  play: 'M6.5 4.5v15L19 12Z',
  pause: 'M6.5 4.5H10v15H6.5ZM14 4.5h3.5v15H14Z',
  stop: 'M5 5h14v14H5Z',
  skip: 'M4 5.5v13L15 12ZM19 5v14',
  reset: 'M4 11a8.4 8.4 0 1 1 2.2 7.2M4 4v7h7',
  shot: 'M3 8.5A2.5 2.5 0 0 1 5.5 6H8l1.5-2.5h5L16 6h2.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5ZM8.5 13a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0Z',
  share: 'M8.6 13.5l6.8 4M15.4 6.5l-6.8 4M15 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0ZM3 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0ZM15 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z',
  sound: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4ZM15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4ZM16 9.5l5 5M21 9.5l-5 5',
  music: 'M9 17.5V5l11-2v12.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM20 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM9 9l11-2',
  step: 'M5 5.5v13L14 12ZM17 5v14M20 5v14',
  replay: 'M4 11a8.4 8.4 0 1 1 2.2 7.2M4 4v7h7M10.5 9v6.5l5-3.2Z',
  report: 'M5 3.5h10l4 4v13H5ZM8.5 16.5v-3M12 16.5V10M15.5 16.5v-5',
  library: 'M3.5 4.5h7v6.5h-7ZM13.5 4.5h7v6.5h-7ZM3.5 13.5h7V20h-7ZM13.5 13.5h7V20h-7Z',
  save: 'M5 3.5h11l3.5 3.5v13.5h-15ZM8 3.5v5h7v-5M7.5 20.5v-6h9v6',
  manual: 'M12 3v18M3 12h18M12 3l-2.5 2.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5',
};
export type SymbolName = keyof typeof paths;

export function icon(name: SymbolName) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'glyph');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  if (['play', 'pause', 'stop'].includes(name)) path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return svg;
}

export function installSymbols() {
  document.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => el.prepend(icon(el.dataset.icon as SymbolName)));
}
