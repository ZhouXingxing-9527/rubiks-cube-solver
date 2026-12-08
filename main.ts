// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 6 December 2026".
//
// My own two-phase solver (Kociemba's algorithm, implemented from scratch):
//   phase 1 reduces the cube to the subgroup H = <U, D, R2, F2, L2, B2> (edges oriented,
//   corners oriented, E-slice edges in the E slice), phase 2 solves inside H.  Pruning tables
//   are built once at startup by breadth-first search; the search is iterative deepening
//   (IDA*) that keeps looking for shorter solutions until a fixed node budget is spent, so
//   the run is deterministic: it counts work, never the wall clock.
//
// The cube model and the face-turn definitions follow the kit's cube model
// (program/generator/subject/cube.mjs, the competition's own spec: Kociemba facelet order
// U,R,F,D,L,B and the 18 moves).  Everything else - the coordinates, the move and pruning
// tables, the search - is my own implementation.
//
// Usage (as the grader runs it): node main.ts, with /input/<id>/cube.txt in and
// /output/<id>/solution.txt out; MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR stand in locally.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model

export const FACES = 'URFDLB';

// Facelet indices, computed from the net in the kit's cube model (facelet n of a face
// is 9 * faceIndex + n - 1) so no hand arithmetic can drift from the spec.
const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six face turns as cubie permutations and orientation deltas.  A turn's entry
// cp[to] names the position whose cubie moves to `to`; co[to] is the twist added to the
// cubie arriving at `to` (and likewise ep/eo for the edges).  This is the definition of
// what a face turn does in the kit's cubie numbering.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

type Turn = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

