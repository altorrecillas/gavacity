// Spanish traffic sign faces, drawn once at start-up into a canvas atlas (no download). Cell order = FACES in
// tools/mapbuild/signals.py (the props pack carries the face index per sign). Each 256 px cell is 0.75 m of
// plate: urban sizes, circles and octagon 60 cm, triangles 70 cm side, squares 60 cm; transparent around the shape
// (the plate is an alpha-tested quad). Row 4: AMB bus stop panels (tools/mapbuild/busstops.py), opaque to the
// cell edges and stretched over quads of other sizes (see fitted()); the shapes are generic, the stops' real
// line numbers are not written.
import * as THREE from 'three';

export const SIGN_COLS = 8, SIGN_ROWS = 4, CELL = 256;
export const FACES = ['R1', 'R2', 'S13', 'R101', 'R301_20', 'R301_30', 'R301_40', 'R301_50', 'R301_60', 'R301_80', 'R402',
  'R400', 'P15a', 'P4', 'R308', 'R307', 'S500', 'S15a', 'R305', 'R302', 'R100', 'P20', 'R303', 'R500',
  'BUS_POLE', 'BUS_INFO', 'BUS_AD1', 'BUS_AD2', 'BUS_NAME', 'BUS_TOTEM', 'BUS_TT'];

const RED = '#c8102e', BLUE = '#1f4e9e', WHITE = '#f4f4f0', BLACK = '#161616', GREY = '#8a8d90';
const PX = CELL / 0.75;          // pixels per metre

