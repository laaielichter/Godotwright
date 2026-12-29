/**
 * Godot's binary Variant format (core/io/marshalls.cpp), as its remote debugger sends it: enough of the encoder for the
 * messages Godotwright sends (nil, bool, int, float, String, Array) and the whole decoder, 4.3 to 4.8. Objects come as
 * their instance id: the debugger never sends the object itself. Pure, no I/O.
 */

/** Variant::Type, by number (the same in every Godot 4 since 4.3). */
export const TYPE_NAMES = [
  "Nil", "bool", "int", "float", "String", "Vector2", "Vector2i", "Rect2", "Rect2i", "Vector3", "Vector3i", "Transform2D", "Vector4", "Vector4i",
  "Plane", "Quaternion", "AABB", "Basis", "Transform3D", "Projection", "Color", "StringName", "NodePath", "RID", "Object", "Callable", "Signal",
  "Dictionary", "Array", "PackedByteArray", "PackedInt32Array", "PackedInt64Array", "PackedFloat32Array", "PackedFloat64Array", "PackedStringArray",
  "PackedVector2Array", "PackedVector3Array", "PackedColorArray", "PackedVector4Array",
] as const;
export type TypeName = (typeof TYPE_NAMES)[number];

/** A decoded value: the numbers of a vector, the entries of an array, an object's id. */
export type GodotValue =
  | { type: "Nil" | "Callable" }
  | { type: "bool"; value: boolean }
  | { type: "int"; value: number | bigint }
  | { type: "float"; value: number }
  | { type: "String" | "StringName" | "NodePath"; value: string }
  | { type: "RID" | "Object"; id: bigint }
  | { type: "Signal"; name: string; id: bigint }
  | { type: "Dictionary"; entries: [GodotValue, GodotValue][] }
  | { type: "Array"; items: GodotValue[] }
  /** Vectors, matrices, colours and packed arrays of numbers: `size` numbers per element. */
  | { type: TypeName; numbers: number[]; size: number }
  | { type: "PackedStringArray"; strings: string[] };

const FLAG_64 = 1 << 16;
const FLAG_OBJECT_AS_ID = 1 << 16;
/** Deeper than Godot itself sends (Variant::MAX_RECURSION_DEPTH is 1024): a message is never worth a stack overflow. */
const MAX_DEPTH = 200;

/** How many numbers make up one value, and whether they are whole. */
const MATH: Partial<Record<TypeName, { size: number; int?: true }>> = {
  Vector2: { size: 2 },
  Vector2i: { size: 2, int: true },
  Rect2: { size: 4 },
  Rect2i: { size: 4, int: true },
  Vector3: { size: 3 },
  Vector3i: { size: 3, int: true },
  Transform2D: { size: 6 },
  Vector4: { size: 4 },
  Vector4i: { size: 4, int: true },
  Plane: { size: 4 },
  Quaternion: { size: 4 },
  AABB: { size: 6 },
  Basis: { size: 9 },
  Transform3D: { size: 12 },
  Projection: { size: 16 },
};

type Sendable = null | boolean | number | string | Sendable[];

/** A value as Godot reads it. A whole number is an int; the debugger's messages need no other numbers. */
export function encodeVariant(value: Sendable): Buffer {
  if (value === null) return header(0);
  if (typeof value === "boolean") return Buffer.concat([header(1), u32(value ? 1 : 0)]);
  if (typeof value === "number") {
    if (Number.isInteger(value) && Math.abs(value) < 2 ** 31) {
      const b = Buffer.alloc(4);
      b.writeInt32LE(value);
      return Buffer.concat([header(2), b]);
    }
    const b = Buffer.alloc(8);
    if (Number.isSafeInteger(value)) {
      b.writeBigInt64LE(BigInt(value));
      return Buffer.concat([header(2 | FLAG_64), b]);
    }
    b.writeDoubleLE(value);
    return Buffer.concat([header(3 | FLAG_64), b]);
  }
  if (typeof value === "string") {
    const text = Buffer.from(value, "utf8");
    return Buffer.concat([header(4), u32(text.length), text, Buffer.alloc(padding(text.length))]);
  }
  return Buffer.concat([header(28), u32(value.length), ...value.map(encodeVariant)]);
}

const padding = (length: number): number => (4 - (length % 4)) % 4;

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}
const header = u32;

/** Reads one value; throws RangeError when the data ends early or names a type Godot does not have. */
export function decodeVariant(data: Buffer): GodotValue {
  return new Reader(data).value(0);
}

class Reader {
  private at = 0;
  constructor(private readonly data: Buffer) {}

  private u32(): number {
    const n = this.data.readUInt32LE(this.at);
    this.at += 4;
    return n;
  }

