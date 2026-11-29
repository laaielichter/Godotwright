import { describe, expect, it } from "vitest";
import { GodotApi } from "../src/api/api.js";
import { formatClass, formatLookup } from "../src/api/format.js";
import type { ApiConstant, ApiMember, EnumInfo } from "../src/api/types.js";
import { csharpMigrationContext, migrateCSharp } from "../src/migrate/csharp.js";
import { GODOT3_TYPE_GONE, RENDER_MODE_RENAMES, RENDER_MODES_GONE, migrateShader } from "../src/migrate/shader.js";

const api = GodotApi.load();
const migrate = (source: string) => migrateCSharp(source, api, csharpMigrationContext([source]));
/** The body of a Godot 3 node class, migrated; only the body comes back, with TO DO lines counted from the body's first line. */
const body = (lines: string) => {
  const out = migrate(`using Godot;\n\npublic partial class T : Node\n{\n${lines}\n}\n`);
  return { ...out, code: out.code.split("\n").slice(4, -2).join("\n"), left: out.left.map((l) => ({ ...l, line: l.line - 4 })) };
};

describe("C# RPC attributes on fields and properties", () => {
  const member = (name: string) =>
    `[${name}] on a field or property is gone in Godot 4, and [Rpc] is for methods only: synchronise it with a MultiplayerSynchronizer, or by an [Rpc] method that sets it`;

  it("rewrites an RPC attribute only on a method, and names it on a field or property", () => {
    const lines = [
      "\t[Remote] public int Health = 100;",
      "\t[Puppet] public Vector2 PuppetPos { get; set; }",
      "\t[Remote]",
      "\tpublic void Hit(int damage) { }",
      "\t[RemoteSync] [Export] public float Speed;",
      "\t[Puppet] void Set<TValue>(TValue v) { }",
      "\t[Remote] public Godot.Collections.Dictionary<int, string> Map = new Godot.Collections.Dictionary<int, string>();",
      "\t[PuppetSync] public (int, int) Pair() => (1, 2);",
      "\t[Master] public int Owner;",
      "\t[Remote] public int[] Scores;",
      "\t[Slave] public int Hp => 1;",
      "\t[Sync] private static async void Ping() { }",
    ];
    const out = body(lines.join("\n"));
    expect(out.code.split("\n")).toEqual([
      "\t[Remote] public int Health = 100;",
      "\t[Puppet] public Vector2 PuppetPos { get; set; }",
      "\t[Rpc(MultiplayerApi.RpcMode.AnyPeer)]",
      "\tpublic void Hit(int damage) { }",
      "\t[RemoteSync] [Export] public float Speed;",
      "\t[Rpc] void Set<TValue>(TValue v) { }",
      "\t[Remote] public Godot.Collections.Dictionary<int, string> Map = new Godot.Collections.Dictionary<int, string>();",
      "\t[Rpc(CallLocal = true)] public (int, int) Pair() => (1, 2);",
      "\t[Master] public int Owner;",
      "\t[Remote] public int[] Scores;",
      "\t[Slave] public int Hp => 1;",
      "\t[Rpc(MultiplayerApi.RpcMode.AnyPeer, CallLocal = true)] private static async void Ping() { }",
    ]);
    expect(out.left.filter((l) => l.message.includes("field or property"))).toEqual([
      { line: 1, message: member("Remote") },
      { line: 2, message: member("Puppet") },
      { line: 5, message: member("RemoteSync") },
      { line: 7, message: member("Remote") },
      { line: 9, message: member("Master") },
      { line: 10, message: member("Remote") },
      { line: 11, message: member("Slave") },
    ]);
    // [Master] on a method keeps its own message.
    expect(body("\t[Master] void C() { }").left).toEqual([{ line: 1, message: "[Master] is gone in Godot 4: use [Rpc] and check IsMultiplayerAuthority() in the method" }]);
  });

  it("leaves an attribute whose target the text does not show, with a TO DO", () => {
    const out = body("\t[Remote]\n\tpublic Player(int id) { }");
    expect(out.code).toBe("\t[Remote]\n\tpublic Player(int id) { }");
    expect(out.left).toEqual([{ line: 1, message: "[Remote] is [Rpc(MultiplayerApi.RpcMode.AnyPeer)] in Godot 4 on a method; on a field or property, synchronise it with a MultiplayerSynchronizer instead" }]);
  });
});

