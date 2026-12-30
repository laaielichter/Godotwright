import { describe, expect, it } from "vitest";
import { identify, stem, tokens } from "../../src/archetype/identify.js";
import { ArchetypeLibrary, loadLibrary, SHARED_ALIASES, validateArchetypes } from "../../src/archetype/library.js";
import type { Archetype } from "../../src/archetype/types.js";
import { runCli } from "../helpers.js";

const library = loadLibrary();
const best = (text: string) => identify(text, library).best.id;

const root: Archetype = { id: "thing", name: "thing", description: "d", aliases: ["thing"], conventions: ["c"] };
const child = (extra: Partial<Archetype> = {}): Archetype => ({ id: "thing.widget", extends: "thing", name: "widget", description: "d", aliases: ["widget"], ...extra });

describe("the library data", () => {
  it("loads and has no problems", () => {
    expect(library.archetypes.length).toBeGreaterThanOrEqual(50);
    expect(validateArchetypes(library.archetypes)).toEqual([]);
  });

  it("covers every family of things people build", () => {
    for (const id of ["vehicle.wheeled.car", "vehicle.wheeled.truck", "vehicle.wheeled.tractor", "vehicle.tracked.tank", "vehicle.rail.train", "aircraft.fixed-wing.airliner", "aircraft.rotorcraft.helicopter", "aircraft.rotorcraft.drone", "vessel.ship", "vessel.sailboat", "machine.piston-engine", "machine.wind-turbine", "building.house", "building.windmill", "infrastructure.road", "infrastructure.bridge", "plant.tree.conifer", "plant.grass", "prop.shipping-container", "prop.barrel", "world.terrain", "world.terrain.island", "world.coast", "world.water.sea", "world.water.river", "world.biome", "world.settlement"]) {
      expect(library.get(id), id).toBeDefined();
    }
  });

  it("gives every size a source and a class, and marks only real standards as class A", () => {
    const classA = library.archetypes.filter((a) => a.scale?.confidence === "A").map((a) => a.id);
    expect(classA).toEqual(["prop.shipping-container"]);
    for (const a of library.archetypes) if (a.scale) expect(a.scale.source.length, a.id).toBeGreaterThan(10);
  });

  it("makes every alias find its own archetype (or the one it shares it with)", () => {
    for (const a of library.archetypes) {
      if (a.id === "thing") continue;
      for (const alias of a.aliases) {
        const r = identify(alias, library);
        const hit = r.matches.find((m) => m.id === a.id);
        expect(hit && hit.score >= 0.6, `${a.id}: "${alias}" -> ${r.matches[0]?.id} (${r.matches[0]?.score})`).toBe(true);
      }
    }
  });
});

describe("validation", () => {
  it("accepts a small good library", () => {
    expect(validateArchetypes([root, child()])).toEqual([]);
  });

  it("finds each kind of mistake", () => {
    const problems = (list: Archetype[]) => validateArchetypes(list).join("\n");
    expect(problems([root, root])).toMatch(/id used twice/);
    expect(problems([root, child({ extends: "thing.nope" })])).toMatch(/does not exist/);
    expect(problems([root, child({ extends: undefined })])).toMatch(/only "thing" may have no parent/);
    expect(problems([root, child({ aliases: ["Widget"] })])).toMatch(/lowercase/);
    expect(problems([root, child({ aliases: [] })])).toMatch(/at least one alias/);
    expect(problems([root, child({ aliases: ["thing"] })])).toMatch(/also used by thing/);
    expect(problems([root, child({ parts: [{ name: "wheel", role: "w", required: true }] })])).toMatch(/PascalCase/);
    expect(problems([root, child({ parts: [{ name: "A", role: "w", required: true }, { name: "A", role: "w", required: false }] })])).toMatch(/name used twice/);
    expect(problems([root, child({ parts: [{ name: "Wheel", role: "w", required: true, moves: [{ kind: "spin", axis: "x" }] }] })])).toMatch(/needs a pivot rule/);
    expect(problems([root, child({ parts: [{ name: "Wheel", role: "w", required: true, count: [4, 2] }] })])).toMatch(/count range/);
    expect(problems([root, child({ scale: { length: [5, 1], source: "x", confidence: "C" } })])).toMatch(/min <= max/);
    expect(problems([root, child({ scale: { length: [1, 5], source: "", confidence: "C" } })])).toMatch(/needs a source/);
    expect(problems([root, child({ scale: { length: [1, 5], source: "x", confidence: "Z" as "C" } })])).toMatch(/confidence/);
  });

  it("finds an extends cycle", () => {
    const a: Archetype = { id: "thing.a", extends: "thing.b", name: "a", description: "d", aliases: ["aa"] };
    const b: Archetype = { id: "thing.b", extends: "thing.a", name: "b", description: "d", aliases: ["bb"] };
    expect(validateArchetypes([root, a, b]).join("\n")).toMatch(/cycle/);
  });
});

