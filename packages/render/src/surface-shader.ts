/**
 * RevivR の見え方。計算は RevivR と同じくリニアの色で行い、最後に sRGB へ戻す。
 * ふつうの材質（plainSurface）は VRToonBasicCore.hlsl、材質タイプの質感（typedSurface、値は surface.ts）は VRToonSurfacePbr.hlsl・
 * VRToonSurfaceDetail.hlsl・VRToonSkin.hlsl、光の足し方は VRToonLighting.hlsl、輪郭線は VRToonOutline.hlsl に合わせる。
 * MMD と違い、材質の色は光に左右されず、最後に光の明るさを掛ける。
 * 光の向きは MMD の表示と同じ。色と強さと環境光は、RevivR で質感を確かめた場面の値。
 * 発光（emission）は、材質の色に掛けて足す。
 * モデル自身が落とす影と、その縁のにじみは、この画面に影がないので描かない。
 */
export const surfaceHeader = /* glsl */`
uniform vec4 look[7]; // SurfaceSlot の並び
#define surfaceKind int(look[0].x)
#define surfaceRoughness look[0].y
#define metalness look[0].z
#define specularWeight look[0].w
#define surfaceIor look[1].x
#define coatWeight look[1].y
#define coatRoughness look[1].z
#define isGlass (look[1].w > 0.5)
#define fuzzWeight look[2].x
#define fuzzRoughness look[2].y
#define anisotropy look[2].z
#define hairWeight look[2].w
#define patternTiling look[3].xy
#define patternBump look[3].z
#define patternContrast look[3].w
#define edgeDensity look[4].x
#define strength look[4].y
#define irisFirst look[5]
#define irisSecond look[6]
uniform sampler2D surfacePattern;
in vec4 vTangent;
in float vFlow;
`;

/** 影を受ける計算。面、輪郭線、床が使う */
const shadowReader = /* glsl */`
uniform highp sampler2DShadow shadowMap;
uniform mat4 shadowMatrix[4];
uniform float shadowTexel[4]; // 1画素の長さ。点光源では、距離 1 あたり
uniform int shadowCount;
uniform float shadowTiles;
uniform bool receivesShadow;
uniform float shadowLift;
/** 面が自分に影を落とさないよう、法線の側へずらした位置。光が浅く当たる所ほど、面の角張りが影に出るので大きくずらす */
vec3 lifted(int i, vec3 p, vec3 n, vec3 l) {
  float d = dot(n, l);
  return i < shadowCount ? p + n * (shadowTexel[i] * (shadowMatrix[i] * vec4(p, 1.0)).w * 1.5 + shadowLift * (1.0 - d * d)) : p;
}
/** 影の画像での位置。範囲の外なら false */
bool shadowPlace(int i, vec3 p, out vec3 at) {
  if (!receivesShadow || i >= shadowCount) return false;
  vec4 c = shadowMatrix[i] * vec4(p, 1.0);
  if (c.w <= 0.0) return false;
  at = c.xyz / c.w;
  if (max(abs(at.x), abs(at.y)) > 1.0) return false;
  // 奥の面より遠い床も、影を受ける
  at = vec3(at.xy * 0.5 + 0.5, min(at.z * 0.5 + 0.5, 0.99999));
  return true;
}
float shadowTap(int i, vec2 at, float depth) {
  float margin = 1.0 * shadowTiles / float(textureSize(shadowMap, 0).x);
  vec2 tile = vec2(i % 2, i / 2) * step(1.5, shadowTiles);
  return texture(shadowMap, vec3((clamp(at, margin, 1.0 - margin) + tile) / shadowTiles, depth));
}
void shadowAxis(float at, float size, out vec3 weights, out vec3 place) {
  float base = floor(at * size - 0.5), t = at * size - 0.5 - base;
  vec3 pairs = vec3(18.0 - 10.0 * t, 23.0, 8.0 + 10.0 * t);
  place = (base + vec3(-1.5, 0.5, 2.5) + vec3(10.0 - 2.0 * t, 10.0 + 3.0 * t, 8.0 * t) / pairs) / size;
  weights = pairs / 49.0;
}
/** 光が当たる側と陰の側の境では、面の角張りがそのまま影の形に出るので、境に向けてなだらかに陰にする */
float facing(vec3 n, vec3 l) { return smoothstep(0.0, 0.3, dot(n, l)); }
/** i 番の灯りが届く割合。縁は、RevivR と同じ9回の参照で軟らかくする */
float unshadowed(int i, vec3 p, vec3 n, vec3 l) {
  vec3 at, wu, wv, u, v;
  if (!shadowPlace(i, lifted(i, p, n, l), at)) return 1.0;
  float size = float(textureSize(shadowMap, 0).x) / shadowTiles, sum = 0.0;
  shadowAxis(at.x, size, wu, u);
  shadowAxis(at.y, size, wv, v);
  for (int y = 0; y < 3; y++) for (int x = 0; x < 3; x++) sum += wu[x] * wv[y] * shadowTap(i, vec2(u[x], v[y]), at.z);
  return min(sum, facing(n, l));
}
`;

