// Illustrated conversation partner: a flat-vector, head-and-shoulders SVG
// avatar generated from the activity persona, with idle / listening /
// thinking / speaking states, five expressions and a lip-sync mouth.
//
// Layout contract (shared with public/scenes.js): the avatar SVG uses the
// same viewBox (0 0 800 500) and preserveAspectRatio ("xMidYMid slice") as
// the scene layers, and sits at z-index 1 between the scene background (0)
// and the scene foreground (2, counters/desks). Render the scene and the
// avatar into the SAME container (in any order) and the avatar appears
// standing behind the counter at any container aspect ratio.
//
// Performance: the SVG is built once per persona; animation only updates a
// handful of attributes per frame (transforms and a few path "d" strings).

const NS = "http://www.w3.org/2000/svg";
export const STAGE = { w: 800, h: 500, aspect: "xMidYMid slice" };

let uidCounter = 0;
const reduceMotionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

// ------------------------------------------------------------------ palette

const SKIN = {
  1: "#f6dcc8",
  2: "#ecc3a2",
  3: "#d6a079",
  4: "#b57a52",
  5: "#87573a",
  6: "#5c3a26",
};
const HAIR = {
  black: "#211b18",
  brown: "#5b3b26",
  auburn: "#8c3f22",
  blonde: "#d8b36e",
  grey: "#a8a39c",
  white: "#e6e2da",
};
const HEADSCARF = ["#2f5d62", "#7a4b6a", "#c9a27e", "#34476b", "#8f5a3c", "#5e7d4f"];
const CASUAL = ["#4f7c8a", "#c4704f", "#6d8b5c", "#7a6aa6", "#d1a046", "#3f5a80", "#b35d6b"];
const SUIT = ["#2e3a4f", "#3c3f46", "#4a3b34", "#253248"];
const SMART = ["#8a6d4f", "#5d6b7a", "#6b5a74", "#4f6b5e"];
const CARDIGAN = ["#a7624c", "#6f7f5a", "#8d7aa8", "#c49a5c", "#5f7891"];
const APRON = ["#2f5d62", "#b0573e", "#3c4f6e", "#efe6d5"];
const SHIRT = ["#f4efe6", "#dce6ee", "#f2e3d3", "#e3eadf"];
const SCARF = ["#c0473b", "#2f6f8f", "#d29a3a", "#7a4b6a"];

function hash(str) {
  let h = 2166136261;
  for (const ch of String(str || "")) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const pick = (arr, h, salt = 0) => arr[(h + salt * 7919) % arr.length];

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex([r, g, b]) {
  return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
}
function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex(A.map((v, i) => v + (B[i] - v) * t));
}
const shade = (hex, t) => mix(hex, "#1a0f0a", t);
const tint = (hex, t) => mix(hex, "#ffffff", t);

// ------------------------------------------------------------------ persona

const SENIORITY_AGE = { student: 20, junior: 27, experienced: 40, senior: 55, retired: 70 };
const HAIRSTYLES = ["short", "medium", "long", "curly", "coily", "bun", "braids", "bald", "headscarf"];
const OUTFITS = ["apron", "suit", "casual", "smart", "medical", "uniform", "cardigan"];

const ROLE_OUTFIT = [
  [/boulang|pâtiss|patiss|boucher|bouch|fromag|primeur|maraîch|maraich|épici|epici|commer[çc]ant|marchand|vendeu|serveu|barista|cuisin|caf[ée]|traiteur|fleurist|poissonn/i, "apron"],
  [/m[ée]decin|docteur|pharmac|infirmi|dentist|kin[ée]|sage-femme|chirurg|généraliste|generaliste/i, "medical"],
  [/grand-p|grand-m|grand p|grand m|grand-parent|papi|papy|mamie|grand-père|grand-mère/i, "cardigan"],
  [/guichet|agent|contr[ôo]leu|r[ée]ception|concierge|h[ôo]tel|sncf|gare|steward|h[ôo]tesse|douan|policier|gendarme/i, "uniform"],
  [/recrut|directeur|directrice|drh|manager|responsable|ressources humaines|banquier|banquière|avocat|notaire|maire|fonctionnaire|employ[ée] de pr[ée]fecture/i, "suit"],
  [/examinat|jury|professeur|prof|enseignant|journaliste|animat|mod[ée]rat/i, "smart"],
  [/[ée]tudiant|lyc[ée]en|coloc/i, "casual"],
];
const REL_OUTFIT = {
  shopkeeper: "apron", health: "medical", interviewer: "suit", official: "suit", examiner: "smart",
  service: "uniform", colleague: "smart", debater: "smart", friend: "casual", neighbour: "casual",
  family: "casual", stranger: "casual",
};

function clampNum(v, lo, hi, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
}

export function resolveOutfit(persona) {
  const p = persona || {};
  const ap = p.appearance || {};
  if (OUTFITS.includes(ap.outfit)) return ap.outfit;
  const role = String(p.role || "");
  for (const [re, o] of ROLE_OUTFIT) if (re.test(role)) return o;
  const age = ageOf(p);
  if (p.relationship === "family" && age >= 62) return "cardigan";
  if (p.seniority === "retired" && (p.relationship === "neighbour" || p.relationship === "family")) return "cardigan";
  return REL_OUTFIT[p.relationship] || "casual";
}

function ageOf(p) {
  if (p && p.age != null && Number.isFinite(Number(p.age))) return clampNum(p.age, 16, 95, 35);
  return SENIORITY_AGE[p?.seniority] || 35;
}

function norm(persona) {
  const p = persona || {};
  const ap = p.appearance || {};
  const female = p.gender === "female";
  const male = p.gender === "male";
  const age = ageOf(p);
  const h = hash(`${p.name || ""}|${p.role || ""}|${p.gender || ""}`);
  const skinN = Math.round(clampNum(ap.skin, 1, 6, 3));
  let hairStyle = HAIRSTYLES.includes(ap.hair) ? ap.hair : (female ? pick(["medium", "long", "bun", "curly"], h) : "short");
  let hairColor = HAIR[ap.hairColor] ? ap.hairColor : null;
  if (!hairColor) hairColor = age >= 68 ? "white" : age >= 56 ? "grey" : skinN >= 4 ? "black" : pick(["brown", "black", "brown", "auburn", "blonde"], h, 3);
  const facialHair = male && ["stubble", "moustache", "beard"].includes(ap.facialHair) ? ap.facialHair : "none";
  const outfit = resolveOutfit(p);
  const skin = SKIN[skinN];
  const hairC = HAIR[hairColor];
  const lightHair = hairColor === "blonde" || hairColor === "grey" || hairColor === "white";
  return {
    female, male, age, h, skinN, hairStyle, hairColor, facialHair, outfit,
    glasses: !!ap.glasses,
    role: String(p.role || ""),
    relationship: p.relationship || "",
    student: age < 26 || p.seniority === "student",
    skin,
    skinShadow: shade(skin, skinN >= 5 ? 0.22 : 0.13),
    skinDeep: shade(skin, skinN >= 5 ? 0.38 : 0.26),
    skinLight: tint(skin, skinN >= 5 ? 0.1 : 0.22),
    lip: mix(shade(skin, skinN >= 5 ? 0.22 : 0.1), "#b4545e", skinN >= 5 ? 0.18 : 0.32),
    hair: hairC,
    hairShadow: shade(hairC, lightHair ? 0.22 : 0.3),
    hairLight: tint(hairC, lightHair ? 0.35 : 0.14),
    brow: hairColor === "white" ? "#bdb6ab" : hairColor === "blonde" ? "#a07a45" : hairColor === "grey" ? "#8a847c" : shade(hairC, 0.1),
    scarf: pick(HEADSCARF, h, 5),
  };
}

