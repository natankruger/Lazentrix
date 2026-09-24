// Sprite explosion particle shader.
// Each particle picks a pixel from the sprite at spawn time and flies outward
// from the emitter, fading out over its lifetime.

shader_type particles;
render_mode disable_velocity;

uniform sampler2D sprite : source_color, filter_nearest;
uniform vec2 sprite_size = vec2(256.0, 256.0); // World-space size of the sprite quad.
uniform float explosion_speed_min = 40.0;
uniform float explosion_speed_max = 120.0;
uniform float spread_jitter = 0.15;            // Random angular jitter (radians).
uniform float gravity_y = 30.0;                // Positive = falls down (Godot 2D).
uniform float damping = 0.5;                   // Velocity damping per second.
uniform float angular_velocity_max = 6.0;      // Spin in rad/s.
uniform float particle_scale = 1.0;
uniform float fade_start = 0.6;                // Lifetime % at which alpha starts fading.
uniform float skip_alpha_threshold = 0.05;     // Skip transparent pixels.
uniform float position_jitter = 0.05;          // Random UV offset added to initial position (0-1 of sprite size).

float rand_from_seed(inout uint seed) {
	int s = int(seed);
	if (s == 0) {
		s = 305420679;
	}
	int k = s / 127773;
	s = 16807 * (s - k * 127773) - 2836 * k;
	if (s < 0) {
		s += 2147483647;
	}
	seed = uint(s);
	return float(seed % uint(65536)) / 65535.0;
}

float rand_pm1(inout uint seed) {
	return rand_from_seed(seed) * 2.0 - 1.0;
}

uint hash(uint x) {
	x = ((x >> uint(16)) ^ x) * uint(73244475);
	x = ((x >> uint(16)) ^ x) * uint(73244475);
	x = (x >> uint(16)) ^ x;
	return x;
}

void start() {
	uint seed = hash(NUMBER + uint(1) + RANDOM_SEED);

	// Pick a random UV in the sprite. Retry a few times if we hit a transparent pixel.
	vec2 uv = vec2(0.5);
	vec4 sampled = vec4(0.0);
	for (int i = 0; i < 6; i++) {
		uv = vec2(rand_from_seed(seed), rand_from_seed(seed));
		sampled = textureLod(sprite, uv, 0.0);
		if (sampled.a > skip_alpha_threshold) {
			break;
		}
	}

	if (sampled.a <= skip_alpha_threshold) {
		ACTIVE = false;
	}

	// Initial local position relative to emitter, matching the sprite pixel,
	// with a small random offset so particles don't sit exactly on the pixel grid.
	vec2 jitter_uv = vec2(rand_pm1(seed), rand_pm1(seed)) * position_jitter;
	vec3 local_pos = vec3((uv - vec2(0.5) + jitter_uv) * sprite_size, 0.0);

	// Outward direction from center, with a little jitter.
	vec2 dir = local_pos.xy;
	if (length(dir) < 0.001) {
		float a = rand_from_seed(seed) * 6.2831853;
		dir = vec2(cos(a), sin(a));
	} else {
		dir = normalize(dir);
		float jitter = rand_pm1(seed) * spread_jitter;
		float c = cos(jitter);
		float s = sin(jitter);
		dir = mat2(vec2(c, -s), vec2(s, c)) * dir;
	}

	float speed = mix(explosion_speed_min, explosion_speed_max, rand_from_seed(seed));

	// Place particle in world space at the matching pixel offset.
	TRANSFORM[0] = vec4(particle_scale, 0.0, 0.0, 0.0);
	TRANSFORM[1] = vec4(0.0, particle_scale, 0.0, 0.0);
	TRANSFORM[2] = vec4(0.0, 0.0, 1.0, 0.0);
	TRANSFORM[3] = vec4(local_pos, 1.0);
	TRANSFORM = EMISSION_TRANSFORM * TRANSFORM;

	VELOCITY = (EMISSION_TRANSFORM * vec4(dir * speed, 0.0, 0.0)).xyz;

	COLOR = sampled;

	// Store: x = rotation angle, y = angular velocity, zw = base color alpha / unused.
	CUSTOM = vec4(0.0,
				  rand_pm1(seed) * angular_velocity_max,
				  sampled.a,
				  0.0);
}

void process() {
	float life_pct = clamp(CUSTOM.w + DELTA / LIFETIME, 0.0, 1.0);
	CUSTOM.w = life_pct;

	// Apply gravity.
	VELOCITY.y += gravity_y * DELTA;

	// Apply damping.
	float v = length(VELOCITY);
	if (v > 0.0 && damping > 0.0) {
		float new_v = max(v - damping * v * DELTA, 0.0);
		VELOCITY = VELOCITY * (new_v / v);
	}
	VELOCITY.z = 0.0;

	// Move.
	TRANSFORM[3].xyz += VELOCITY * DELTA;
	TRANSFORM[3].z = 0.0;

	// Spin.
	CUSTOM.x += CUSTOM.y * DELTA;
	float ca = cos(CUSTOM.x);
	float sa = sin(CUSTOM.x);
	TRANSFORM[0] = vec4(ca * particle_scale, sa * particle_scale, 0.0, 0.0);
	TRANSFORM[1] = vec4(-sa * particle_scale, ca * particle_scale, 0.0, 0.0);
	TRANSFORM[2] = vec4(0.0, 0.0, 1.0, 0.0);

	// Fade out.
	float fade = 1.0;
	if (life_pct > fade_start) {
		fade = 1.0 - (life_pct - fade_start) / max(1.0 - fade_start, 0.0001);
	}
	COLOR.a = CUSTOM.z * clamp(fade, 0.0, 1.0);
}