/** 輪郭線の式と共有する、光と色の計算 */
export const revivrLight = shadowReader + /* glsl */`
const float shadowStrength = 0.5; // RevivR の初めの値
const vec3 keyLight = vec3(0.94, 0.8742, 0.8261);
uniform int lightCount;
uniform vec4 lightPlace[4]; // xyz: 点光源なら位置、平行光なら光のある向き。w: 点光源か
uniform vec4 lightTint[4];  // rgb: keyLight に掛ける明るさ。w: 届く距離の2乗の逆数
uniform vec3 skyTint;
#define skyLight (vec3(0.1255, 0.1470, 0.2051) * skyTint)
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 softened(vec3 light) { return min(light, sqrt(light)); }
/** i 番の灯りが、p に届く明るさ。l は光のある向き */
vec3 lightAt(int i, vec3 p, out vec3 l) {
  vec4 place = lightPlace[i], tint = lightTint[i];
  if (place.w < 0.5) { l = place.xyz; return keyLight * tint.rgb; }
  vec3 to = place.xyz - p;
  float d2 = max(dot(to, to), 1e-6), near = clamp(1.0 - d2 * d2 * tint.w * tint.w, 0.0, 1.0);
  l = to / sqrt(d2);
  return keyLight * tint.rgb * (near * near / d2);
}
/** i 番の灯りの、影で弱まったあとの割合 */
float litShare(int i, vec3 p, vec3 n, vec3 l) { return mix(1.0, unshadowed(i, p, n, l), shadowStrength); }
/** 面の向きに関わらない、p に届く明るさの合計 */
vec3 lightLevel(vec3 p) {
  vec3 sum = skyLight, l;
  for (int i = 0; i < lightCount; i++) sum += lightAt(i, p, l);
  return sum;
}
`;