const DECADES = ["teens", "twenties", "thirties", "forties", "fifties", "sixties", "seventies", "eighties", "nineties"];
const OUTFIT_TEXT = {
  apron: "wearing an apron", suit: "in a suit", casual: "in casual clothes", smart: "smartly dressed",
  medical: "in a white coat", uniform: "in a staff uniform", cardigan: "wearing a cardigan",
};

export function describePersona(persona) {
  const P = norm(persona);
  const who = P.female ? "woman" : P.male ? "man" : "person";
  const poss = P.female ? "her" : P.male ? "his" : "their";
  const dec = DECADES[Math.max(0, Math.min(DECADES.length - 1, Math.floor(P.age / 10) - 1))];
  let outfit = OUTFIT_TEXT[P.outfit];
  if (P.outfit === "apron" && /boulang|pâtiss|patiss/i.test(P.role)) outfit = "baker's apron";
  if (P.outfit === "medical" && /pharmac/i.test(P.role)) outfit = "pharmacist's white coat";
  const bits = [`Illustrated ${who} in ${poss} ${dec}`, outfit];
  if (P.hairStyle === "headscarf") bits.push("wearing a headscarf");
  if (P.glasses) bits.push("glasses");
  return bits.join(", ");
}

// ------------------------------------------------------------------ geometry
// Head centre x=400; skull top y=118; eyes y=206; mouth y=262; chin y≈287.

const CX = 400;
const EYE_Y = 207;
const EYE_DX = 26;
const BROW_Y = 186;
const MOUTH_Y = 262;

function faceShape(P) {
  if (P.male) {
    return "M400 116 C446 116 470 146 469 194 C468 240 458 266 438 280 C424 290 376 290 362 280 C342 266 332 240 331 194 C330 146 354 116 400 116 Z";
  }
  return "M400 118 C444 118 467 147 466 194 C465 236 452 265 430 280 C417 289 383 289 370 280 C348 265 335 236 334 194 C333 147 356 118 400 118 Z";
}

// ---- hair -----------------------------------------------------------------

function curlsAround(cx, cy, rx, ry, r, n, from, to, fill) {
  let s = "";
  for (let i = 0; i <= n; i++) {
    const a = from + ((to - from) * i) / n;
    const x = cx + Math.cos(a) * rx, y = cy + Math.sin(a) * ry;
    const rr = r * (0.85 + 0.3 * (((i * 37) % 10) / 10));
    s += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rr.toFixed(1)}" fill="${fill}"/>`;
  }
  return s;
}

function braid(x1, y1, x2, y2, w, P) {
  // a braid as a rounded strip with alternating segment marks
  const len = Math.hypot(x2 - x1, y2 - y1);
  const ang = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI - 90;
  let marks = "";
  for (let y = 8; y < len - 4; y += 9) {
    marks += `<path d="M${-w / 2 + 1} ${y} Q0 ${y + 5} ${w / 2 - 1} ${y}" stroke="${P.hairShadow}" stroke-width="1.6" fill="none" stroke-linecap="round"/>`;
  }
  return `<g transform="translate(${x1} ${y1}) rotate(${ang.toFixed(1)})"><rect x="${-w / 2}" y="0" width="${w}" height="${len.toFixed(1)}" rx="${w / 2}" fill="${P.hair}"/>${marks}</g>`;
}

function hairBack(P) {
  const c = P.hair, d = P.hairShadow;
  switch (P.hairStyle) {
    case "medium":
      if (P.male) return `<path d="M334 200 C318 150 346 98 402 98 C458 98 486 150 466 202 Z" fill="${d}"/>`;
      return `<path d="M402 96 C468 96 494 150 490 214 C488 252 492 282 482 300 C462 310 440 304 430 296 L370 296 C360 304 338 310 318 300 C308 282 312 252 310 214 C306 150 336 96 402 96 Z" fill="${d}"/>`;
    case "long":
      if (P.male) return `<path d="M400 98 C462 98 490 150 486 220 C484 262 488 300 474 320 L326 320 C312 300 316 262 314 220 C310 150 338 98 400 98 Z" fill="${d}"/>`;
      return `<path d="M402 94 C470 94 498 152 494 222 C492 280 506 340 500 388 C470 398 440 392 428 380 L372 380 C360 392 330 398 300 388 C294 340 308 280 306 222 C302 152 334 94 402 94 Z" fill="${d}"/>`;
    case "curly":
      if (P.male) return `<g>${curlsAround(400, 172, 72, 66, 17, 14, Math.PI * 0.85, Math.PI * 2.15, d)}<ellipse cx="400" cy="172" rx="72" ry="70" fill="${d}"/></g>`;
      return `<g>${curlsAround(400, 196, 88, 100, 22, 20, Math.PI * 0.72, Math.PI * 2.28, d)}<ellipse cx="400" cy="196" rx="90" ry="102" fill="${d}"/>${P.female ? curlsAround(400, 250, 92, 58, 20, 8, Math.PI * 0.05, Math.PI * 0.95, d) : ""}</g>`;
    case "coily":
      if (P.male) return "";
      return `<g><ellipse cx="400" cy="176" rx="112" ry="100" fill="${d}"/>${curlsAround(400, 176, 108, 96, 14, 34, 0, Math.PI * 2, d)}</g>`;
    case "bun":
      return `<g><circle cx="400" cy="98" r="30" fill="${c}"/><path d="M378 92 C390 80 412 80 422 92" stroke="${P.hairShadow}" stroke-width="2.5" fill="none" stroke-linecap="round"/><path d="M382 106 C394 112 408 112 420 104" stroke="${P.hairShadow}" stroke-width="2.5" fill="none" stroke-linecap="round"/></g>`;
    case "braids": {
      let s = `<path d="M400 98 C462 98 488 150 486 214 L314 214 C312 150 338 98 400 98 Z" fill="${d}"/>`;
      for (let i = 0; i < 5; i++) s += braid(326 + i * 3, 200 + i * 6, 318 + i * 5, 380, 11, P) + braid(474 - i * 3, 200 + i * 6, 482 - i * 5, 380, 11, P);
      return s;
    }
    default:
      return "";
  }
}

