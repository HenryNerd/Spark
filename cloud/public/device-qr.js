import { encode } from './uqr.js';

const svgNamespace = 'http://www.w3.org/2000/svg';

export function deviceQrSvg(link) {
  const { data, size } = encode(link, { ecc: 'M', border: 4 });
  const svg = document.createElementNS(svgNamespace, 'svg');
  for (const [name, value] of Object.entries({
    viewBox: `0 0 ${size} ${size}`, width: 240, height: 240,
    role: 'img', 'aria-label': 'Scan this QR code to sign in', 'shape-rendering': 'crispEdges',
  })) svg.setAttribute(name, value);
  const background = document.createElementNS(svgNamespace, 'rect');
  background.setAttribute('width', size);
  background.setAttribute('height', size);
  background.setAttribute('fill', '#fff');
  const modules = document.createElementNS(svgNamespace, 'path');
  const squares = [];
  data.forEach((row, y) => row.forEach((black, x) => {
    if (black) squares.push(`M${x} ${y}h1v1h-1z`);
  }));
  modules.setAttribute('d', squares.join(''));
  modules.setAttribute('fill', '#000');
  svg.append(background, modules);
  return svg;
}