describe("C# SceneTree signals named as strings", () => {
  it("renames idle_frame to process_frame where the tree is the receiver, and moves networking signals to the MultiplayerApi", () => {
    const out = body(
      [
        "\tpublic async void Run()",
        "\t{",
        '\t\tawait ToSignal(GetTree(), "idle_frame");',
        '\t\tawait ToSignal(GetTree(), "physics_frame");',
        '\t\tGetTree().Connect("idle_frame", this, nameof(OnIdle));',
        '\t\tif (GetTree().IsConnected("idle_frame", this, nameof(OnIdle))) GetTree().Disconnect("idle_frame", this, nameof(OnIdle));',
        '\t\tawait ToSignal(GetTree(), "connected_to_server");',
        '\t\tawait ToSignal(GetTree(), "network_peer_connected");',
        '\t\tawait ToSignal(timer, "idle_frame");',
        '\t\tGD.Print("idle_frame"); // ToSignal(GetTree(), "idle_frame")',
        "\t}",
        "\tpublic void OnIdle() { }",
      ].join("\n"),
    );
    expect(out.code.split("\n").slice(2, 10)).toEqual([
      '\t\tawait ToSignal(GetTree(), "process_frame");',
      '\t\tawait ToSignal(GetTree(), "physics_frame");',
      '\t\tGetTree().Connect("process_frame", new Callable(this, nameof(OnIdle)));',
      '\t\tif (GetTree().IsConnected("process_frame", new Callable(this, nameof(OnIdle)))) GetTree().Disconnect("process_frame", new Callable(this, nameof(OnIdle)));',
      '\t\tawait ToSignal(Multiplayer, "connected_to_server");',
      '\t\tawait ToSignal(Multiplayer, "peer_connected");',
      '\t\tawait ToSignal(timer, "idle_frame");',
      '\t\tGD.Print("idle_frame"); // ToSignal(GetTree(), "idle_frame")',
    ]);
    expect(out.left).toEqual([]);
    expect(migrate(migrate(`using Godot;\npublic class W : Node\n{\n\tasync void R() { await ToSignal(GetTree(), "idle_frame"); }\n}\n`).code).changes).toEqual([]);
  });

  it("renames the Godot 3 signal ToSignal waits for, as Connect gets it", () => {
    const out = body(
      [
        '\t\tawait ToSignal(edit, "text_entered");',
        '\t\tawait ToSignal(GetNode<LineEdit>("Name"), "text_entered");',
        '\t\tawait ToSignal(dialog, "popup_hide");',
        '\t\tawait ToSignal(edit, "text_entered" + suffix);',
        '\t\tedit.Connect("text_entered", this, nameof(OnName));',
      ].join("\n"),
    );
    expect(out.code.split("\n")).toEqual([
      '\t\tawait ToSignal(edit, "text_submitted");',
      '\t\tawait ToSignal(GetNode<LineEdit>("Name"), "text_submitted");',
      '\t\tawait ToSignal(dialog, "popup_hide");',
      '\t\tawait ToSignal(edit, "text_entered" + suffix);',
      '\t\tedit.Connect("text_submitted", new Callable(this, nameof(OnName)));',
    ]);
    expect(api.member("LineEdit", "text_submitted")[0]?.kind).toBe("signal");
  });

  it("names the SceneTree signals that are gone", () => {
    const out = body(
      ['\t\tGetTree().Connect("screen_resized", this, nameof(OnResize));', '\t\tGetTree().Connect("files_dropped", this, nameof(OnDrop));', '\t\tawait ToSignal(GetTree(), "global_menu_action");'].join("\n"),
    );
    expect(out.left).toEqual([
      { line: 1, message: "SceneTree has no screen_resized signal in Godot 4: connect the SizeChanged signal of the window (GetTree().Root or GetWindow())" },
      { line: 2, message: "SceneTree has no files_dropped signal in Godot 4: connect GetWindow()'s FilesDropped, which passes only the files" },
      { line: 3, message: "SceneTree has no global_menu_action signal in Godot 4: global menus are the NativeMenu server's" },
    ]);
    // What the messages name is Godot 4.7's.
    expect(api.member("SceneTree", "process_frame")[0]?.kind).toBe("signal");
    expect(api.member("SceneTree", "idle_frame")).toEqual([]);
    expect(api.member("Window", "size_changed")[0]?.kind).toBe("signal");
    expect(api.member("Window", "files_dropped")[0]?.kind).toBe("signal");
    expect(api.getClass("NativeMenu")).toBeDefined();
    for (const gone of ["screen_resized", "files_dropped", "global_menu_action"]) expect(api.member("SceneTree", gone)).toEqual([]);
  });
});

