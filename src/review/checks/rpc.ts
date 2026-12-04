import type { FunctionInfo, LogicalLine } from "../../godot/gdscript.js";
import { refId, type ResourceFile, type SceneNode } from "../../godot/scene.js";
import { isCall, type Variant } from "../../godot/variant.js";
import { finding, type Finding } from "../rules.js";
import type { ClassModel, GType, ProjectModel } from "../model.js";
import { closeIndex, isIdent, tokenize, type Token } from "../tokens.js";
import { firstMissing, madeInCode, pathRoot, resolveFrom, suggestNode } from "./animtracks.js";
import { allCode } from "./project-text.js";

/**
 * Multiplayer: RPC calls to functions without `@rpc`, `any_peer` RPCs that never look at who called, and
 * MultiplayerSynchronizer properties on nodes that are not there.
 */

const MAX_LINE = 4000;
const isRpc = (fn: FunctionInfo): boolean => fn.annotations.some((a) => /^@rpc\b/.test(a));
const isString = (t: string | undefined): t is string => t !== undefined && (t.startsWith('"') || t.startsWith("'"));

export function checkRpc(pm: ProjectModel): Finding[] {
  const out: Finding[] = [];
  // Node.rpc_config() marks functions for RPC at run time: annotations are then not the whole story.
  const configured = /\brpc_config\s*\(|\bRpcConfig\s*\(/.test(allCode(pm));
  for (const [path, outline] of pm.data.scripts) {
    if (pm.data.external.has(path)) continue;
    for (const model of pm.modelsOf(path)) {
      for (const fn of model.outline.functions) {
        const rpc = fn.annotations.find((a) => /^@rpc\b/.test(a));
        if (rpc && /["']any_peer["']/.test(rpc) && !checksCaller(outline.logicalLines, fn)) {
          out.push(finding("api/rpc-any-peer-unchecked", path, fn.line, `${fn.name}() is @rpc("any_peer"): every connected peer can call it with any arguments, and it never asks who did. Check multiplayer.get_remote_sender_id() (or multiplayer.is_server()) before acting on the call.`));
        }
      }
    }
    if (configured) continue;
    for (const ll of outline.logicalLines) {
      if (ll.code.length > MAX_LINE || !ll.code.includes("rpc")) continue;
      out.push(...unannotatedCalls(pm, path, ll));
    }
  }
  out.push(...checkSynchronizers(pm));
  return out;
}

/** True when the body of a function reads the caller or the role of this peer. */
function checksCaller(lines: LogicalLine[], fn: FunctionInfo): boolean {
  for (const ll of lines) {
    if (ll.line < fn.line || ll.line > fn.endLine) continue;
    if (/\b(?:get_remote_sender_id|is_server|is_multiplayer_authority|get_multiplayer_authority)\b/.test(ll.code)) return true;
  }
  return false;
}

/** The functions called `name` on a script type, or undefined when the type's functions cannot all be known. */
function functionsOf(pm: ProjectModel, model: ClassModel, name: string): FunctionInfo[] | undefined {
  const chain = pm.chain(model);
  // An unknown base class may hold the function with its annotation; rpc() is a Node method.
  if (chain.some((c) => c.dynamic) || !pm.api.inheritsFrom(pm.nativeOf(model), "Node")) return undefined;
  if (chain.some((c) => c.outline.functions.some((f) => f.name === "rpc" || f.name === "rpc_id"))) return undefined;
  return chain.flatMap((c) => c.outline.functions.filter((f) => f.name === name));
}

function unannotatedCalls(pm: ProjectModel, path: string, ll: LogicalLine): Finding[] {
  const scope = pm.scopeAt(path, ll.line);
  if (!scope) return [];
  const { model, fn } = scope;
  const out: Finding[] = [];
  const tokens = tokenize(ll.code);
  const text = (t: Token) => ll.text.slice(t.i + 1, t.i + t.t.length - 1);
  /** A name of the function: a parameter or a local variable hides the script's member of that name. */
  const isLocal = (name: string): boolean => {
    if (!fn) return false;
    if (fn.params.some((p) => p.name === name) || fn.rest?.name === name) return true;
    const declares = new RegExp(`\\b(?:var|for|const)\\s+${name}\\b`);
    return (pm.data.scripts.get(path)?.logicalLines ?? []).some((l) => l.line > fn.line && l.line <= fn.endLine && l.code.length <= MAX_LINE && declares.test(l.code));
  };
  /** The script type left of the token at `at` (which follows a `.`), or of the script itself when nothing is there. */
  const receiver = (at: number): ClassModel | undefined => {
    if (tokens[at - 1]?.t !== ".") return model;
    const name = tokens[at - 2]?.t;
    if (tokens[at - 3]?.t === ".") return undefined;
    if (name === "self") return model;
    if (!isIdent(name) || isLocal(name)) return undefined;
    const member = pm.memberOf({ kind: "script", model, meta: false }, name);
    const type: GType | undefined = member?.kind === "property" ? member.type : undefined;
    return type?.kind === "script" && !type.meta ? type.model : undefined;
  };
  const report = (target: ClassModel, name: string, how: string) => {
    const fns = functionsOf(pm, target, name);
    if (!fns || fns.length === 0 || fns.some(isRpc)) return;
    // The object may be of a script below this one that overrides the function with @rpc.
    for (const other of pm.allModels()) {
      if (other !== target && pm.chain(other).includes(target) && other.outline.functions.some((f) => f.name === name && isRpc(f))) return;
    }
    const where = target === model ? "" : ` (${target.path.slice("res://".length)}:${fns[0]!.line})`;
    out.push(finding("api/rpc-without-annotation", path, ll.line, `${how} calls ${name}()${where}, which has no @rpc annotation. Godot refuses the call at run time; put @rpc (for example @rpc("any_peer", "call_local", "reliable")) above \`func ${name}\`.`));
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!.t;
    if ((t !== "rpc" && t !== "rpc_id") || tokens[i + 1]?.t !== "(") continue;
    if (tokens[i - 1]?.t === "func") continue;
    const close = closeIndex(tokens, i + 1);
    const before = tokens[i - 2];
    // `name.rpc(...)`, `self.name.rpc(...)`, `node.name.rpc(...)`: a call through the function's Callable.
    if (tokens[i - 1]?.t === "." && before && isIdent(before.t) && before.t !== "self" && (tokens[i - 3]?.t === "." || !isLocal(before.t))) {
      const target = receiver(i - 2);
      const own = target ? functionsOf(pm, target, before.t) : undefined;
      if (target && own && own.length > 0) {
        // A variable or constant of that name comes first only on another class; on this one the function was found.
        report(target, before.t, `${before.t}.${t}()`);
        continue;
      }
    }
    // `rpc("name", ...)` and `rpc_id(peer, "name", ...)` with the name as a literal.
    const target = receiver(i);
    if (!target) continue;
    let at = i + 2;
    if (t === "rpc_id") {
      let depth = 0;
      for (; at < close; at++) {
        const x = tokens[at]!.t;
        if (x === "(" || x === "[" || x === "{") depth++;
        else if (x === ")" || x === "]" || x === "}") depth--;
        else if (x === "," && depth === 0) break;
      }
      at++;
    }
    if (tokens[at]?.t === "&") at++;
    const nameToken = tokens[at];
    const after = tokens[at + 1]?.t;
    if (!nameToken || at >= close || !isString(nameToken.t) || (after !== "," && after !== ")")) continue;
    const name = text(nameToken);
    if (!/^[A-Za-z_]\w*$/.test(name)) continue;
    report(target, name, `${t}("${name}")`);
  }
  return out;
}

const nodePathOf = (value: Variant | undefined): string | undefined => (isCall(value, "NodePath") && typeof value.args[0] === "string" ? value.args[0] : undefined);

/** The properties of the replication config of a synchronizer, with the file and line that names each. */
function replicated(pm: ProjectModel, scene: string, file: ResourceFile, node: SceneNode): { path: string; file: string; line: number }[] {
  const config = node.props["replication_config"];
  let props: Record<string, Variant> | undefined;
  let lines: Record<string, number> = {};
  let where = scene;
  const subId = refId(config, "SubResource");
  const extId = refId(config, "ExtResource");
  if (subId !== undefined) {
    const sub = file.subResources.find((s) => s.id === subId && s.type === "SceneReplicationConfig");
    props = sub?.props;
    lines = sub?.propLines ?? {};
  } else if (extId !== undefined) {
    const target = file.extResources.find((e) => e.id === extId)?.path;
    const other = target ? pm.data.resources.get(target) : undefined;
    if (other?.resourceType === "SceneReplicationConfig" && other.resource && !pm.data.external.has(target!)) {
      props = other.resource.props;
      lines = other.resource.propLines;
      where = target!;
    }
  }
  const out: { path: string; file: string; line: number }[] = [];
  for (const [key, value] of Object.entries(props ?? {})) {
    const path = /^properties\/\d+\/path$/.test(key) ? nodePathOf(value) : undefined;
    if (path) out.push({ path, file: where, line: lines[key] ?? node.line });
  }
  return out;
}

function checkSynchronizers(pm: ProjectModel): Finding[] {
  const out: Finding[] = [];
  for (const [scene, file] of pm.data.resources) {
    if (file.kind !== "scene" || pm.data.external.has(scene) || !pm.scenes.has(scene)) continue;
    for (const node of file.nodes) {
      if (node.type !== "MultiplayerSynchronizer") continue;
      const root = pathRoot(pm, scene, node, "root_path");
      if (root === undefined) continue;
      for (const prop of replicated(pm, scene, file, node)) {
        const colon = prop.path.indexOf(":");
        const nodePart = colon < 0 ? prop.path : prop.path.slice(0, colon);
        if (resolveFrom(pm, scene, root, nodePart) !== null) continue;
        const missing = firstMissing(pm, scene, root, nodePart);
        if (madeInCode(pm).has(missing.replace(/^%/, ""))) continue;
        // A config in its own file is reported where the synchronizer uses it: the path is wrong for this scene.
        const shared = prop.file !== scene;
        out.push(
          finding(
            "structure/synchronizer-missing-property",
            scene,
            shared ? node.line : prop.line,
            `${node.path}: the replication config${shared ? ` (${prop.file})` : ""} synchronizes "${prop.path}", but there is no node "${missing}" from ${root === "." ? "the scene root" : `"${root}"`} (the synchronizer's root_path). Godot cannot find the property and does not synchronize it.${suggestNode(pm, scene, missing)}`,
          ),
        );
      }
    }
  }
  return out;
}