function hairFront(P) {
  const c = P.hair, d = P.hairShadow, l = P.hairLight;
  const older = P.age >= 55;
  switch (P.hairStyle) {
    case "short":
      if (P.female) {
        return `<path d="M330 206 C318 140 352 102 404 102 C458 102 486 140 470 206 C466 186 462 170 452 160 C430 166 396 160 372 146 C360 160 344 172 336 206 Z" fill="${c}"/>
          <path d="M372 146 C396 160 430 166 452 160" stroke="${d}" stroke-width="2" fill="none" opacity=".6"/>
          <path d="M392 112 C420 108 446 118 458 134" stroke="${l}" stroke-width="3" fill="none" stroke-linecap="round" opacity=".7"/>`;
      }
      if (older) {
        // receding hairline
        return `<path d="M332 204 C324 150 350 108 402 106 C454 106 478 150 468 204 C466 184 462 166 456 156 C446 150 440 142 428 140 C410 134 390 134 372 140 C360 142 352 150 344 156 C338 166 334 184 332 204 Z" fill="${c}"/>
          <path d="M376 116 C400 108 430 112 448 128" stroke="${l}" stroke-width="3" fill="none" stroke-linecap="round" opacity=".6"/>`;
      }
      return `<path d="M331 206 C322 150 348 104 402 103 C456 104 482 150 469 206 C467 186 464 168 458 158 C442 148 420 144 398 144 C380 146 360 148 348 158 C340 168 334 186 331 206 Z" fill="${c}"/>
        <path d="M398 144 C384 132 372 126 356 128" stroke="${d}" stroke-width="2" fill="none" stroke-linecap="round" opacity=".55"/>
        <path d="M380 114 C408 108 436 116 452 132" stroke="${l}" stroke-width="3" fill="none" stroke-linecap="round" opacity=".6"/>`;
    case "medium":
      if (P.male) {
        return `<path d="M329 214 C314 146 348 96 404 96 C462 96 488 146 471 214 C468 190 464 170 456 158 C436 158 410 150 392 138 C380 152 360 160 346 160 C338 172 333 190 329 214 Z" fill="${c}"/>
          <path d="M392 138 C408 150 436 158 456 158" stroke="${d}" stroke-width="2" fill="none" opacity=".5"/>
          <path d="M378 108 C410 100 440 110 456 130" stroke="${l}" stroke-width="3.2" fill="none" stroke-linecap="round" opacity=".6"/>`;
      }
      return `<path d="M402 100 C350 100 322 144 326 206 C328 246 326 276 318 296 C334 300 348 292 352 276 C346 240 344 206 352 176 C372 172 400 158 418 138 C432 158 452 170 456 186 C460 214 456 250 452 280 C460 296 474 300 484 294 C474 270 474 240 476 206 C480 144 454 100 402 100 Z" fill="${c}"/>
        <path d="M418 138 C404 160 380 172 352 176" stroke="${d}" stroke-width="2" fill="none" opacity=".5"/>
        <path d="M372 112 C400 104 432 110 452 130" stroke="${l}" stroke-width="3.2" fill="none" stroke-linecap="round" opacity=".6"/>`;
    case "long":
      if (P.male) {
        return `<path d="M326 250 C308 150 346 96 404 96 C462 96 494 150 474 250 C470 210 462 178 452 160 C430 156 412 146 400 132 C388 146 368 156 348 160 C338 178 330 210 326 250 Z" fill="${c}"/>
          <path d="M378 110 C410 102 440 112 456 132" stroke="${l}" stroke-width="3.2" fill="none" stroke-linecap="round" opacity=".6"/>`;
      }
      return `<path d="M404 98 C350 98 320 146 324 212 C326 270 318 330 310 392 C326 398 344 396 352 386 C350 330 348 270 350 210 C352 186 358 172 366 164 C390 160 410 148 424 132 C438 154 452 168 452 196 C452 260 450 330 448 386 C458 396 476 398 490 392 C482 330 476 270 478 212 C482 146 458 98 404 98 Z" fill="${c}"/>
        <path d="M424 132 C410 150 390 160 366 164" stroke="${d}" stroke-width="2" fill="none" opacity=".5"/>
        <path d="M376 112 C404 104 436 112 454 134" stroke="${l}" stroke-width="3.2" fill="none" stroke-linecap="round" opacity=".6"/>
        <path d="M334 250 C332 300 328 340 322 380" stroke="${l}" stroke-width="2" fill="none" opacity=".35"/>
        <path d="M466 250 C468 300 472 340 478 380" stroke="${l}" stroke-width="2" fill="none" opacity=".35"/>`;
    case "curly": {
      if (P.male) {
        return curlsAround(400, 150, 62, 34, 15, 12, Math.PI * 1.0, Math.PI * 2.0, c)
          + `<path d="M360 124 C376 114 392 114 404 120 M410 116 C428 110 442 118 450 128" stroke="${l}" stroke-width="2.4" fill="none" stroke-linecap="round" opacity=".55"/>`;
      }
      let s = curlsAround(400, 150, 64, 34, 17, 12, Math.PI * 1.02, Math.PI * 1.98, c);
      s += curlsAround(400, 196, 74, 86, 15, 6, Math.PI * 0.86, Math.PI * 1.12, c);
      s += curlsAround(400, 196, 74, 86, 15, 6, Math.PI * 1.88, Math.PI * 2.14, c);
      s += `<path d="M354 128 C370 118 390 116 404 122 M410 118 C428 112 446 120 454 132" stroke="${l}" stroke-width="2.4" fill="none" stroke-linecap="round" opacity=".55"/>`;
      return s;
    }
    case "coily":
      if (P.male) {
        return `<path d="M331 200 C326 146 352 108 402 108 C452 108 478 146 469 200 C466 180 462 164 456 156 C438 146 418 142 400 142 C382 142 362 146 344 156 C338 164 334 180 331 200 Z" fill="${c}"/>
          <path d="M346 152 C368 142 432 142 454 152" stroke="${d}" stroke-width="1.6" fill="none" opacity=".7"/>
          ${dots(356, 118, 90, 30, l)}`;
      }
      return `<path d="M334 196 C330 150 350 128 368 124 C390 140 410 140 432 124 C450 128 470 150 466 196 C468 160 474 120 450 100 C424 82 376 82 350 100 C326 120 332 160 334 196 Z" fill="${c}"/>
        ${dots(320, 96, 160, 40, l)}`;
    case "bun":
      return `<path d="M332 200 C324 146 352 112 402 112 C452 112 480 146 468 200 C464 176 458 160 446 150 C428 140 414 140 400 146 C386 140 372 140 354 150 C342 160 336 176 332 200 Z" fill="${c}"/>
        <path d="M400 116 L400 146" stroke="${d}" stroke-width="1.8" opacity=".6"/>
        <path d="M366 126 C380 118 392 116 398 118 M404 118 C414 116 428 120 440 128" stroke="${l}" stroke-width="2.4" fill="none" stroke-linecap="round" opacity=".55"/>`;
    case "braids": {
      let s = `<path d="M332 204 C324 148 352 108 402 108 C452 108 480 148 468 204 C464 180 458 162 446 152 C430 142 414 140 400 146 C386 140 370 142 354 152 C342 162 336 180 332 204 Z" fill="${c}"/>
        <path d="M400 110 L400 146 M370 118 L362 150 M430 118 L438 150" stroke="${d}" stroke-width="1.6" opacity=".65"/>`;
      for (let i = 0; i < 3; i++) s += braid(334 + i * 2, 210 + i * 8, 318 + i * 10, 420 - i * 8, 10, P) + braid(466 - i * 2, 210 + i * 8, 482 - i * 10, 420 - i * 8, 10, P);
      return s;
    }
    case "bald":
      if (P.male && P.age >= 48) {
        return `<path d="M333 212 C330 192 332 178 338 168 C342 178 344 192 344 212 Z M467 212 C470 192 468 178 462 168 C458 178 456 192 456 212 Z" fill="${c}"/>
          <ellipse cx="420" cy="134" rx="22" ry="9" fill="#fff" opacity=".18" transform="rotate(-18 420 134)"/>`;
      }
      return `<ellipse cx="420" cy="136" rx="24" ry="9" fill="#fff" opacity=".18" transform="rotate(-18 420 136)"/>`;
    default:
      return "";
  }
}

