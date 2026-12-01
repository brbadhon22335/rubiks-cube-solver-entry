// CubeSail — my own two-phase (Kociemba) solver for make.fun's Rubik's Cube bounty.
//
// Approach: a two-phase search in the half-turn metric, with pruning tables
// generated at runtime (queue BFS) and a fixed node budget per cube, so the
// run is deterministic (no wall clock, no environment reads). Each cube is
// solved from three whole-cube orientations (identity, a quarter turn about
// the F axis, a quarter turn about the R axis) and the shortest solution of
// the three is kept. Scrambles are 16-18 moves, so every cube has a solution
// of at most 18 moves; the search looks for the shortest it can find inside
// its node budget and always keeps a valid (<=22 move) solution.
//
// Coordinates (all my own indexing: colex combination + factorial Lehmer code):
//   twist  - corner orientation, 3^7 = 2187
//   flip   - edge orientation, 2^11 = 2048
//   slice  - which 4 of the 12 edges are the middle-slice edges, C(12,4) = 495
//   FRtoBR - slice combination x permutation of the 4 slice edges, 495*24 = 11880
//   URFtoDLF - corners 0..5 among 8 positions, C(8,6)*6! = 20160
//   URtoDF - edges 0..5 among the 8 U/D positions (subgroup only), 20160
// Phase 1 drives twist/flip/slice to zero (cube into <U,D,R2,F2,L2,B2>).
// Phase 2 solves inside that subgroup with the 10 subgroup moves.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
const [URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB] = [0, 1, 2, 3, 4, 5, 6, 7];
const [UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

// The six face turns as cubie permutations and orientation changes.
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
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
const cornerByColors = {};
const edgeByColors = {};
for (let i = 0; i < 8; i++) cornerByColors[[...CORNER_COLOR[i]].sort().join('')] = i;
for (let i = 0; i < 12; i++) edgeByColors[[...EDGE_COLOR[i]].sort().join('')] = i;

// ---------- small combinatorics ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
function cnk(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// ---------- cubie model ----------
class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() {
    const c = new Cube();
    c.cp = this.cp.slice(); c.co = this.co.slice(); c.ep = this.ep.slice(); c.eo = this.eo.slice();
    return c;
  }
  cornerMultiply(m) {
    const cp = new Array(8); const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp; this.co = co;
    return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12); const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep; this.eo = eo;
    return this;
  }
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  static fromFacelets(s) {
    const c = new Cube();
    for (let i = 0; i < 8; i++) {
      const fl = [s[CORNER_FACELET[i][0]], s[CORNER_FACELET[i][1]], s[CORNER_FACELET[i][2]]];
      const j = cornerByColors[[...fl].sort().join('')];
      c.cp[i] = j;
      c.co[i] = (3 - CORNER_COLOR[j].indexOf(fl[0])) % 3;
    }
    for (let i = 0; i < 12; i++) {
      const fl = [s[EDGE_FACELET[i][0]], s[EDGE_FACELET[i][1]]];
      const j = edgeByColors[[...fl].sort().join('')];
      c.ep[i] = j;
      c.eo[i] = EDGE_COLOR[j].indexOf(fl[0]);
    }
    return c;
  }
}

// ---------- coordinates ----------
// A permutation coordinate for the cubies [start..end]: index =
// colex-combination of their positions * (count)! + Lehmer code of their order.
function permCoord(isCorner, start, end) {
  const m = end - start + 1;
  const total = isCorner ? 8 : 12;
  const fact = FACT[m];
  const arr = isCorner ? 'cp' : 'ep';
  return {
    size: cnk(total, m) * fact,
    get(cube) {
      const perm = cube[arr];
      const pos = []; const our = [];
      for (let p = 0; p < total; p++) {
        const c = perm[p];
        if (c >= start && c <= end) { pos.push(p); our.push(c); }
      }
      let combo = 0;
      for (let i = 0; i < m; i++) combo += cnk(pos[i], i + 1);
      let code = 0;
      for (let j = 0; j < m; j++) {
        let d = 0;
        for (let k = j + 1; k < m; k++) if (our[k] < our[j]) d++;
        code += d * FACT[m - 1 - j];
      }
      return combo * fact + code;
    },
    set(cube, index) {
      let rem = Math.floor(index / fact);
      let code = index % fact;
      const pos = new Array(m);
      for (let i = m - 1; i >= 0; i--) {
        let p = i;
        while (cnk(p + 1, i + 1) <= rem) p++;
        pos[i] = p;
        rem -= cnk(p, i + 1);
      }
      const remaining = [];
      for (let c = start; c <= end; c++) remaining.push(c);
      const our = new Array(m);
      for (let j = 0; j < m; j++) {
        const fac = FACT[m - 1 - j];
        const d = Math.floor(code / fac);
        code %= fac;
        our[j] = remaining[d];
        remaining.splice(d, 1);
      }
      const perm = cube[arr];
      for (let i = 0; i < total; i++) perm[i] = -1;
      for (let i = 0; i < m; i++) perm[pos[i]] = our[i];
      return cube;
    },
  };
}