describe("C# JSON.Print", () => {
  it("becomes Json.Stringify with sortKeys false, as JSON.Print did not sort the keys", () => {
    const out = body(
      [
        "\tvoid Run(Godot.Collections.Dictionary data)",
        "\t{",
        "\t\tstring a = JSON.Print(data);",
        '\t\tstring b = JSON.Print(data, "\\t");',
        '\t\tstring c = JSON.Print(data, "\\t", true);',
        '\t\tstring d = JSON.Print(data, indent: "  ");',
        "\t\tstring e = JSON.Print(data, sortKeys: true);",
        "\t\tstring f = JSON.Print(OS.GetTicksMsec() );",
        "\t\tstring g = Godot.JSON.Print(data);",
        "\t\tstring h = JSON.Print(",
        "\t\t\tdata,",
        '\t\t\t"\\t"',
        "\t\t);",
        "\t\tFunc<object, string, bool, string> p = JSON.Print;",
        "\t}",
      ].join("\n"),
    );
    expect(out.code.split("\n").slice(2, 14)).toEqual([
      '\t\tstring a = Json.Stringify(data, "", false);',
      '\t\tstring b = Json.Stringify(data, "\\t", false);',
      '\t\tstring c = Json.Stringify(data, "\\t", true);',
      '\t\tstring d = Json.Stringify(data, indent: "  ", sortKeys: false);',
      "\t\tstring e = Json.Stringify(data, sortKeys: true);",
      '\t\tstring f = Json.Stringify(Time.GetTicksMsec(), "", false );',
      '\t\tstring g = Godot.Json.Stringify(data, "", false);',
      "\t\tstring h = Json.Stringify(",
      "\t\t\tdata,",
      '\t\t\t"\\t", false',
      "\t\t);",
      // The class is Json in Godot 4 (renames()); the TO DO below says what to call.
      "\t\tFunc<object, string, bool, string> p = Json.Print;",
    ]);
    const moved = out.changes.filter((c) => c.rule === "moved").map((c) => `${c.line - 4} ${c.from} -> ${c.to}`);
    expect(moved.slice(0, 2)).toEqual(['3 JSON.Print(data) -> Json.Stringify(data, "", false)', '4 JSON.Print(data, "\\t") -> Json.Stringify(data, "\\t", false)']);
    // The call over four lines is one change on one line.
    expect(moved.find((c) => c.startsWith("10 "))).toBe('10 JSON.Print( data, "\\t" ) -> Json.Stringify( data, "\\t", false )');
    expect(out.left.filter((l) => l.message.startsWith("JSON.Print"))).toEqual([
      { line: 14, message: 'JSON.Print is gone in Godot 4: use Json.Stringify(data, "", false): it sorts the keys unless sortKeys is false, and JSON.Print did not' },
    ]);
    // Godot 4.7 sorts by default; the parameters it is given are its own.
    const stringify = api.member("JSON", "stringify")[0]!.item as { params: { name: string; default?: string }[] };
    expect(stringify.params.map((p) => `${p.name}=${p.default}`)).toEqual(["data=undefined", 'indent=""', "sort_keys=true", "full_precision=false"]);
    // Already Godot 4: nothing changes.
    expect(migrate(`using Godot;\npublic partial class W : Node\n{\n\tvoid R() { GD.Print(Json.Stringify(1, "", false)); }\n}\n`).changes).toEqual([]);
  });
});