function dots(x, y, w, h, color) {
  let s = "";
  for (let i = 0; i < 26; i++) {
    const px = x + ((i * 53) % w), py = y + ((i * 29) % h);
    s += `<path d="M${px} ${py} q3 -3 6 0" stroke="${color}" stroke-width="1.6" fill="none" opacity=".35" stroke-linecap="round"/>`;
  }
  return s;
}

function headscarf(P) {
  const s = P.scarf, sd = shade(s, 0.18), sl = tint(s, 0.18);
  // outer wrap with the face opening (evenodd), an inner band and folds
  return `<path fill-rule="evenodd" fill="${s}" d="M400 92 C468 92 500 146 498 214 C496 262 484 296 470 318 L330 318 C316 296 304 262 302 214 C300 146 332 92 400 92 Z
      M400 128 C442 128 462 154 462 196 C462 236 450 262 430 276 C418 284 382 284 370 276 C350 262 338 236 338 196 C338 154 358 128 400 128 Z"/>
    <path d="M400 128 C442 128 462 154 462 196 L456 196 C455 158 438 136 400 136 C362 136 345 158 344 196 L338 196 C338 154 358 128 400 128 Z" fill="${sl}"/>
    <path d="M318 230 C324 266 344 292 368 304 M482 230 C476 266 456 292 432 304" stroke="${sd}" stroke-width="2.4" fill="none" stroke-linecap="round" opacity=".7"/>
    <path d="M352 110 C380 100 420 100 448 112" stroke="${sl}" stroke-width="3" fill="none" stroke-linecap="round" opacity=".7"/>`;
}

function headscarfDrape(P) {
  const s = P.scarf, sd = shade(s, 0.18);
  // a shoulder-length cowl: covers the neck and upper chest but leaves the
  // outfit (white coat, uniform, apron...) readable below it
  return `<path d="M330 300 C350 296 372 288 400 288 C428 288 450 296 470 300 C490 314 504 336 510 366 C478 384 440 392 400 392 C360 392 322 384 290 366 C296 336 310 314 330 300 Z" fill="${s}"/>
    <path d="M306 356 C340 374 380 380 420 378 M332 318 C362 334 400 342 440 336" stroke="${sd}" stroke-width="2.4" fill="none" stroke-linecap="round" opacity=".6"/>`;
}

// ---- clothes ----------------------------------------------------------------

const SHOULDERS = "M236 520 C236 432 258 376 312 354 C338 344 360 338 372 324 L428 324 C440 338 462 344 488 354 C542 376 564 432 564 520 Z";

