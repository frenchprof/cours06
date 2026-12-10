// Illustrated backgrounds for the conversation partner. Each scene is drawn
// as two SVG layers that share the avatar's coordinate system
// (viewBox 0 0 800 500, preserveAspectRatio "xMidYMid slice"):
//   background (z-index 0)  - walls, shelves, windows…
//   foreground (z-index 2)  - counters, desks, display cases drawn IN FRONT
//                             of the avatar (z-index 1, see public/avatar.js)
// plus an optional HTML "props board" (z-index 3: a menu, price list,
// timetable…) whose text is set with textContent so it stays crisp.
//
// Render the scene and the avatar into the same container element.
// Important cues are kept between x≈180 and x≈620 so they survive the
// cropping on narrow phone screens.

const STAGE_W = 800, STAGE_H = 500;
let sceneUid = 0;

export const SCENES = {
  cafe: { label: "Café", labelFr: "Café", board: { style: "chalk", side: "left" },
    defaultProps: { title: "Menu", items: [{ label: "Café", value: "1,80 €" }, { label: "Café crème", value: "3,20 €" }, { label: "Thé", value: "3,00 €" }, { label: "Croissant", value: "1,30 €" }, { label: "Jus d'orange", value: "4,00 €" }] } },
  boulangerie: { label: "Bakery", labelFr: "Boulangerie", board: { style: "chalk", side: "left" },
    defaultProps: { title: "Nos prix", items: [{ label: "Baguette", value: "1,10 €" }, { label: "Croissant", value: "1,20 €" }, { label: "Pain au chocolat", value: "1,40 €" }, { label: "Tarte aux pommes", value: "3,50 €" }] } },
  marche: { label: "Market stall", labelFr: "Marché", board: { style: "chalk", side: "right", top: "16%" },
    defaultProps: { title: "Aujourd'hui", items: [{ label: "Tomates", value: "3,20 €/kg" }, { label: "Pommes", value: "2,40 €/kg" }, { label: "Fraises", value: "4,50 € la barquette" }, { label: "Salade", value: "1,20 € pièce" }] } },
  epicerie: { label: "Corner shop", labelFr: "Épicerie", board: { style: "paper", side: "left" } },
  pharmacie: { label: "Pharmacy", labelFr: "Pharmacie", board: { style: "paper", side: "left" },
    defaultProps: { title: "Horaires", items: [{ label: "Lundi – vendredi", value: "9h – 19h30" }, { label: "Samedi", value: "9h – 13h" }] } },
  cabinet_medical: { label: "Doctor's office", labelFr: "Cabinet médical", board: { style: "paper", side: "left" } },
  gare: { label: "Train station ticket desk", labelFr: "Gare (guichet)", board: { style: "departures", side: "left" },
    defaultProps: { title: "Départs", items: [{ label: "10:42  Lyon Part-Dieu", value: "Voie 3" }, { label: "11:05  Marseille St-Charles", value: "Voie 7" }, { label: "11:30  Bordeaux St-Jean", value: "Retard 10 min" }] } },
  hotel: { label: "Hotel reception", labelFr: "Réception d'hôtel", board: { style: "paper", side: "left" },
    defaultProps: { title: "Tarifs", items: [{ label: "Chambre simple", value: "89 €" }, { label: "Chambre double", value: "119 €" }, { label: "Petit-déjeuner", value: "14 €" }] } },
  rue: { label: "Street (asking directions)", labelFr: "Dans la rue", board: { style: "paper", side: "left" } },
  palier: { label: "Apartment landing (neighbour)", labelFr: "Palier (voisin·e)", board: { style: "paper", side: "right" } },
  cuisine: { label: "Family kitchen", labelFr: "Cuisine familiale", board: { style: "paper", side: "left" } },
  salon: { label: "Living room", labelFr: "Salon", board: { style: "paper", side: "left" } },
  bureau: { label: "Office (job interview)", labelFr: "Bureau (entretien)", board: { style: "paper", side: "left" } },
  salle_examen: { label: "Exam room", labelFr: "Salle d'examen", board: { style: "paper", side: "left" } },
  plateau_debat: { label: "Debate studio", labelFr: "Plateau de débat", board: { style: "screen", side: "left" } },
  visio: { label: "Video call", labelFr: "Visioconférence", board: { style: "screen", side: "left" } },
};

// ------------------------------------------------------------------ helpers