function circle(g, r, fill) { g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); }
function tri(g, side, down, fill) {
  const h = side * Math.sqrt(3) / 2, s = down ? -1 : 1, rr = side * 0.06;
  const P = [[0, -s * h * 2 / 3], [side / 2, s * h / 3], [-side / 2, s * h / 3]];
  g.beginPath();
  for (let i = 0; i < 3; i++) {       // rounded corners
    const a = P[i], b = P[(i + 1) % 3];
    g.lineTo(a[0] + (b[0] - a[0]) * rr / side, a[1] + (b[1] - a[1]) * rr / side);
    g.arcTo(b[0], b[1], b[0] + (P[(i + 2) % 3][0] - b[0]) * 0.5, b[1] + (P[(i + 2) % 3][1] - b[1]) * 0.5, rr);
  }
  g.closePath(); g.fillStyle = fill; g.fill();
}
function rrect(g, w, h, r, fill) {
  g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, r); g.fillStyle = fill; g.fill();
}
function ring(g, r, wRed, inner) { circle(g, r, RED); circle(g, r - wRed, inner); }
function text(g, s, size, fill, y = 0, font = 'bold') {
  g.fillStyle = fill; g.font = `${font} ${size}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, 0, y);
}
function arrow(g, x0, y0, x1, y1, w, head, fill) {
  const a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0);
  g.save(); g.translate(x0, y0); g.rotate(a); g.fillStyle = fill;
  g.fillRect(0, -w / 2, L - head, w);
  g.beginPath(); g.moveTo(L, 0); g.lineTo(L - head, -head * 0.75); g.lineTo(L - head, head * 0.75); g.closePath(); g.fill();
  g.restore();
}
function walker(g, s, fill) {      // pedestrian pictogram, height ~ s
  g.save(); g.fillStyle = fill; g.strokeStyle = fill; g.lineCap = 'round'; g.lineWidth = s * 0.11;
  g.beginPath(); g.arc(s * 0.04, -s * 0.42, s * 0.085, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.moveTo(s * 0.02, -s * 0.3); g.lineTo(-s * 0.04, s * 0.05);              // body
  g.moveTo(-s * 0.04, s * 0.05); g.lineTo(s * 0.12, s * 0.45);                            // front leg
  g.moveTo(-s * 0.04, s * 0.05); g.lineTo(-s * 0.18, s * 0.45);                           // back leg
  g.moveTo(s * 0.0, -s * 0.22); g.lineTo(s * 0.18, -s * 0.02);                            // arm
  g.moveTo(s * 0.0, -s * 0.22); g.lineTo(-s * 0.16, -s * 0.06);
  g.stroke(); g.restore();
}
function car(g, x, y, s, fill) {   // side view, facing up (overtaking signs show cars from behind: simple box car)
  g.fillStyle = fill;
  g.beginPath(); g.roundRect(x - s * 0.32, y - s * 0.2, s * 0.64, s * 0.42, s * 0.08); g.fill();
  g.fillRect(x - s * 0.42, y + s * 0.02, s * 0.84, s * 0.22);
  g.fillStyle = WHITE; g.fillRect(x - s * 0.24, y - s * 0.12, s * 0.48, s * 0.12);
}

const DRAW = {
  R1: (g) => { tri(g, 0.7 * PX, true, RED); tri(g, 0.7 * PX - 2 * 0.075 * PX * Math.sqrt(3), true, WHITE); },
  R2: (g) => {
    const r = 0.3 * PX / Math.cos(Math.PI / 8);
    const oct = (rad, fill) => {
      g.beginPath();
      for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4; g.lineTo(rad * Math.cos(a), rad * Math.sin(a)); }
      g.closePath(); g.fillStyle = fill; g.fill();
    };
    oct(r, WHITE); oct(r - 0.012 * PX, RED);
    text(g, 'STOP', 0.17 * PX, WHITE, 2);
  },
  S13: (g) => {
    const s = 0.6 * PX;
    rrect(g, s, s, 0.03 * PX, WHITE); rrect(g, s - 0.02 * PX, s - 0.02 * PX, 0.025 * PX, BLUE);
    tri(g, s * 0.86, false, WHITE);
    g.fillStyle = BLACK;
    for (let i = -2; i <= 2; i++) g.fillRect(i * s * 0.1 - s * 0.035, s * 0.2, s * 0.07, s * 0.06);
    walker(g, s * 0.42, BLACK);
  },
  R101: (g) => { circle(g, 0.3 * PX, WHITE); circle(g, 0.29 * PX, RED); g.fillStyle = WHITE; g.fillRect(-0.2 * PX, -0.045 * PX, 0.4 * PX, 0.09 * PX); },
  R402: (g) => {
    circle(g, 0.3 * PX, WHITE); circle(g, 0.29 * PX, BLUE);
    g.strokeStyle = WHITE; g.lineWidth = 0.045 * PX; g.fillStyle = WHITE;
    for (let k = 0; k < 3; k++) {
      const a0 = k * 2 * Math.PI / 3 + 0.35, a1 = a0 + 1.35, r = 0.14 * PX;
      g.beginPath(); g.arc(0, 0, r, a0, a1); g.stroke();
      const ex = r * Math.cos(a1), ey = r * Math.sin(a1), tx = -Math.sin(a1), ty = Math.cos(a1);
      g.beginPath(); g.moveTo(ex + tx * 0.06 * PX, ey + ty * 0.06 * PX);
      g.lineTo(ex + Math.cos(a1) * 0.05 * PX, ey + Math.sin(a1) * 0.05 * PX); g.lineTo(ex - Math.cos(a1) * 0.05 * PX, ey - Math.sin(a1) * 0.05 * PX);
      g.closePath(); g.fill();
    }
  },
  R400: (g) => { circle(g, 0.3 * PX, WHITE); circle(g, 0.29 * PX, BLUE); arrow(g, -0.14 * PX, 0.14 * PX, 0.13 * PX, -0.13 * PX, 0.07 * PX, 0.13 * PX, WHITE); },
  P15a: (g) => {
    const s = 0.7 * PX; tri(g, s, false, RED); tri(g, s - 2 * 0.075 * PX * Math.sqrt(3), false, WHITE);
    g.fillStyle = BLACK; g.fillRect(-0.17 * PX, 0.07 * PX, 0.34 * PX, 0.025 * PX);
    g.beginPath(); g.ellipse(0, 0.072 * PX, 0.085 * PX, 0.055 * PX, 0, Math.PI, 0); g.fill();
  },
  P4: (g) => {
    const s = 0.7 * PX; tri(g, s, false, RED); tri(g, s - 2 * 0.075 * PX * Math.sqrt(3), false, WHITE);
    g.save(); g.translate(0, 0.05 * PX); g.strokeStyle = BLACK; g.fillStyle = BLACK; g.lineWidth = 0.025 * PX;
    for (let k = 0; k < 3; k++) {
      const a0 = k * 2 * Math.PI / 3 + 0.4, a1 = a0 + 1.3, r = 0.08 * PX;
      g.beginPath(); g.arc(0, 0, r, a0, a1); g.stroke();
      const ex = r * Math.cos(a1), ey = r * Math.sin(a1), tx = -Math.sin(a1), ty = Math.cos(a1);
      g.beginPath(); g.moveTo(ex + tx * 0.035 * PX, ey + ty * 0.035 * PX);
      g.lineTo(ex + Math.cos(a1) * 0.03 * PX, ey + Math.sin(a1) * 0.03 * PX); g.lineTo(ex - Math.cos(a1) * 0.03 * PX, ey - Math.sin(a1) * 0.03 * PX);
      g.closePath(); g.fill();
    }
    g.restore();
  },
  R308: (g) => { ring(g, 0.3 * PX, 0.06 * PX, BLUE); g.save(); g.rotate(Math.PI / 4); g.fillStyle = RED; g.fillRect(-0.25 * PX, -0.03 * PX, 0.5 * PX, 0.06 * PX); g.restore(); },
  R307: (g) => { ring(g, 0.3 * PX, 0.06 * PX, BLUE); g.save(); g.fillStyle = RED; g.rotate(Math.PI / 4); g.fillRect(-0.25 * PX, -0.03 * PX, 0.5 * PX, 0.06 * PX); g.rotate(Math.PI / 2); g.fillRect(-0.25 * PX, -0.03 * PX, 0.5 * PX, 0.06 * PX); g.restore(); },
  S500: (g) => { rrect(g, 0.74 * PX, 0.42 * PX, 0.02 * PX, BLACK); rrect(g, 0.71 * PX, 0.39 * PX, 0.015 * PX, WHITE); text(g, 'Gavà', 0.17 * PX, BLACK, 4); },
  S15a: (g) => {
    const s = 0.6 * PX; rrect(g, s, s, 0.03 * PX, WHITE); rrect(g, s - 0.02 * PX, s - 0.02 * PX, 0.025 * PX, BLUE);
    g.fillStyle = WHITE; g.fillRect(-0.045 * PX, -0.1 * PX, 0.09 * PX, 0.33 * PX);
    g.fillStyle = RED; g.fillRect(-0.17 * PX, -0.19 * PX, 0.34 * PX, 0.09 * PX);
  },
  R305: (g) => { ring(g, 0.3 * PX, 0.06 * PX, WHITE); car(g, -0.08 * PX, 0, 0.2 * PX, RED); car(g, 0.08 * PX, 0, 0.2 * PX, BLACK); },
  R302: (g) => {
    ring(g, 0.3 * PX, 0.06 * PX, WHITE);
    g.fillStyle = BLACK; g.fillRect(-0.06 * PX, -0.02 * PX, 0.05 * PX, 0.18 * PX);
    arrow(g, -0.06 * PX, 0.005 * PX, 0.12 * PX, 0.005 * PX, 0.05 * PX, 0.09 * PX, BLACK);
    g.save(); g.rotate(-Math.PI / 4); g.fillStyle = RED; g.fillRect(-0.24 * PX, -0.03 * PX, 0.48 * PX, 0.06 * PX); g.restore();
  },
  R303: (g) => {
    ring(g, 0.3 * PX, 0.06 * PX, WHITE);
    g.fillStyle = BLACK; g.fillRect(0.01 * PX, -0.02 * PX, 0.05 * PX, 0.18 * PX);
    arrow(g, 0.06 * PX, 0.005 * PX, -0.12 * PX, 0.005 * PX, 0.05 * PX, 0.09 * PX, BLACK);
    g.save(); g.rotate(Math.PI / 4); g.fillStyle = RED; g.fillRect(-0.24 * PX, -0.03 * PX, 0.48 * PX, 0.06 * PX); g.restore();
  },
  R100: (g) => { ring(g, 0.3 * PX, 0.06 * PX, WHITE); },
  P20: (g) => { const s = 0.7 * PX; tri(g, s, false, RED); tri(g, s - 2 * 0.075 * PX * Math.sqrt(3), false, WHITE); g.save(); g.translate(0, 0.06 * PX); walker(g, 0.24 * PX, BLACK); g.restore(); },
  R500: (g) => {
    circle(g, 0.3 * PX, GREY); circle(g, 0.29 * PX, WHITE);
    g.save(); g.beginPath(); g.arc(0, 0, 0.29 * PX, 0, Math.PI * 2); g.clip(); g.rotate(Math.PI / 4); g.fillStyle = GREY;
    for (let i = -2; i <= 2; i++) g.fillRect(-0.4 * PX, i * 0.035 * PX - 0.008 * PX, 0.8 * PX, 0.016 * PX);
    g.restore();
  },
};
// --- AMB bus stops (Street View, Gavà 2026): a white plate on the stop pole, a black square with the bus pictogram
// over a yellow band of line chips; inside the shelter a framed network map and timetable; on some shelters a lit
// advertising panel (here: the game's own posters); a name plate on the roof.
const YEL = '#f2b705', DARK = '#26282a';
// draw(g, W, H) in a W x H px box with the quad's aspect (w x h m), squeezed onto the square cell
function fitted(w, h, draw) {
  return (g) => { const W = CELL, H = CELL * h / w; g.save(); g.scale(1, CELL / H); g.translate(-W / 2, -H / 2); draw(g, W, H); g.restore(); };
}
function busIcon(g, cx, cy, s, fill) {       // front-three-quarter-less side view of a bus, width ~ s
  g.save(); g.translate(cx, cy); g.fillStyle = fill;
  g.beginPath(); g.roundRect(-s * 0.5, -s * 0.3, s, s * 0.52, s * 0.08); g.fill();
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 4; i++) g.fillRect(-s * 0.42 + i * s * 0.2, -s * 0.22, s * 0.16, s * 0.18);
  g.fillRect(-s * 0.5, s * 0.06, s, s * 0.035);
  g.globalCompositeOperation = 'source-over';
  for (const x of [-0.28, 0.3]) { g.beginPath(); g.arc(x * s, s * 0.23, s * 0.085, 0, Math.PI * 2); g.fill(); }
  g.restore();
}
function bars(g, x, y, w, rowH, n, fill, seed = 1) {   // unreadable "text" lines
  g.fillStyle = fill;
  for (let i = 0; i < n; i++) { const r = Math.abs(Math.sin(seed * 12.9898 + i * 78.233)) % 1; g.fillRect(x, y + i * rowH, w * (0.45 + 0.55 * r), rowH * 0.45); }
}
Object.assign(DRAW, {
  BUS_POLE: fitted(0.42, 0.56, (g, W, H) => {
    g.fillStyle = '#f1f1ec'; g.fillRect(0, 0, W, H);
    g.fillStyle = DARK; g.beginPath(); g.roundRect(W * 0.1, H * 0.04, W * 0.8, W * 0.66, 10); g.fill();
    busIcon(g, W / 2, H * 0.04 + W * 0.33, W * 0.62, '#f1f1ec');
    g.fillStyle = YEL; g.fillRect(0, H * 0.62, W, H * 0.22);
    const chips = ['#c8102e', '#c8102e', '#1f4e9e', DARK];
    chips.forEach((c, i) => { g.fillStyle = c; g.fillRect(W * (0.07 + i * 0.225), H * 0.655, W * 0.19, H * 0.15); });
    bars(g, W * 0.1, H * 0.87, W * 0.8, H * 0.045, 2, '#55585a', 3);
  }),
  BUS_INFO: fitted(1.3, 0.85, (g, W, H) => {
    g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#c8102e'; g.fillRect(0, 0, W, H * 0.12);
    bars(g, W * 0.03, H * 0.035, W * 0.4, H * 0.06, 1, '#ffffff', 5);
    g.fillStyle = '#e4e6e1'; g.fillRect(W * 0.03, H * 0.17, W * 0.55, H * 0.78);
    const lines = [['#c8102e', 0.2], ['#1f4e9e', 0.45], [YEL, 0.62], ['#2e8b57', 0.8]];
    g.lineWidth = 3; g.lineJoin = 'round';
    lines.forEach(([c, t], i) => {
      g.strokeStyle = c; g.beginPath();
      g.moveTo(W * 0.05, H * (0.25 + t * 0.6));
      g.lineTo(W * (0.2 + i * 0.05), H * (0.25 + t * 0.6)); g.lineTo(W * (0.33 + i * 0.03), H * (0.3 + t * 0.4)); g.lineTo(W * 0.56, H * (0.22 + i * 0.17));
      g.stroke();
    });
    g.fillStyle = '#ffffff'; g.strokeStyle = DARK; g.lineWidth = 1.5;
    for (let i = 0; i < 9; i++) { g.beginPath(); g.arc(W * (0.08 + (i * 0.061) % 0.48), H * (0.3 + ((i * 0.37) % 0.6)), 2.6, 0, Math.PI * 2); g.fill(); g.stroke(); }
    for (let c = 0; c < 2; c++) bars(g, W * (0.62 + c * 0.19), H * 0.19, W * 0.16, H * 0.055, 13, '#6a6d70', 7 + c);
  }),
  BUS_AD1: fitted(1.2, 1.75, (g, W, H) => {      // the game's own poster
    const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, '#1c2733'); gr.addColorStop(1, '#070a0d');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    g.fillStyle = '#ff6a3d'; g.beginPath(); g.arc(W * 0.5, H * 0.36, W * 0.3, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#0b0f14';
    for (let i = 0; i < 9; i++) { const bw = W * (0.07 + 0.05 * ((i * 7) % 3)), bh = H * (0.08 + 0.05 * ((i * 5) % 4)); g.fillRect(W * (0.02 + i * 0.11), H * 0.5 - bh, bw, bh); }
    g.save(); g.translate(W / 2, H * 0.66); g.rotate(-0.04);
    g.font = `italic 900 ${W * 0.2}px "Helvetica Neue", Helvetica, Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#ffffff'; g.fillText('GAVÁ', 0, 0); g.fillStyle = '#ffb627'; g.fillText('CITY', 0, W * 0.21);
    g.restore();
    bars(g, W * 0.2, H * 0.88, W * 0.6, H * 0.03, 2, '#8a96a3', 9);
  }),
  BUS_AD2: fitted(1.2, 1.75, (g, W, H) => {      // beach poster
    let gr = g.createLinearGradient(0, 0, 0, H * 0.55); gr.addColorStop(0, '#5aa6e0'); gr.addColorStop(1, '#bfe3f5');
    g.fillStyle = gr; g.fillRect(0, 0, W, H * 0.55);
    g.fillStyle = '#ffd34d'; g.beginPath(); g.arc(W * 0.72, H * 0.2, W * 0.12, 0, Math.PI * 2); g.fill();
    gr = g.createLinearGradient(0, H * 0.55, 0, H * 0.72); gr.addColorStop(0, '#1d6fa8'); gr.addColorStop(1, '#3d9fd0');
    g.fillStyle = gr; g.fillRect(0, H * 0.55, W, H * 0.17);
    g.fillStyle = '#e8d3a2'; g.fillRect(0, H * 0.72, W, H * 0.28);
    g.fillStyle = '#ffffff'; g.font = `900 ${W * 0.15}px "Helvetica Neue", Helvetica, Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('PLATJA', W / 2, H * 0.36); g.fillText('DE GAVÀ', W / 2, H * 0.45);
    bars(g, W * 0.15, H * 0.82, W * 0.7, H * 0.035, 3, '#8f7a50', 11);
  }),
  BUS_NAME: fitted(0.9, 0.3, (g, W, H) => {
    g.fillStyle = '#e9e9e4'; g.fillRect(0, 0, W, H);
    g.fillStyle = DARK; g.fillRect(W * 0.03, H * 0.1, H * 0.8, H * 0.8);
    busIcon(g, W * 0.03 + H * 0.4, H * 0.5, H * 0.62, '#e9e9e4');
    g.fillStyle = YEL; g.fillRect(W * 0.3, H * 0.1, W * 0.67, H * 0.3);
    bars(g, W * 0.3, H * 0.55, W * 0.6, H * 0.18, 2, '#3a3c3e', 13);
  }),
  // AMB totem (Street View: Av. Ballester, Riera de Sant Llorenç): a dark column, the bus pictogram on top over the
  // yellow line chips, the LED next-bus display, an "i" at the foot; below it the timetable behind glass
  BUS_TOTEM: fitted(0.28, 1.05, (g, W, H) => {
    g.fillStyle = DARK; g.fillRect(0, 0, W, H);
    g.fillStyle = '#f1f1ec'; g.beginPath(); g.roundRect(W * 0.12, H * 0.03, W * 0.76, W * 0.76, 8); g.fill();
    busIcon(g, W / 2, H * 0.03 + W * 0.38, W * 0.6, DARK);
    g.fillStyle = YEL; g.fillRect(W * 0.06, H * 0.24, W * 0.88, H * 0.2);
    const chips = ['#c8102e', '#1f4e9e', '#c8102e', DARK, '#2e8b57', '#c8102e'];
    chips.forEach((c, i) => { g.fillStyle = c; g.fillRect(W * (0.11 + (i % 3) * 0.27), H * (0.26 + Math.floor(i / 3) * 0.09), W * 0.24, H * 0.07); });
    g.fillStyle = '#0a0b0c'; g.fillRect(W * 0.08, H * 0.5, W * 0.84, H * 0.2);
    bars(g, W * 0.13, H * 0.53, W * 0.7, H * 0.045, 3, '#ff9a1f', 17);
    g.strokeStyle = '#f1f1ec'; g.lineWidth = W * 0.04; g.beginPath(); g.arc(W / 2, H * 0.86, W * 0.16, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#f1f1ec'; g.fillRect(W * 0.475, H * 0.845, W * 0.05, H * 0.06); g.fillRect(W * 0.475, H * 0.815, W * 0.05, H * 0.015);
  }),
  BUS_TT: fitted(0.28, 0.75, (g, W, H) => {
    g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#c8102e'; g.fillRect(0, 0, W, H * 0.09);
    bars(g, W * 0.08, H * 0.12, W * 0.84, H * 0.05, 16, '#6a6d70', 19);
  }),
});

for (const v of [20, 30, 40, 50, 60, 80]) DRAW[`R301_${v}`] = (g) => { ring(g, 0.3 * PX, 0.06 * PX, WHITE); text(g, String(v), 0.25 * PX, BLACK, 0.012 * PX); };

export function makeSignAtlas() {
  const cv = document.createElement('canvas');
  cv.width = SIGN_COLS * CELL; cv.height = SIGN_ROWS * CELL;
  const g = cv.getContext('2d');
  FACES.forEach((f, i) => {
    g.save();
    g.translate((i % SIGN_COLS + 0.5) * CELL, (Math.floor(i / SIGN_COLS) + 0.5) * CELL);
    (DRAW[f] || DRAW.R100)(g);
    g.restore();
  });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}