function clothes(P) {
  const h = P.h;
  const shirt = pick(SHIRT, h, 1);
  const neckV = (depth, fill) => `<path d="M368 322 L400 ${depth} L432 322 Z" fill="${fill}"/>`;
  const collar = (fill, stroke) => `<path d="M372 322 L360 348 L392 346 Z M428 322 L440 348 L408 346 Z" fill="${fill}" stroke="${stroke}" stroke-width="1" stroke-linejoin="round"/>`;
  const body = (fill) => `<path d="${SHOULDERS}" fill="${fill}"/>`;
  const shoulderShade = (fill) => `<path d="M236 520 C236 450 250 404 282 378 C270 420 268 470 272 520 Z M564 520 C564 450 550 404 518 378 C530 420 532 470 528 520 Z" fill="${fill}" opacity=".35"/>`;
  const lapels = (fill) => `<path d="M372 324 L354 352 L374 372 L366 390 L400 452 Z M428 324 L446 352 L426 372 L434 390 L400 452 Z" fill="${fill}"/>`;
  switch (P.outfit) {
    case "suit": {
      const j = pick(SUIT, h, 2);
      const tie = P.male ? `<path d="M394 340 L406 340 L410 350 L404 356 L414 428 L400 446 L386 428 L396 356 L390 350 Z" fill="${pick(["#7a2e3a", "#2f4f7a", "#4b5d3a", "#5a4a7a"], h, 4)}"/>` : `<path d="M386 338 Q400 360 414 338" stroke="#d9c39a" stroke-width="2" fill="none"/>`;
      return `${body(j)}${shoulderShade(shade(j, 0.3))}${neckV(452, shirt)}${P.male ? collar(shirt, shade(shirt, 0.15)) : ""}${tie}${lapels(shade(j, 0.14))}
        <path d="M400 452 L400 520" stroke="${shade(j, 0.35)}" stroke-width="1.5"/><circle cx="406" cy="478" r="3" fill="${shade(j, 0.35)}"/>
        <path d="M470 402 L498 400" stroke="${tint(j, 0.25)}" stroke-width="3" stroke-linecap="round"/>`;
    }
    case "smart": {
      const j = pick(SMART, h, 2);
      return `${body(j)}${shoulderShade(shade(j, 0.3))}${neckV(420, shirt)}${collar(shirt, shade(shirt, 0.15))}${lapels(shade(j, 0.14))}
        <path d="M400 350 L400 420" stroke="${shade(shirt, 0.2)}" stroke-width="1.2"/><circle cx="400" cy="372" r="1.8" fill="${shade(shirt, 0.3)}"/><circle cx="400" cy="398" r="1.8" fill="${shade(shirt, 0.3)}"/>`;
    }
    case "medical": {
      const coat = "#f7f8f7", inner = pick(["#5f9ea0", "#6b8fb8", "#7a9e86"], h, 3);
      const doctor = !/pharmac/i.test(P.role) && P.relationship !== "service";
      const steth = doctor ? `<path d="M366 330 C350 370 352 410 372 440 M434 330 C450 370 448 410 428 440" stroke="#4d5560" stroke-width="4" fill="none" stroke-linecap="round"/>
          <path d="M372 440 C380 452 392 456 400 466" stroke="#4d5560" stroke-width="4" fill="none" stroke-linecap="round"/><circle cx="402" cy="470" r="8" fill="#9aa3ad" stroke="#4d5560" stroke-width="3"/>` : "";
      return `${body(coat)}${shoulderShade("#c9ced3")}${neckV(430, inner)}${lapels("#e4e7ea")}
        <path d="M400 430 L400 520" stroke="#cfd4d8" stroke-width="1.5"/>
        <rect x="448" y="410" width="40" height="30" rx="3" fill="none" stroke="#d3d8dc" stroke-width="1.5"/>
        <rect x="455" y="402" width="4" height="20" rx="2" fill="#2f5d8a"/><rect x="462" y="404" width="4" height="18" rx="2" fill="#555"/>
        <rect x="318" y="408" width="34" height="14" rx="3" fill="#e8eef3" stroke="#b9c3cc"/>${steth}`;
    }
    case "apron": {
      const top = pick(["#e9c46a", "#f2efe8", "#9db4c0", "#d98e73", "#5b7290"], h, 6);
      const apron = /boulang|pâtiss|patiss/i.test(P.role) ? "#efe7d6" : pick(APRON, h, 7);
      const strap = shade(apron, 0.12);
      const sleeves = `<path d="M236 520 C236 450 252 402 290 374 L300 420 L280 520 Z M564 520 C564 450 548 402 510 374 L500 420 L520 520 Z" fill="${shade(top, 0.08)}"/>`;
      return `${body(top)}${sleeves}<path d="M376 322 Q400 346 424 322" stroke="${shade(top, 0.2)}" stroke-width="5" fill="none" stroke-linecap="round"/>
        <path d="M352 352 L366 392 M448 352 L434 392" stroke="${strap}" stroke-width="7" stroke-linecap="round"/>
        <path d="M344 392 L456 392 L464 520 L336 520 Z" fill="${apron}"/>
        <path d="M344 392 L456 392" stroke="${strap}" stroke-width="3"/>
        <rect x="372" y="430" width="56" height="34" rx="4" fill="none" stroke="${strap}" stroke-width="2"/>`;
    }
    case "uniform": {
      const j = pick(["#23395b", "#2f3e46", "#3a2f4f"], h, 2);
      const accent = pick(SCARF, h, 8);
      const neck = P.female
        ? `<path d="M372 326 C380 346 420 346 428 326 L436 336 C424 360 376 360 364 336 Z" fill="${accent}"/><path d="M404 346 L420 380 L406 384 L398 352 Z" fill="${shade(accent, 0.12)}"/>`
        : `${collar(shirt, shade(shirt, 0.15))}<path d="M395 340 L405 340 L409 350 L404 356 L412 420 L400 434 L388 420 L396 356 L391 350 Z" fill="${accent}"/>`;
      return `${body(j)}${shoulderShade(shade(j, 0.3))}${neckV(430, P.female ? shade(shirt, 0.02) : shirt)}${neck}${lapels(shade(j, 0.18))}
        <rect x="448" y="398" width="34" height="11" rx="2" fill="#d4b25a"/><path d="M312 360 L336 352 M488 352 L464 360" stroke="${tint(j, 0.2)}" stroke-width="6" stroke-linecap="round"/>
        <circle cx="404" cy="470" r="3.2" fill="#d4b25a"/><circle cx="404" cy="500" r="3.2" fill="#d4b25a"/>`;
    }
    case "cardigan": {
      const k = pick(CARDIGAN, h, 2);
      const inner = P.female ? pick(["#f3ece1", "#e7d9cc", "#dfe7ea"], h, 3) : pick(["#e6e1d6", "#d8dee6"], h, 3);
      let buttons = "";
      for (let y = 420; y < 520; y += 26) buttons += `<circle cx="${396 + (y - 420) * 0.03}" cy="${y}" r="3.4" fill="${shade(k, 0.35)}"/>`;
      const innerTop = P.female
        ? `<path d="M366 322 Q400 360 434 322 L428 400 L372 400 Z" fill="${inner}"/><path d="M380 334 Q400 352 420 334" stroke="${tint(inner, 0.4)}" stroke-width="3" fill="none"/>`
        : `${neckV(400, inner)}${collar(inner, shade(inner, 0.15))}`;
      return `${body(k)}${shoulderShade(shade(k, 0.28))}${innerTop}
        <path d="M368 324 L392 420 L392 520 M432 324 L408 420 L408 520" stroke="${shade(k, 0.18)}" stroke-width="8" fill="none" stroke-linejoin="round"/>
        ${buttons}
        <path d="M262 500 L262 512 M276 500 L276 512 M524 500 L524 512 M538 500 L538 512" stroke="${shade(k, 0.2)}" stroke-width="2"/>`;
    }
    case "casual":
    default: {
      const t = pick(CASUAL, h, 2);
      if (P.student) {
        // hoodie: hood folded behind the neck, drawstrings
        return `${body(t)}${shoulderShade(shade(t, 0.28))}
          <path d="M352 330 C356 360 380 372 400 372 C420 372 444 360 448 330 C440 352 424 360 400 360 C376 360 360 352 352 330 Z" fill="${shade(t, 0.2)}"/>
          <path d="M388 366 L384 420 M412 366 L416 420" stroke="${tint(t, 0.6)}" stroke-width="2.6" stroke-linecap="round"/>
          <path d="M340 470 C370 480 430 480 460 470" stroke="${shade(t, 0.18)}" stroke-width="2" fill="none"/>`;
      }
      if (P.female && P.h % 2) {
        return `${body(t)}${shoulderShade(shade(t, 0.28))}<path d="M362 322 Q400 372 438 322 Z" fill="${P.skin}"/>
          <path d="M362 322 Q400 372 438 322" stroke="${shade(t, 0.16)}" stroke-width="4" fill="none"/>`;
      }
      return `${body(t)}${shoulderShade(shade(t, 0.28))}
        <path d="M372 324 Q400 348 428 324" stroke="${shade(t, 0.2)}" stroke-width="7" fill="none" stroke-linecap="round"/>`;
    }
  }
}

// ---- face details -------------------------------------------------------------

function ageLines(P) {
  const a = P.age;
  if (a < 38) return "";
  const k = Math.min(1, (a - 34) / 40);
  const op = (0.2 + 0.45 * k).toFixed(2);
  const st = `stroke="${P.skinDeep}" stroke-width="1.8" fill="none" stroke-linecap="round" opacity="${op}"`;
  let s = `<path d="M380 238 C374 248 374 258 378 268 M420 238 C426 248 426 258 422 268" ${st}/>`;
  if (a >= 48) s += `<path d="M${CX - EYE_DX - 17} 204 l-6 -3 M${CX - EYE_DX - 17} 209 l-6 2 M${CX + EYE_DX + 17} 204 l6 -3 M${CX + EYE_DX + 17} 209 l6 2" ${st}/>`;
  if (a >= 56) s += `<path d="M${CX - EYE_DX - 9} 219 q9 5 18 0 M${CX + EYE_DX - 9} 219 q9 5 18 0" ${st}/>`;
  if (a >= 60 && !["medium", "long", "headscarf", "curly"].includes(P.hairStyle)) {
    s += `<path d="M376 163 q24 -6 48 0 M382 171 q18 -4 36 0" ${st}/>`;
  }
  if (a >= 68) s += `<path d="M366 270 q6 10 16 14 M434 270 q-6 10 -16 14" ${st}/>`;
  return s;
}

const MOUSTACHE = "M370 255 C378 243 393 243 400 248 C407 243 422 243 430 255 C420 251 410 252 400 254 C390 252 380 251 370 255 Z";
function facialHairOver(P) {
  return P.facialHair === "moustache" || P.facialHair === "beard" ? `<path d="${MOUSTACHE}" fill="${P.hair}"/>` : "";
}
function facialHairUnder(P) {
  const c = P.hair;
  switch (P.facialHair) {
    case "stubble":
      return `<path d="M340 236 C346 266 366 288 400 290 C434 288 454 266 460 236 C452 258 440 272 424 276 C414 270 386 270 376 276 C360 272 348 258 340 236 Z" fill="${c}" opacity=".2"/><path d="M374 254 C386 246 414 246 426 254 C414 251 386 251 374 254 Z" fill="${c}" opacity=".3"/>`;
    case "beard":
      return `<path d="M334 222 C338 262 360 298 400 302 C440 298 462 262 466 222 C460 244 452 258 440 266 C434 276 418 280 400 280 C382 280 366 276 360 266 C348 258 340 244 334 222 Z" fill="${c}"/>
        <path d="M384 292 q16 6 32 0" stroke="${P.hairLight}" stroke-width="2" fill="none" opacity=".5"/>`;
    default:
      return "";
  }
}