describe("resolving inheritance", () => {
  it("merges parts by name, with the child winning, and keeps the chain", () => {
    const car = library.resolve("vehicle.wheeled.car");
    expect(car.chain).toEqual(["thing", "vehicle", "vehicle.wheeled", "vehicle.wheeled.car"]);
    const wheel = car.parts.find((p) => p.name === "Wheel")!;
    expect(wheel.count).toBe(4);
    expect(wheel.pivot).toBe("hub");
    expect(car.parts.filter((p) => p.name === "Wheel")).toHaveLength(1);
    expect(car.parts.some((p) => p.name === "Door")).toBe(true);
  });

  it("collects conventions, anticipation and pitfalls from every ancestor without repeats", () => {
    const heli = library.resolve("aircraft.rotorcraft.helicopter");
    expect(heli.conventions.join(" ")).toContain("MODEL_FRONT");
    expect(heli.anticipate.join(" ")).toContain("cockpit");
    expect(heli.anticipate.join(" ")).toContain("collision");
    expect(new Set(heli.pitfalls).size).toBe(heli.pitfalls.length);
  });

  it("uses the nearest size, and a child overrides a parent", () => {
    expect(library.resolve("aircraft.fixed-wing.airliner").scale?.length).toEqual([28, 76]);
    expect(library.resolve("aircraft.fixed-wing.airplane").scale?.length).toEqual([6, 76]);
    expect(library.resolve("vehicle").scale).toBeUndefined();
    const small = new ArchetypeLibrary([root, child({ scale: { length: [1, 2], source: "s", confidence: "C" } })]);
    expect(small.resolve("thing.widget").scale?.length).toEqual([1, 2]);
  });

  it("rejects an unknown id", () => {
    expect(() => library.resolve("nope")).toThrow(/unknown archetype/);
  });
});