  private i32(): number {
    const n = this.data.readInt32LE(this.at);
    this.at += 4;
    return n;
  }

  private real(double: boolean): number {
    const n = double ? this.data.readDoubleLE(this.at) : this.data.readFloatLE(this.at);
    this.at += double ? 8 : 4;
    return n;
  }

  private u64(): bigint {
    const n = this.data.readBigUInt64LE(this.at);
    this.at += 8;
    return n;
  }

  private i64(): number | bigint {
    const n = this.data.readBigInt64LE(this.at);
    this.at += 8;
    const small = Number(n);
    return Number.isSafeInteger(small) ? small : n;
  }

  /** A count of things that each take at least `bytes`: more than the message can hold is a broken message. */
  private count(bytes: number): number {
    const n = this.u32() & 0x7fffffff;
    if (n * bytes > this.data.length - this.at) throw new RangeError(`a list of ${n} does not fit in the message`);
    return n;
  }

  private text(): string {
    const length = this.u32();
    if (length > this.data.length - this.at) throw new RangeError("a text does not fit in the message");
    const text = this.data.toString("utf8", this.at, this.at + length);
    this.at += length + padding(length);
    return text;
  }

  private numbers(count: number, read: () => number): number[] {
    return Array.from({ length: count }, read);
  }

  value(depth: number): GodotValue {
    if (depth > MAX_DEPTH) throw new RangeError("a value is nested too deep");
    const head = this.u32();
    const type = TYPE_NAMES[head & 0xff];
    const wide = (head & FLAG_64) !== 0;
    if (type === undefined) throw new RangeError(`unknown Variant type ${head & 0xff}`);
    const math = MATH[type];
    if (math) return { type, size: math.size, numbers: this.numbers(math.size, math.int ? () => this.i32() : () => this.real(wide)) };
    switch (type) {
      case "bool":
        return { type, value: this.u32() !== 0 };
      case "int":
        return { type, value: wide ? this.i64() : this.i32() };
      case "float":
        return { type, value: this.real(wide) };
      case "String":
      case "StringName":
        return { type, value: this.text() };
      case "NodePath":
        return { type, value: this.nodePath() };
      case "RID":
        return { type, id: this.u64() };
      case "Object":
        if (head & FLAG_OBJECT_AS_ID) return { type, id: this.u64() };
        // A whole object: only null is ever sent this way (an empty class name).
        if (this.text() !== "") throw new RangeError("the debugger sent a whole object");
        return { type: "Nil" };
      case "Callable":
        return { type };
      case "Signal":
        return { type, name: this.text(), id: this.u64() };
      case "Dictionary": {
        // Typed (4.4 and later): two bits for the key, two for the value.
        this.containerType((head >> 16) & 3);
        this.containerType((head >> 18) & 3);
        const count = this.count(8);
        return { type, entries: Array.from({ length: count }, () => [this.value(depth + 1), this.value(depth + 1)] as [GodotValue, GodotValue]) };
      }
      case "Array": {
        this.containerType((head >> 16) & 3);
        const count = this.count(4);
        return { type, items: Array.from({ length: count }, () => this.value(depth + 1)) };
      }
      case "PackedByteArray": {
        const count = this.count(1);
        const numbers = [...this.data.subarray(this.at, this.at + count)];
        this.at += count + padding(count);
        return { type, numbers, size: 1 };
      }
      case "PackedInt32Array":
        return { type, size: 1, numbers: this.numbers(this.count(4), () => this.i32()) };
      case "PackedInt64Array":
        return { type, size: 1, numbers: this.numbers(this.count(8), () => Number(this.i64())) };
      case "PackedFloat32Array":
        return { type, size: 1, numbers: this.numbers(this.count(4), () => this.real(false)) };
      case "PackedFloat64Array":
        return { type, size: 1, numbers: this.numbers(this.count(8), () => this.real(true)) };
      case "PackedStringArray":
        return { type, strings: Array.from({ length: this.count(4) }, () => this.text().replace(/\0$/, "")) };
      case "PackedVector2Array":
        return { type, size: 2, numbers: this.numbers(this.count(8) * 2, () => this.real(wide)) };
      case "PackedVector3Array":
        return { type, size: 3, numbers: this.numbers(this.count(12) * 3, () => this.real(wide)) };
      case "PackedVector4Array":
        return { type, size: 4, numbers: this.numbers(this.count(16) * 4, () => this.real(wide)) };
      case "Color":
        return { type, size: 4, numbers: this.numbers(4, () => this.real(false)) };
      case "PackedColorArray":
        return { type, size: 4, numbers: this.numbers(this.count(16) * 4, () => this.real(false)) };
      default:
        return { type: "Nil" };
    }
  }