function eye(x, uid, P, side) {
  const lash = P.female ? 2.6 : 2.1;
  const w = P.student ? 12 : 11;
  const almond = `M${x - w} ${EYE_Y} C${x - w * 0.55} ${EYE_Y - 9} ${x + w * 0.55} ${EYE_Y - 9} ${x + w} ${EYE_Y} C${x + w * 0.55} ${EYE_Y + 6.5} ${x - w * 0.55} ${EYE_Y + 6.5} ${x - w} ${EYE_Y} Z`;
  const flick = P.female ? (side < 0 ? `<path d="M${x - w} ${EYE_Y} l-3.5 -2.5" stroke="#2a1d16" stroke-width="2" stroke-linecap="round"/>` : `<path d="M${x + w} ${EYE_Y} l3.5 -2.5" stroke="#2a1d16" stroke-width="2" stroke-linecap="round"/>`) : "";
  return `<g data-k="eye${side < 0 ? "L" : "R"}">
      <clipPath id="${uid}-ec${side}"><path d="${almond}"/></clipPath>
      <path d="${almond}" fill="#fbf7f1"/>
      <g clip-path="url(#${uid}-ec${side})"><g data-k="iris${side < 0 ? "L" : "R"}">
        <circle cx="${x}" cy="${EYE_Y}" r="6" fill="#3d2a1e"/><circle cx="${x}" cy="${EYE_Y}" r="2.6" fill="#120b07"/>
        <circle cx="${x + 1.9}" cy="${EYE_Y - 2}" r="1.4" fill="#fff"/></g>
        <path d="M${x - w} ${EYE_Y - 9} L${x + w} ${EYE_Y - 9} L${x + w} ${EYE_Y - 4} C${x} ${EYE_Y - 8} ${x} ${EYE_Y - 8} ${x - w} ${EYE_Y - 4} Z" fill="${P.skinShadow}" opacity=".25"/>
      </g>
      <path d="M${x - w} ${EYE_Y} C${x - w * 0.55} ${EYE_Y - 9} ${x + w * 0.55} ${EYE_Y - 9} ${x + w} ${EYE_Y}" stroke="#2a1d16" stroke-width="${lash}" fill="none" stroke-linecap="round"/>
      ${flick}
    </g>
    <path d="M${x - w + 2} ${EYE_Y - 11} C${x - 4} ${EYE_Y - 15} ${x + 4} ${EYE_Y - 15} ${x + w - 2} ${EYE_Y - 11}" stroke="${P.skinDeep}" stroke-width="1.4" fill="none" opacity=".45" stroke-linecap="round"/>`;
}

function glasses(P) {
  const f = P.h % 3 === 0 ? "#6b3f24" : "#2b2b33";
  return `<g fill="none" stroke="${f}" stroke-width="2.8">
    <rect x="${CX - EYE_DX - 17}" y="${EYE_Y - 13}" width="34" height="25" rx="9" fill="#fff" fill-opacity=".1"/>
    <rect x="${CX + EYE_DX - 17}" y="${EYE_Y - 13}" width="34" height="25" rx="9" fill="#fff" fill-opacity=".1"/>
    <path d="M${CX - EYE_DX + 17} ${EYE_Y - 4} Q400 ${EYE_Y - 9} ${CX + EYE_DX - 17} ${EYE_Y - 4}"/>
    <path d="M${CX - EYE_DX - 17} ${EYE_Y - 6} L336 ${EYE_Y - 8} M${CX + EYE_DX + 17} ${EYE_Y - 6} L464 ${EYE_Y - 8}"/>
  </g>
  <path d="M${CX - EYE_DX - 10} ${EYE_Y - 8} l8 -3 M${CX + EYE_DX - 10} ${EYE_Y - 8} l8 -3" stroke="#fff" stroke-width="2" opacity=".55" stroke-linecap="round"/>`;
}

function buildSvg(P, uid) {
  const showEars = !["headscarf"].includes(P.hairStyle) && !(P.female && ["medium", "long"].includes(P.hairStyle));
  const blushOp = P.skinN >= 5 ? 0.1 : 0.16;
  const ears = showEars
    ? `<path d="M336 196 C322 190 318 214 324 228 C328 238 336 240 340 234 Z" fill="${P.skin}"/><path d="M332 206 C328 212 330 222 334 226" stroke="${P.skinDeep}" stroke-width="1.6" fill="none" opacity=".5"/>
       <path d="M464 196 C478 190 482 214 476 228 C472 238 464 240 460 234 Z" fill="${P.skin}"/><path d="M468 206 C472 212 470 222 466 226" stroke="${P.skinDeep}" stroke-width="1.6" fill="none" opacity=".5"/>
       ${P.female && P.hairStyle !== "bald" ? `<circle cx="328" cy="236" r="3" fill="#d8b45a"/><circle cx="472" cy="236" r="3" fill="#d8b45a"/>` : ""}`
    : "";
  const scarf = P.hairStyle === "headscarf";
  const neck = scarf ? "" : `<path d="M372 250 L372 330 C384 344 416 344 428 330 L428 250 Z" fill="${P.skin}"/>
      <path d="M372 262 C380 290 420 290 428 262 L428 296 C414 306 386 306 372 296 Z" fill="${P.skinShadow}"/>
      ${P.age >= 66 ? `<path d="M386 312 q14 6 28 0" stroke="${P.skinDeep}" stroke-width="1.5" fill="none" opacity=".4"/>` : ""}`;
  return `<svg xmlns="${NS}" viewBox="0 0 ${STAGE.w} ${STAGE.h}" preserveAspectRatio="${STAGE.aspect}" class="av-svg" role="img" focusable="false">
  <defs>
    <clipPath id="${uid}-mc"><path data-k="mouthClip" d=""/></clipPath>
    <radialGradient id="${uid}-shadow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#000" stop-opacity=".22"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
  </defs>
  <ellipse cx="400" cy="420" rx="210" ry="120" fill="url(#${uid}-shadow)" opacity=".5"/>
  <g transform="translate(400 440) scale(1.12) translate(-400 -440)">
  <g data-k="breath">
    <g data-k="headBack">${hairBack(P)}</g>
    ${neck}
    <g data-k="body"><g transform="translate(0 -8)">${clothes(P)}</g>${scarf ? headscarfDrape(P) : ""}</g>
    <g data-k="headFront">
      ${ears}
      <path d="${faceShape(P)}" fill="${P.skin}"/>
      <path d="M336 214 C340 250 356 272 378 284 C360 286 344 262 338 236 Z M464 214 C460 250 444 272 422 284 C440 286 456 262 462 236 Z" fill="${P.skinShadow}" opacity=".5"/>
      <ellipse cx="${CX - 36}" cy="240" rx="13" ry="7.5" fill="#e0606a" opacity="${blushOp}"/>
      <ellipse cx="${CX + 36}" cy="240" rx="13" ry="7.5" fill="#e0606a" opacity="${blushOp}"/>
      ${ageLines(P)}
      ${eye(CX - EYE_DX, uid, P, -1)}
      ${eye(CX + EYE_DX, uid, P, 1)}
      <path d="M402 214 C400 226 394 234 393 239 C396 244 404 244 409 240" stroke="${P.skinDeep}" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity=".7"/>
      <path d="M393 239 C396 244 404 244 409 240 C406 236 398 235 393 239 Z" fill="${P.skinShadow}" opacity=".6"/>
      <ellipse cx="404" cy="232" rx="3" ry="5" fill="${P.skinLight}" opacity=".5"/>
      ${facialHairUnder(P)}
      <path data-k="lowerLip" d="" stroke="${P.lip}" stroke-width="3.2" fill="none" stroke-linecap="round" opacity=".45"/>
      <path data-k="mouth" d="" fill="#5a2228" stroke="${P.lip}" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round"/>
      <g clip-path="url(#${uid}-mc)">
        <rect data-k="teeth" x="370" y="250" width="60" height="8" rx="2" fill="#f6f1ea"/>
        <ellipse data-k="tongue" cx="400" cy="276" rx="12" ry="6" fill="#c3616a"/>
      </g>
      ${facialHairOver(P)}
      ${scarf ? headscarf(P) : ""}
      <path data-k="browL" d="" stroke="${P.brow}" stroke-width="${P.female ? 3.8 : 4.8}" fill="none" stroke-linecap="round"/>
      <path data-k="browR" d="" stroke="${P.brow}" stroke-width="${P.female ? 3.8 : 4.8}" fill="none" stroke-linecap="round"/>
      ${scarf ? "" : hairFront(P)}
      ${P.glasses ? glasses(P) : ""}
    </g>
    <g data-k="dots" class="av-dots" opacity="0">
      <circle cx="506" cy="140" r="20" fill="#ffffff" opacity=".85"/>
      <circle cx="482" cy="166" r="5" fill="#ffffff" opacity=".85"/>
      <circle class="av-dot av-dot1" cx="496" cy="140" r="3.6" fill="#5b6475"/>
      <circle class="av-dot av-dot2" cx="506" cy="140" r="3.6" fill="#5b6475"/>
      <circle class="av-dot av-dot3" cx="516" cy="140" r="3.6" fill="#5b6475"/>
    </g>
  </g>
  </g>
</svg>`;
}