const r = (x, y, w, h, fill, extra = "") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" ${extra}/>`;
const lgrad = (id, stops, vertical = true) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="${vertical ? 0 : 1}" y2="${vertical ? 1 : 0}">${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join("")}</linearGradient>`;

function wall(p, top, bottom) {
  return `<defs>${lgrad(`${p}wall`, [[0, top], [1, bottom]])}
    <radialGradient id="${p}glow" cx="50%" cy="45%" r="55%"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
    <radialGradient id="${p}vig" cx="50%" cy="50%" r="75%"><stop offset=".6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".18"/></radialGradient></defs>
    ${r(0, 0, STAGE_W, STAGE_H, `url(#${p}wall)`)}`;
}
const glow = (p) => `<ellipse cx="400" cy="230" rx="300" ry="230" fill="url(#${p}glow)"/>`;
const vignette = (p) => r(0, 0, STAGE_W, STAGE_H, `url(#${p}vig)`);

function shelf(x, y, w, c = "#9b7350") {
  return `${r(x, y, w, 7, c, 'rx="1.5"')}${r(x + 4, y + 7, w - 8, 5, "#000", 'opacity=".08"')}`;
}
function pendant(x, y, shadeC = "#2f3a3f", cord = 0) {
  return `<path d="M${x} ${cord} L${x} ${y}" stroke="#3a3a3a" stroke-width="1.5"/>
    <ellipse cx="${x}" cy="${y + 26}" rx="60" ry="18" fill="#fff4cf" opacity=".22"/>
    <path d="M${x - 22} ${y + 22} Q${x - 18} ${y} ${x} ${y} Q${x + 18} ${y} ${x + 22} ${y + 22} Z" fill="${shadeC}"/>
    <ellipse cx="${x}" cy="${y + 22}" rx="22" ry="4" fill="#ffe7a3"/>`;
}
function plant(x, y, s = 1, pot = "#c97b5a") {
  const leaf = (a, l, c) => `<path d="M0 0 C${-8 * s} ${-l * 0.4} ${-6 * s} ${-l * 0.8} 0 ${-l} C${6 * s} ${-l * 0.8} ${8 * s} ${-l * 0.4} 0 0 Z" fill="${c}" transform="rotate(${a})"/>`;
  return `<g transform="translate(${x} ${y})">
    ${leaf(-40, 46 * s, "#5f8a5a")}${leaf(-15, 58 * s, "#6f9c63")}${leaf(10, 54 * s, "#5a8456")}${leaf(35, 44 * s, "#79a56b")}${leaf(-62, 34 * s, "#6f9c63")}${leaf(58, 32 * s, "#5f8a5a")}
    <path d="M${-16 * s} 0 L${16 * s} 0 L${12 * s} ${30 * s} L${-12 * s} ${30 * s} Z" fill="${pot}"/>${r(-18 * s, -3 * s, 36 * s, 7 * s, pot, 'rx="2"')}</g>`;
}
function picture(x, y, w, h, frame, inner) {
  return `${r(x - 5, y - 5, w + 10, h + 10, frame, 'rx="2"')}${r(x, y, w, h, inner[0])}
    <path d="M${x} ${y + h} L${x + w * 0.35} ${y + h * 0.45} L${x + w * 0.6} ${y + h * 0.75} L${x + w * 0.78} ${y + h * 0.55} L${x + w} ${y + h} Z" fill="${inner[1]}"/>
    <circle cx="${x + w * 0.75}" cy="${y + h * 0.28}" r="${Math.min(w, h) * 0.1}" fill="${inner[2] || "#f3d27a"}"/>`;
}
function windowSky(p, x, y, w, h, frame = "#f4f1ea", sky = ["#bfe0f2", "#eaf5fb"], extra = "") {
  return `<defs>${lgrad(`${p}sky${x}`, [[0, sky[0]], [1, sky[1]]])}</defs>
    ${r(x - 8, y - 8, w + 16, h + 16, frame, 'rx="3"')}${r(x, y, w, h, `url(#${p}sky${x})`)}${extra}
    <path d="M${x + w / 2} ${y} L${x + w / 2} ${y + h} M${x} ${y + h * 0.45} L${x + w} ${y + h * 0.45}" stroke="${frame}" stroke-width="6"/>
    <path d="M${x + 10} ${y + h - 14} L${x + 36} ${y + 10}" stroke="#fff" stroke-width="5" opacity=".35" stroke-linecap="round"/>`;
}
function counter(y, top, front, opts = {}) {
  const { lip = 14, panels = 0, panelC = "#000", trim } = opts;
  let s = `${r(0, y + lip, STAGE_W, STAGE_H - y - lip, front)}${r(0, y, STAGE_W, lip, top)}${r(0, y + lip, STAGE_W, 6, "#000", 'opacity=".12"')}`;
  if (panels) {
    const pw = STAGE_W / panels;
    for (let i = 0; i < panels; i++) s += r(i * pw + 10, y + lip + 18, pw - 20, STAGE_H - y - lip - 30, panelC, 'opacity=".07" rx="3"');
  }
  if (trim) s += r(0, y + lip, STAGE_W, 3, trim);
  return s;
}
function cup(x, y, c = "#fbfaf7") {
  return `<ellipse cx="${x}" cy="${y + 2}" rx="17" ry="4" fill="#000" opacity=".1"/><ellipse cx="${x}" cy="${y}" rx="17" ry="4.5" fill="${c}"/>
    <path d="M${x - 10} ${y - 2} L${x - 8} ${y - 16} L${x + 8} ${y - 16} L${x + 10} ${y - 2} Z" fill="${c}"/><path d="M${x + 9} ${y - 13} q8 1 6 7 q-2 4 -7 3" stroke="${c}" stroke-width="2.4" fill="none"/>
    <ellipse cx="${x}" cy="${y - 16}" rx="8" ry="2" fill="#6b4630"/>`;
}
function croissant(x, y, s = 1) {
  return `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-22 4 C-20 -10 -8 -14 0 -14 C8 -14 20 -10 22 4 C14 0 8 -2 0 -2 C-8 -2 -14 0 -22 4 Z" fill="#d79a4e"/>
    <path d="M-10 -12 L-7 -2 M0 -14 L0 -2 M10 -12 L7 -2" stroke="#b5773a" stroke-width="2" stroke-linecap="round"/></g>`;
}
function baguette(x, y, len, ang) {
  return `<g transform="translate(${x} ${y}) rotate(${ang})"><rect x="-7" y="${-len}" width="14" height="${len}" rx="7" fill="#d9a15d"/>
    <path d="M-3 ${-len + 14} l6 -6 M-3 ${-len + 34} l6 -6 M-3 ${-len + 54} l6 -6 M-3 ${-len + 74} l6 -6" stroke="#f0cf94" stroke-width="2.5" stroke-linecap="round"/></g>`;
}
function loaf(x, y, w = 36, c = "#c98a46") {
  return `<ellipse cx="${x}" cy="${y}" rx="${w / 2}" ry="${w * 0.33}" fill="${c}"/><path d="M${x - w * 0.25} ${y - 4} l8 -4 M${x - 2} ${y - 5} l8 -4" stroke="#efcc8f" stroke-width="2.2" stroke-linecap="round"/>`;
}
function books(x, y, n, seed = 1, maxH = 46) {
  const cols = ["#b5654a", "#4f6d7a", "#d5a24a", "#6d8b5c", "#8a6aa0", "#c8bfae", "#3f4f63", "#a8443c"];
  let s = "", cx = x;
  for (let i = 0; i < n; i++) {
    const w = 8 + ((i * 7 + seed * 3) % 6), h = maxH - ((i * 11 + seed * 5) % 16);
    s += r(cx, y - h, w, h, cols[(i + seed) % cols.length], 'rx="1"');
    cx += w + 1;
  }
  return s;
}
function boxes(x, y, n, seed, palette) {
  let s = "", cx = x;
  for (let i = 0; i < n; i++) {
    const w = 18 + ((i * 5 + seed) % 10), h = 24 + ((i * 7 + seed * 3) % 16);
    const c = palette[(i * 3 + seed) % palette.length];
    s += r(cx, y - h, w, h, c, 'rx="1.5"') + r(cx + 3, y - h + 6, w - 6, 6, "#fff", 'opacity=".55"');
    cx += w + 3;
  }
  return s;
}

// ------------------------------------------------------------------ scenes
// Each returns { bg, fg } SVG markup (internal constants only).

const DRAW = {
  cafe(p) {
    let jars = "";
    for (let i = 0; i < 5; i++) jars += `${r(150 + i * 26, 298 - (i % 2) * 6, 20, 30 + (i % 2) * 6, "#f2ead9", 'rx="4" opacity=".9"')}${r(150 + i * 26, 292 - (i % 2) * 6, 20, 7, "#7a5a3c", 'rx="2"')}`;
    let cups = "";
    for (let i = 0; i < 6; i++) cups += `<path d="M${520 + i * 34} 158 l3 -18 h20 l3 18 Z" fill="#fbfaf7"/>`;
    return {
      bg: `${wall(p, "#ead9c2", "#d9c3a5")}
        ${r(0, 0, STAGE_W, 22, "#3d4a44")}
        <path d="M0 22 H800" stroke="#c9a77b" stroke-width="3"/>
        ${glow(p)}
        ${r(0, 250, STAGE_W, 80, "#2f5249")}${r(0, 250, STAGE_W, 4, "#c9a77b")}
        ${shelf(500, 160, 230, "#8d6544")}${cups}
        ${shelf(500, 220, 230, "#8d6544")}${boxes(512, 220, 7, 2, ["#b3543f", "#3d5a6a", "#d8b26e", "#6d8b5c"])}
        ${r(0, 330, STAGE_W, 14, "#8d6544")}
        ${jars}
        <g transform="translate(560 252)">
          ${r(0, 0, 120, 78, "#c9ced3", 'rx="8"')}${r(0, 0, 120, 18, "#a9b0b6", 'rx="8"')}${r(8, 26, 104, 10, "#2c3236", 'rx="3"')}
          ${r(20, 36, 16, 14, "#4a5258", 'rx="2"')}${r(84, 36, 16, 14, "#4a5258", 'rx="2"')}
          <circle cx="60" cy="60" r="9" fill="#e9edf0" stroke="#8a9299" stroke-width="2"/>${r(-6, 74, 132, 6, "#7d858b", 'rx="2"')}
        </g>
        ${pendant(230, 70, "#2f5249", 22)}${pendant(570, 70, "#2f5249", 22)}
        ${plant(720, 332, 0.9, "#b5654a")}
        ${vignette(p)}`,
      fg: `<defs>${lgrad(`${p}zinc`, [[0, "#dfe3e6"], [1, "#a8b0b6"]])}</defs>
        ${counter(392, `url(#${p}zinc)`, "#7a5236", { lip: 16, panels: 8, panelC: "#000" })}
        ${r(0, 408, STAGE_W, 4, "#5c3c27")}
        ${cup(230, 392)}${cup(270, 392, "#2f5249")}
        <g transform="translate(610 392)"><ellipse cx="0" cy="0" rx="46" ry="6" fill="#d8d2c4"/>
          ${croissant(-14, -10, 0.9)}${croissant(16, -12, 0.8)}
          <path d="M-40 -2 C-40 -58 40 -58 40 -2 Z" fill="#eaf6fb" opacity=".35" stroke="#fff" stroke-opacity=".7" stroke-width="2"/>
          <circle cx="0" cy="-48" r="5" fill="#cfd6db"/></g>`,
    };
  },

  boulangerie(p) {
    let rack = "";
    const rows = [150, 222, 292];
    rows.forEach((y, ri) => {
      rack += shelf(30, y, 740, "#9b7350");
      for (let x = 60 + (ri % 2) * 20; x < 760; x += 46) rack += loaf(x, y - 11, 34 + ((x + ri) % 3) * 4, ri === 1 ? "#b77a3e" : "#c98a46");
    });
    let bag = "";
    [[214, 330, -8], [228, 330, 4], [244, 330, -2], [560, 330, 6], [574, 330, -6], [588, 330, 3]].forEach(([x, y, a]) => (bag += baguette(x, y, 120, a)));
    return {
      bg: `${wall(p, "#f3e6d0", "#e6d2b4")}
        ${r(0, 0, STAGE_W, 40, "#2f4c6e")}<path d="M0 40 H800" stroke="#d6b36a" stroke-width="3"/>
        ${glow(p)}${rack}
        ${bag}
        <path d="M196 330 L262 330 L254 360 L204 360 Z" fill="#b98b55"/><path d="M200 340 H258 M202 350 H256" stroke="#8e6639" stroke-width="2"/>
        <path d="M542 330 L608 330 L600 360 L550 360 Z" fill="#b98b55"/><path d="M546 340 H604 M548 350 H602" stroke="#8e6639" stroke-width="2"/>
        ${vignette(p)}`,
      fg: (() => {
        let pastries = "";
        for (let x = 40; x < 780; x += 92) {
          pastries += croissant(x, 420, 0.95) + `<rect x="${x + 22}" y="410" width="30" height="14" rx="3" fill="#8a5a33"/><rect x="${x + 22}" y="408" width="30" height="4" rx="2" fill="#5a3826"/>`
            + `<circle cx="${x + 70}" cy="416" r="11" fill="#e7b85f"/><circle cx="${x + 70}" cy="416" r="7" fill="#c0392b" opacity=".85"/>`;
        }
        return `<defs>${lgrad(`${p}glass`, [[0, "#ffffff", 0.55], [1, "#dff0f5", 0.25]])}</defs>
          ${r(0, 360, STAGE_W, 76, "#f7f1e6")}${pastries}
          ${r(0, 356, STAGE_W, 82, `url(#${p}glass)`)}
          <path d="M80 436 L150 358 M110 436 L180 358 M520 436 L590 358" stroke="#fff" stroke-width="5" opacity=".45"/>
          ${r(0, 352, STAGE_W, 6, "#c9a77b")}
          ${counter(436, "#c9a77b", "#8a5f3d", { lip: 8, panels: 6 })}`;
      })(),
    };
  },

  marche(p) {
    let trees = "";
    [[60, 120], [250, 90], [560, 100], [760, 130]].forEach(([x, y], i) => (trees += `<circle cx="${x}" cy="${y}" r="${80 + i * 6}" fill="${i % 2 ? "#a9c48f" : "#98b77f"}" opacity=".8"/>`));
    let stalls = "";
    for (let x = -20; x < 820; x += 180) stalls += `${r(x, 230, 150, 90, "#efe4cf", 'opacity=".75"')}<path d="M${x - 6} 230 h162 l-8 -26 h-146 Z" fill="${x % 360 ? "#6f9ab3" : "#d0705a"}" opacity=".7"/>`;
    let stripes = "";
    for (let x = 0; x < 800; x += 50) stripes += `<path d="M${x} 0 h25 v52 q-12.5 14 -25 0 Z" fill="#c44536"/><path d="M${x + 25} 0 h25 v52 q-12.5 14 -25 0 Z" fill="#f6efe2"/>`;
    const crate = (x, w, fill) => {
      let fruit = "";
      for (let i = 0; i < Math.floor(w / 20); i++) for (let j = 0; j < 2; j++) fruit += `<circle cx="${x + 12 + i * 20 + (j % 2) * 8}" cy="${398 - j * 10}" r="11" fill="${fill[(i + j) % fill.length]}"/>`;
      return `${fruit}${r(x, 400, w, 40, "#c79a62")}<path d="M${x} 414 h${w} M${x} 427 h${w}" stroke="#9c7243" stroke-width="2"/>`;
    };
    const tag = (x) => `${r(x, 432, 44, 30, "#2e3330", 'rx="3"')}<path d="M${x + 22} 432 l0 -10" stroke="#8a6a44" stroke-width="2.5"/><path d="M${x + 8} 444 h28 M${x + 8} 452 h18" stroke="#f3efe6" stroke-width="2" opacity=".85" stroke-linecap="round"/>`;
    return {
      bg: `<defs>${lgrad(`${p}sky`, [[0, "#cfe6f2"], [1, "#f3ecdc"]])}</defs>${r(0, 0, STAGE_W, STAGE_H, `url(#${p}sky)`)}
        ${trees}${r(0, 300, STAGE_W, 200, "#d9cdb5")}${stalls}
        <rect x="120" y="52" width="10" height="400" fill="#7d6a55"/><rect x="670" y="52" width="10" height="400" fill="#7d6a55"/>`,
      fg: `${stripes}${r(0, 0, STAGE_W, 8, "#a3392c")}
        ${r(0, 436, STAGE_W, 64, "#a77d4e")}
        ${crate(0, 140, ["#d8432f", "#e2553c", "#c63a2a"])}${crate(150, 140, ["#8dbb4a", "#a3c95a", "#d8432f"])}
        <g>${[0, 1, 2, 3, 4, 5].map((i) => `<path d="M${304 + i * 34} 400 q16 -40 30 0 Z" fill="${i % 2 ? "#5f9a46" : "#7cb55a"}"/>`).join("")}${r(300, 400, 200, 40, "#c79a62")}<path d="M300 414 h200 M300 427 h200" stroke="#9c7243" stroke-width="2"/></g>
        ${crate(510, 140, ["#f2c84b", "#f0b733", "#e9d36a"])}${crate(660, 140, ["#e57f2e", "#d8432f", "#f09a3e"])}
        ${tag(40)}${tag(200)}${tag(380)}${tag(560)}${tag(720)}`,
    };
  },

  epicerie(p) {
    let sh = "";
    const pal = ["#c0533f", "#e0b04f", "#4f7d8c", "#7aa35a", "#8a5a9c", "#e6e0d2", "#2f4f6f", "#d27a3a"];
    [130, 200, 270].forEach((y, i) => {
      sh += shelf(20, y, 760, "#b08a62") + boxes(28, y, 30, i * 3 + 1, pal);
    });
    let bottles = "";
    for (let x = 40; x < 780; x += 26) bottles += `<path d="M${x} 330 v-30 q0 -8 6 -10 v-10 h6 v10 q6 2 6 10 v30 Z" fill="${["#3f6b4a", "#7a2f3a", "#c9b27a", "#3d5a80"][(x / 26) % 4 | 0]}"/>`;
    return {
      bg: `${wall(p, "#f1e8d8", "#e2d3ba")}${r(0, 0, STAGE_W, 30, "#2f5d62")}${glow(p)}${sh}${shelf(20, 330, 760, "#b08a62")}${bottles}${vignette(p)}`,
      fg: `${counter(396, "#e9dcc6", "#4f7a6e", { lip: 14, panels: 5 })}
        <g transform="translate(230 396)"><path d="M-40 0 L-34 -30 L34 -30 L40 0 Z" fill="#b98b55"/><circle cx="-18" cy="-34" r="10" fill="#d8432f"/><circle cx="0" cy="-38" r="10" fill="#f2c84b"/><circle cx="18" cy="-34" r="10" fill="#8dbb4a"/></g>
        <g transform="translate(590 396)">${r(-22, -44, 44, 44, "#2c3236", 'rx="6"')}${r(-16, -38, 32, 12, "#9ccbb5", 'rx="2"')}
          ${[0, 1, 2].map((i) => [0, 1, 2].map((j) => `<circle cx="${-10 + j * 10}" cy="${-18 + i * 6}" r="2" fill="#cfd6db"/>`).join("")).join("")}</g>
        <g transform="translate(660 396)"><rect x="-16" y="-46" width="32" height="46" rx="8" fill="#eaf6fb" opacity=".5" stroke="#fff" stroke-width="2"/>
          ${[0, 1, 2, 3, 4].map((i) => `<circle cx="${-8 + (i % 3) * 8}" cy="${-8 - Math.floor(i / 2) * 9}" r="4" fill="${["#e2553c", "#f2c84b", "#7cb55a", "#8a5a9c", "#4f7d8c"][i]}"/>`).join("")}
          <rect x="-12" y="-52" width="24" height="7" rx="2" fill="#c0533f"/></g>`,
    };
  },

  pharmacie(p) {
    let sh = "";
    const pal = ["#ffffff", "#f6f8f8", "#eef4f3"];
    [120, 190, 260].forEach((y, i) => {
      let b = "";
      let cx = 30;
      for (let k = 0; k < 28; k++) {
        const w = 18 + ((k * 7 + i) % 9), h = 26 + ((k * 5 + i * 3) % 14);
        b += r(cx, y - h, w, h, pal[k % 3], 'rx="1.5" stroke="#d5dedc" stroke-width="1"') + r(cx, y - h + 8, w, 5, ["#3aa67a", "#4a90c2", "#e07a5f", "#8a6aa0"][(k + i) % 4], 'opacity=".85"');
        cx += w + 3;
      }
      sh += shelf(20, y, 760, "#d9dfdc") + b;
    });
    return {
      bg: `${wall(p, "#eef5f2", "#dce9e4")}${glow(p)}${sh}
        <g transform="translate(600 300)"><rect x="-44" y="-44" width="88" height="88" rx="10" fill="#1f2b28"/>
          <path d="M-12 -32 h24 v20 h20 v24 h-20 v20 h-24 v-20 h-20 v-24 h20 Z" fill="#35c26b"/>
          <circle cx="0" cy="0" r="70" fill="#35c26b" opacity=".08"/></g>
        ${plant(200, 300, 0.7, "#e6ecea")}${vignette(p)}`,
      fg: `${counter(398, "#f4f6f5", "#cfdcd7", { lip: 14, panels: 6, trim: "#35c26b" })}
        <g transform="translate(250 398)">${r(-30, -26, 60, 26, "#f7faf9", 'rx="3" stroke="#cfd8d5"')}${r(-30, -16, 60, 6, "#3aa67a", 'opacity=".8"')}${r(-20, -44, 40, 18, "#ffffff", 'rx="2" stroke="#cfd8d5"')}${r(-20, -38, 40, 4, "#4a90c2")}</g>
        <g transform="translate(560 398)">${r(-9, -40, 18, 40, "#e9f2f8", 'rx="5"')}${r(-4, -52, 8, 12, "#4a90c2", 'rx="2"')}${r(-9, -26, 18, 10, "#4a90c2", 'opacity=".5"')}</g>`,
    };
  },

  cabinet_medical(p) {
    let chart = "";
    [10, 8, 6, 5, 4, 3].forEach((s, i) => {
      for (let k = 0; k < i + 1; k++) chart += r(622 + k * (s + 3) - (i * (s + 3)) / 2 + 20, 90 + i * 18, s, s + 2, "#2b2f33");
    });
    return {
      bg: `${wall(p, "#e7eff4", "#d3e1ea")}${glow(p)}
        ${r(0, 340, STAGE_W, 160, "#c6d6e0")}
        ${picture(190, 90, 70, 52, "#b38b5d", ["#f6f1e5", "#f6f1e5", "#f6f1e5"])}<path d="M200 108 h50 M200 118 h40 M206 128 h38" stroke="#7b8a96" stroke-width="2"/><circle cx="246" cy="132" r="5" fill="#c94f3d"/>
        ${picture(190, 170, 70, 52, "#b38b5d", ["#f6f1e5", "#f6f1e5", "#f6f1e5"])}<path d="M200 188 h50 M200 198 h40 M206 208 h38" stroke="#7b8a96" stroke-width="2"/><circle cx="246" cy="212" r="5" fill="#2f6f8f"/>
        ${r(600, 76, 90, 150, "#fbfbf9", 'rx="3" stroke="#c8d2d8"')}${chart}
        ${r(540, 250, 130, 96, "#f4f7f8", 'rx="4" stroke="#c8d2d8"')}${r(548, 258, 114, 40, "#e3eef3")}<path d="M560 288 v-14 h8 v14 M590 288 v-20 h10 v20 M620 288 v-10 h12 v10" fill="#9ccbb5" stroke="#6f9e8a"/>
        <path d="M150 0 L150 60" stroke="#555" stroke-width="2"/><ellipse cx="150" cy="70" rx="30" ry="10" fill="#e9edf0"/>
        ${plant(120, 346, 0.8, "#dfe7ec")}${vignette(p)}`,
      fg: `${counter(414, "#f1ece4", "#b9a389", { lip: 12, panels: 0 })}
        <g transform="translate(640 414)">${r(-60, -92, 120, 78, "#2c3236", 'rx="6"')}${r(-54, -86, 108, 66, "#cfe3ee", 'rx="3"')}
          <path d="M-46 -60 h40 M-46 -50 h60 M-46 -40 h30" stroke="#7aa0b6" stroke-width="3" stroke-linecap="round"/>${r(-6, -14, 12, 14, "#4a5258")}${r(-30, -4, 60, 4, "#4a5258", 'rx="2"')}</g>
        <g transform="translate(220 414)">${r(-36, -6, 72, 6, "#fff", 'rx="1"')}<path d="M10 -9 l36 -6" stroke="#2f5d8a" stroke-width="3" stroke-linecap="round"/></g>`,
    };
  },

  gare(p) {
    let lines = "";
    lines += `<path d="M80 150 C180 120 260 200 380 170 S600 120 720 160" stroke="#c94f3d" stroke-width="5" fill="none"/>
      <path d="M100 240 C220 200 300 260 420 230 S620 200 730 250" stroke="#2f6f8f" stroke-width="5" fill="none"/>
      <path d="M200 90 L260 300 M560 80 L520 300" stroke="#d6a33a" stroke-width="5" fill="none"/>`;
    [[80, 150], [380, 170], [720, 160], [100, 240], [420, 230], [730, 250], [242, 238], [530, 210]].forEach(([x, y]) => (lines += `<circle cx="${x}" cy="${y}" r="7" fill="#fff" stroke="#38424d" stroke-width="3"/>`));
    return {
      bg: `${wall(p, "#dfe6ea", "#c9d4da")}${glow(p)}
        ${r(60, 60, 680, 260, "#f5f3ee", 'rx="6"')}${lines}
        ${r(0, 330, STAGE_W, 170, "#aab8c2")}
        <g transform="translate(660 110)"><circle r="34" fill="#fff" stroke="#38424d" stroke-width="5"/><path d="M0 0 V-22 M0 0 L16 8" stroke="#38424d" stroke-width="4" stroke-linecap="round"/></g>
        ${vignette(p)}`,
      fg: `<defs>${lgrad(`${p}gl`, [[0, "#ffffff", 0.18], [1, "#cfe6f2", 0.08]])}</defs>
        ${r(0, 0, 214, 500, "#5a6b78")}${r(586, 0, 214, 500, "#5a6b78")}${r(0, 0, 800, 46, "#5a6b78")}
        ${r(206, 40, 14, 370, "#38424d")}${r(580, 40, 14, 370, "#38424d")}${r(206, 40, 388, 12, "#38424d")}
        ${r(220, 52, 360, 352, `url(#${p}gl)`)}
        <path d="M240 200 L330 60 M270 230 L380 60 M500 380 L570 270" stroke="#fff" stroke-width="7" opacity=".22" stroke-linecap="round"/>
        <g opacity=".55">${[0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => `<circle cx="${388 + j * 8}" cy="${330 + i * 8}" r="1.8" fill="#38424d"/>`).join("")).join("")}</g>
        <g transform="translate(110 160)"><rect x="-56" y="-40" width="112" height="80" rx="8" fill="#2f3d48"/>
          <path d="M-26 -18 h52 a10 10 0 0 1 10 10 v20 a6 6 0 0 1 -6 6 h-60 a6 6 0 0 1 -6 -6 v-20 a10 10 0 0 1 10 -10 Z" fill="#f2f4f5"/>
          ${r(-20, -12, 16, 12, "#7fb3d5", 'rx="2"')}${r(4, -12, 16, 12, "#7fb3d5", 'rx="2"')}<circle cx="-18" cy="20" r="4" fill="#2f3d48"/><circle cx="18" cy="20" r="4" fill="#2f3d48"/></g>
        ${counter(404, "#b8c4cc", "#4b5a66", { lip: 16, panels: 4 })}
        <path d="M330 404 q70 -22 140 0 Z" fill="#8a98a3"/>`,
    };
  },

  hotel(p) {
    let cubbies = "";
    for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) {
      const x = 520 + j * 46, y = 90 + i * 46;
      cubbies += r(x, y, 40, 40, "#5e3f2b", 'rx="2"') + ((i + j) % 3 ? `<path d="M${x + 20} ${y + 8} v12" stroke="#d8b45a" stroke-width="2"/><circle cx="${x + 20}" cy="${y + 24}" r="4" fill="#d8b45a"/>` : r(x + 8, y + 26, 24, 10, "#f2ede2"));
    }
    return {
      bg: `${wall(p, "#e9d8bf", "#d3b996")}
        ${r(0, 0, STAGE_W, 500, "#000", 'opacity="0"')}
        ${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => r(i * 100 + 4, 0, 92, 500, "#000", 'opacity=".035"')).join("")}
        ${glow(p)}
        ${r(510, 80, 246, 196, "#7a5238", 'rx="4"')}${cubbies}
        ${picture(150, 100, 120, 90, "#b8924f", ["#9fc0c9", "#6f8f6a", "#f1d48a"])}
        <g transform="translate(110 210)"><path d="M0 0 v-30" stroke="#b8924f" stroke-width="3"/><path d="M-12 -30 h24 l-6 -20 h-12 Z" fill="#f6e7c6"/><ellipse cx="0" cy="-30" rx="40" ry="26" fill="#ffe6a8" opacity=".25"/></g>
        ${plant(80, 350, 1.2, "#3c3530")}${vignette(p)}`,
      fg: `<defs>${lgrad(`${p}marble`, [[0, "#f7f4ee"], [1, "#e4ddd0"]])}</defs>
        ${counter(398, `url(#${p}marble)`, "#6e4a33", { lip: 18, panels: 5 })}
        ${r(0, 416, STAGE_W, 5, "#c9a560")}
        <g transform="translate(250 398)"><ellipse cx="0" cy="0" rx="20" ry="4" fill="#8a6a2c"/><path d="M-16 -2 Q-16 -24 0 -24 Q16 -24 16 -2 Z" fill="#d8b45a"/><circle cx="0" cy="-27" r="3.5" fill="#b8924f"/><path d="M-8 -16 q4 -6 10 -4" stroke="#fff3c4" stroke-width="2" fill="none"/></g>
        <g transform="translate(620 398)"><path d="M-12 0 L-10 -28 L10 -28 L12 0 Z" fill="#eaf6fb" opacity=".6"/>
          ${[[-14, -52, "#e8899a"], [0, -60, "#f2c84b"], [14, -50, "#e8899a"], [-4, -44, "#fff"], [8, -42, "#c96b8a"]].map(([x, y, c]) => `<path d="M0 -26 L${x} ${y + 6}" stroke="#5f8a5a" stroke-width="2"/><circle cx="${x}" cy="${y}" r="8" fill="${c}"/>`).join("")}</g>`,
    };
  },

  rue(p) {
    const facade = (x, w, c, roof) => {
      let wins = "";
      for (let fy = 0; fy < 4; fy++) for (let fx = 0; fx < Math.floor(w / 56); fx++) {
        const wx = x + 16 + fx * 56, wy = 70 + fy * 72;
        wins += r(wx, wy, 28, 46, "#4d6472", 'rx="2"') + r(wx + 2, wy + 2, 24, 42, "#9fbccc") + `<path d="M${wx + 14} ${wy + 2} v42" stroke="#f3ecdf" stroke-width="2"/>`;
        if (fy === 1 || fy === 3) wins += `<path d="M${wx - 4} ${wy + 40} h36 M${wx - 4} ${wy + 50} h36 M${wx} ${wy + 40} v10 M${wx + 8} ${wy + 40} v10 M${wx + 16} ${wy + 40} v10 M${wx + 24} ${wy + 40} v10" stroke="#2b2f33" stroke-width="2"/>`;
      }
      return `${r(x, 40, w, 460, c)}<path d="M${x - 6} 40 L${x + 14} 6 L${x + w - 14} 6 L${x + w + 6} 40 Z" fill="${roof}"/>${r(x + w * 0.3, -6, 14, 18, "#a4552f")}
        ${wins}<path d="M${x} 130 h${w} M${x} 202 h${w} M${x} 274 h${w}" stroke="#000" stroke-opacity=".06" stroke-width="3"/>`;
    };
    return {
      bg: `<defs>${lgrad(`${p}sky`, [[0, "#a9d3ea"], [1, "#e8f3f6"]])}</defs>${r(0, 0, STAGE_W, STAGE_H, `url(#${p}sky)`)}
        ${facade(-20, 300, "#efe4d0", "#7d8b96")}${facade(530, 300, "#e9dcc4", "#6f7d88")}
        ${r(280, 120, 250, 380, "#dce6ea")}${facade(296, 220, "#e3d6bf", "#8a97a1")}
        ${r(0, 360, STAGE_W, 140, "#c9b89a")}
        ${r(-20, 352, 300, 60, "#2f5d62")}${r(530, 352, 300, 60, "#8c3f3a")}
        ${[0, 1, 2, 3, 4, 5].map((i) => `<path d="M${-20 + i * 50} 352 h50 l-6 22 h-38 Z" fill="${i % 2 ? "#e7ddc8" : "#2f5d62"}"/>`).join("")}
        <g transform="translate(250 300)"><rect x="-4" y="0" width="8" height="200" fill="#2b2f33"/><path d="M-14 0 h28 l-6 -26 h-16 Z" fill="#2b2f33"/><rect x="-9" y="-22" width="18" height="18" fill="#ffe7a3" opacity=".8"/></g>
        <g transform="translate(560 160)"><rect x="-6" y="-6" width="96" height="44" rx="6" fill="#f3f1ea"/><rect x="-2" y="-2" width="88" height="36" rx="4" fill="#1f4f8a"/><rect x="2" y="2" width="80" height="28" rx="3" fill="none" stroke="#f3f1ea" stroke-width="2"/><path d="M14 16 h56" stroke="#f3f1ea" stroke-width="4" stroke-linecap="round" opacity=".9"/></g>
        <g transform="translate(700 240)"><circle r="70" fill="#7fae6a"/><circle cx="-40" cy="30" r="50" fill="#6f9c5d"/><circle cx="40" cy="36" r="46" fill="#8bbb73"/><rect x="-6" y="60" width="12" height="200" fill="#7d6a55"/></g>`,
      fg: "",
    };
  },

  palier(p) {
    return {
      bg: `${wall(p, "#efe3cf", "#dfcfb3")}
        ${r(0, 380, STAGE_W, 120, "#cdb99a")}
        <defs>${lgrad(`${p}hall`, [[0, "#7a6656"], [1, "#4e3f35"]])}</defs>
        ${r(232, 30, 336, 470, "#f6f0e6")}${r(248, 44, 304, 456, `url(#${p}hall)`)}
        <ellipse cx="400" cy="140" rx="140" ry="90" fill="#ffd79a" opacity=".18"/>
        ${r(270, 120, 70, 90, "#8f7a64", 'rx="2" opacity=".7"')}
        <path d="M500 150 h30 M506 150 v14 M524 150 v14" stroke="#c9b28c" stroke-width="3"/><path d="M500 166 c0 24 10 40 6 70" stroke="#8c3f3a" stroke-width="10" fill="none" stroke-linecap="round"/>
        <path d="M248 44 L176 22 L176 500 L248 500 Z" fill="#9c6b45"/><path d="M188 60 L236 72 L236 230 L188 224 Z M188 270 L236 272 L236 440 L188 446 Z" fill="#000" opacity=".1"/>
        <circle cx="236" cy="270" r="5" fill="#d8b45a"/>
        ${r(612, 250, 26, 40, "#f6f0e6", 'rx="3" stroke="#d3c4ab"')}${r(620, 262, 10, 16, "#e9e2d4", 'rx="2"')}
        <g transform="translate(620 120)"><rect x="-28" y="-22" width="56" height="34" rx="4" fill="#b8924f"/><rect x="-22" y="-16" width="44" height="22" rx="2" fill="#f3ecdc"/><path d="M-14 -5 h28" stroke="#8a6a44" stroke-width="3"/></g>
        ${plant(700, 380, 1.3, "#c97b5a")}${vignette(p)}`,
      fg: "",
    };
  },

  cuisine(p) {
    let tiles = "";
    for (let y = 160; y < 330; y += 18) for (let x = ((y / 18) % 2) * -16; x < 800; x += 32) tiles += r(x + 1, y + 1, 30, 16, "#f4f1ea", 'rx="2"');
    return {
      bg: `${wall(p, "#f1ebe0", "#e5dccd")}
        ${r(0, 160, STAGE_W, 170, "#dcd6ca")}${tiles}
        ${r(0, 20, 300, 130, "#8faa8b", 'rx="4"')}${r(500, 20, 300, 130, "#8faa8b", 'rx="4"')}
        ${[0, 1, 2].map((i) => r(10 + i * 96, 28, 88, 114, "#9db898", 'rx="3"') + r(500 + 10 + i * 96, 28, 88, 114, "#9db898", 'rx="3"') + `<rect x="${48 + i * 96}" y="122" width="12" height="4" rx="2" fill="#d8b45a"/><rect x="${538 + i * 96}" y="122" width="12" height="4" rx="2" fill="#d8b45a"/>`).join("")}
        ${r(0, 330, STAGE_W, 16, "#c9a77b")}${r(0, 346, STAGE_W, 154, "#8faa8b")}
        <g transform="translate(600 330)"><path d="M-26 0 L-22 -40 Q0 -50 22 -40 L26 0 Z" fill="#c94f3d"/><path d="M22 -34 q16 2 12 22" stroke="#c94f3d" stroke-width="6" fill="none"/><path d="M-22 -30 L-36 -40" stroke="#c94f3d" stroke-width="6" stroke-linecap="round"/><rect x="-8" y="-52" width="16" height="6" rx="3" fill="#2b2f33"/></g>
        <g transform="translate(210 330)"><path d="M-40 -4 Q0 26 40 -4 Z" fill="#e7ddc8"/><circle cx="-16" cy="-12" r="11" fill="#d8432f"/><circle cx="4" cy="-16" r="11" fill="#f2c84b"/><circle cx="22" cy="-10" r="10" fill="#8dbb4a"/><path d="M-40 -4 Q0 26 40 -4" stroke="#c9b89a" stroke-width="2" fill="none"/></g>
        ${[0, 1, 2].map((i) => r(670 + i * 30, 300, 22, 30, ["#f3ecdc", "#e9d7b8", "#f3ecdc"][i], 'rx="3"') + r(670 + i * 30, 296, 22, 6, "#8d6544", 'rx="2"')).join("")}
        ${plant(120, 330, 0.7, "#e7ddc8")}
        ${vignette(p)}`,
      fg: `${r(0, 440, STAGE_W, 60, "#b98a5e")}${r(0, 436, STAGE_W, 8, "#c99a6c")}
        ${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => r(i * 80, 444, 40, 56, "#fff", 'opacity=".08"')).join("")}
        ${cup(250, 440, "#f3ecdc")}${cup(590, 440, "#4f7d8c")}`,
    };
  },

  salon(p) {
    return {
      bg: `${wall(p, "#e8d6c3", "#d9c0a6")}
        ${[...Array(12)].map((_, i) => `<path d="M${i * 70 + 20} 0 v330" stroke="#fff" stroke-opacity=".12" stroke-width="18"/>`).join("")}
        ${glow(p)}
        ${picture(170, 80, 90, 66, "#2f2a26", ["#c7dbe0", "#7d9a76", "#f1d48a"])}${picture(280, 60, 56, 70, "#b8924f", ["#e9c9b8", "#c98a6a", "#fff"])}
        ${picture(470, 70, 64, 50, "#b8924f", ["#d8e4d0", "#9cb38a", "#f3e0a8"])}
        ${r(590, 40, 170, 300, "#8a6142", 'rx="3"')}
        ${[90, 160, 230, 300].map((y, i) => r(598, y, 154, 6, "#6e4a33") + books(602, y, 11, i + 2, 48)).join("")}
        <g transform="translate(110 340)"><path d="M0 0 V-220" stroke="#3a3a3a" stroke-width="4"/><path d="M-30 -220 L-20 -260 L20 -260 L30 -220 Z" fill="#f2e3c4"/><ellipse cx="0" cy="-210" rx="70" ry="40" fill="#ffe6a8" opacity=".2"/></g>
        ${r(0, 400, STAGE_W, 100, "#a88d70")}
        <path d="M150 300 Q150 270 180 270 L620 270 Q650 270 650 300 L650 420 L150 420 Z" fill="#c98f4e"/>
        <path d="M130 330 Q130 310 150 310 L170 310 L170 430 L130 430 Z M670 330 Q670 310 650 310 L630 310 L630 430 L670 430 Z" fill="#b87d40"/>
        <rect x="190" y="290" width="70" height="54" rx="14" fill="#2f5d62" transform="rotate(-8 225 317)"/><rect x="540" y="292" width="70" height="54" rx="14" fill="#e7ddc8" transform="rotate(7 575 319)"/>
        ${plant(700, 400, 1.2, "#e7ddc8")}${vignette(p)}`,
      fg: "",
    };
  },

  bureau(p) {
    let city = "";
    [[530, 120, 40], [572, 160, 34], [610, 100, 46], [660, 140, 30], [694, 90, 50], [748, 150, 40]].forEach(([x, y, w], i) => {
      city += r(x, y, w, 300, i % 2 ? "#9fb6c6" : "#b4c7d4");
      for (let wy = y + 10; wy < 330; wy += 16) city += r(x + 6, wy, w - 12, 6, "#e6eff5", 'opacity=".6"');
    });
    return {
      bg: `${wall(p, "#eceae5", "#dcd8d0")}${glow(p)}
        <defs>${lgrad(`${p}sky`, [[0, "#cfe3ef"], [1, "#eef5f8"]])}</defs>
        ${r(510, 30, 290, 330, `url(#${p}sky)`)}${city}<path d="M510 30 v330 M610 30 v330 M710 30 v330" stroke="#7d8a94" stroke-width="5"/>${r(504, 24, 300, 8, "#7d8a94")}
        ${picture(180, 90, 110, 80, "#2f2a26", ["#e7ddc8", "#c4704f", "#2f5d62"])}
        ${r(60, 210, 220, 140, "#8a6142", 'rx="3"')}${[260, 320].map((y, i) => r(66, y, 208, 6, "#6e4a33") + books(72, y, 12, i + 4, 44)).join("")}
        ${plant(250, 210, 0.8, "#2f2a26")}
        ${r(0, 360, STAGE_W, 140, "#c3bcb0")}${vignette(p)}`,
      fg: `${counter(410, "#e3d7c3", "#8a6a4e", { lip: 14, panels: 0 })}${r(0, 424, STAGE_W, 76, "#000", 'opacity=".05"')}
        <g transform="translate(640 410)"><path d="M-70 0 L-58 -86 L58 -86 L70 0 Z" fill="#9aa3ab"/><circle cx="0" cy="-44" r="7" fill="#b8c0c7"/>${r(-80, -4, 160, 6, "#7d868e", 'rx="2"')}</g>
        <g transform="translate(220 410)">${r(-36, -6, 64, 6, "#fffdf6", 'rx="1"')}<path d="M-28 -3 h44" stroke="#9aa3ab" stroke-width="1"/><path d="M22 -10 l30 -4" stroke="#2b2f33" stroke-width="3" stroke-linecap="round"/>
          <path d="M-70 0 L-72 -38 L-54 -38 L-56 0 Z" fill="#eaf6fb" opacity=".6" stroke="#fff"/>${r(-70, -20, 13, 18, "#bfe0f2", 'opacity=".7"')}</g>`,
    };
  },

  salle_examen(p) {
    return {
      bg: `${wall(p, "#e9ece6", "#d8ddd4")}${glow(p)}
        ${r(70, 80, 230, 150, "#fbfbf9", 'rx="4" stroke="#b9c0b5" stroke-width="5"')}<path d="M92 110 h120 M92 130 h160 M92 150 h90" stroke="#8fa3b5" stroke-width="3" stroke-linecap="round" opacity=".5"/>${r(120, 230, 130, 8, "#b9c0b5", 'rx="2"')}
        <g transform="translate(610 110)"><circle r="36" fill="#fff" stroke="#3a4148" stroke-width="5"/>${[...Array(12)].map((_, i) => `<path d="M0 -30 v5" stroke="#3a4148" stroke-width="2" transform="rotate(${i * 30})"/>`).join("")}<path d="M0 0 V-22 M0 0 L14 6" stroke="#3a4148" stroke-width="4" stroke-linecap="round"/></g>
        ${r(540, 170, 160, 180, "#cfd8de", 'rx="2"')}${[...Array(11)].map((_, i) => r(540, 176 + i * 16, 160, 9, "#f3f5f6")).join("")}
        ${r(0, 360, STAGE_W, 140, "#c4c9c0")}${vignette(p)}`,
      fg: `${counter(412, "#e6dccb", "#a78b6c", { lip: 12, panels: 0 })}
        <g transform="translate(230 412)">${r(-40, -10, 80, 10, "#fff", 'rx="1"')}${r(-36, -14, 76, 6, "#f6f3ec", 'rx="1"')}<path d="M30 -16 l40 -6" stroke="#2f5d8a" stroke-width="3" stroke-linecap="round"/></g>
        <g transform="translate(590 412)"><path d="M-14 0 h28 v-4 l-10 -14 l10 -14 v-4 h-28 v4 l10 14 l-10 14 Z" fill="#eaf6fb" stroke="#8a6a44" stroke-width="3"/><path d="M-6 -4 h12 l-6 -8 Z" fill="#d8b45a"/></g>`,
    };
  },

  plateau_debat(p) {
    let panels = "";
    for (let i = 0; i < 9; i++) panels += r(i * 92 - 10, 40 + (i % 2) * 20, 80, 220, i % 3 === 1 ? "#2f5d8a" : "#24365a", 'rx="4" opacity=".75"');
    return {
      bg: `<defs>${lgrad(`${p}st`, [[0, "#141c33"], [1, "#2a3654"]])}
          <radialGradient id="${p}spot" cx="50%" cy="40%" r="50%"><stop offset="0" stop-color="#8fb6ff" stop-opacity=".45"/><stop offset="1" stop-color="#8fb6ff" stop-opacity="0"/></radialGradient></defs>
        ${r(0, 0, STAGE_W, STAGE_H, `url(#${p}st)`)}${panels}
        <path d="M0 300 h800" stroke="#e0a43a" stroke-width="3" opacity=".8"/><path d="M0 312 h800" stroke="#e0a43a" stroke-width="1.5" opacity=".5"/>
        <ellipse cx="400" cy="220" rx="260" ry="220" fill="url(#${p}spot)"/>
        ${[120, 680].map((x) => `<path d="M${x} 0 L${x - 70} 500 L${x + 70} 500 Z" fill="#fff" opacity=".04"/>`).join("")}
        ${r(0, 330, STAGE_W, 170, "#1b2440")}`,
      fg: `<defs>${lgrad(`${p}lec`, [[0, "#3a4b73"], [1, "#1f2a45"]])}</defs>
        <path d="M290 392 L510 392 L494 500 L306 500 Z" fill="url(#${p}lec)"/>
        <path d="M276 380 L524 380 L512 398 L288 398 Z" fill="#4a5f8f"/>${r(330, 430, 140, 4, "#e0a43a", 'rx="2"')}
        <path d="M430 382 C430 360 420 345 410 336" stroke="#2b2f33" stroke-width="3.5" fill="none" stroke-linecap="round"/><rect x="401" y="326" width="12" height="16" rx="6" fill="#2b2f33" transform="rotate(-35 407 334)"/>`,
    };
  },

  visio(p) {
    return {
      bg: `<defs><filter id="${p}blur" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="5"/></filter></defs>
        <g filter="url(#${p}blur)">${wall(p, "#e7dccd", "#d6c6b1")}
          ${r(80, 60, 200, 300, "#8a6142", 'rx="3"')}${[130, 200, 270, 340].map((y, i) => r(86, y, 188, 6, "#6e4a33") + books(92, y, 12, i + 1, 50)).join("")}
          ${picture(530, 80, 110, 80, "#2f2a26", ["#c7dbe0", "#7d9a76", "#f1d48a"])}
          ${plant(640, 330, 1.4, "#e7ddc8")}<path d="M560 0 v40" stroke="#333" stroke-width="2"/><ellipse cx="560" cy="50" rx="26" ry="12" fill="#f2e3c4"/></g>`,
      fg: `<defs><filter id="${p}sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="2" stdDeviation="3" flood-opacity=".35"/></filter></defs>
        <path fill-rule="evenodd" fill="#1c1f26" d="M0 0 H800 V500 H0 Z M24 24 H776 V476 H24 Z"/>
        <path fill-rule="evenodd" fill="#1c1f26" d="M24 24 h20 a20 20 0 0 0 -20 20 Z M776 24 v20 a20 20 0 0 0 -20 -20 Z M24 476 v-20 a20 20 0 0 0 20 20 Z M776 476 h-20 a20 20 0 0 0 20 -20 Z"/>
        <g transform="translate(400 448)" filter="url(#${p}sh)">
          <rect x="-96" y="-22" width="192" height="44" rx="22" fill="#2b2f38" opacity=".92"/>
          <circle cx="-56" cy="0" r="15" fill="#3d4350"/><rect x="-60" y="-9" width="8" height="13" rx="4" fill="#fff"/><path d="M-63 0 a7 7 0 0 0 14 0 M-56 7 v4" stroke="#fff" stroke-width="2" fill="none"/>
          <circle cx="-14" cy="0" r="15" fill="#3d4350"/><rect x="-23" y="-6" width="13" height="12" rx="2" fill="#fff"/><path d="M-10 -2 l6 -3 v10 l-6 -3 Z" fill="#fff"/>
          <circle cx="28" cy="0" r="15" fill="#3d4350"/><path d="M20 -6 h16 v10 h-10 l-4 4 v-4 h-2 Z" fill="#fff"/>
          <rect x="52" y="-13" width="36" height="26" rx="13" fill="#e04b3c"/><path d="M60 2 q10 -8 20 0" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/></g>
        <g transform="translate(646 340)" filter="url(#${p}sh)"><rect width="116" height="84" rx="10" fill="#4a5060"/>
          <circle cx="58" cy="36" r="14" fill="#c9cdd6"/><path d="M30 84 q28 -40 56 0 Z" fill="#c9cdd6"/><rect width="116" height="84" rx="10" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="2"/></g>
        <g transform="translate(44 44)"><circle cx="8" cy="8" r="6" fill="#e04b3c"/></g>`,
    };
  },
};

// ------------------------------------------------------------------ styles

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected || typeof document === "undefined") return;
  stylesInjected = true;
  const st = document.createElement("style");
  st.textContent = `
.sc-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.sc-layer>svg{width:100%;height:100%;display:block}
.sc-bg{z-index:0}.sc-fg{z-index:2}.sc-ui{z-index:3;container-type:size}
.sc-board{position:absolute;top:5%;max-width:min(36%,270px);min-width:min(30%,140px);font-size:12px;font-size:clamp(9.5px,1.75cqw,15px);line-height:1.3;
  padding:.75em .9em .8em;border-radius:.55em;box-shadow:0 .3em .9em rgba(0,0,0,.22);pointer-events:auto;overflow:hidden;max-height:62%}
.sc-board.left{left:3%}.sc-board.right{right:3%}
.sc-board-title{font-weight:700;font-size:1.12em;margin:0 0 .35em;letter-spacing:.02em}
.sc-board ul{list-style:none;margin:0;padding:0}
.sc-board li{display:flex;justify-content:space-between;align-items:baseline;gap:.8em;padding:.12em 0}
.sc-board li .l{flex:1 1 auto;min-width:0;overflow-wrap:break-word}.sc-board li .v{flex:0 1 auto;max-width:55%;text-align:right;font-variant-numeric:tabular-nums;overflow-wrap:break-word}.sc-board li .v.nw{flex:none;max-width:none;white-space:nowrap}
.sc-board--chalk{background:#2d3a34;color:#f2efe6;border:.45em solid #9b7350;font-family:"Segoe Print","Bradley Hand","Comic Sans MS",ui-rounded,system-ui,sans-serif}
.sc-board--chalk .sc-board-title{text-align:center;color:#ffe9a8}
.sc-board--chalk li{border-bottom:1px dashed rgba(242,239,230,.25)}
.sc-board--paper{background:#fffdf7;color:#2b2f33;border:1px solid #e3dccd;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;transform:rotate(-1deg)}
.sc-board--paper .sc-board-title{border-bottom:2px solid #c9a77b;padding-bottom:.2em}
.sc-board--paper li{border-bottom:1px solid #efe8da}
.sc-board--departures{background:#101826;color:#ffcf5a;border:.3em solid #38424d;font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;border-radius:.3em}
.sc-board--departures .sc-board-title{color:#fff;text-transform:uppercase;letter-spacing:.12em;font-size:1em}
.sc-board--departures li{border-bottom:1px solid rgba(255,255,255,.08)}
.sc-board--screen{background:rgba(16,24,44,.88);color:#eef3ff;border:1px solid rgba(143,182,255,.5);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
.sc-board--screen .sc-board-title{color:#ffcf5a}
.sc-board--screen li{border-bottom:1px solid rgba(255,255,255,.1)}
@container (max-width: 480px){.sc-board{max-width:34%;min-width:0;font-size:9px;padding:.6em .7em}}
@container (orientation: portrait){.sc-board{top:auto!important;bottom:3%;max-width:none;width:auto;left:4%;right:4%;max-height:34%}}
@media (prefers-reduced-motion: reduce){.sc-board--paper{transform:none}}
`;
  document.head.appendChild(st);
}

// ------------------------------------------------------------------ render

function svgLayer(cls, markup) {
  const div = document.createElement("div");
  div.className = `sc-layer ${cls}`;
  div.setAttribute("aria-hidden", "true");
  // markup comes only from the internal drawing functions above (no user data)
  div.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${STAGE_W} ${STAGE_H}" preserveAspectRatio="xMidYMid slice" focusable="false">${markup}</svg>`;
  return div;
}

function cleanProps(props) {
  if (!props || typeof props !== "object") return null;
  const items = Array.isArray(props.items) ? props.items
    .filter((it) => it && (it.label || it.value))
    .slice(0, 8)
    .map((it) => ({ label: String(it.label ?? "").slice(0, 60), value: String(it.value ?? "").slice(0, 40) })) : [];
  const title = String(props.title ?? "").slice(0, 60);
  if (!title && !items.length) return null;
  return { title, items };
}

function buildBoard(def, props) {
  const board = document.createElement("div");
  const style = def.board?.style || "paper";
  board.className = `sc-board sc-board--${style} ${def.board?.side === "right" ? "right" : "left"}`;
  if (def.board?.top) board.style.top = def.board.top;
  board.setAttribute("role", "note");
  if (props.title) {
    const t = document.createElement("div");
    t.className = "sc-board-title";
    t.textContent = props.title;
    board.appendChild(t);
    board.setAttribute("aria-label", props.title);
  }
  if (props.items.length) {
    const ul = document.createElement("ul");
    for (const it of props.items) {
      const li = document.createElement("li");
      const l = document.createElement("span");
      l.className = "l";
      l.textContent = it.label;
      const v = document.createElement("span");
      // short values ("1,20 €", "Voie 3") never break; long ones may wrap
      v.className = String(it.value || "").length <= 12 ? "v nw" : "v";
      v.textContent = it.value;
      li.append(l, v);
      ul.appendChild(li);
    }
    board.appendChild(ul);
  }
  return board;
}

/**
 * Render a scene into `container`.
 * props: undefined → the scene's defaultProps (if any); null → no board;
 *        { title, items: [{label, value}] } → that board.
 */
export function renderScene(container, sceneId, props) {
  if (!container) throw new Error("renderScene: container is required");
  injectStyles();
  if (getComputedStyle(container).position === "static") container.style.position = "relative";
  if (!container.style.overflow) container.style.overflow = "hidden";
  let layers = [];

  function draw(id, pr) {
    for (const l of layers) l.remove();
    layers = [];
    const sid = SCENES[id] ? id : "cafe";
    const def = SCENES[sid];
    const p = `sc${++sceneUid}-`;
    const { bg, fg } = DRAW[sid](p);
    const bgL = svgLayer("sc-bg", bg);
    layers.push(bgL);
    container.insertBefore(bgL, container.firstChild);
    if (fg) {
      const fgL = svgLayer("sc-fg", fg);
      layers.push(fgL);
      container.appendChild(fgL);
    }
    const board = cleanProps(pr === undefined ? def.defaultProps : pr);
    if (board) {
      const ui = document.createElement("div");
      ui.className = "sc-layer sc-ui";
      ui.appendChild(buildBoard(def, board));
      layers.push(ui);
      container.appendChild(ui);
    }
    container.dataset.scene = sid;
  }

  draw(sceneId, props);
  return {
    update(id, pr) { draw(id, pr); },
    destroy() {
      for (const l of layers) l.remove();
      layers = [];
      delete container.dataset.scene;
    },
  };
}