  /** The element type of a typed array or dictionary: 1 a built-in type, 2 a class name, 3 a script. */
  private containerType(kind: number): void {
    if (kind === 1) this.u32();
    else if (kind > 1) this.text();
  }

  private nodePath(): string {
    const names = this.u32();
    // The old format is a plain string; Godot 4 always sets the top bit.
    if (!(names & 0x80000000)) {
      this.at -= 4;
      return this.text();
    }
    const nameCount = names & 0x7fffffff;
    const subCount = this.u32();
    const absolute = (this.u32() & 1) !== 0;
    if ((nameCount + subCount) * 4 > this.data.length - this.at) throw new RangeError("a NodePath does not fit in the message");
    const parts = Array.from({ length: nameCount }, () => this.text());
    const subs = Array.from({ length: subCount }, () => this.text());
    return `${absolute ? "/" : ""}${parts.join("/")}${subs.map((s) => `:${s}`).join("")}`;
  }
}

/** A number as a person writes it: a 32-bit float without the digits it never had. */
function num(n: number, whole = false): string {
  if (Number.isNaN(n)) return "nan";
  if (!Number.isFinite(n)) return n > 0 ? "inf" : "-inf";
  if (Number.isInteger(n)) return whole || Math.abs(n) >= 1e15 ? String(n) : `${n}.0`;
  return String(Number(n.toPrecision(6)));
}

export interface TextOptions {
  /** Entries of an array or dictionary to write out (default 8). */
  items?: number;
  /** Longest text (default 160 characters). */
  chars?: number;
  /** What an object is, by its id. */
  objects?: ReadonlyMap<bigint, string>;
}

/** A value as short GDScript-like text: `Vector2(1.0, 2.5)`, `[1, 2, ... 40 items]`, `Kid:<Node2D#123>`. */
export function valueText(value: GodotValue, options: TextOptions = {}): string {
  const chars = options.chars ?? 160;
  const text = write(value, options, 0);
  return text.length > chars ? `${text.slice(0, chars - 1)}…` : text;
}

function write(value: GodotValue, options: TextOptions, depth: number): string {
  const max = depth > 2 ? 0 : (options.items ?? 8);
  const list = <T>(items: readonly T[], one: (item: T) => string, open: string, close: string): string => {
    if (items.length > max) {
      const shown = items.slice(0, max).map(one);
      return `${open}${[...shown, `… ${items.length} items`].join(", ")}${close}`;
    }
    return `${open}${items.map(one).join(", ")}${close}`;
  };
  if ("numbers" in value) {
    const whole = /i$|Byte|Int/.test(value.type);
    if (!value.type.startsWith("Packed")) return `${value.type}(${value.numbers.map((n) => num(n, whole)).join(", ")})`;
    const rows = Array.from({ length: value.numbers.length / value.size }, (_, i) => value.numbers.slice(i * value.size, (i + 1) * value.size));
    return `${value.type}(${list(rows, (r) => (r.length > 1 ? `(${r.map((n) => num(n, whole)).join(", ")})` : num(r[0]!, whole)), "[", "]")})`;
  }
  switch (value.type) {
    case "Nil":
      return "null";
    case "bool":
      return String(value.value);
    case "int":
      return String(value.value);
    case "float":
      return num(value.value);
    case "String":
      return JSON.stringify(value.value);
    case "StringName":
      return `&${JSON.stringify(value.value)}`;
    case "NodePath":
      return `^${JSON.stringify(value.value)}`;
    case "RID":
      return `RID(${value.id})`;
    case "Object":
      return value.id === 0n ? "null" : (options.objects?.get(value.id) ?? `<Object#${value.id}>`);
    case "Signal":
      return `Signal(${value.name})`;
    case "Callable":
      return "Callable";
    case "PackedStringArray":
      return `PackedStringArray(${list(value.strings, (s) => JSON.stringify(s), "[", "]")})`;
    case "Array":
      return list(value.items, (v) => write(v, options, depth + 1), "[", "]");
    case "Dictionary":
      return list(value.entries, ([k, v]) => `${write(k, options, depth + 1)}: ${write(v, options, depth + 1)}`, "{", "}");
  }
  return "?";
}

/** The ids of the objects in a value, to ask the game what they are. */
export function objectIds(value: GodotValue, into: Set<bigint> = new Set()): Set<bigint> {
  if (value.type === "Object" && "id" in value && value.id !== 0n) into.add(value.id);
  else if ("items" in value) for (const v of value.items) objectIds(v, into);
  else if ("entries" in value) for (const [k, v] of value.entries) objectIds(v, objectIds(k, into));
  return into;
}