// ------------------------------------------------------------------ styles

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected || typeof document === "undefined") return;
  stylesInjected = true;
  const st = document.createElement("style");
  st.textContent = `
.av-layer{position:absolute;inset:0;z-index:1;pointer-events:none;overflow:hidden}
.av-layer svg{width:100%;height:100%;display:block}
.av-dots{transition:opacity .25s ease}
.av-thinking .av-dot{animation:av-dot 1.2s ease-in-out infinite}
.av-thinking .av-dot2{animation-delay:.2s}.av-thinking .av-dot3{animation-delay:.4s}
@keyframes av-dot{0%,100%{opacity:.3}40%{opacity:1}}
@media (prefers-reduced-motion: reduce){.av-thinking .av-dot{animation:none}.av-dots{transition:none}}
`;
  document.head.appendChild(st);
}

// ------------------------------------------------------------------ controller

const EXPRESSIONS = {
  neutral: { smile: 0.12, smirk: 0, bL: 0, bR: 0, iL: 0, iR: 0, eye: 1, open: 0, round: 0 },
  smile: { smile: 1, smirk: 0, bL: 1.5, bR: 1.5, iL: 0.5, iR: 0.5, eye: 0.92, open: 0, round: 0 },
  surprised: { smile: 0, smirk: 0, bL: 7, bR: 7, iL: 1.5, iR: 1.5, eye: 1.16, open: 0.38, round: 0.85 },
  skeptical: { smile: 0.1, smirk: 0.9, bL: -1.5, bR: 6.5, iL: -1.5, iR: 0, eye: 0.94, open: 0, round: 0 },
  concerned: { smile: -1, smirk: 0, bL: 0, bR: 0, iL: 7, iR: 7, eye: 1, open: 0, round: 0 },
};
const STATES = ["idle", "listening", "thinking", "speaking"];

const lerp = (a, b, t) => a + (b - a) * t;
const f1 = (n) => (Math.round(n * 10) / 10).toString();

