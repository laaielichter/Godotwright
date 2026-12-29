import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allKinds } from "../src/build/generators/index.js";
import { GENERATOR_KINDS, loadRecipes } from "../src/build/recipes.js";

// The README, the site and llms.txt say how many kinds `model build` makes, and the reference lists them by name.
// Those are written by hand, so a new recipe used to leave them behind; these tests keep them in step with the
// registry that `model kinds` prints.

const path = (file: string) => new URL(`../${file}`, import.meta.url);
const text = (file: string) => readFileSync(path(file), "utf8");
const kinds = allKinds().map((k) => k.kind);

/** "65 kinds", "65 ready-made kinds", "65 ready-made parametric 3D models", "65 tipos", "65 types de modèles"; not "1000 base models". */
const COUNT = /\b(\d+) (?:(?:ready-made |parametric )*(?:kinds|tipos|types de modèles)|(?:ready-made |parametric )+(?:3D )?models)\b/g;

/** Each page that gives the number, with how many times it does, so a reworded sentence is noticed too. */
const PAGES: Record<string, number> = {
  "README.md": 3,
  "docs/translations/README.es.md": 1,
  "docs/translations/README.fr.md": 1,
  "docs/index.html": 4,
  "docs/library.html": 2,
  "docs/models.html": 5,
  "docs/llms.txt": 1,
};

describe("the number of model kinds in the docs", () => {
  it.each(Object.entries(PAGES))("%s gives the number of kinds `model build` makes", (file, times) => {
    const counts = [...text(file).matchAll(COUNT)].map((m) => m[0]);
    expect(counts).toHaveLength(times);
    for (const count of counts) expect(count, `${file}: "${count}"`).toMatch(new RegExp(`^${kinds.length} `));
  });

  it("the library page script counts the kinds instead of writing a number", () => {
    // scripts/build-library-site.mjs makes docs/library.html; it counts the kinds itself instead of writing one down.
    expect(text("scripts/build-library-site.mjs")).not.toMatch(COUNT);
  });
});

describe("the kinds named in the reference", () => {
  it("names every generator and every recipe, and nothing else", () => {
    const reference = text("docs/reference.md");
    const start = reference.indexOf("Kinds today:");
    const end = reference.indexOf("Every recipe names its archetype", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const named = [...reference.slice(start, end).matchAll(/`([a-z][a-z-]*)`/g)].map((m) => m[1]!);
    expect(new Set(named).size, "a kind is named twice").toBe(named.length);
    expect([...named].sort()).toEqual([...GENERATOR_KINDS, ...loadRecipes().keys()].sort());
    expect(named).toHaveLength(kinds.length);
  });
});