describe("identify", () => {
  it("names the five required cases", () => {
    expect(best("tractor")).toBe("vehicle.wheeled.tractor");
    expect(best("helikopter")).toBe("aircraft.rotorcraft.helicopter");
    expect(best("windmill")).toBe("building.windmill");
    expect(best("boot")).toBe("vessel.boat");
    const nonsense = identify("asdfgh", library);
    expect(nonsense.generic).toBe(true);
    expect(nonsense.best.id).toBe("thing");
    expect(nonsense.notes.join(" ")).toMatch(/Nothing matches/);
  });

  it("understands English and Dutch, plurals, filler words and accents", () => {
    expect(best("cars")).toBe("vehicle.wheeled.car");
    expect(best("Een auto, graag!")).toBe("vehicle.wheeled.car");
    expect(best("I want to build a helicopter model please")).toBe("aircraft.rotorcraft.helicopter");
    expect(best("bomen")).toBe("plant.tree");
    expect(best("WINDTURBINES")).toBe("machine.wind-turbine");
    expect(best("café")).not.toBe("vehicle.wheeled.car");
    expect(best("de zeecontainer")).toBe("prop.shipping-container");
  });

  it("knows German words for common things, singular and plural", () => {
    const cases: [string, string][] = [
      ["Stuhl", "prop.chair"], ["Stühle", "prop.chair"], ["Sessel", "prop.chair"],
      ["Tisch", "prop.table"], ["Tische", "prop.table"],
      ["Bett", "prop.bed"], ["Betten", "prop.bed"],
      ["Sofa", "prop.sofa"],
      ["Tür", "prop.door"], ["Türen", "prop.door"],
      ["Haus", "building.house"], ["Häuser", "building.house"],
      ["Kirche", "building.church"], ["Kirchen", "building.church"],
      ["Burg", "building.fortification"], ["Burgen", "building.fortification"],
      ["Turm", "building.tower"], ["Türme", "building.tower"],
      ["Scheune", "building.barn"], ["Scheunen", "building.barn"],
      ["Brücke", "infrastructure.bridge"], ["Brücken", "infrastructure.bridge"],
      ["Zaun", "infrastructure.fence"], ["Zäune", "infrastructure.fence"],
      ["Straße", "infrastructure.road"], ["Straßen", "infrastructure.road"],
      ["Auto", "vehicle.wheeled.car"], ["Pkw", "vehicle.wheeled.car"],
      ["Bus", "vehicle.wheeled.bus"], ["Busse", "vehicle.wheeled.bus"],
      ["Lastwagen", "vehicle.wheeled.truck"], ["Lastkraftwagen", "vehicle.wheeled.truck"], ["Lkw", "vehicle.wheeled.truck"],
      ["Zug", "vehicle.rail.train"], ["Züge", "vehicle.rail.train"],
      ["Fahrrad", "vehicle.wheeled.bicycle"], ["Fahrräder", "vehicle.wheeled.bicycle"],
      ["Motorrad", "vehicle.wheeled.motorcycle"], ["Motorräder", "vehicle.wheeled.motorcycle"],
      ["Traktor", "vehicle.wheeled.tractor"], ["Traktoren", "vehicle.wheeled.tractor"], ["Schlepper", "vehicle.wheeled.tractor"],
      ["Boot", "vessel.boat"], ["Boote", "vessel.boat"],
      ["Schiff", "vessel.ship"], ["Schiffe", "vessel.ship"],
      ["Hubschrauber", "aircraft.rotorcraft.helicopter"],
      ["Rakete", "spacecraft.rocket"],
      ["Baum", "plant.tree"], ["Bäume", "plant.tree"],
      ["Busch", "plant.bush"], ["Büsche", "plant.bush"], ["Strauch", "plant.bush"], ["Sträucher", "plant.bush"],
      ["Blume", "plant.flower"], ["Blumen", "plant.flower"],
      ["Pferd", "creature.quadruped"], ["Pferde", "creature.quadruped"],
      ["Fass", "prop.barrel"], ["Fässer", "prop.barrel"],
      ["Kiste", "prop.crate"],
    ];
    for (const [name, id] of cases) {
      const r = identify(name, library);
      expect(r.best.id, name).toBe(id);
      expect(r.matches[0]?.via, name).toBe("exact");
      expect(r.generic, name).toBe(false);
    }
    // The words that were already known keep working.
    expect(best("villa")).toBe("building.house");
    expect(tokens("Straße")).toEqual(["strasse"]);
  });

  it("knows French words for common things, singular and plural", () => {
    const cases: [string, string][] = [
      ["chaise", "prop.chair"], ["chaises", "prop.chair"],
      ["lit", "prop.bed"], ["lits", "prop.bed"],
      ["canapé", "prop.sofa"], ["canapés", "prop.sofa"],
      ["porte", "prop.door"], ["portes", "prop.door"],
      ["maison", "building.house"], ["maisons", "building.house"],
      ["église", "building.church"], ["églises", "building.church"],
      ["château", "building.fortification"], ["châteaux", "building.fortification"],
      ["tour", "building.tower"], ["tours", "building.tower"],
      ["grange", "building.barn"], ["granges", "building.barn"],
      ["pont", "infrastructure.bridge"], ["ponts", "infrastructure.bridge"],
      ["clôture", "infrastructure.fence"], ["clôtures", "infrastructure.fence"],
      ["route", "infrastructure.road"], ["routes", "infrastructure.road"],
      ["voiture", "vehicle.wheeled.car"], ["voitures", "vehicle.wheeled.car"],
      ["autobus", "vehicle.wheeled.bus"],
      ["camion", "vehicle.wheeled.truck"], ["camions", "vehicle.wheeled.truck"],
      ["vélo", "vehicle.wheeled.bicycle"], ["vélos", "vehicle.wheeled.bicycle"],
      ["bicyclette", "vehicle.wheeled.bicycle"], ["bicyclettes", "vehicle.wheeled.bicycle"],
      ["motocyclette", "vehicle.wheeled.motorcycle"], ["motocyclettes", "vehicle.wheeled.motorcycle"],
      ["tracteur", "vehicle.wheeled.tractor"], ["tracteurs", "vehicle.wheeled.tractor"],
      ["bateau", "vessel.boat"], ["bateaux", "vessel.boat"],
      ["navire", "vessel.ship"], ["navires", "vessel.ship"],
      ["hélicoptère", "aircraft.rotorcraft.helicopter"], ["hélicoptères", "aircraft.rotorcraft.helicopter"],
      ["fusée", "spacecraft.rocket"], ["fusées", "spacecraft.rocket"],
      ["arbre", "plant.tree"], ["arbres", "plant.tree"],
      ["buisson", "plant.bush"], ["buissons", "plant.bush"],
      ["fleur", "plant.flower"], ["fleurs", "plant.flower"],
      ["cheval", "creature.quadruped"], ["chevaux", "creature.quadruped"],
      ["tonneau", "prop.barrel"], ["tonneaux", "prop.barrel"],
      ["caisse", "prop.crate"], ["caisses", "prop.crate"],
    ];
    for (const [name, id] of cases) {
      const r = identify(name, library);
      expect(r.best.id, name).toBe(id);
      expect(r.matches[0]?.via, name).toBe("exact");
      expect(r.generic, name).toBe(false);
    }
    // The words that were already known keep working.
    expect(best("silla")).toBe("prop.chair");
    expect(best("Stuhl")).toBe("prop.chair");
  });

  it("knows Punjabi words for common things, romanised, singular and plural", () => {
    const cases: [string, string][] = [
      ["kursi", "prop.chair"], ["kursian", "prop.chair"],
      ["mez", "prop.table"], ["mezan", "prop.table"],
      ["bistara", "prop.bed"], ["manja", "prop.bed"],
      ["sofe", "prop.sofa"],
      ["darwaza", "prop.door"], ["buha", "prop.door"],
      ["ghar", "building.house"], ["makan", "building.house"],
      ["girja", "building.church"], ["girjaghar", "building.church"],
      ["kila", "building.fortification"], ["kile", "building.fortification"],
      ["burj", "building.tower"], ["minar", "building.tower"],
      ["tabeela", "building.barn"],
      ["pul", "infrastructure.bridge"],
      ["vaad", "infrastructure.fence"],
      ["sadak", "infrastructure.road"], ["raah", "infrastructure.road"],
      ["gaddi", "vehicle.wheeled.car"], ["gaddian", "vehicle.wheeled.car"],
      ["bass", "vehicle.wheeled.bus"], ["bassan", "vehicle.wheeled.bus"],
      ["tarak", "vehicle.wheeled.truck"], ["truckan", "vehicle.wheeled.truck"],
      ["railgaddi", "vehicle.rail.train"],
      ["saikal", "vehicle.wheeled.bicycle"], ["saiklan", "vehicle.wheeled.bicycle"],
      ["motorcyclan", "vehicle.wheeled.motorcycle"],
      ["tractoran", "vehicle.wheeled.tractor"], ["trakter", "vehicle.wheeled.tractor"],
      ["kashti", "vessel.boat"], ["bedi", "vessel.boat"],
      ["samundari jahaz", "vessel.ship"],
      ["helicopteran", "aircraft.rotorcraft.helicopter"],
      ["rocketan", "spacecraft.rocket"],
      ["rukh", "plant.tree"], ["darakht", "plant.tree"],
      ["jhaadi", "plant.bush"],
      ["phull", "plant.flower"], ["phullan", "plant.flower"],
      ["ghoda", "creature.quadruped"], ["ghode", "creature.quadruped"],
      ["peepa", "prop.barrel"], ["peepe", "prop.barrel"],
      ["peti", "prop.crate"], ["baksa", "prop.crate"],
    ];
    for (const [name, id] of cases) {
      const r = identify(name, library);
      expect(r.best.id, name).toBe(id);
      expect(r.matches[0]?.via, name).toBe("exact");
      expect(r.generic, name).toBe(false);
    }
    // The words that were already known keep working.
    expect(best("chaise")).toBe("prop.chair");
  });

  it("knows the pieces an open world is made of, and keeps the things that share a word apart", () => {
    expect(best("eiland")).toBe("world.terrain.island");
    expect(best("a volcano")).toBe("world.terrain.mountain");
    expect(best("noordzee")).toBe("world.water.sea");
    expect(best("rivier")).toBe("world.water.river");
    expect(best("meer")).toBe("world.water.lake");
    expect(best("strand")).toBe("world.coast");
    expect(best("woestijn")).toBe("world.biome");
    expect(best("een dorp")).toBe("world.settlement");
    expect(best("heightmap")).toBe("world.terrain");
    expect(best("sea container")).toBe("prop.shipping-container");
    expect(best("ground vehicle")).toBe("vehicle");
  });

  it("gives the world family its own rules: tiles, sea level, shared borders and instanced scatter", () => {
    const world = library.resolve("world.terrain.island");
    expect(world.chain).toEqual(["thing", "world", "world.terrain", "world.terrain.island"]);
    const text = [...world.conventions, ...world.anticipate].join(" ");
    expect(text).toMatch(/y = 0 is sea level/);
    expect(text).toMatch(/HeightMapShape3D/);
    expect(text).toMatch(/MultiMesh/);
    expect(world.parts.map((p) => p.name)).toEqual(expect.arrayContaining(["Land", "SeaFloor", "Collision"]));
  });

  it("marks surfaces by nature (terrain, coast, water) as sheets, and nothing else", () => {
    for (const id of ["world.terrain", "world.terrain.island", "world.coast", "world.water.sea", "world.water.river"]) expect(library.resolve(id).sheet, id).toBe(true);
    for (const id of ["vehicle.wheeled.car", "world.biome", "world.settlement", "prop.crate"]) expect(library.resolve(id).sheet, id).toBeUndefined();
  });

  it("identifies spacecraft: rocket, spaceship, sci-fi fighter, satellite and space station (#38)", () => {
    expect(best("rocket")).toBe("spacecraft.rocket");
    expect(best("raket")).toBe("spacecraft.rocket");
    expect(best("spaceship")).toBe("spacecraft.spaceship");
    expect(best("ruimteschip")).toBe("spacecraft.spaceship");
    expect(best("sci-fi fighter")).toBe("spacecraft.spaceship");
    expect(best("satellite")).toBe("spacecraft.satellite");
    expect(best("satelliet")).toBe("spacecraft.satellite");
    expect(best("space station")).toBe("spacecraft.station");
    expect(best("ruimtestation")).toBe("spacecraft.station");

    // Existing aircraft queries remain unaffected
    expect(best("fighter jet")).toBe("aircraft.fixed-wing.fighter");
    expect(best("fighter")).toBe("aircraft.fixed-wing.fighter");
  });

  it("prefers the longer, more specific name", () => {
    expect(best("fighter jet")).toBe("aircraft.fixed-wing.fighter");
    expect(best("a jet engine")).toBe("machine.jet-engine");
    expect(best("sailing boat")).toBe("vessel.sailboat");
    expect(best("wind turbine")).toBe("machine.wind-turbine");
  });

  it("knows a door, a ladder, a traffic light, a tent and a well, in English and Dutch", () => {
    const cases: [string, string][] = [
      ["door", "prop.door"], ["deur", "prop.door"],
      ["ladder", "prop.ladder"],
      ["traffic light", "infrastructure.traffic-light"], ["verkeerslicht", "infrastructure.traffic-light"], ["stoplicht", "infrastructure.traffic-light"],
      ["tent", "prop.tent"], ["koepeltent", "prop.tent"],
      ["well", "prop.well"], ["waterput", "prop.well"],
    ];
    for (const [name, id] of cases) expect(identify(name, library).best.id, name).toBe(id);
    const leaf = library.get("prop.door")!.parts!.find((p) => p.name === "Leaf")!;
    expect(leaf.pivot).toBe("hinge");
  });

  it("knows park and playground things (fountain, statue, swing, slide), in English and Dutch", () => {
    const cases: [string, string][] = [
      ["fountain", "prop.fountain"], ["fontein", "prop.fountain"],
      ["drinking fountain", "prop.fountain"], ["water fountain", "prop.fountain"],
      ["statue", "prop.statue"], ["standbeeld", "prop.statue"],
      ["monument", "prop.statue"],
      ["swing", "prop.swing"], ["schommel", "prop.swing"],
      ["swing set", "prop.swing"],
      ["slide", "prop.slide"], ["glijbaan", "prop.slide"],
    ];
    for (const [name, id] of cases) expect(identify(name, library).best.id, name).toBe(id);
    const seat = library.resolve("prop.swing").parts.find((p) => p.name === "Seat")!;
    expect(seat.pivot).toBe("hinge");
    expect(seat.moves).toEqual([{ kind: "hinge", axis: "x" }]);
  });

  it("reads Dutch compounds by their last word, but an exact name wins", () => {
    const r = identify("vrachtauto", library);
    expect(r.best.id).toBe("vehicle.wheeled.truck");
    const fire = identify("firetruck", library);
    expect(fire.best.id).toBe("vehicle.wheeled.truck");
    expect(fire.matches[0]!.via).toBe("suffix");
    expect(fire.notes.join(" ")).toMatch(/Check that this is what you meant/);
    expect(best("postauto")).toBe("vehicle.wheeled.car");
    // A compound that is a kind of its own is that kind.
    expect(best("brandweerauto")).toBe("vehicle.wheeled.fire-engine");
  });

  it("forgives small typing mistakes, but not real other words", () => {
    expect(best("helicoptr")).toBe("aircraft.rotorcraft.helicopter");
    expect(best("tracter")).toBe("vehicle.wheeled.tractor");
    expect(best("goat")).toBe("thing");
    expect(best("rotors")).not.toBe("machine.piston-engine");
  });

  it("says so when a word means two things", () => {
    const r = identify("windmolen", library);
    expect(r.ambiguous.sort()).toEqual(["building.windmill", "machine.wind-turbine"]);
    expect(r.generic).toBe(false);
    expect(r.notes.join(" ")).toMatch(/more than one thing/);
    expect(identify("bike", library).ambiguous).toContain("vehicle.wheeled.bicycle");
    expect(identify("wind turbine", library).ambiguous).toEqual([]);
  });

  it("guesses the family from a description, and marks it generic", () => {
    const flies = identify("something that flies and has rotors", library);
    expect(flies.generic).toBe(true);
    expect(flies.best.id).toBe("aircraft.rotorcraft");
    expect(flies.matches.map((m) => m.id)).toContain("aircraft.rotorcraft.helicopter");
    expect(identify("something with wheels and an engine", library).best.id).toBe("vehicle.wheeled");
    expect(identify("shop", library).best.id).toBe("building");
    expect(identify("een kraan", library).best.id).toBe("machine");
  });

  it("knows fortifications, creatures, spacecraft, rowing boats and campfires", () => {
    const id = (text: string) => identify(text, library);
    for (const [text, expected] of [
      ["castle", "building.fortification"], ["een kasteel", "building.fortification"], ["city wall", "building.fortification"],
      ["dragon", "creature.dragon"], ["draak", "creature.dragon"], ["a wyvern", "creature.dragon"],
      ["horse", "creature.quadruped"], ["knight", "creature.humanoid"], ["goblin", "creature.humanoid"],
      ["rocket", "spacecraft.rocket"], ["raket", "spacecraft.rocket"], ["spaceship", "spacecraft.spaceship"], ["ruimteschip", "spacecraft.spaceship"], ["satelliet", "spacecraft.satellite"],
      ["rowing boat", "vessel.boat.rowing-boat"], ["roeiboot", "vessel.boat.rowing-boat"], ["motorboat", "vessel.boat"],
      ["campfire", "prop.campfire"], ["kampvuur", "prop.campfire"],
      ["gatehouse", "building.gatehouse"], ["stadspoort", "building.gatehouse"], ["bird", "creature.bird"], ["vogel", "creature.bird"], ["fish", "creature.fish"], ["vis", "creature.fish"],
      ["watchtower", "building.watchtower"], ["wachttoren", "building.watchtower"], ["a medieval stone watchtower", "building.watchtower"],
      ["spaceship fighter", "spacecraft.spaceship"], ["sci-fi fighter", "spacecraft.spaceship"], ["fighter jet", "aircraft.fixed-wing.fighter"], ["tower", "building.tower"],
    ] as const) {
      const r = id(text);
      expect(r.best.id, text).toBe(expected);
      expect(r.generic, text).toBe(false);
    }
    expect(id("something with legs, a tail and claws").best.id.startsWith("creature")).toBe(true);
  });

  it("knows canal locks and harbour basins, in English and Dutch", () => {
    for (const [text, expected] of [
      ["canal lock", "infrastructure.lock"], ["schutsluis", "infrastructure.lock"], ["een sluis met puntdeuren", "infrastructure.lock"],
      ["harbour basin", "infrastructure.harbour-basin"], ["binnenhaven", "infrastructure.harbour-basin"], ["kade", "infrastructure.harbour-basin"],
      ["jachthaven", "infrastructure.harbour-basin"],
    ] as const) {
      expect(identify(text, library).best.id, text).toBe(expected);
    }
    const lock = library.resolve("infrastructure.lock");
    expect(lock.parts.find((p) => p.name === "Gate")?.pivot).toBe("hinge");
    expect(library.resolve("world.water.river").pitfalls.some((p) => p.includes("coarse heightmap"))).toBe(true);
  });

  it("knows the everyday Spanish words for common things, including the one that used to be a typo", () => {
    const cases: [string, string][] = [
      ["silla", "prop.chair"], ["sillón", "prop.chair"],
      ["mesa", "prop.table"], ["cama", "prop.bed"], ["diván", "prop.sofa"], ["puerta", "prop.door"],
      ["casa", "building.house"], ["iglesia", "building.church"], ["castillo", "building.fortification"],
      ["torre", "building.tower"], ["granero", "building.barn"],
      ["puente", "infrastructure.bridge"], ["valla", "infrastructure.fence"], ["carretera", "infrastructure.road"],
      ["coche", "vehicle.wheeled.car"], ["coches", "vehicle.wheeled.car"], ["unos coches", "vehicle.wheeled.car"],
      ["autobús", "vehicle.wheeled.bus"], ["autobuses", "vehicle.wheeled.bus"],
      ["camión", "vehicle.wheeled.truck"], ["camiones", "vehicle.wheeled.truck"],
      ["tren", "vehicle.rail.train"], ["trenes", "vehicle.rail.train"],
      ["bicicleta", "vehicle.wheeled.bicycle"], ["bicis", "vehicle.wheeled.bicycle"], ["motocicleta", "vehicle.wheeled.motorcycle"],
      ["tractor", "vehicle.wheeled.tractor"],
      ["barco", "vessel.boat"], ["buque", "vessel.ship"],
      ["helicóptero", "aircraft.rotorcraft.helicopter"], ["cohete", "spacecraft.rocket"],
      ["árbol", "plant.tree"], ["árboles", "plant.tree"], ["arbusto", "plant.bush"], ["flor", "plant.flower"],
      ["caballo", "creature.quadruped"], ["barril", "prop.barrel"], ["caja", "prop.crate"],
      // An accent is not a difference: the search removes it on both sides.
      ["camion", "vehicle.wheeled.truck"], ["arbol", "plant.tree"],
    ];
    for (const [word, id] of cases) expect(best(word), word).toBe(id);
    // "silla" used to be read as a small typing mistake for "villa"; it names a chair now.
    expect(identify("silla", library).notes.join(" ")).not.toMatch(/typing mistake/);
    expect(identify("unas sillas", library).best.id).toBe("prop.chair");
  });

  it("gives the new families the general conventions and a size with its source", () => {
    for (const idText of ["building.fortification", "building.gatehouse", "creature.bird", "creature.fish", "creature.dragon", "creature.humanoid", "spacecraft.rocket", "spacecraft.spaceship", "vessel.boat.rowing-boat", "prop.campfire"]) {
      const a = library.resolve(idText);
      expect(a.conventions.join(" "), idText).toContain("+Y is up");
      expect(a.scale?.source, idText).toBeTruthy();
      expect(a.parts.some((p) => p.required), idText).toBe(true);
    }
    // Made-up sizes are marked unknown, not passed off as measured.
    expect(library.resolve("creature.dragon").scale?.confidence).toBe("X");
    expect(library.resolve("spacecraft.spaceship").scale?.confidence).toBe("X");
  });

  it("never asks for two required bodies: a child that names its body differently replaces the parent's", () => {
    for (const a of library.archetypes) {
      const bodies = library.resolve(a.id).parts.filter((p) => p.required && p.role === "body").map((p) => p.name);
      expect(bodies.length, `${a.id}: ${bodies.join(", ")}`).toBeLessThanOrEqual(1);
    }
  });

  it("lets the rest of the description support a named match", () => {
    expect(best("iets met wielen en een motor")).toBe("vehicle.wheeled.motorcycle");
    expect(best("a car with a trailer")).toBe("vehicle.wheeled.car");
  });

  it("handles empty and silly input, and gives the same answer every time", () => {
    for (const text of ["", "   ", "!!!", "a", "the of and"]) {
      const r = identify(text, library);
      expect(r.generic).toBe(true);
      expect(r.best.id).toBe("thing");
    }
    expect(JSON.stringify(identify("een grote tractor", library))).toBe(JSON.stringify(identify("een grote tractor", library)));
  });

  it("splits and stems words", () => {
    expect(tokens("A big Tractor, with 4 wheels!")).toEqual(["big", "tractor", "wheels"]);
    expect([stem("wheels"), stem("batteries"), stem("boxes"), stem("bus"), stem("glass"), stem("bomen"), stem("car")]).toEqual(["wheel", "battery", "box", "bus", "glass", "bom", "car"]);
  });
});