// Compose two turns: apply a, then b.
function composeTurn(a: Turn, b: Turn): Turn {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face * 3 + power, power 0 a quarter turn, 1 a half turn,
// 2 a counter-quarter turn.  Move m applies its face's basic turn power + 1 times.
const MOVES: Turn[] = [];
for (let f = 0; f < 6; f++) {
  let t: Turn = BASIC[f];
  MOVES.push(t);
  t = composeTurn(t, BASIC[f]);
  MOVES.push(t);
  t = composeTurn(t, BASIC[f]);
  MOVES.push(t);
}

export const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A cube in cubie form.  Positions holding -1 mean "no tracked cubie here", used only
// while building coordinate tables.
interface CubeState {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function solvedCube(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCube(c: CubeState): CubeState {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply move m to the cube, in place.
function applyMove(c: CubeState, m: number): void {
  const t = MOVES[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = c.cp[t.cp[i]];
    co[i] = (c.co[t.cp[i]] + t.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = c.ep[t.ep[i]];
    eo[i] = (c.eo[t.ep[i]] + t.eo[i]) % 2;
  }
  c.cp = cp;
  c.co = co;
  c.ep = ep;
  c.eo = eo;
}

function isSolved(c: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

/** The facelet string of a cube (the inverse of fromFacelets). */
function toFacelets(c: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

/** The cube a 54-letter facelet string names, or null when it names none. */
function fromFacelets(s: string): CubeState | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ------------------------------------------------------------------ coordinates

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];
function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return Math.round(s);
}

// Lehmer rank of a permutation p of 0..n-1.
function permRank(p: number[]): number {
  let r = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    r = r * (p.length - i) + c;
  }
  return r;
}

// Permutation of 0..n-1 with Lehmer rank r.
function permUnrank(r: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = Math.floor(r / f);
    r %= f;
    p[i] = avail.splice(idx, 1)[0];
  }
  return p;
}

// Combinadic rank of k sorted positions chosen from n (colex order).
function combRank(pos: number[]): number {
  let r = 0;
  for (let t = 0; t < pos.length; t++) r += cnk(pos[t], t + 1);
  return r;
}

// Sorted positions of the combination with rank r (k chosen from n).  The largest
// position is found first, so it fills the array from the top down.
function combUnrank(r: number, n: number, k: number): number[] {
  const pos: number[] = new Array(k);
  let x = k;
  for (let j = n - 1; j >= 0 && x > 0; j--) {
    const c = cnk(j, x);
    if (r >= c) {
      pos[x - 1] = j;
      r -= c;
      x--;
    }
  }
  return pos;
}

// A partial permutation coordinate: the positions of the cubies `lo..hi` among the
// `count` positions, and their order.  Index = combRank * fact(k) + permRank.
function partialGet(perm: number[], lo: number, hi: number, count: number): number {
  const k = hi - lo + 1;
  const pos: number[] = [];
  const ord: number[] = [];
  for (let j = 0; j < count; j++) {
    const v = perm[j];
    if (v >= lo && v <= hi) {
      pos.push(j);
      ord.push(v - lo);
    }
  }
  return combRank(pos) * FACT[k] + permRank(ord);
}

// Set a partial permutation coordinate on a cube whose other pieces are solved:
// tracked cubies lo..hi placed per the index, the rest left at -1 (no cubie here).
function partialSet(perm: number[], lo: number, hi: number, count: number, index: number): void {
  const k = hi - lo + 1;
  const b = index % FACT[k];
  const a = Math.floor(index / FACT[k]);
  const pos = combUnrank(a, count, k);
  const ord = permUnrank(b, k);
  for (let j = 0; j < count; j++) perm[j] = -1;
  for (let t = 0; t < k; t++) perm[pos[t]] = lo + ord[t];
}

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRTOBR = 11880;
const N_SLICE = 495;
const N_SLICE24 = 24;
const N_URFTODLF = 20160;
// URtoDF is a genuine 12P6 = 665280 coordinate over all cubes, but inside the
// subgroup H its six edges sit in the eight U/D positions, so there it is only
// 8P6 = 20160.  Phase 1 therefore tracks URtoUL and UBtoDF (12P3 = 1320 each) and
// merges them into URtoDF at the subgroup, where both are under 336.
const N_URTODF = 20160;
const N_URTOUL = 1320;
const N_UBTODF = 1320;
const N_MERGE = 336;

function twistGet(c: CubeState): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function twistSet(c: CubeState, v: number): void {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    parity += c.co[i];
    v = Math.floor(v / 3);
  }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function flipGet(c: CubeState): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipSet(c: CubeState, v: number): void {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    parity += c.eo[i];
    v = Math.floor(v / 2);
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
}
const frtobrGet = (c: CubeState): number => partialGet(c.ep, 8, 11, 12);
const frtobrSet = (c: CubeState, v: number): void => partialSet(c.ep, 8, 11, 12, v);
const urftodlfGet = (c: CubeState): number => partialGet(c.cp, 0, 5, 8);
const urftodlfSet = (c: CubeState, v: number): void => partialSet(c.cp, 0, 5, 8, v);
const urtodfGet = (c: CubeState): number => partialGet(c.ep, 0, 5, 12);
const urtodfSet = (c: CubeState, v: number): void => partialSet(c.ep, 0, 5, 12, v);
const urtoulGet = (c: CubeState): number => partialGet(c.ep, 0, 2, 12);
const urtoulSet = (c: CubeState, v: number): void => partialSet(c.ep, 0, 2, 12, v);
const ubtodfGet = (c: CubeState): number => partialGet(c.ep, 3, 5, 12);
const ubtodfSet = (c: CubeState, v: number): void => partialSet(c.ep, 3, 5, 12, v);

function cornerParity(c: CubeState): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ move tables

// One move table per coordinate: table[coord * 18 + move] = the coordinate after the move.
interface MoveTables {
  twist: Int32Array;
  flip: Int32Array;
  frtobr: Int32Array;
  urftodlf: Int32Array;
  urtodf: Int32Array;
  urtoul: Int32Array;
  ubtodf: Int32Array;
  /** merge[urtoul * 336 + ubtodf] = the URtoDF coordinate, or -1 when the two
   *  halves overlap (not a real subgroup state). */
  merge: Int32Array;
}

function buildMoveTable(
  size: number,
  get: (c: CubeState) => number,
  set: (c: CubeState, v: number) => void,
): Int32Array {
  const table = new Int32Array(size * 18);
  for (let i = 0; i < size; i++) {
    const base = solvedCube();
    set(base, i);
    for (let face = 0; face < 6; face++) {
      const c = cloneCube(base);
      for (let p = 0; p < 3; p++) {
        applyMove(c, face * 3); // one quarter turn of this face, again
        table[i * 18 + face * 3 + p] = get(c);
      }
    }
  }
  return table;
}

// ------------------------------------------------------------------ pruning tables

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

/** The moves allowed after a move of face f (no face twice running, opposite faces only
 *  in the order U D, R L, F B).  Index 6 means "no previous move". */
const NEXT1: Int8Array[] = Array.from({ length: 7 }, (_, last) => {
  const out: number[] = [];
  for (let face = 0; face < 6; face++)
    if (last === 6 || (face !== last && face !== last - 3))
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2: Int8Array[] = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(
    MOVES2.filter(
      (m) => last === 6 || ((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3,
    ),
  ),
);

/** Breadth-first distances from `start` over `moves`, with `next(i, m)` the transition.
 *  `start` is the solved state's index in the projected space: for the phase-1
 *  tables the E-slice combination of a solved cube is 494, so the origin is 494,
 *  not 0 (index 0 is a state whose E-slice edges sit on the U face). */
function buildPruningTable(
  size: number,
  moves: readonly number[],
  next: (i: number, m: number) => number,
  start = 0,
): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[start] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

interface Tables extends MoveTables {
  sliceFlip: Uint8Array;
  sliceTwist: Uint8Array;
  sliceUrtoDFParity: Uint8Array;
  sliceUrftoDlfParity: Uint8Array;
}

function buildTables(): Tables {
  const twist = buildMoveTable(N_TWIST, twistGet, twistSet);
  const flip = buildMoveTable(N_FLIP, flipGet, flipSet);
  const frtobr = buildMoveTable(N_FRTOBR, frtobrGet, frtobrSet);
  const urftodlf = buildMoveTable(N_URFTODLF, urftodlfGet, urftodlfSet);
  const urtodf = buildMoveTable(N_URTODF, urtodfGet, urtodfSet);
  const urtoul = buildMoveTable(N_URTOUL, urtoulGet, urtoulSet);
  const ubtodf = buildMoveTable(N_UBTODF, ubtodfGet, ubtodfSet);
  // The URtoDF merge table: in the subgroup, URtoUL and UBtoDF are each under 336
  // (their three edges sit in the eight U/D positions), and together they fix all
  // six edges of URtoDF.  -1 marks pairs that overlap and cannot be a real state.
  const merge = new Int32Array(N_MERGE * N_MERGE).fill(-1);
  for (let x = 0; x < N_MERGE; x++) {
    for (let y = 0; y < N_MERGE; y++) {
      const a = solvedCube();
      const b = solvedCube();
      urtoulSet(a, x);
      ubtodfSet(b, y);
      let ok = true;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] === -1) continue;
        if (b.ep[i] !== -1) { ok = false; break; }
        b.ep[i] = a.ep[i];
      }
      if (ok) merge[x * N_MERGE + y] = urtodfGet(b);
    }
  }

  const allMoves: number[] = [];
  for (let m = 0; m < 18; m++) allMoves.push(m);
  // Phase 1: (flip, slice) and (twist, slice); slice is the E-slice combination,
  // the FRtoBR coordinate over 24.  The origin is the solved state's index 494.
  const sliceFlip = buildPruningTable(N_SLICE * N_FLIP, allMoves, (i, m) => {
    const slice = i % N_SLICE;
    const fl = (i / N_SLICE) | 0;
    return flip[fl * 18 + m] * N_SLICE + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  }, N_SLICE - 1);
  const sliceTwist = buildPruningTable(N_SLICE * N_TWIST, allMoves, (i, m) => {
    const slice = i % N_SLICE;
    const tw = (i / N_SLICE) | 0;
    return twist[tw * 18 + m] * N_SLICE + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  }, N_SLICE - 1);
  // Phase 2: (coordinate, slice permutation, corner parity); in phase 2 the E-slice
  // combination never changes, so FRtoBR stays under 24 and is its permutation part.
  // The E-slice edges sit at positions 8..11, whose combination rank is 494, so the
  // FRtoBR move table must be entered at the full coordinate 494*24 + permutation,
  // and only its permutation part (mod 24) is the new state.
  const FRTOBR_H = 494 * N_SLICE24;
  const parityAfter = (parity: number, m: number): number =>
    m % 3 === 1 ? parity : parity ^ 1;
  const sliceUrtoDFParity = buildPruningTable(
    N_SLICE24 * N_URTODF * 2,
    MOVES2,
    (i, m) => {
      const parity = i % 2;
      const slice = ((i / 2) | 0) % N_SLICE24;
      const c = (i / 2 / N_SLICE24) | 0;
      return (
        (urtodf[c * 18 + m] * N_SLICE24 + ((frtobr[(FRTOBR_H + slice) * 18 + m] % N_SLICE24))) * 2 + parityAfter(parity, m)
      );
    },
  );
  const sliceUrftoDlfParity = buildPruningTable(
    N_SLICE24 * N_URFTODLF * 2,
    MOVES2,
    (i, m) => {
      const parity = i % 2;
      const slice = ((i / 2) | 0) % N_SLICE24;
      const c = (i / 2 / N_SLICE24) | 0;
      return (
        (urftodlf[c * 18 + m] * N_SLICE24 + ((frtobr[(FRTOBR_H + slice) * 18 + m] % N_SLICE24))) * 2 +
        parityAfter(parity, m)
      );
    },
  );
  return { twist, flip, frtobr, urftodlf, urtodf, urtoul, ubtodf, merge, sliceFlip, sliceTwist, sliceUrtoDFParity, sliceUrftoDlfParity };
}

// ------------------------------------------------------------------ the search

// A phase-2 move leaves the corner parity as it was for a half turn, flips it else.
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Node budget per cube: the run is deterministic because the search is cut off by
// nodes spent, never by the clock.  A fixed budget per cube (no sharing) keeps the
// total runtime bounded and predictable: ~10M nodes is about 1 s per cube on this
// machine, so ten cubes plus the ~2.3 s table build stay well inside the 60 s limit
// even on a slower sandbox.
const NODES_PER_CUBE = 10000000;

interface SolveResult {
  moves: number[] | null;
  nodes: number;
}

function solveCube(cube: CubeState, T: Tables, nodeBudget: number): SolveResult {
  const flip0 = flipGet(cube);
  const twist0 = twistGet(cube);
  const frtobr0 = frtobrGet(cube);
  const slice0 = (frtobr0 / N_SLICE24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = urftodlfGet(cube);
  const urtoul0 = urtoulGet(cube);
  const ubtodf0 = ubtodfGet(cube);

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = 23; // we answer at most 22 moves; shorter is better
  let spent = 0;
  let stop = false;
  let budget = nodeBudget;

  const dist1 = (flip: number, twist: number, slice: number): number => {
    const a = T.sliceFlip[flip * N_SLICE + slice];
    const b = T.sliceTwist[twist * N_SLICE + slice];
    return a > b ? a : b;
  };
  const dist2 = (urtodf: number, urftodlf: number, frtobr: number, parity: number): number => {
    // In phase 2 frtobr is the full coordinate 494*24 + permutation; the table is
    // indexed by the permutation part only.
    const slice = frtobr % N_SLICE24;
    const a = T.sliceUrtoDFParity[(urtodf * N_SLICE24 + slice) * 2 + parity];
    const b = T.sliceUrftoDlfParity[(urftodlf * N_SLICE24 + slice) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(
    depth: number,
    togo: number,
    urtodf: number,
    urftodlf: number,
    frtobr: number,
    parity: number,
    last: number,
  ): boolean {
    if (++spent > budget) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.urtodf[urtodf * 18 + m],
          T.urftodlf[urftodlf * 18 + m],
          T.frtobr[frtobr * 18 + m],
          m % 3 === 1 ? parity : parity ^ 1,
          (m / 3) | 0,
        )
      )
        return true;
      if (stop) return false;
    }
    return false;
  }

  function tryPhase2(
    d1: number,
    urtodf: number,
    urftodlf: number,
    frtobr: number,
    parity: number,
    last: number,
  ): void {
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(
    depth: number,
    togo: number,
    flip: number,
    twist: number,
    frtobr: number,
    urtoul: number,
    ubtodf: number,
    urftodlf: number,
    parity: number,
    last: number,
  ): void {
    if (++spent > budget) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In the subgroup when both phase-1 distances are 0; the last phase-1 move must
      // not itself be a phase-2 move, else the same solution is found with a shorter
      // phase 1 (a phase-2 move keeps a subgroup state in the subgroup).
      if (
        dist1(flip, twist, (frtobr / N_SLICE24) | 0) === 0 &&
        (depth === 0 || !IN_MOVES2[path[depth - 1]])
      ) {
        const urtodf = T.merge[urtoul * N_MERGE + ubtodf];
        if (urtodf >= 0) tryPhase2(depth, urtodf, urftodlf, frtobr, parity, last);
      }
      return;
    }
    if (dist1(flip, twist, (frtobr / N_SLICE24) | 0) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flip[flip * 18 + m],
        T.twist[twist * 18 + m],
        T.frtobr[frtobr * 18 + m],
        T.urtoul[urtoul * 18 + m],
        T.ubtodf[ubtodf * 18 + m],
        T.urftodlf[urftodlf * 18 + m],
        m % 3 === 1 ? parity : parity ^ 1,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  const d1min = dist1(flip0, twist0, slice0);
  for (let d1 = d1min; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, frtobr0, urtoul0, ubtodf0, urftodlf0, parity0, 6);
  }
  if (best === null) {
    // No solution inside the budget (all but impossible: the first one comes fast).
    // Keep searching with a bounded extra budget so the cube is still answered;
    // still deterministic, since the search order does not depend on the clock.
    stop = false;
    budget = nodeBudget * 4;
    for (let d1 = d1min; d1 < 23; d1++) {
      phase1(0, d1, flip0, twist0, frtobr0, urtoul0, ubtodf0, urftodlf0, parity0, 6);
      if (best !== null) break;
    }
  }
  return { moves: best, nodes: spent };
}

// ------------------------------------------------------------------ driver

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const T = buildTables();
for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const { moves } = solveCube(cube, T, NODES_PER_CUBE);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}

// Exports for local testing only; the grader runs the driver above.
export {
  fromFacelets, toFacelets, solvedCube, cloneCube, applyMove, isSolved,
  twistGet, twistSet, flipGet, flipSet, frtobrGet, frtobrSet,
  urftodlfGet, urftodlfSet, urtodfGet, urtodfSet, urtoulGet, urtoulSet,
  ubtodfGet, ubtodfSet, cornerParity,
  combRank, combUnrank, permRank, permUnrank, buildTables, solveCube, MOVES,
};