describe("shader migration: Godot 3 built-ins and render modes Godot 4 does not have", () => {
  const CANVAS = [
    "shader_type canvas_item;",
    "render_mode unshaded;",
    "uniform vec4 tint : hint_color = vec4(1.0);",
    "void vertex() {",
    "\tVERTEX = (PROJECTION_MATRIX * vec4(VERTEX, 0.0, 1.0)).xy;",
    "}",
    "void fragment() {",
    "\tCOLOR = texture(TEXTURE, UV) * MODULATE * MODULATE * tint;",
    "}",
    "void light() {",
    "\tfloat d = length(LIGHT_VEC) / LIGHT_HEIGHT;",
    "\tSHADOW_VEC = LIGHT_VEC;",
    "\tLIGHT = LIGHT_COLOR * texture(TEXTURE, LIGHT_UV);",
    "\tSHADOW_COLOR = vec4(0.0);",
    "}",
    "",
  ].join("\n");

  it("lists the canvas_item built-ins of Godot 3 that are gone, once per line", () => {
    const m = migrateShader(CANVAS, api);
    expect(m.changes.map((c) => `${c.line} ${c.to}`)).toEqual(["3 uniform vec4 tint : source_color = vec4(1.0);"]);
    expect(m.left.map((l) => `${l.line} ${l.message.slice(0, l.message.indexOf(":"))}`)).toEqual([
      "5 PROJECTION_MATRIX",
      "8 MODULATE",
      "11 LIGHT_VEC",
      "11 LIGHT_HEIGHT",
      "12 SHADOW_VEC",
      "12 LIGHT_VEC",
      "13 LIGHT_UV",
      "14 SHADOW_COLOR",
    ]);
    expect(m.left.find((l) => l.line === 14)?.message).toBe("SHADOW_COLOR: write SHADOW_MODULATE in Godot 4, which multiplies the light's shadow colour (SHADOW_COLOR replaced it)");
  });

  it("keeps quiet where the name is Godot 4's or the shader's own", () => {
    // PROJECTION_MATRIX is a spatial built-in in Godot 4 too.
    expect(migrateShader("shader_type spatial;\nvoid vertex() {\n\tPOSITION = PROJECTION_MATRIX * MODELVIEW_MATRIX * vec4(VERTEX, 1.0);\n}\n", api).left).toEqual([]);
    // A uniform, a struct member and a field named like one.
    expect(migrateShader("shader_type canvas_item;\nuniform vec4 MODULATE : source_color;\nstruct S { vec2 LIGHT_VEC; };\nvoid fragment() {\n\tS s;\n\tCOLOR = MODULATE * s.LIGHT_VEC.x;\n}\n", api).left).toEqual([]);
    // An include has no type: only names no Godot 4 shader type has.
    const include = migrateShader("vec2 f() { return LIGHT_VEC * MODULATE.xy; }\n", api);
    expect(include.left.map((l) => l.message.slice(0, l.message.indexOf(":")))).toEqual(["LIGHT_VEC"]);
  });

  it("renames depth_test_disable and lists the render modes that are gone", () => {
    const code = "shader_type spatial;\nrender_mode async_visible, depth_test_disable,\n\tspecular_blinn, diffuse_oren_nayar;\nvoid fragment() {\n\tALBEDO = vec3(1.0);\n}\n";
    const m = migrateShader(code, api);
    expect(m.code.split("\n").slice(1, 3)).toEqual(["render_mode async_visible, depth_test_disabled,", "\tspecular_blinn, diffuse_oren_nayar;"]);
    expect(m.changes.map((c) => `${c.line} ${c.rule}`)).toEqual(["2 api/shader-renamed"]);
    expect(m.left).toEqual([
      { line: 2, message: "render_mode async_visible is gone in Godot 4: remove it; there is no asynchronous shader compilation mode" },
      { line: 3, message: "render_mode specular_blinn is gone in Godot 4: use specular_schlick_ggx, specular_toon or specular_disabled" },
      { line: 3, message: "render_mode diffuse_oren_nayar is gone in Godot 4: use diffuse_burley, diffuse_lambert, diffuse_lambert_wrap or diffuse_toon" },
    ]);
    expect(migrateShader(m.code, api).changes).toEqual([]);
    // Only a render mode: a name in the code is the shader's own.
    expect(migrateShader("shader_type spatial;\nconst float depth_test_disable = 1.0;\nvoid fragment() { ALBEDO = vec3(depth_test_disable); }\n", api).changes).toEqual([]);
  });

  it("checks its tables against the bundled Godot 4.7 shader tables", () => {
    const modes = (type: string) => Object.entries(api.shaderType(type)!.renderModes).flatMap(([m, o]) => (o.length ? o.map((x) => `${m}_${x}`) : [m]));
    for (const key of Object.keys(GODOT3_TYPE_GONE)) {
      const [type, name] = key.split(".") as [string, string];
      expect(api.shaderBuiltin(name).filter((p) => p.type === type), key).toEqual([]);
      expect(api.renamedShader(name), key).toBeUndefined();
    }
    for (const [key, to] of Object.entries(RENDER_MODE_RENAMES)) {
      const [type, mode] = key.split(".") as [string, string];
      expect(modes(type), key).not.toContain(mode);
      expect(modes(type), key).toContain(to);
    }
    for (const [key, message] of Object.entries(RENDER_MODES_GONE)) {
      const [type, mode] = key.split(".") as [string, string];
      expect(modes(type), key).not.toContain(mode);
      for (const named of message.match(/\b[a-z]+_[a-z_]+\b/g) ?? []) expect(modes(type), `${key}: ${named}`).toContain(named);
    }
    // The Godot 4 built-ins the messages name.
    for (const name of ["LIGHT_DIRECTION", "LIGHT_POSITION", "SHADOW_MODULATE", "LIGHT_COLOR"]) expect(api.shaderBuiltin(name).some((p) => p.type === "canvas_item" && p.function === "light"), name).toBe(true);
    for (const name of ["SCREEN_MATRIX", "CANVAS_MATRIX"]) expect(api.shaderBuiltin(name).some((p) => p.type === "canvas_item" && p.function === "vertex"), name).toBe(true);
  });
});