describe("model identify and model archetypes", () => {
  it("answers in plain text, with the parts and what to anticipate", async () => {
    const run = await runCli(["model", "identify", "een", "tractor"]);
    expect(run.exitCode).toBe(0);
    expect(run.output).toContain("tractor (vehicle.wheeled.tractor)");
    expect(run.output).toContain("needs  WheelRear");
    expect(run.output).toContain("pivot at the hub");
    expect(run.output).toContain("anticipate:");
    expect(run.output).toContain("model spec");
  });

  it("prints JSON", async () => {
    const run = await runCli(["model", "identify", "helicopter", "--json"]);
    const data = JSON.parse(run.output);
    expect(data.best.id).toBe("aircraft.rotorcraft.helicopter");
    expect(data.generic).toBe(false);
  });

  it("shows the family tree and one archetype", async () => {
    const tree = await runCli(["model", "archetypes"]);
    expect(tree.output).toContain("  vehicle");
    expect(tree.output).toContain("      helicopter");
    const one = await runCli(["model", "archetypes", "prop.shipping-container"]);
    expect(one.output).toContain("class A: ISO 668");
    expect((await runCli(["model", "archetypes", "no.such"])).exitCode).toBe(1);
  });
});

describe("identify reads a letter-and-number code as one word", () => {
  it("reads letter-and-number codes such as F-16 as one word, not as a bare number", () => {
    expect(tokens("F-16 and su-27")).toEqual(["f16", "su27"]);
    expect(best("F-16")).toBe("aircraft.fixed-wing.fighter");
    expect(best("a 15 metre boat")).toBe("vessel.boat");
  });
});

