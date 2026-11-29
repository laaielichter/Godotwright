/**
 * The GDScript warnings the scripts Godotwright runs in a project (`-s`/`--script`) switch off. Godot compiles such a
 * script with the project's own warning levels (debug/gdscript/warnings/*; only res://addons is excluded by default), and
 * a project that sets one to Error would stop the runner before it starts.
 */

/** Every GDScript warning of Godot 4.7 (debug/gdscript/warnings/*). */
export const GDSCRIPT_WARNINGS = [
  "unassigned_variable", "unassigned_variable_op_assign", "unused_variable", "unused_local_constant", "unused_private_class_variable",
  "unused_parameter", "unused_signal", "shadowed_variable", "shadowed_variable_base_class", "shadowed_global_identifier", "unreachable_code",
  "unreachable_pattern", "standalone_expression", "standalone_ternary", "incompatible_ternary", "untyped_declaration", "inferred_declaration",
  "unsafe_property_access", "unsafe_method_access", "unsafe_cast", "unsafe_call_argument", "unsafe_void_return", "return_value_discarded",
  "static_called_on_instance", "missing_tool", "redundant_static_unload", "redundant_await", "missing_await", "assert_always_true",
  "assert_always_false", "integer_division", "narrowing_conversion", "int_as_enum_without_cast", "int_as_enum_without_match",
  "enum_variable_without_default", "empty_file", "deprecated_keyword", "confusable_identifier", "confusable_local_declaration",
  "confusable_local_usage", "confusable_capture_reassignment", "confusable_temporary_modification", "inference_on_variant",
  "native_method_override", "get_node_default_without_onready", "onready_with_export", "property_used_as_function",
  "constant_used_as_function", "function_used_as_property",
];

/**
 * Warnings newer than Godot 4.4 and 4.5 (gdscript_warning.cpp of 4.5-stable has neither). `@warning_ignore_start` with a
 * name the running Godot does not know is a parse error ("Invalid warning name"), so the runners leave these out; no
 * runner awaits a coroutine or changes a typed array or dictionary held in an engine property, which is all they warn about.
 */
const NEWER = new Set(["missing_await", "confusable_temporary_modification"]);

/** The warnings every Godot from 4.4 on knows: the ones a runner can name. */
export const RUNNER_WARNINGS = GDSCRIPT_WARNINGS.filter((w) => !NEWER.has(w));

/** The line a runner script puts right after `extends`: it compiles whatever the project's warning levels are. */
export const IGNORE_WARNINGS = `@warning_ignore_start(${RUNNER_WARNINGS.map((w) => JSON.stringify(w)).join(", ")})`;
