shader_type spatial;
void fragment() { ALBEDO = vec3(IS_MULTIVIEW ? 1.0 : 0.0); }