describe("identify reads the subject, not the place or a word it borrows", () => {
  it("takes the thing a location word points at as the place, not the subject", () => {
    expect(best("a house by the river")).toBe("building.house");
    expect(best("a house on the hill")).toBe("building.house");
    expect(identify("a house on the hill", library).ambiguous).toEqual([]);
    expect(best("a road next to a bridge")).toBe("infrastructure.road");
    expect(best("a bridge over the river")).toBe("infrastructure.bridge");
    expect(identify("a bridge over the river", library).ambiguous).toEqual([]);
  });

  it("does not let a word boost the archetype it names", () => {
    // The world chain has "river" as a hint, so the word alone used to add a boost to the river itself.
    expect(identify("river", library).matches[0]!.score).toBe(1);
  });

  it("breaks a tie by the position of the words in the text, not by the length of the id", () => {
    expect(best("a boat and a house")).toBe("vessel.boat");
    expect(identify("a boat and a house", library).ambiguous.sort()).toEqual(["building.house", "vessel.boat"]);
  });

  it("prefers the alias that is spelled exactly like the text", () => {
    const lib = new ArchetypeLibrary([root, child({ id: "thing.mountain", aliases: ["hill"] }), child({ id: "thing.zz", aliases: ["hills"] })]);
    expect(identify("hills", lib).best.id).toBe("thing.zz");
  });

  it("says 'means more than one thing' only when the same word names two archetypes", () => {
    expect(identify("windmolen", library).notes.join(" ")).toMatch(/means more than one thing/);
    expect(identify("a boat and a house", library).notes.join(" ")).not.toMatch(/means more than one thing/);
    expect(identify("a boat and a house", library).notes.join(" ")).toMatch(/names more than one thing/);
  });

  it("does not read a compound by a head word that means something else", () => {
    const r = identify("motorhome", library);
    expect(r.best.id).not.toBe("building.house");
    expect(r.matches.some((m) => m.via === "suffix" && m.id === "building.house")).toBe(false);
  });
});