const twistCoord = {
  size: 2187,
  get(cube) {
    let v = 0;
    for (let i = 6; i >= 0; i--) v = v * 3 + cube.co[i];
    return v;
  },
  set(cube, v) {
    let sum = 0;
    for (let i = 0; i < 7; i++) { cube.co[i] = v % 3; sum += cube.co[i]; v = (v / 3) | 0; }
    cube.co[7] = (3 - (sum % 3)) % 3;
    return cube;
  },
};
const flipCoord = {
  size: 2048,
  get(cube) {
    let v = 0;
    for (let i = 10; i >= 0; i--) v = v * 2 + cube.eo[i];
    return v;
  },
  set(cube, v) {
    let sum = 0;
    for (let i = 0; i < 11; i++) { cube.eo[i] = v & 1; sum += cube.eo[i]; v >>= 1; }
    cube.eo[11] = sum % 2;
    return cube;
  },
};

const COORD = {
  twist: twistCoord,
  flip: flipCoord,
  FRtoBR: permCoord(false, 8, 11),
  URFtoDLF: permCoord(true, 0, 5),
  URtoDF: permCoord(false, 0, 5),
  URtoUL: permCoord(false, 0, 2),
  UBtoDF: permCoord(false, 3, 5),
};

// Inverse of move m (same face, opposite power): a quarter turn's inverse is
// a counter-quarter (3 applications), a half turn is its own inverse, and a
// counter-quarter's inverse is a quarter turn. In powers: q = 2 - p.
const INVERSE = [];
for (let m = 0; m < 18; m++) INVERSE[m] = ((m / 3) | 0) * 3 + (2 - (m % 3));

// ---------- move tables ----------
function moveTable(coord, size) {
  const table = new Int32Array(size * 18);
  for (let i = 0; i < size; i++) {
    const cube = new Cube();
    coord.set(cube, i);
    for (let m = 0; m < 18; m++) {
      cube.turn(m);
      table[i * 18 + m] = coord.get(cube);
      cube.turn(INVERSE[m]);
    }
  }
  return table;
}

// ---------- pruning tables (queue BFS) ----------
// `start` is the index of the solved state in this table. For the phase-1
// tables the solved state is (twist/flip = 0, slice = 494): in this colex
// numbering the middle-slice edges sitting in the last four spots
// (positions 8,9,10,11) have combination C(8,1)+C(9,2)+C(10,3)+C(11,4)=494,
// not 0, so a BFS from index 0 would measure distance to the wrong state.
function pruningTable(size, moves, next, start) {
  const table = new Uint8Array(size).fill(255);
  table[start || 0] = 0;
  const queue = [start || 0];
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    const d = table[i];
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (j >= 0 && j < size && table[j] === 255) { table[j] = d + 1; queue.push(j); }
    }
  }
  return table;
}

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
// Phase-2 moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Array(18).fill(false);
for (const m of MOVES2) IN_MOVES2[m] = true;

