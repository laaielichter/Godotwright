/** GDScript of a runner that says how Godot renders. data/common/look.gd has the same for the session and the live link. */
export const RENDERING_METHOD = `## The renderer of this run. Before Godot 4.4 the server does not say: Compatibility is the one without a RenderingDevice.
static func rendering_method() -> String:
	if RenderingServer.has_method("get_current_rendering_method"):
		return RenderingServer.call("get_current_rendering_method")
	return "gl_compatibility" if RenderingServer.get_rendering_device() == null else str(ProjectSettings.get_setting("rendering/renderer/rendering_method"))`;