describe("identify gives each family its own words", () => {
  it("gives a fuel or water tank to the barrel family, and a bare 'tank' or 'ton' to nothing in particular", () => {
    expect(best("fuel tank")).toBe("prop.barrel");
    expect(best("water tank")).toBe("prop.barrel");
    expect(best("battle tank")).toBe("vehicle.tracked.tank");
    expect(best("tank")).not.toBe("vehicle.tracked.tank");
    expect(identify("a 10 ton truck", library).ambiguous).toEqual([]);
    expect(best("a 10 ton truck")).toBe("vehicle.wheeled.truck");
  });

  it("knows a glider as an unpowered aeroplane, not as a light aircraft that needs a propeller", () => {
    expect(best("glider")).toBe("aircraft.fixed-wing.glider");
    expect(best("zweefvliegtuig")).toBe("aircraft.fixed-wing.glider");
    expect(library.resolve("aircraft.fixed-wing.glider").parts.map((p) => p.name)).not.toContain("Propeller");
  });
});

describe("the alias rules compare words the way identify does", () => {
  const twin = (id: string, alias: string): Archetype => ({ id: `thing.${id}`, extends: "thing", name: id, description: "d", aliases: [alias] });

  it("treats a singular and a plural of one word as the same alias", () => {
    expect(validateArchetypes([root, child({ aliases: ["widget"] }), twin("gadget", "widgets")]).join("\n")).toMatch(/"widgets" is also used by thing.widget/);
  });

  it("shares only the aliases that really name two things", () => {
    expect(validateArchetypes([root, twin("a", "windmolen"), twin("b", "windmolen")])).toEqual([]);
    expect(validateArchetypes([root, twin("a", "wall"), twin("b", "wall")]).join("\n")).toMatch(/"wall" is also used by/);
  });

  it("keeps the shared aliases to the ones that really have two meanings", () => {
    expect([...SHARED_ALIASES].sort()).toEqual(["bank", "bike", "motor", "windmolen"]);
  });
});