export function createAvatar(container, persona) {
  if (!container) throw new Error("createAvatar: container is required");
  injectStyles();
  const uid = `av${++uidCounter}`;
  if (getComputedStyle(container).position === "static") container.style.position = "relative";
  const layer = document.createElement("div");
  layer.className = "av-layer";
  container.appendChild(layer);

  let P, el = {}, svg;
  let state = "idle", expression = "neutral";
  let mouthTarget = 0, mouthForcedRound = null, mouthLastSet = 0;
  let destroyed = false, raf = 0, lastT = 0;
  // smoothed values
  const cur = { mouth: 0, round: 0, smile: 0.12, smirk: 0, bL: 0, bR: 0, iL: 0, iR: 0, eye: 1, gx: 0, gy: 0, tilt: 0, nod: 0, dots: 0 };
  let roundTarget = 0, syllableArmed = true, envelope = 0;
  let nextBlink = 0, blinkStart = -1, doubleBlink = false;
  const cache = new Map();

  function render(persona) {
    P = norm(persona);
    layer.innerHTML = buildSvg(P, uid); // markup built only from internal constants and numbers
    svg = layer.firstElementChild;
    svg.setAttribute("aria-label", describePersona(persona));
    el = {};
    for (const n of svg.querySelectorAll("[data-k]")) el[n.dataset.k] = n;
    cache.clear();
    svg.classList.toggle("av-thinking", state === "thinking");
  }

  function set(node, attr, val) {
    if (!node) return;
    const key = node.dataset.k + attr;
    if (cache.get(key) === val) return;
    cache.set(key, val);
    node.setAttribute(attr, val);
  }

  function scheduleBlink(t) { nextBlink = t + 3000 + Math.random() * 3000; }

  function mouthPaths(o, r, smile, smirk) {
    const cx = CX, cy = MOUTH_Y;
    const rx = (15.5 + 3.5 * o + 2.5 * Math.max(0, smile)) * (1 - 0.36 * r);
    const grin = Math.max(0, smile);
    const upperH = o * (3.5 + 4 * r) + grin * 0.8;
    const lowerH = o * (16 + 3 * r) + grin * 4.2;
    const kx = 0.5 + 0.5 * r;
    const lY = cy - smile * 3.6 + smirk * 0.6;
    const rY = cy - smile * 3.6 - smirk * 4.2;
    const lX = cx - rx, rX = cx + rx;
    const cornerMid = (lY + rY) / 2;
    const upMid = cy - upperH + (smile < 0 ? -smile * 1.5 : 0);
    const loMid = cy + lowerH + (smile < 0 ? -smile * 1.5 : 0);
    const upC = (upMid - 0.25 * cornerMid) / 0.75;
    const loC = (loMid - 0.25 * cornerMid) / 0.75;
    const d = `M${f1(lX)} ${f1(lY)} C${f1(cx - rx * kx)} ${f1(upC)} ${f1(cx + rx * kx)} ${f1(upC)} ${f1(rX)} ${f1(rY)} C${f1(cx + rx * kx)} ${f1(loC)} ${f1(cx - rx * kx)} ${f1(loC)} ${f1(lX)} ${f1(lY)} Z`;
    const ll = `M${f1(cx - rx * 0.55)} ${f1(loMid + 5)} Q${cx} ${f1(loMid + 8)} ${f1(cx + rx * 0.55)} ${f1(loMid + 5)}`;
    return { d, ll, upMid, loMid, rx };
  }

  function browPath(x, side, raise, inner) {
    // side -1 = left brow (inner end on the right)
    const innerX = x + side * -12, outerX = x + side * 14;
    const iy = BROW_Y - raise - inner + (P.female ? 0 : 1);
    const oy = BROW_Y - raise + 3 + inner * 0.2;
    const mx = x + side * 2, my = BROW_Y - raise - 6.5 - inner * 0.35;
    return `M${f1(innerX)} ${f1(iy)} Q${f1(mx)} ${f1(my)} ${f1(outerX)} ${f1(oy)}`;
  }

  function frame(t) {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(100, lastT ? t - lastT : 16);
    lastT = t;
    const reduce = !!reduceMotionQuery?.matches;
    const E = EXPRESSIONS[expression] || EXPRESSIONS.neutral;
    const k = (tau) => 1 - Math.exp(-dt / tau);

    // ---- targets from expression + state
    let smile = E.smile, smirk = E.smirk, bL = E.bL, bR = E.bR, iL = E.iL, iR = E.iR, eyeS = E.eye;
    let gx = 0, gy = 0, tilt = 0, nod = 0, dotsOn = 0;
    const s = t / 1000;
    if (state === "listening") {
      bL += 1.6; bR += 1.6; smile = Math.max(smile, 0.3 + smile * 0.5); tilt = 4.5;
      if (!reduce) nod = Math.pow(Math.max(0, Math.sin(s * Math.PI * 2 / 2.8)), 6) * 4;
    } else if (state === "thinking") {
      gx = -3.2; gy = -3.6; bL += 2.5; bR += 0.5; tilt = -2.5; smile = Math.min(smile, 0.05); smirk += 0.25; dotsOn = 1;
    } else if (state === "speaking") {
      bL += envelope * 2.2; bR += envelope * 2.2;
      if (!reduce) { tilt = Math.sin(s * 1.3) * 1.6; nod = envelope * 1.6; }
    } else if (!reduce) {
      gx = Math.sin(s * 0.37) * 0.8;
      tilt = Math.sin(s * 0.5) * 0.8;
    }

    // ---- mouth
    if (state !== "speaking" && t - mouthLastSet > 400) mouthTarget = 0;
    const baseOpen = E.open;
    const want = Math.max(baseOpen, mouthTarget);
    cur.mouth += (want - cur.mouth) * k(want > cur.mouth ? 28 : 45);
    envelope += (mouthTarget - envelope) * k(260);
    if (mouthTarget > 0.38 && syllableArmed) {
      syllableArmed = false;
      roundTarget = Math.random() < 0.3 ? 0.7 + Math.random() * 0.3 : Math.random() * 0.25;
    } else if (mouthTarget < 0.18) syllableArmed = true;
    const rT = mouthForcedRound != null ? mouthForcedRound : (mouthTarget > 0.02 ? roundTarget : E.round);
    cur.round += (rT - cur.round) * k(60);

    for (const [key, v] of [["smile", smile], ["smirk", smirk], ["bL", bL], ["bR", bR], ["iL", iL], ["iR", iR], ["eye", eyeS], ["gx", gx], ["gy", gy], ["tilt", tilt], ["dots", dotsOn]]) {
      cur[key] += (v - cur[key]) * k(reduce ? 60 : 140);
    }
    cur.nod += (nod - cur.nod) * k(90);

    // speaking softens the smile so lips can move
    const effSmile = lerp(cur.smile, cur.smile * 0.45, Math.min(1, cur.mouth * 2));
    const m = mouthPaths(cur.mouth, cur.round, effSmile, cur.smirk);
    set(el.mouth, "d", m.d);
    set(el.mouthClip, "d", m.d);
    set(el.lowerLip, "d", m.ll);
    set(el.teeth, "y", f1(m.upMid - 2));
    set(el.teeth, "height", f1(3 + cur.mouth * 2 + Math.max(0, effSmile) * 2.5));
    set(el.tongue, "cy", f1(m.loMid + 1.5));
    set(el.tongue, "rx", f1(m.rx * 0.72));

    // ---- eyes / blink
    if (!nextBlink) scheduleBlink(t);
    let blink = 1;
    if (t >= nextBlink && blinkStart < 0) { blinkStart = t; doubleBlink = Math.random() < 0.15; }
    if (blinkStart >= 0) {
      const p = (t - blinkStart) / 150;
      if (p >= 1) {
        blinkStart = -1;
        if (doubleBlink) { doubleBlink = false; nextBlink = t + 120; } else scheduleBlink(t);
      } else blink = 0.08 + 0.92 * Math.abs(1 - 2 * p);
    }
    const sy = cur.eye * blink;
    for (const [n, x] of [[el.eyeL, CX - EYE_DX], [el.eyeR, CX + EYE_DX]]) {
      set(n, "transform", `translate(${x} ${EYE_Y - 2}) scale(${f1(cur.eye * 100) / 100} ${(Math.round(sy * 100) / 100)}) translate(${-x} ${-(EYE_Y - 2)})`);
    }
    const gaze = `translate(${f1(cur.gx)} ${f1(cur.gy)})`;
    set(el.irisL, "transform", gaze);
    set(el.irisR, "transform", gaze);
    set(el.browL, "d", browPath(CX - EYE_DX, -1, cur.bL, cur.iL));
    set(el.browR, "d", browPath(CX + EYE_DX, 1, cur.bR, cur.iR));

    // ---- head and body
    const breath = reduce ? 0 : Math.sin(s * Math.PI * 2 / 4.2);
    set(el.body, "transform", `translate(0 ${f1(-breath * 1.2)})`);
    const headT = `translate(0 ${f1(-breath * 0.9 + cur.nod)}) rotate(${f1(cur.tilt)} 400 300)`;
    set(el.headBack, "transform", headT);
    set(el.headFront, "transform", headT);
    set(el.dots, "opacity", f1(cur.dots));
  }

  render(persona);
  raf = requestAnimationFrame(frame);

  return {
    setState(s) {
      if (!STATES.includes(s)) return;
      state = s;
      if (s !== "speaking") mouthTarget = 0;
      svg?.classList.toggle("av-thinking", s === "thinking");
    },
    setMouth(open, round) {
      const v = Number(open);
      mouthTarget = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
      mouthForcedRound = round == null || !Number.isFinite(Number(round)) ? null : Math.max(0, Math.min(1, Number(round)));
      mouthLastSet = performance.now();
    },
    setExpression(e) {
      if (EXPRESSIONS[e]) expression = e;
    },
    update(p) {
      if (!destroyed) render(p);
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      layer.remove();
    },
    get state() { return state; },
    get expression() { return expression; },
    get element() { return layer; },
  };
}
