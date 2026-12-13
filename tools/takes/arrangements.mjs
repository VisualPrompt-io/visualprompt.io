/**
 * Every arrangement of the hero stage: each object on its own cell of the floor grid.
 *
 * The grid, the objects and the id format come from the stage's own contract
 * (src/stage/config.js); nothing about the grid is repeated here. Runs in Node (capture.mjs, the
 * CLI below) and in Deno (generate.ts).
 *
 *   node tools/takes/arrangements.mjs                 every id, one per line
 *   node tools/takes/arrangements.mjs --fixed=sofa    only the arrangements with the sofa in its default cell
 *   node tools/takes/arrangements.mjs --count         just the number
 *   node tools/takes/arrangements.mjs --json          [{ id, cells }, ...]
 */
import * as stage from "../../src/stage/config.js";

/** Objects in id order (cat, lamp, sofa). */
export const OBJECTS = stage.OBJECTS;
export const COLS = stage.COLS;
export const ROWS = stage.ROWS;
export const CELLS = stage.CELL_COUNT;
export const describeCell = stage.describeCell;

/** { cat: 8, lamp: 0, sofa: 4 } → "c8-l0-s4", by the stage's own helper. */
export function arrangementId(cells) {
  return stage.arrangementId(cells);
}

/** "c8-l0-s4" → { cat: 8, lamp: 0, sofa: 4 }, or null when the id is not a valid arrangement. */
export function parseArrangementId(id) {
  return stage.parseArrangementId(id);
}

/** The default arrangement's cells. */
export function defaultCells() {
  return { ...stage.DEFAULT_ARRANGEMENT };
}

/** n · (n−1) · … · (n−k+1): k distinct objects on n cells, at most one per cell. */
export function permutations(n, k) {
  let p = 1;
  for (let i = 0; i < k; i++) p *= n - i;
  return Math.max(0, p);
}

/**
 * Every arrangement, in a stable order (cat cell, then lamp, then sofa). `fixed` names objects
 * that stay in their default cell (e.g. ["sofa"]); the others take every free cell.
 * @param {{ fixed?: string[] }} [options]
 * @returns {Array<{ id: string, cells: Record<string, number> }>}
 */
export function enumerateArrangements({ fixed = [] } = {}) {
  for (const name of fixed) {
    if (!OBJECTS.includes(name)) throw new Error(`unknown object "${name}" (objects: ${OBJECTS.join(", ")})`);
  }
  const home = defaultCells();
  const out = [];
  const cells = {};
  const place = (i) => {
    if (i === OBJECTS.length) {
      const id = arrangementId(cells);
      out.push({ id, cells: { ...cells } });
      return;
    }
    const name = OBJECTS[i];
    const taken = new Set(OBJECTS.slice(0, i).map((o) => cells[o]));
    const options = fixed.includes(name) ? [home[name]] : Array.from({ length: CELLS }, (_, c) => c);
    for (const c of options) {
      if (taken.has(c)) continue;
      cells[name] = c;
      place(i + 1);
    }
    delete cells[name];
  };
  place(0);
  const expected = permutations(CELLS - fixed.length, OBJECTS.length - fixed.length);
  if (out.length !== expected) throw new Error(`enumerated ${out.length} arrangements, expected ${expected}`);
  for (const a of out) {
    const back = parseArrangementId(a.id);
    if (!back || OBJECTS.some((o) => back[o] !== a.cells[o])) throw new Error(`id ${a.id} does not round-trip`);
  }
  if (fixed.length === 0) {
    // Same set, same order as the stage's own list.
    const theirs = [...stage.arrangementIds()];
    if (theirs.length !== out.length || theirs.some((id, i) => id !== out[i].id)) {
      throw new Error("the enumeration disagrees with src/stage/config.js arrangementIds()");
    }
  }
  return out;
}

/** Ids from a comma-separated list, each checked against the contract. */
export function parseIdList(list) {
  const ids = String(list ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const id of ids) {
    if (!parseArrangementId(id)) throw new Error(`"${id}" is not an arrangement id of this stage`);
  }
  return ids;
}

/** --name=value and --name value flags, plus bare --switches. */
export function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) flags[a.slice(2)] = argv[++i];
    else flags[a.slice(2)] = true;
  }
  return flags;
}

const isMain = typeof process !== "undefined" && process.argv?.[1] &&
  import.meta.url === new URL(`file://${(await import("node:path")).resolve(process.argv[1])}`).href;

if (isMain) {
  const flags = parseFlags(process.argv.slice(2));
  const fixed = typeof flags.fixed === "string" ? flags.fixed.split(",").filter(Boolean) : [];
  const all = enumerateArrangements({ fixed });
  if (flags.count) console.log(all.length);
  else if (flags.json) console.log(JSON.stringify(all, null, 2));
  else console.log(all.map((a) => a.id).join("\n"));
  console.error(
    `${all.length} arrangements: ${COLS}×${ROWS} grid, ${OBJECTS.length} objects (${OBJECTS.join(", ")})` +
      (fixed.length ? `, fixed in their default cell: ${fixed.join(", ")}` : ""),
  );
}
