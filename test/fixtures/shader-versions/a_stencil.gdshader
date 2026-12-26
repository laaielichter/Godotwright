shader_type spatial;
render_mode unshaded;
stencil_mode write, compare_always, 1;
void fragment() { ALBEDO = vec3(1.0); }