describe("api lookup of global enums written as GDScript writes them", () => {
  const value = (query: string) => {
    const entry = api.lookup(query).entries[0];
    return entry && `${entry.kind} ${entry.owner}.${entry.name} = ${(entry.item as ApiConstant).value} (${(entry.item as ApiConstant).enum})`;
  };

  it("finds Enum.VALUE of @GlobalScope without the scope", () => {
    expect(value("Key.KEY_A")).toBe("constant @GlobalScope.KEY_A = 65 (Key)");
    expect(value("MouseButton.MOUSE_BUTTON_LEFT")).toBe("constant @GlobalScope.MOUSE_BUTTON_LEFT = 1 (MouseButton)");
    expect(value("Error.OK")).toBe("constant @GlobalScope.OK = 0 (Error)");
    expect(value("Side.SIDE_LEFT")).toBe("constant @GlobalScope.SIDE_LEFT = 0 (Side)");
    // Variant is a class, and Variant.Type and Variant.Operator are @GlobalScope's.
    expect(value("Variant.Type.TYPE_INT")).toBe("constant @GlobalScope.TYPE_INT = 2 (Variant.Type)");
    const type = api.lookup("Variant.Type").entries;
    expect(type.map((e) => `${e.kind} ${e.owner}.${e.name}`)).toEqual(["enum @GlobalScope.Variant.Type"]);
    expect((type[0]!.item as EnumInfo).values.length).toBeGreaterThan(30);
    expect(formatLookup(api, api.lookup("Key.KEY_A"))).toBe("KEY_A = 65  (enum Key)\n  A key.\n");
  });

  it("keeps class members first, and suggests the enum's values for a value it does not have", () => {
    expect(value("Vector2.Axis.AXIS_X")).toBe("constant Vector2.AXIS_X = 0 (Axis)");
    expect(api.lookup("Node.KEY_A").entries).toEqual([]);
    const miss = api.lookup("Key.KEY_NOPE");
    expect(miss.entries).toEqual([]);
    expect(miss.suggestions).toContain("KEY_NONE");
    expect(api.lookup("Variant.Type.TYPE_INTT").suggestions).toContain("TYPE_INT");
    // Not an enum anywhere: still the class suggestions.
    expect(api.lookup("Nde.position").suggestions).toContain("Node");
    expect(api.lookup("KinematicBody.move_and_slide").renamed?.to).toBe("CharacterBody3D");
  });
});

describe("api lookup of a property a class overrides", () => {
  it("gives it the description of the class it overrides, with its own default", () => {
    const label = api.lookup("Label.mouse_filter").entries;
    expect(label.map((e) => `${e.kind} ${e.owner}.${e.name}`)).toEqual(["property Label.mouse_filter"]);
    const item = label[0]!.item as ApiMember;
    expect(item.description).toContain("Determines which controls");
    expect(item.default).toBe("2");
    expect(item.overrides).toBe("Control");
    expect((api.member("Control", "mouse_filter")[0]!.item as ApiMember).default).toBe("0");
    expect((api.member("Button", "focus_mode")[0]!.item as ApiMember).description).toContain("Determines which controls can be focused");
    expect(formatLookup(api, api.lookup("Label.mouse_filter"))).toMatch(/^Label\.mouse_filter: Control\.MouseFilter = 2 .*\n {2}Determines which controls/);
    // The class listing with descriptions too.
    expect(formatClass(api, api.getClass("Label")!, "full").join("\n")).toMatch(/\n {2}mouse_filter: Control\.MouseFilter = 2\n {4}Determines which controls/);
    expect(formatClass(api, api.getClass("Label")!, "brief").join("\n")).toMatch(/\n {2}mouse_filter: Control\.MouseFilter = 2\n {2}[a-z]/);
  });

  it("does so for every override in the bundled reference", () => {
    let overrides = 0;
    for (const cls of api.classes.values()) {
      for (const m of cls.members ?? []) {
        if (!m.overrides) continue;
        overrides++;
        const found = api.member(cls.name, m.name).find((e) => e.kind === "property");
        expect(found?.owner, `${cls.name}.${m.name}`).toBe(cls.name);
        expect((found?.item as ApiMember).description, `${cls.name}.${m.name}`).toBeTruthy();
        expect((found?.item as ApiMember).default, `${cls.name}.${m.name}`).toBe(m.default);
      }
    }
    expect(overrides).toBeGreaterThan(100);
  });
});