let T = null;
function buildTables() {
  const twist = moveTable(COORD.twist, 2187);
  const flip = moveTable(COORD.flip, 2048);
  const frtobr = moveTable(COORD.FRtoBR, 11880);
  const urftodlf = moveTable(COORD.URFtoDLF, 20160);
  const urtodf = moveTable(COORD.URtoDF, 20160);
  const urtoul = moveTable(COORD.URtoUL, 1320);
  const ubtodf = moveTable(COORD.UBtoDF, 1320);
  // Merge table: (URtoUL, UBtoDF) -> URtoDF, for the subgroup (both < 336).
  const merge = new Int32Array(336 * 336);
  {
    const a = new Cube(); const b = new Cube(); const c = new Cube();
    for (let x = 0; x < 336; x++) {
      for (let y = 0; y < 336; y++) {
        COORD.URtoUL.set(a, x);
        COORD.UBtoDF.set(b, y);
        const ep = new Array(12).fill(-1);
        let conflict = false;
        for (let i = 0; i < 12; i++) {
          if (a.ep[i] !== -1 && b.ep[i] !== -1) { conflict = true; break; }
          if (a.ep[i] !== -1) ep[i] = a.ep[i];
          if (b.ep[i] !== -1) ep[i] = b.ep[i];
        }
        let v = -1;
        if (!conflict) { c.ep = ep; v = COORD.URtoDF.get(c); }
        merge[x * 336 + y] = v;
      }
    }
  }
  // Slice combination of the subgroup state (slice edges in the last 4 spots)
  // is 494 in this colex numbering: C(8,1)+C(9,2)+C(10,3)+C(11,4) = 494.
  const SUB_SLICE = 494;
  const sliceTwist = pruningTable(2187 * 495, ALL_MOVES, (i, m) => {
    const twist0 = (i / 495) | 0; const slice = i % 495;
    return twist[twist0 * 18 + m] * 495 + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  }, 494);
  const sliceFlip = pruningTable(2048 * 495, ALL_MOVES, (i, m) => {
    const flip0 = (i / 495) | 0; const slice = i % 495;
    return flip[flip0 * 18 + m] * 495 + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  }, 494);
  const sliceURFtoDLFParity = pruningTable(20160 * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2; const t = (i / 2) | 0;
    const slicePerm = t % 24; const c = (t / 24) | 0;
    const nc = urftodlf[c * 18 + m];
    const nsp = frtobr[(SUB_SLICE * 24 + slicePerm) * 18 + m] % 24;
    return (nc * 24 + nsp) * 2 + (parity ^ ((m % 3) === 1 ? 0 : 1));
  });
  const sliceURtoDFParity = pruningTable(20160 * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2; const t = (i / 2) | 0;
    const slicePerm = t % 24; const c = (t / 24) | 0;
    const nc = urtodf[c * 18 + m];
    const nsp = frtobr[(SUB_SLICE * 24 + slicePerm) * 18 + m] % 24;
    return (nc * 24 + nsp) * 2 + (parity ^ ((m % 3) === 1 ? 0 : 1));
  });
  T = { twist, flip, frtobr, urftodlf, urtodf, urtoul, ubtodf, merge, sliceTwist, sliceFlip, sliceURFtoDLFParity, sliceURtoDFParity };
}

// ---------- two-phase search ----------
// Allowed next moves after a move on face `last` (6 = start: no restriction).
// No face twice running; opposite faces only in the order U D, R L, F B.
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