describe("indoor and street furniture", () => {
  it.each([
    ["bed", "prop.bed"], ["eenpersoonsbed", "prop.bed"],
    ["sofa", "prop.sofa"], ["bankstel", "prop.sofa"],
    ["bookshelf", "prop.bookcase"], ["boekenkast", "prop.bookcase"],
    ["cupboard", "prop.cupboard"], ["kledingkast", "prop.cupboard"],
    ["park bench", "prop.bench"], ["parkbank", "prop.bench"],
    ["bin", "prop.bin"], ["prullenbak", "prop.bin"],
    ["mailbox", "prop.mailbox"], ["brievenbus", "prop.mailbox"],
    ["fire hydrant", "infrastructure.fire-hydrant"], ["brandkraan", "infrastructure.fire-hydrant"],
    ["bus stop", "infrastructure.bus-stop"], ["bushalte", "infrastructure.bus-stop"],
  ])("identifies %s as %s", (name, expected) => {
    expect(best(name)).toBe(expected);
  });

  it("keeps the shared Dutch word bank ambiguous between a bench and a sofa", () => {
    expect(SHARED_ALIASES.has("bank")).toBe(true);
    const matches = identify("bank", library).matches.map((match) => match.id);
    expect(matches).toEqual(expect.arrayContaining(["prop.bench", "prop.sofa"]));
    expect(matches).not.toContain("prop.chair");
  });

  it("keeps ordinary chairs, tables and buses distinct from the new objects", () => {
    expect(best("chair")).toBe("prop.chair");
    expect(best("table")).toBe("prop.table");
    expect(best("bus")).toBe("vehicle.wheeled.bus");
  });

  it("puts the cupboard door pivot on the hinge edge", () => {
    const door = library.resolve("prop.cupboard").parts.find((part) => part.name === "Door")!;
    expect(door.pivot).toBe("hinge");
    expect(door.moves).toEqual([{ kind: "hinge", axis: "y" }]);
  });
});