/** revivrLight のあとに置く */
export const surfaceShader = /* glsl */`
const vec3 surroundings = vec3(0.0451, 0.0685, 0.1067);
float pow5(float x) { return x * x * x * x * x; }
vec3 safeNormalize(vec3 v) { return v / sqrt(max(dot(v, v), 1e-12)); }

/** 反射の広がり。d は GGX の分母 */
float lobe(float r, float d, float nl, float nv) {
  return r * r / max(d * d, 1e-7) * 0.5 / max(mix(2.0 * nl * nv, nl + nv, r), 1e-4);
}
float ggx(float r, float nh, float nl, float nv) { return lobe(r, nh * nh * (r * r - 1.0) + 1.0, nl, nv); }

/** 撮影用の光るパネル1枚の映り込み。粗いほど、輪郭が広がって薄くなる */
float spread(float x) { x = clamp(x * 0.5 + 0.5, 0.0, 1.0); return x * x * (3.0 - 2.0 * x); }
vec3 panel(vec3 r, float blur, vec3 center, vec3 across, vec3 up, vec3 color) {
  vec3 facing = cross(across, up);
  float t = dot(center, facing) / dot(r, facing);
  if (!(t > 0.0 && t < 1e4)) return vec3(0.0);
  vec3 at = r * t - center;
  float w = blur * t, x = dot(at, across) / dot(across, across), y = dot(at, up) / dot(up, up);
  float wx = w / length(across), wy = w / length(up);
  return color * (spread((1.0 - x) / wx) - spread((-1.0 - x) / wx)) * (spread((1.0 - y) / wy) - spread((-1.0 - y) / wy));
}
/** 映り込む景色。RevivR の材質見本と同じ配置で、主なパネルを、この画面の光と同じ側に置く */
vec3 environment(vec3 r, float roughness) {
  r.x = -r.x;
  float blur = 0.1 + 4.6 * roughness * roughness;
  return skyTint * (surroundings
    + panel(r, blur, vec3(-9.0, 10.0, -15.0), vec3(5.0, 0.0, 0.0), vec3(0.0, 3.0, 0.0), vec3(1.90, 1.72, 1.46))
    + panel(r, blur, vec3(-9.0, 14.1, -15.0), vec3(5.0, 0.0, 0.0), vec3(0.0, 0.51, 0.0), vec3(1.25, 1.13, 0.96))
    + panel(r, blur, vec3(17.0, 4.0, -3.0), vec3(0.0, 0.0, 2.5), vec3(0.0, 7.5, 0.0), vec3(0.80, 1.13, 1.45))
    + panel(r, blur, vec3(-17.0, 3.0, 3.0), vec3(0.0, 0.0, 5.0), vec3(0.0, 8.0, 0.0), vec3(0.58, 0.67, 0.80))
    + panel(r, blur, vec3(2.0, -11.0, -8.0), vec3(17.0, 0.0, 0.0), vec3(0.0, 0.0, 10.0), vec3(0.11, 0.10, 0.08))
    + panel(r, blur, vec3(0.0, 17.0, -2.0), vec3(15.0, 0.0, 0.0), vec3(0.0, 0.0, 7.0), vec3(0.45, 0.59, 0.73)));
}

struct Surface {
  vec3 albedo;
  vec3 normal;      // 反射に使う、細かな凹凸を含む法線
  vec3 fibre;       // 繊維に沿った向き
  float shift;      // 毛束ごとの、二つめの反射のずれ
  float roughness;
  vec3 oilNormal;   // 肌だけ。キメで細かく割れるつや
  float oilRoughness;
  float oil;
  float relief;
};

/** 模様を読んで、色と法線と粗さに反映する。明暗の境には、元の法線を使う */
Surface readSurface(vec3 albedo, vec3 n, vec3 eye) {
  Surface s = Surface(albedo, n, vec3(0.0), 0.0, surfaceRoughness, n, clamp(surfaceRoughness * 0.58, 0.23, 0.65), 0.0, 0.0);
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  vec3 t = safeNormalize(vTangent.xyz - n * dot(n, vTangent.xyz));
  float turn = vTangent.w < 0.0 ? -1.0 : 1.0;
  vec3 b = cross(n, t) * turn;
  float bumpiness = 0.0;
  if (surfaceKind == 1) {
    if (patternTiling.x > 0.0) {
      // 向きと細かさを変えた2枚を重ねて、繰り返しを目立たなくする
      const mat2 rotation = mat2(0.8, 0.6, -0.6, 0.8);
      vec2 at = uv * patternTiling;
      vec4 fine = texture(surfacePattern, at) - 0.5, coarse = texture(surfacePattern, rotation * at * 0.47 + 0.37) - 0.5;
      vec2 slope = fine.rg * 0.48 + coarse.rg * rotation * 0.19;
      slope *= strength;
      s.oilNormal = safeNormalize(n + t * slope.x + b * slope.y);
      s.oilRoughness = clamp(s.oilRoughness + (fine.b + 0.6 * coarse.b) * 0.15 * strength, 0.215, 0.7);
      s.relief = (fine.a * 0.22 + coarse.a * 0.08) * strength;
    }
    s.oil = 0.56 * (1.0 - smoothstep(0.65, 1.0, surfaceRoughness));
  } else if (irisFirst.z > 0.0) {
    // 模様は奥に、角膜は手前にあるように見せる。元の絵は動かさない
    vec2 q = (uv - irisFirst.xy) * irisFirst.zw, other = (uv - irisSecond.xy) * irisSecond.zw;
    if (dot(other, other) < dot(q, q)) q = other;
    float r2 = clamp(dot(q, q), 0.0, 1.0), disc = strength * (1.0 - smoothstep(0.65, 1.0, r2));
    vec2 inner = q - vec2(dot(eye, t), dot(eye, b)) * ((1.0 - r2) * 0.13 * strength);
    float striae = texture(surfacePattern, inner * 0.5 + 0.5).r - 0.5;
    s.normal = safeNormalize(n + (t * q.x + b * q.y) * (0.49 * disc));
    s.albedo *= max(0.0, 1.0 + disc * (striae * 0.63 + 0.29 * clamp(-inner.y, 0.0, 1.0) - 0.32 * r2));
  } else if (patternTiling.x > 0.0) {
    bool sideways = hairWeight > 0.0 && vFlow < 0.0;
    vec3 across = sideways ? -b : t, up = sideways ? t : b;
    vec4 p = texture(surfacePattern, (sideways ? vec2(-uv.y, uv.x) : uv) * patternTiling) - 0.5;
    if (hairWeight > 0.0) p *= clamp(abs(vFlow) * 4.0, 0.0, 1.0);
    s.normal = safeNormalize(n + (across * p.x + up * p.y) * patternBump);
    bumpiness = p.b * patternBump * 0.86;
    s.albedo *= 1.0 + p.a * patternContrast;
    s.fibre = safeNormalize(cross(s.normal, across)) * turn;
    s.shift = p.b * 0.19;
  }
  s.roughness += bumpiness * 4.0 * s.roughness * (1.0 - s.roughness);
  float side = 1.0 - clamp(dot(n, eye), 0.0, 1.0);
  s.albedo *= 1.0 - edgeDensity * side * (1.4 - 0.4 * side);
  return s;
}

const float coatF0 = 0.0532544; // 屈折率 1.6
float coatEdge(float nv) { return coatWeight * mix(coatF0, max(1.0 - coatRoughness, coatF0), pow5(1.0 - nv)); }

/** 灯り1つの反射。l は光のある向き */
vec3 reflected(Surface s, vec3 f0, vec3 l, vec3 eye, float nv) {
  float nl = clamp(dot(s.normal, l), 0.0, 1.0);
  if (nl <= 0.0) return vec3(0.0);
  vec3 h = safeNormalize(l + eye);
  float nh = clamp(dot(s.normal, h), 0.0, 1.0), lh = clamp(dot(l, h), 0.0, 1.0);
  float r = max(s.roughness * s.roughness, 0.0078125), grazing = pow5(1.0 - lh);
  vec3 fresnel = mix(mix(f0, vec3(min(specularWeight, 1.0)), grazing), mix(s.albedo, vec3(1.0), grazing), metalness);
  vec3 color;
  if (anisotropy > 0.0) {
    float along = dot(s.fibre, h), aspect = max(0.1, 1.0 - anisotropy);
    float d = nh * nh * r * r + max(0.0, 1.0 - nh * nh - along * along) * aspect + along * along / aspect;
    color = lobe(r, d, nl, nv) * nl * fresnel;
    if (hairWeight > 0.0) {
      float offset = abs(along) - (0.15 + s.shift) * nh;
      vec3 tint = mix(vec3(0.27), vec3(1.0), sqrt(clamp(s.albedo, 0.0, 1.0))) * (hairWeight * 0.22 * (1.0 - s.roughness));
      color += tint * exp2(-offset * offset * mix(100.0, 16.0, s.roughness)) * nh * nh * nl;
    }
  } else color = ggx(r, nh, nl, nv) * nl * fresnel;
  if (surfaceKind == 1) color = color * 1.25 + fresnel * s.oil * ggx(s.oilRoughness * s.oilRoughness, clamp(dot(s.oilNormal, h), 0.0, 1.0), nl, nv) * nl;
  if (fuzzWeight > 0.0) {
    float inverse = 1.0 / max(fuzzRoughness * fuzzRoughness, 0.005);
    color += fuzzWeight * 0.5 * (2.0 + inverse) * pow(max(1.0 - nh * nh, 0.0078125), inverse * 0.5) / (4.0 * (nl + nv - nl * nv) + 1e-4) * nl;
  }
  if (coatWeight > 0.0) {
    float coat = mix(coatF0, 1.0, grazing) * coatWeight;
    color = color * (1.0 - coat) + ggx(max(coatRoughness * coatRoughness, 0.0078125), nh, nl, nv) * nl * coat;
  }
  return color;
}

/** 周りの景色の反射 */
vec3 mirrored(Surface s, vec3 f0, vec3 eye, float nv) {
  vec3 r = reflect(-eye, s.normal);
  float smoothness = 1.0 - s.roughness, grazing = pow5(1.0 - nv), alpha = max(s.roughness * s.roughness, 0.0078125);
  vec3 plain = mix(f0, min(max(vec3(smoothness), f0), vec3(min(specularWeight, 1.0))), grazing);
  vec3 color = environment(r, s.roughness) / (alpha * alpha + 1.0) * mix(plain, mix(s.albedo, max(vec3(smoothness), s.albedo), grazing), metalness);
  color += fuzzWeight * skyLight * (1.0 - nv) * (1.0 - nv);
  if (coatWeight > 0.0) {
    float coat = coatEdge(nv), rough = max(coatRoughness * coatRoughness, 0.0078125);
    color = color * (1.0 - coat) + environment(r, coatRoughness) / (rough * rough + 1.0) * coat;
  }
  return color;
}

/** 肌の拡散光。赤い光ほど、影の側へ深く回り込む */
vec3 scattered(vec3 l, vec3 n, vec3 eye, vec3 share) {
  const vec3 wrap = vec3(1.0, 0.56, 0.40);
  vec3 t = clamp((dot(n, l) + wrap) / (1.0 + wrap), 0.0, 1.0);
  float edge = 1.0 - clamp(dot(n, eye), 0.0, 1.0), back = clamp(-dot(eye, l), 0.0, 1.0);
  vec3 fringe = 1.0 + (1.0 - share) * vec3(0.88, 0.30, 0.16); // 影の縁は赤みを帯びる
  return (mix(t, t * t * (2.0 - t), vec3(0.06, 0.36, 0.52)) * fringe + vec3(1.1, 0.32, 0.12) * edge * edge * back * back * back) * share;
}

/** lit は当たっている光の明るさ。トゥーン画像の下端が 0、上端が 1 */
vec3 toonShade(float lit) {
  if (!hasToon) return vec3(1.0);
  lit = clamp(lit, 0.0, 1.0);
  vec3 shade = texture(toonMap, vec2(lit, 1.0 - lit)).rgb;
  return toLinear(clamp(mix(vec3(1.0), shade * toonTint.rgb + toonAdd.rgb, clamp(toonTint.a + toonAdd.a, 0.0, 1.0)), 0.0, 1.0));
}
/** 肌に落ちた影の縁。赤い光ほど遠くから回り込む。半径は、人の大きさで3mmと6mm */
vec3 skinShare(vec3 n, vec3 l, float center) {
  vec3 at, t = normalize(cross(abs(n.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), n)), b = cross(n, t), p = lifted(0, vPlace, n, l);
  if (!shadowPlace(0, p, at)) return vec3(center);
  vec2 ring = vec2(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 a = i < 2 ? t : b, c = i < 2 ? t + b : t - b, to;
    float side = i % 2 == 0 ? 1.0 : -1.0;
    ring.x += shadowPlace(0, p + a * side * 0.0375, to) ? shadowTap(0, to.xy, to.z) : 1.0;
    ring.y += shadowPlace(0, p + c * side * 0.075, to) ? shadowTap(0, to.xy, to.z) : 1.0;
  }
  ring = mix(vec2(1.0), min(ring * 0.25, facing(n, l)), shadowStrength) - center;
  vec3 spread = ring.x * vec3(0.36, 0.32, 0.17) + ring.y * vec3(0.46, 0.11, 0.03);
  return center + max(spread, spread * 0.42);
}
/** 面の向き n で決まる、トゥーン画像の位置 */
float litBy(vec3 n) {
  float lit = luminance(skyLight);
  vec3 l;
  for (int i = 0; i < lightCount; i++) { float light = luminance(lightAt(i, vPlace, l)); lit += (dot(n, l) * 0.5 + 0.5) * light * litShare(i, vPlace, n, l); }
  return lit;
}

/** 材質タイプのない材質。反射色は使わず、サブテクスチャのスフィアも描かない */
vec4 plainSurface(vec3 n) {
  vec4 base = baseColor();
  vec3 albedo = toLinear(base.rgb), level = softened(lightLevel(vPlace));
  float lit = litBy(n);
  vec3 color = albedo * toonShade(lit) * level;
  if (sphereMode == 1 || sphereMode == 2) {
    vec4 s = texture(sphereMap, facingNormal().xy * vec2(0.5, -0.5) + 0.5);
    s.rgb = clamp(mix(vec3(sphereMode == 2 ? 0.0 : 1.0), s.rgb * sphereTint.rgb + sphereAdd.rgb, clamp(sphereTint.a + sphereAdd.a, 0.0, 1.0)), 0.0, 1.0);
    if (sphereMode == 2) {
      // 足すときだけ、MMD と同じ明るさになるよう、平方根にしてから足す
      vec3 sum = sqrt(color) + sqrt(toLinear(s.rgb) * level) * s.a * min(lit + 0.2, 1.0);
      color = sum * sum;
    } else {
      color *= toLinear(s.rgb);
      base.a *= s.a;
    }
  }
  return vec4(toSrgb(color + albedo * emission), base.a);
}

vec4 typedSurface(vec3 n, vec3 eye) {
  vec4 base = baseColor();
  Surface s = readSurface(toLinear(base.rgb), n, eye);
  float nv = max(dot(s.normal, eye), 1e-4), eta = (surfaceIor - 1.0) / (surfaceIor + 1.0);
  vec3 f0 = vec3(min(eta * eta * specularWeight, 1.0));
  bool isSkin = surfaceKind == 1;

  vec3 irradiance = skyLight, shine = mirrored(s, f0, eye, nv), l;
  for (int i = 0; i < lightCount; i++) {
    vec3 light = lightAt(i, vPlace, l);
    float share = litShare(i, vPlace, n, l);
    if (isSkin) {
      vec3 soft = i == 0 ? skinShare(n, l, share) : vec3(share);
      irradiance += light * scattered(l, n, eye, soft);
    } else irradiance += light * clamp(dot(n, l), 0.0, 1.0) * share;
    shine += light * reflected(s, f0, l, eye, nv) * share;
  }
  shine *= strength;
  vec3 level = softened(lightLevel(vPlace)), color = s.albedo * irradiance;
  if (hasToon) color = s.albedo * level * toonShade(litBy(n));
  if (isSkin) {
    vec3 light = softened(irradiance);
    light += max(level - light, 0.0) * vec3(0.23, 0.105, 0.075);
    // 1 を超えた分は、散乱だけになる所で止める
    color = mix(color, s.albedo * light, min(0.78 * strength, 0.56 + 0.22 * strength)) * (1.0 + s.relief);
  }
  color *= (1.0 - metalness) * (1.0 - coatEdge(nv));
  color += s.albedo * emission;

  if (!isGlass) return vec4(toSrgb(color + shine), base.a);
  // ガラスは、透けていても反射を残す。反射の分だけ不透明にして、背景に重ねる
  vec3 seen = toSrgb(color) * base.a, extra = toSrgb(color * base.a + shine * smoothstep(0.0, 0.05, base.a)) - toSrgb(color * base.a);
  vec3 total = min(seen + extra, 1.0);
  float cover = max(base.a, max(total.r, max(total.g, total.b)) * step(0.004, base.a));
  return vec4(total / max(cover, 1e-4), cover);
}
`;