function solve(cube, maxLength, maxNodes, first) {
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  // Coordinates of the starting cube, for replaying the phase-1 path.
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);
  let parity0 = 0;
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (cube.cp[i] > cube.cp[j]) parity0 ^= 1;
  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  // Local table aliases: the hot loop reads tables through locals, not
  // through the T object.
  const flipT = T.flip, twistT = T.twist, frtobrT = T.frtobr;
  const urftodlfT = T.urftodlf, urtodfT = T.urtodf, urtoulT = T.urtoul, ubtodfT = T.ubtodf;
  const mergeT = T.merge;
  const sliceFlipT = T.sliceFlip, sliceTwistT = T.sliceTwist;
  const p2aT = T.sliceURFtoDLFParity, p2bT = T.sliceURtoDFParity;

  const dist1 = (flip, twist, slice) =>
    Math.max(sliceFlipT[flip * 495 + slice], sliceTwistT[twist * 495 + slice]);
  const dist2 = (urtodf, urftodlf, slicePerm, parity) =>
    Math.max(p2bT[(urtodf * 24 + slicePerm) * 2 + parity], p2aT[(urftodlf * 24 + slicePerm) * 2 + parity]);

  function phase2(depth, togo, urtodf, urftodlf, slicePerm, parity, last) {
    if (++spent > maxNodes) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, slicePerm, parity) === 0;
    if (dist2(urtodf, urftodlf, slicePerm, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        urtodfT[urtodf * 18 + m],
        urftodlfT[urftodlf * 18 + m],
        frtobrT[(494 * 24 + slicePerm) * 18 + m] % 24,
        parity ^ ((m % 3) === 1 ? 0 : 1),
        (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    // Replay the phase-1 path through the coordinate move tables (no cube
    // clone, no allocations): the phase-2 start state, then its distance.
    let urftodlf = urftodlf0; let urtoul = urtoul0; let ubtodf = ubtodf0;
    let frtobr = frtobr0; let parity = parity0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = urftodlfT[urftodlf * 18 + m];
      urtoul = urtoulT[urtoul * 18 + m];
      ubtodf = ubtodfT[ubtodf * 18 + m];
      frtobr = frtobrT[frtobr * 18 + m];
      parity ^= (m % 3) === 1 ? 0 : 1;
    }
    const urtodf = mergeT[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const slicePerm = frtobr % 24;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, slicePerm, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, slicePerm, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > maxNodes) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        flipT[flip * 18 + m],
        twistT[twist * 18 + m],
        (frtobrT[slice * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return best;
}

// ---------- whole-cube rotations ----------
// 3D point of facelet (face 0..5 U,R,F,D,L,B; index 0..8), from the net in cube.mjs.
function coords(face, i) {
  const r = (i / 3) | 0; const c = i % 3;
  if (face === 0) return [c - 1, 1, r - 1];
  if (face === 1) return [1, 1 - r, 1 - c];
  if (face === 2) return [c - 1, 1 - r, 1];
  if (face === 3) return [c - 1, -1, 1 - r];
  if (face === 4) return [-1, 1 - r, c - 1];
  return [1 - c, 1 - r, -1];
}
function indexInFace(face, p) {
  const [x, y, z] = p;
  if (face === 0) return (z + 1) * 3 + (x + 1);
  if (face === 1) return (1 - y) * 3 + (1 - z);
  if (face === 2) return (1 - y) * 3 + (x + 1);
  if (face === 3) return (1 - z) * 3 + (x + 1);
  if (face === 4) return (1 - y) * 3 + (z + 1);
  return (1 - y) * 3 + (1 - x);
}
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceFromNormal(n) {
  for (let f = 0; f < 6; f++) if (NORMALS[f][0] === n[0] && NORMALS[f][1] === n[1] && NORMALS[f][2] === n[2]) return f;
  return -1;
}
function makeRotation(mat) {
  const apply = (p) => [
    mat[0][0] * p[0] + mat[0][1] * p[1] + mat[0][2] * p[2],
    mat[1][0] * p[0] + mat[1][1] * p[1] + mat[1][2] * p[2],
    mat[2][0] * p[0] + mat[2][1] * p[1] + mat[2][2] * p[2],
  ];
  const perm = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < 9; i++) {
      const p = f * 9 + i;
      // A facelet is its cubie position plus its face normal; both rotate.
      const pos2 = apply(coords(f, i));
      const f2 = faceFromNormal(apply(NORMALS[f]));
      perm[f2 * 9 + indexInFace(f2, pos2)] = p;
    }
  }
  // tau[f] = face the colour of face f moves to; invTau maps a move face
  // in the rotated cube back to the face it turns in the original cube.
  const tau = new Array(6);
  for (let f = 0; f < 6; f++) tau[f] = faceFromNormal(apply(NORMALS[f]));
  const invTau = new Array(6);
  for (let f = 0; f < 6; f++) invTau[tau[f]] = f;
  return { perm, tau, invTau };
}
const ROTATIONS = [
  makeRotation([[1, 0, 0], [0, 1, 0], [0, 0, 1]]),
  makeRotation([[0, 1, 0], [-1, 0, 0], [0, 0, 1]]),
  makeRotation([[1, 0, 0], [0, 0, 1], [0, -1, 0]]),
];

function transformFacelets(facelets, rot) {
  // A whole-cube rotation moves each facelet to a new position AND relabels
  // its letter by tau, so the centres stay valid in the fixed-centre model:
  // the sticker whose colour was face L now sits on face tau[L].
  const out = new Array(54);
  for (let p = 0; p < 54; p++) {
    out[p] = FACES[rot.tau[FACES.indexOf(facelets[rot.perm[p]])]];
  }
  return out.join('');
}
function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// ---------- driver ----------
const NODES_PER_ORIENTATION = 10_000_000;
const MAX_LENGTH = 22;

function main() {
  const inputDir = process.argv[2] || '/input';
  const outputDir = process.argv[3] || '/output';
  buildTables();
  const ids = readdirSync(inputDir).filter((d) => /^i\d{3}$/.test(d)).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = Cube.fromFacelets(facelets);
    let best = null;
    for (const rot of ROTATIONS) {
      const tc = Cube.fromFacelets(transformFacelets(facelets, rot));
      const sol = solve(tc, MAX_LENGTH, NODES_PER_ORIENTATION, false);
      if (sol) {
        const back = sol.map((m) => rot.invTau[(m / 3) | 0] * 3 + (m % 3));
        if (!best || back.length < best.length) best = back;
      }
    }
    if (!best) {
      // Should not happen (a first solution needs far fewer nodes), but
      // never leave an instance unanswered.
      const sol = solve(cube, MAX_LENGTH, 100_000_000, true);
      best = sol || [];
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), best.map(moveName).join(' ') + '\n');
  }
}

main();
