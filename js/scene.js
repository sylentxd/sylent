/* The night scene, alive: drifting clouds, moving water and the S's reflection in it, drawn by the graphics card (WebGL 2).
   The still drawing in index.html stays under it, for browsers that can't do this. The steps:
     noise   once: a block of 3D noise the clouds are cut from
     land    once: the heights of the mountains around the lake
     view    once per window size: what's seen of them from here, and how each spot takes the light
     waves   every frame: two tiles of water, a slow swell and the ripples on it: 48 waves each, which all travel
             at the speed real water gives them
     clouds  every frame, at a lower resolution: a walk through the cloud layer, averaged over the last frames
     scene   every frame: sky, stars, clouds, hills and the S; below the horizon the same, mirrored by the waves
     glow    every frame: the bright parts spread a little, as in a camera, then the lens and the film
   Places are in the still drawing's units (1600 x 1000, the horizon at 661), so both look alike. */
(() => {
  const still = document.querySelector("svg.scene");
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" });
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) return;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const sharp = gl.getExtension("EXT_texture_filter_anisotropic");
  const NOISE = 96, WAVES = 256, WAVE_COUNT = 48, SWELL = 41, RIPPLES = 7.3;   // (the tiles in metres)

  const VERTEX = `#version 300 es
    void main() { gl_Position = vec4(vec2(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1), 0, 1); }`;
  const HEAD = `#version 300 es
    precision highp float; precision highp sampler3D;
    out vec4 result;
    uniform vec2 size; uniform float time; uniform vec3 glow;
    // A pixel's direction: x to the side, y up from the horizon, 1 ahead.
    vec2 look(vec2 pixel) {
      float zoom = max(size.x / 1600., size.y / 1000.);
      return vec2(pixel.x - size.x * .5, pixel.y - size.y * .5 + 161. * zoom) / zoom / 900.;
    }
    vec2 place(vec2 dir) {   // ... and back, as 0 to 1
      float zoom = max(size.x / 1600., size.y / 1000.);
      return (dir * 900. * zoom + size * .5 - vec2(0, 161. * zoom)) / size;
    }`;

  const NOISE_SHADER = `${HEAD}
    uniform float slice;
    vec3 hash(vec3 p) {
      uvec3 q = uvec3(ivec3(p)) * uvec3(1597334673u, 3812015801u, 2798796415u);
      q = (q.x ^ q.y ^ q.z) * uvec3(1597334673u, 3812015801u, 2798796415u);
      return vec3(q) / 4294967295.;
    }
    float gradient(vec3 p, float n) {
      vec3 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6. - 15.) + 10.);
      float sum = 0.;
      for (int c = 0; c < 8; c++) {
        vec3 o = vec3(c & 1, (c >> 1) & 1, c >> 2), w = mix(1. - u, u, o);
        sum += w.x * w.y * w.z * dot(hash(mod(i + o, n)) * 2. - 1., f - o);
      }
      return sum;
    }
    float cells(vec3 p, float n) {
      vec3 i = floor(p), f = fract(p);
      float near = 9.;
      for (int x = -1; x < 2; x++) for (int y = -1; y < 2; y++) for (int z = -1; z < 2; z++) {
        vec3 o = vec3(x, y, z), d = o + hash(mod(i + o, n) + 57.) - f;
        near = min(near, dot(d, d));
      }
      return 1. - min(1., sqrt(near));
    }
    float puffs(vec3 p, float n) { return cells(p * n, n) * .6 + cells(p * n * 2., n * 2.) * .27 + cells(p * n * 4., n * 4.) * .13; }
    void main() {
      vec3 p = vec3(gl_FragCoord.xy / ${NOISE}., slice);
      float smoke = 0., a = 1.;
      for (float n = 4.; n < 40.; n *= 2.) { smoke += a * gradient(p * n, n); a *= .52; }
      smoke = clamp(smoke * .62 + .5, 0., 1.);
      result = vec4(clamp(smoke * .72 + puffs(p, 4.) * .42 - .06, 0., 1.), puffs(p, 8.), smoke, 1);
    }`;

  // Land is kept by direction (x / z) and distance (z), so each column of it is a column of the screen.
  const LAND = `
    const float NEAR = 2.6, FAR = 15.;   // kilometres
    const vec3 MOON = normalize(vec3(.42, .62, .55)), LAMP = vec3(0, .16, 6.2);
    vec2 landAt(vec2 p) { return vec2(p.x / p.y * .5 + .5, (p.y - NEAR) / (FAR - NEAR)); }`;
  const HEIGHT = `
    float dice(ivec2 p) {
      uvec2 q = uvec2(p) * uvec2(1597334673u, 3812015801u);
      uint n = (q.x ^ q.y) * 1597334673u;
      return float(n ^ (n >> 16)) / 4294967295.;
    }
    vec3 bumps(vec2 p) {   // a smooth random height, and how it slopes
      ivec2 i = ivec2(floor(p));
      vec2 f = fract(p), u = f * f * f * (f * (f * 6. - 15.) + 10.), du = 30. * f * f * (f * (f - 2.) + 1.);
      float a = dice(i), b = dice(i + ivec2(1, 0)), c = dice(i + ivec2(0, 1)), d = dice(i + 1);
      return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y,
                  du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx));
    }
    float height(vec2 p) {
      float side = abs(p.x / p.y), lie = bumps(p * .9 + 40.).x;
      float shore = p.y - (3. + 5.2 * exp(-side * side * 16.) + lie * .8);
      if (shore < 0.) return -.02;
      // Steep ground gets less fine detail, as if worn down by water: that makes ridges and valleys.
      vec2 q = p * .62 + vec2(17.3, 4.1), slope = vec2(0);
      float sum = 0., size = 1.;
      for (int i = 0; i < 10; i++) {
        vec3 b = bumps(q);
        slope += b.yz * (i == 0 ? .7 : 1.);
        sum += size * b.x / (1. + dot(slope, slope));
        size *= .49;
        q = mat2(1.6, -1.2, 1.2, 1.6) * q;
      }
      float rise = .07 + 1.12 * smoothstep(.08, .95, side) * (.6 + .4 * smoothstep(3., 9., p.y));
      float h = sum * rise * smoothstep(0., 2.6, shore) + .012 * smoothstep(0., .1, shore);
      // Woods on the lower slopes: tree tops.
      float woods = smoothstep(.50, .26, h + lie * .12) * smoothstep(.0, .15, shore);
      return h + woods * (.007 + .013 * bumps(p * 62.).x * bumps(p * 23.).x);
    }`;
  const LAND_SHADER = `${HEAD}${LAND}${HEIGHT}
    void main() {
      vec2 at = gl_FragCoord.xy / size;
      float z = mix(NEAR, FAR, at.y);
      result = vec4(height(vec2((at.x * 2. - 1.) * z, z)));
    }`;
  const VIEW_SHADER = `${HEAD.replace("out vec4 result;", "layout(location = 0) out vec4 result; layout(location = 1) out vec4 air;")}${LAND}${HEIGHT}
    uniform sampler2D land;
    float ground(vec2 p) { return textureLod(land, landAt(p), 0.).r; }
    float reach(vec3 from, vec3 way, float far, int steps) {   // how much light arrives from there
      float open = 1.;
      for (int i = 1; i <= steps; i++) {
        float t = far * pow(float(i) / float(steps), 1.6);
        vec3 p = from + way * t;
        if (p.z < NEAR || p.z > FAR) break;
        open = min(open, .5 + (p.y - ground(p.xz) + .004) / (t * .07 + .004));
      }
      return smoothstep(0., 1., open);
    }
    void main() {
      result = air = vec4(0);
      for (int k = 0; k < 4; k++) {
        vec2 at = (gl_FragCoord.xy + vec2(k & 1, k >> 1) * .5 - .25) / size;
        vec2 dir = vec2(at.x * 2. - 1., at.y * VIEW_TOP);
        float z = NEAR, step = (FAR - NEAR) / 200., hit = 0.;
        for (int i = 0; i < 200; i++, z += step) if (ground(vec2(dir.x * z, z)) > dir.y * z) { hit = 1.; break; }
        if (hit == 0.) continue;
        for (int i = 0; i < 7; i++) { step *= .5; z += ground(vec2(dir.x * z, z)) > dir.y * z ? -step : step; }
        vec3 p = vec3(dir.x * z, dir.y * z, z);
        float e = .0011 * z, h = height(p.xz);
        vec3 normal = normalize(vec3(h - height(p.xz + vec2(e, 0)), e, h - height(p.xz + vec2(0, e))));
        float woods = smoothstep(.50, .26, h + bumps(p.xz * .9 + 40.).x * .12);
        float snow = smoothstep(.42, .66, h + bumps(p.xz * 6.).x * .22) * smoothstep(.45, .75, normal.y);
        float shade = mix(mix(.30, .085, woods), .85, snow) * (.75 + .5 * bumps(p.xz * 31.).x);
        vec3 lamp = LAMP - p;
        float away = length(lamp);
        lamp /= away;
        vec3 start = p + normal * .006;
        float moon = max(0., dot(normal, MOON)) * reach(start, MOON, 2.2, 22);
        float light = max(0., dot(normal, lamp) * .8 + .2) * reach(start, lamp, min(away, 3.), 16) / (1. + away * away * .30);
        float open = .35 + .65 * normal.y;
        // The air in between: thicker low over the water.
        float low = max(h, .001) / .11;
        float through = exp(-z * (.030 + .115 * (1. - exp(-low)) / low));
        result += vec4(vec3(moon, light, open) * shade * through, 1) * .25;
        air += vec4(through, z / FAR * through, 0, 0) * .25;
      }
    }`.replace("VIEW_TOP", "VIEW_TOP_VALUE").replaceAll("VIEW_TOP_VALUE", ".24");

  const WAVES_SHADER = `${HEAD}
    uniform vec4 wave[${WAVE_COUNT}];   // how often it fits the tile (x, z), its steepness, where it is now
    uniform float tile;
    void main() {
      vec2 p = gl_FragCoord.xy / ${WAVES}. * 6.2831853, slope = vec2(0);
      float height = 0.;
      for (int i = 0; i < ${WAVE_COUNT}; i++) {
        float often = length(wave[i].xy), at = dot(wave[i].xy, p) + wave[i].w;
        // (The second, twice as fast part makes crests sharp and troughs wide, as on real water.)
        slope += wave[i].xy / often * wave[i].z * (cos(at) + .34 * cos(at * 2.));
        height += wave[i].z * tile / 6.2831853 / often * (sin(at) + .17 * sin(at * 2.));
      }
      result = vec4(slope, dot(slope, slope), height);   // (the square: how rough the water is where it's too far to see each wave)
    }`;

  const CLOUDS_SHADER = `${HEAD}
    uniform sampler3D noise; uniform sampler2D before; uniform float fresh, frame;
    const float LOW = 1.25, THICK = 1.1;   // the layer, in kilometres
    const vec3 MOON = normalize(vec3(.42, .62, .55));
    float lobe(float c, float g) { return (1. - g * g) / pow(1. + g * g - 2. * g * c, 1.5) * .25; }
    float density(vec3 p, bool fine) {
      float h = (p.y - LOW) / THICK;
      if (h < 0. || h > 1.) return 0.;
      vec3 q = p + vec3(time * .032, 0, -time * .012);
      float cover = texture(noise, vec3(q.xz * .045 + vec2(.13, .42), time * .00025 + .2)).b;
      cover = smoothstep(.34, .70, cover);
      // Two sizes of billows, bent by a slow swirl so no round blobs are left.
      vec3 swirl = textureLod(noise, q.xzy * .31 + vec3(0, 0, time * .0012), 0.).bgr - .5;
      vec4 billow = textureLod(noise, (q + swirl * .55).xzy * vec3(.15, .19, .24) + vec3(0, 0, time * .0009), 0.);
      float d = mix(billow.r, billow.b, .45) * smoothstep(0., .22, h) * smoothstep(1., .3, h) - mix(.74, .26, cover);
      if (d <= 0.) return 0.;
      float edge = 1. - smoothstep(0., .34, d);
      d -= (1. - textureLod(noise, (q + swirl * .16).xzy * .62 + vec3(0, 0, time * .003), 0.).b) * .30 * edge;
      if (d <= 0.) return 0.;
      float wisps = textureLod(noise, (q + swirl * .2).xzy * 1.7 - vec3(0, 0, time * .005), 0.).b;
      d -= (1. - wisps) * .24 * edge;
      if (fine) d -= (1. - textureLod(noise, (q + swirl * .08).xzy * 4.7 + vec3(0, 0, time * .009), 0.).b) * .15 * edge
                   + (1. - textureLod(noise, q.xzy * 9.1 + vec3(0, 0, time * .013), 0.).g) * .05 * edge;
      return max(0., d) * 3.4 * smoothstep(.22, .72, wisps);   // (thick and thin inside too, not only at the edge)
    }
    void main() {
      vec2 dir = look(gl_FragCoord.xy);
      if (dir.y < -.03) { result = vec4(0, 0, 0, 1); return; }
      dir.y = max(abs(dir.y), .012);
      vec3 ray = normalize(vec3(dir, 1));
      float from = LOW / ray.y, to = min((LOW + THICK) / ray.y, from + 5.5);
      float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))) + frame * .61803399);
      float stride = (to - from) / 52., clear = 1.;
      vec3 light = vec3(0);
      float moon = dot(ray, MOON);
      for (int i = 0; i < 52 && clear > .02; i++) {
        vec3 p = ray * (from + (float(i) + grain) * stride);
        float d = density(p, true);
        if (d <= .001) continue;
        float above = 0., s = .035;
        for (int k = 0; k < 5; k++, s *= 1.9) above += density(p + MOON * s, k < 2) * s;
        float h = (p.y - LOW) / THICK;
        // Light that bounced once, twice, ...: each time weaker, deeper into the cloud and in less of a straight line.
        float sun = 0., part = 1.;
        for (int k = 0; k < 3; k++, part *= .42) sun += part * exp(-above * 17. * part) * mix(lobe(moon, -.12), lobe(moon, .72 * part), .62);
        sun *= mix(1., 1. - exp(-d * 9.), .55);   // (edges turned to us are a little darker than what's behind them)
        vec3 lamp = p - vec3(0, .16, 6.8);
        vec3 lit = vec3(.62, .72, .94) * sun * 3.6
                 + vec3(.016, .021, .034) * (.25 + .75 * h)
                 + glow * 2.6 / (1. + dot(lamp, lamp) * .17) * exp(-h * 3.4) * (.35 + .65 * exp(-d * 2.));
        float through = exp(-d * stride * 13.);
        light += lit * clear * (1. - through);
        clear *= through;
      }
      clear = max(0., (clear - .03) / .97);   // (nothing shines through a thick one)
      float haze = exp(-from * .042);   // far away they melt into the sky
      vec4 now = vec4(light * haze, mix(1., clear, haze));
      result = mix(texelFetch(before, ivec2(gl_FragCoord.xy), 0), now, fresh);
    }`;

  const SCENE_SHADER = `${HEAD}
    uniform sampler2D swell, ripples, clouds, mark; uniform sampler3D noise; uniform sampler2D view, air; uniform float pixel;
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }

    vec3 stars(vec2 dir) {
      vec3 sum = vec3(0);
      for (float layer = 0.; layer < 3.; layer++) {
        vec2 grid = dir * (24. + layer * 22.) + layer * 31.7, cell = floor(grid);
        float luck = hash(cell + 7.), size = hash(cell + 91.);
        if (luck > .13 + layer * .05) continue;
        vec2 at = (cell + .15 + .7 * vec2(hash(cell + 13.), hash(cell + 47.)) - layer * 31.7) / (24. + layer * 22.);
        float far = length(dir - at) / pixel, bright = pow(size, 9.) * 1.3 + .05;
        float shimmer = 1. + .32 * sin(time * (1.3 + size * 3.) + luck * 90.) * sin(time * .71 + size * 40.);
        sum += mix(vec3(1, .86, .72), vec3(.72, .84, 1), hash(cell + 5.)) * bright * shimmer * (exp(-far * far * 1.1) + .03 * bright * exp(-far * .7));
      }
      return sum * smoothstep(.02, .35, dir.y);
    }
    // The S: 256 x 190 of its own units, .2 of the drawing's each, standing on the horizon.
    float letter(vec2 dir, float blur) {   // (blur: in the same measure as dir)
      vec2 at = vec2(dir.x * 900. / .2 / 512. + .5, dir.y * 900. / .2 / 512. + .25);
      float inside = step(0., at.x) * step(at.x, 1.) * step(0., at.y) * step(at.y, 1.);
      return textureLod(mark, at, max(0., log2(max(blur, pixel) * 900. / .2 / 512. * float(textureSize(mark, 0).x)))).r * inside;
    }
    // Everything above the horizon. blur: how far the waves smear it.
    vec3 sky(vec2 dir, float blur, bool mirrored) {
      float up = max(dir.y, 0.);
      vec3 colour = mix(vec3(.0052, .0078, .0145), vec3(.0006, .0011, .0026), smoothstep(0., .62, up));
      if (!mirrored) {
        // The Milky Way: a slanted band of dust.
        vec2 along = mat2(.848, .53, -.53, .848) * (dir - vec2(.2, .456));
        float band = exp(-along.y * along.y * 26.) * exp(-along.x * along.x * .9);
        float dust = texture(noise, vec3(along * vec2(.7, 1.3), .37)).b * texture(noise, vec3(along * 2.1, .81)).b;
        colour += vec3(.013, .016, .024) * band * smoothstep(.12, .5, dust) + stars(dir) * (1. + band);
      }
      vec4 cloud = texture(clouds, clamp(place(vec2(dir.x, max(dir.y, .006))), .002, .998));
      colour = colour * cloud.a + cloud.rgb * .165;
      float far = length(dir * vec2(1., 1.55));
      colour += glow * (.36 * exp(-far * 15.) + .085 * exp(-far * 5.5)) * mix(1., cloud.a, .35);

      // The mountains, their light and the mist in front of them.
      if (dir.y < .24) {
        vec2 at = vec2(clamp(dir.x * .5 + .5, 0., 1.), up / .24);
        float fuzz = max(0., log2(max(blur * 1.5, pixel) * .5 * float(textureSize(view, 0).x)));
        vec4 lit = textureLod(view, at, fuzz);
        vec2 between = textureLod(air, at, fuzz).rg;
        vec3 land = vec3(.62, .72, .94) * lit.r * .115 + glow * lit.g * 1.5 + vec3(.0075, .0100, .0165) * lit.b * 1.6;
        float drift = texture(noise, vec3(dir.x * 1.1 + time * .0035, up * 7., time * .0021)).b;
        vec3 mist = (vec3(.0050, .0072, .0125) + glow * (.012 + .16 * exp(-abs(dir.x) * 6.))) * (.55 + .9 * drift);
        float top = smoothstep(.24, .21, dir.y);
        colour = mix(colour, colour * (1. - lit.a) + land + mist * (lit.a - between.r), top);
        // Banks of mist lying on the far shore.
        float bank = smoothstep(.40, .72, texture(noise, vec3(dir.x * .55 - time * .0045, up * 5. + .3, time * .0028)).b);
        colour += (vec3(.007, .010, .016) + glow * .22 * exp(-abs(dir.x) * 5.)) * bank * exp(-up * 62.) * .75;
      }
      return colour;
    }
    vec3 lake(vec2 dir) {
      float below = max(-dir.y, .0004), away = 1.7 / below;   // seen from 1.7 m up
      // Where the look meets the water: the waves have height, so a crest hides what's behind it.
      vec2 spot = vec2(dir.x, 1) * away;
      float wide = pixel * away;          // a pixel there: across, and (longer) away from us
      vec2 dx = vec2(wide, 0), dz = vec2(0, wide / below * .5);
      mat2 turn = mat2(.80, .60, -.60, .80), more = mat2(.35, -.94, .94, .35);
      for (int i = 0; i < 4; i++) {
        float high = textureGrad(swell, spot / SWELL, dx / SWELL, dz / SWELL).a + textureGrad(ripples, turn * spot / RIPPLES, turn * dx / RIPPLES, turn * dz / RIPPLES).a;
        spot = mix(spot, vec2(dir.x, 1) * (1.7 - high) / below, .7);
      }
      // Wind: long lanes of rippled water between smooth ones, slowly wandering.
      vec2 lane = mat2(.96, .28, -.28, .96) * spot;
      float wind = texture(noise, vec3(lane * vec2(.0042, .0011) + vec2(time * .0011, time * .0006), .5 + time * .0007)).b;
      wind = wind * .72 + .28 * texture(noise, vec3(lane * vec2(.021, .0062) - vec2(time * .003, 0), .15)).b;
      wind = smoothstep(.43, .60, wind);
      float still = smoothstep(0., .006, below), small = mix(.10, 1., wind) * still, tiny = mix(.02, .40, wind) * still;

      vec4 a = textureGrad(swell, spot / SWELL, dx / SWELL, dz / SWELL);
      vec4 b = textureGrad(ripples, turn * spot / RIPPLES, turn * dx / RIPPLES, turn * dz / RIPPLES);
      float third = RIPPLES * .213;
      vec4 c = textureGrad(ripples, more * spot / third, more * dx / third, more * dz / third);
      vec2 slope = a.xy * still + b.xy * turn * small + c.xy * more * tiny;
      vec3 loose = max(vec3(0), vec3(a.z - dot(a.xy, a.xy), b.z - dot(b.xy, b.xy), c.z - dot(c.xy, c.xy)));
      float rough = sqrt(dot(loose, vec3(still * still, small * small, tiny * tiny)) * .5);

      vec3 ray = normalize(vec3(dir, 1)), normal = normalize(vec3(-slope.x, 1, -slope.y));
      float facing = max(0., dot(-ray, normal));
      vec3 back = reflect(ray, normal);
      // Looking this flat over it, the sides of waves turned away from us are hidden: what's left mirrors higher up.
      float least = .0015 + rough * .35;
      back.y = sqrt(back.y * back.y + least * least);
      vec2 seen = back.xy / max(back.z, .2);
      float mirror = .02 + .98 * pow(1. - facing, 5.) / (1. + rough * 7.);

      // What it mirrors, smeared up and down by the waves too small to see.
      vec3 colour = vec3(0);
      float s = 0., smear = rough * 1.05 + .0012;
      for (float i = -1.; i <= 2.; i++) colour += sky(vec2(seen.x, abs(seen.y + (i - .2) * smear)), smear * .6 + .0015, true) * (i == 0. ? .4 : .2);
      for (float i = -4.; i <= 4.; i++) s += letter(vec2(seen.x, abs(seen.y + i * smear * .42)), .0022 + smear * .14) * exp(-i * i * .16);
      colour += (glow * 1.7 + .32) * s / 4.42;
      colour *= mirror;

      // Into the water: nearly black, a little sea green where the lamp shines through a wave.
      float crest = clamp(.5 + (a.a + b.a * 2.) * 5., 0., 1.);
      colour += (vec3(.0004, .0011, .0014) + glow * vec3(.35, .9, .8) * .014 * exp(-abs(dir.x) * 3.)) * mix(.35, 1.2, crest) * (1. - mirror);
      // Mist where the water ends.
      float mist = texture(noise, vec3(dir.x * .9 + time * .0045, below * 5., time * .003)).b;
      return colour + glow * (.10 * exp(-below * 130.) + .04 * exp(-below * 34.) * mist) * exp(-abs(dir.x) * 2.8);
    }
    void main() {
      vec2 dir = look(gl_FragCoord.xy);
      vec3 colour;
      if (dir.y >= 0.) {
        colour = sky(dir, 0., false);
        float face = letter(dir, 0.);
        // A lamp behind milk glass: brightest in the middle, and its foot stands in the mist.
        vec2 on = dir * 900. / vec2(26., 19.) - vec2(0, 1);
        vec3 lamp = (vec3(1.5, 1.56, 1.66) + glow * .9) * (1.18 - .20 * dot(on, on));
        lamp = mix(lamp, glow * 1.1 + .35, .5 * exp(-dir.y * 420.) * texture(noise, vec3(dir.x * 9. - time * .02, dir.y * 9., time * .01)).b);
        colour = mix(colour, lamp, face);
      } else {
        // Three looks at each pixel: softer glints.
        colour = min(lake(dir + pixel * vec2(-.33, .17)), 3.) + min(lake(dir + pixel * vec2(.0, -.33)), 3.) + min(lake(dir + pixel * vec2(.33, .33)), 3.);
        colour /= 3.;
      }
      colour += glow * .05 * exp(-abs(dir.y) / pixel * .8) * exp(-abs(dir.x) * 2.6);   // the water's edge catches the light
      result = vec4(colour, 1);
    }`.replaceAll("SWELL", SWELL.toFixed(1)).replaceAll("RIPPLES", RIPPLES.toFixed(1));

  // The glow: the picture made smaller step by step, then added up again on the way back.
  const SMALLER_SHADER = `${HEAD}
    uniform sampler2D image;
    void main() {
      vec2 at = gl_FragCoord.xy / size, d = 1. / vec2(textureSize(image, 0));
      vec3 sum = texture(image, at).rgb * 4.;
      for (int i = 0; i < 4; i++) {
        vec2 way = vec2(i & 1, i >> 1) * 2. - 1.;
        sum += texture(image, at + way * d).rgb * 2. + texture(image, at + way.x * (way.y > 0. ? vec2(2, 0) : vec2(0, 2)) * d).rgb;
      }
      result = vec4(sum / 16., 1);
    }`;
  const BIGGER_SHADER = `${HEAD}
    uniform sampler2D image;
    void main() {
      vec2 at = gl_FragCoord.xy / size, d = 1. / vec2(textureSize(image, 0));
      vec3 sum = vec3(0);
      for (int x = -1; x < 2; x++) for (int y = -1; y < 2; y++) sum += texture(image, at + vec2(x, y) * d).rgb * float((2 - abs(x)) * (2 - abs(y)));
      result = vec4(sum / 16., 1);
    }`;
  const FILM_SHADER = `${HEAD}
    uniform sampler2D image, spread;
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    void main() {
      vec2 at = gl_FragCoord.xy / size;
      vec3 colour = texelFetch(image, ivec2(gl_FragCoord.xy), 0).rgb * .90 + texture(spread, at).rgb * .030;
      vec2 off = (at - .5) * vec2(1., .85);
      colour *= mix(1., .42, smoothstep(.16, .62, dot(off, off) * 1.6));   // darker corners
      colour = 1. - exp(-max(vec3(0), colour - .0009) * 1.38);
      colour = mix(colour * 12.92, 1.055 * pow(max(colour, .0031), vec3(1. / 2.4)) - .055, step(.0031, colour));
      // Film grain. It also hides the steps between the darkest colours.
      float grain = hash(gl_FragCoord.xy + fract(time * 7.3) * 61.) + hash(gl_FragCoord.yx + 17. + fract(time * 5.1) * 37.) - 1.;
      result = vec4(colour + grain * (1.3 + 3.2 * sqrt(colour.g) * (1. - colour.g)) / 255., 1);
    }`;

  function program(fragment) {
    const made = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(made, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.warn(gl.getShaderInfoLog(shader));
    }
    gl.linkProgram(made);
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error("The scene's shader didn't build.");
    const at = {};
    return { use: () => gl.useProgram(made), at: (name) => (at[name] ??= gl.getUniformLocation(made, name)) };
  }
  function texture(target, filter, wrap) {
    const made = gl.createTexture();
    gl.bindTexture(target, made);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(target, side, wrap);
    return made;
  }
  function target(made) {
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made, 0);
    return { texture: made, buffer };
  }
  function bind(shader, name, unit, kind, made) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(kind, made);
    gl.uniform1i(shader.at(name), unit);
  }
  const draw = () => gl.drawArrays(gl.TRIANGLES, 0, 3);

  let shaders;
  try {
    shaders = { noise: program(NOISE_SHADER), waves: program(WAVES_SHADER), clouds: program(CLOUDS_SHADER), scene: program(SCENE_SHADER),
      land: program(LAND_SHADER), view: program(VIEW_SHADER), smaller: program(SMALLER_SHADER), bigger: program(BIGGER_SHADER), film: program(FILM_SHADER) };
  } catch (error) {
    console.warn(error);
    return;
  }

  // The block of noise.
  const noise = texture(gl.TEXTURE_3D, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT);
  gl.texStorage3D(gl.TEXTURE_3D, 6, gl.RGBA8, NOISE, NOISE, NOISE);
  const slices = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, slices);
  gl.viewport(0, 0, NOISE, NOISE);
  shaders.noise.use();
  for (let z = 0; z < NOISE; z++) {
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, noise, 0, z);
    gl.uniform1f(shaders.noise.at("slice"), (z + 0.5) / NOISE);
    draw();
  }
  gl.generateMipmap(gl.TEXTURE_3D);

  // The mountains' heights.
  const land = target(texture(gl.TEXTURE_2D, gl.LINEAR, gl.CLAMP_TO_EDGE));
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 2048, 1024);
  shaders.land.use();
  gl.viewport(0, 0, 2048, 1024);
  gl.uniform2f(shaders.land.at("size"), 2048, 1024);
  draw();

  // What's seen of them, as sharp as the window needs. In strips, so a slow graphics card isn't kept busy for too long at once.
  let view = null;
  function lookAtLand() {
    const wide = Math.min(3072, Math.ceil(1800 * Math.max(width / 1600, height / 1000)));
    if (view && view.wide >= wide) return;
    if (view) { gl.deleteTexture(view.light); gl.deleteTexture(view.air); }
    const high = Math.ceil(wide * 0.12), levels = 1 + Math.floor(Math.log2(wide));
    const buffer = gl.createFramebuffer();
    const [light, air] = [0, 1].map(() => {
      const made = texture(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE);
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, wide, high);
      return made;
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, light, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, air, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.viewport(0, 0, wide, high);
    shaders.view.use();
    gl.uniform2f(shaders.view.at("size"), wide, high);
    bind(shaders.view, "land", 0, gl.TEXTURE_2D, land.texture);
    gl.enable(gl.SCISSOR_TEST);
    for (let x = 0; x < wide; x += 128) {
      gl.scissor(x, 0, 128, high);
      draw();
      gl.flush();
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.deleteFramebuffer(buffer);
    for (const made of [light, air]) { gl.bindTexture(gl.TEXTURE_2D, made); gl.generateMipmap(gl.TEXTURE_2D); }
    view = { light, air, wide };
  }

  // The S, from the still drawing's own shapes.
  const drawn = Object.assign(document.createElement("canvas"), { width: 1024, height: 1024 });
  const pen = drawn.getContext("2d");
  pen.fillStyle = "#fff";
  pen.setTransform(2, 0, 0, 2, 0, 1024 * 0.75 - 351 * 2);
  for (const path of still.querySelectorAll("#s path")) pen.fill(new Path2D(path.getAttribute("d")));
  const mark = texture(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawn);
  gl.generateMipmap(gl.TEXTURE_2D);

  // The waves, the same ones every time: mostly with the wind, the smaller the more in every direction.
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const water = [[SWELL, 2, 26, 0.0030, 1.3], [RIPPLES, 3, 42, 0.0118, 2.3]].map(([tile, first, last, steep, spread]) => {
    const waves = Array.from({ length: WAVE_COUNT }, (_, i) => {
      const often = first * (last / first) ** (i / (WAVE_COUNT - 1));
      const way = 1.15 + (random() + random() - 1) * spread;
      const x = Math.round(often * Math.cos(way)), z = Math.round(often * Math.sin(way)) || 1;
      return { x, z, steep: steep * (0.5 + random()), start: random() * 6.283, speed: Math.sqrt(9.81 * Math.hypot(x, z) * 6.2832 / tile) };
    });
    const made = target(texture(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT));
    gl.texStorage2D(gl.TEXTURE_2D, 9, gl.RGBA16F, WAVES, WAVES);
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(sharp.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    return { ...made, tile, waves };
  });

  // Resolution: sharp screens up to 2x; less when the computer can't keep up.
  let quality = 1, sky = [], steps = [], frame = 0, width = 0, height = 0;
  function resize() {
    const dense = Math.min(devicePixelRatio || 1, 2) * quality;
    width = canvas.width = Math.max(1, Math.round(innerWidth * dense));
    height = canvas.height = Math.max(1, Math.round(innerHeight * dense));
    for (const old of [...sky, ...steps]) { gl.deleteTexture(old.texture); gl.deleteFramebuffer(old.buffer); }
    const scale = Math.min(0.6, 1400 / Math.max(width, height));
    const sheet = (w, h) => {
      const made = texture(gl.TEXTURE_2D, gl.LINEAR, gl.CLAMP_TO_EDGE);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
      return { ...target(made), width: w, height: h };
    };
    sky = [0, 1].map(() => sheet(Math.ceil(width * scale), Math.ceil(height * scale)));
    steps = Array.from({ length: 8 }, (_, i) => sheet(Math.max(1, width >> i), Math.max(1, height >> i)));   // (the first: the picture itself)
    lookAtLand();
    frame = 0;
  }

  const style = getComputedStyle(document.body);
  const linear = (value) => (value /= 255) <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;

  function render(time) {
    const glow = (style.getPropertyValue("--glow").match(/[\d.]+/g) ?? [143, 163, 196]).slice(0, 3).map((value) => linear(+value));
    const start = (shader, w, h, buffer) => {
      shader.use();
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
      gl.viewport(0, 0, w, h);
      gl.uniform2f(shader.at("size"), w, h);
      gl.uniform1f(shader.at("time"), time);
      gl.uniform3f(shader.at("glow"), ...glow);
    };
    for (const { buffer, texture: made, tile, waves } of water) {
      start(shaders.waves, WAVES, WAVES, buffer);
      gl.uniform1f(shaders.waves.at("tile"), tile);
      gl.uniform4fv(shaders.waves.at("wave"), waves.flatMap((wave) => [wave.x, wave.z, wave.steep, (wave.start + wave.speed * time) % 6.283185307]));
      draw();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, made);
      gl.generateMipmap(gl.TEXTURE_2D);
    }

    const [before, now] = sky;
    start(shaders.clouds, now.width, now.height, now.buffer);
    bind(shaders.clouds, "noise", 0, gl.TEXTURE_3D, noise);
    bind(shaders.clouds, "before", 1, gl.TEXTURE_2D, before.texture);
    gl.uniform1f(shaders.clouds.at("fresh"), Math.max(0.07, 1 / (frame + 1)));
    gl.uniform1f(shaders.clouds.at("frame"), frame % 1024);
    draw();
    sky.reverse();

    start(shaders.scene, width, height, steps[0].buffer);
    bind(shaders.scene, "noise", 0, gl.TEXTURE_3D, noise);
    bind(shaders.scene, "swell", 1, gl.TEXTURE_2D, water[0].texture);
    bind(shaders.scene, "ripples", 6, gl.TEXTURE_2D, water[1].texture);
    bind(shaders.scene, "clouds", 2, gl.TEXTURE_2D, now.texture);
    bind(shaders.scene, "mark", 3, gl.TEXTURE_2D, mark);
    bind(shaders.scene, "view", 4, gl.TEXTURE_2D, view.light);
    bind(shaders.scene, "air", 5, gl.TEXTURE_2D, view.air);
    gl.uniform1f(shaders.scene.at("pixel"), 1 / 900 / Math.max(width / 1600, height / 1000));
    draw();

    for (let i = 1; i < steps.length; i++) {
      start(shaders.smaller, steps[i].width, steps[i].height, steps[i].buffer);
      bind(shaders.smaller, "image", 0, gl.TEXTURE_2D, steps[i - 1].texture);
      draw();
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = steps.length - 1; i > 1; i--) {
      start(shaders.bigger, steps[i - 1].width, steps[i - 1].height, steps[i - 1].buffer);
      bind(shaders.bigger, "image", 0, gl.TEXTURE_2D, steps[i].texture);
      draw();
    }
    gl.disable(gl.BLEND);
    start(shaders.film, width, height, null);
    bind(shaders.film, "image", 0, gl.TEXTURE_2D, steps[0].texture);
    bind(shaders.film, "spread", 1, gl.TEXTURE_2D, steps[1].texture);
    draw();
    frame++;
  }

  // At most 60 pictures a second (a fast screen needn't work harder); too slow for a while: fewer pixels.
  let last = 0, clock = 40, slow = 0, lost = false;
  function loop(at) {
    if (lost) return;
    if (!calm.matches || frame < 40) requestAnimationFrame(loop);
    const passed = at - last;
    if (passed < 12) return;
    last = at;
    if (!calm.matches) clock += Math.min(passed, 100) / 1000;
    if (passed < 250) slow = Math.max(0, slow + (passed > 24 ? 1 : -0.5));
    if (slow > 45 && quality > 0.4) {
      quality *= 0.75;
      slow = 0;
      resize();
    }
    render(clock);
  }
  // Standing still, it's only drawn again (a few times, for the clouds' average) when the light changes colour.
  const wake = () => { if (calm.matches && frame >= 40) { frame = 15; requestAnimationFrame(loop); } };
  addEventListener("resize", () => { const slept = calm.matches && frame >= 40; resize(); if (slept) requestAnimationFrame(loop); });
  new MutationObserver(wake).observe(document.body, { attributeFilter: ["style"] });
  calm.addEventListener("change", () => { if (!calm.matches && frame >= 40) requestAnimationFrame(loop); });
  canvas.addEventListener("webglcontextlost", () => { lost = true; canvas.remove(); still.style.display = ""; });

  canvas.className = "scene";
  canvas.setAttribute("aria-hidden", "true");
  resize();
  still.after(canvas);
  still.style.display = "none";
  requestAnimationFrame(loop);
})();
