/** 材質1つ分の値。uniform vec4 m[11] の並び。 */
export const MaterialSlot = {
  Diffuse: 0, Specular: 4, Ambient: 8, EdgeSize: 11, EdgeColor: 12, TextureTint: 16, TextureAdd: 20,
  SphereTint: 24, SphereAdd: 28, ToonTint: 32, ToonAdd: 36, HasTexture: 40, SphereMode: 41, HasToon: 42, Highlight: 43,
  Length: 44,
} as const;

const skinning = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D bones;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;
in vec3 normal;
in uvec4 skinIndex;
in vec4 skinWeight;
in vec2 extra; // 輪郭の倍率, 変形方式
in vec3 sdefC;
in vec3 sdefR0;
in vec3 sdefR1;

mat4 boneMatrix(uint index) {
  int at = int(index) * 4;
  ivec2 p = ivec2(at & 1023, at >> 10);
  return mat4(texelFetch(bones, p, 0), texelFetch(bones, p + ivec2(1, 0), 0),
    texelFetch(bones, p + ivec2(2, 0), 0), texelFetch(bones, p + ivec2(3, 0), 0));
}

vec4 toQuat(mat4 m) {
  float t = m[0][0] + m[1][1] + m[2][2];
  vec4 q;
  if (t > 0.0) {
    float s = sqrt(t + 1.0) * 2.0;
    q = vec4((m[1][2] - m[2][1]) / s, (m[2][0] - m[0][2]) / s, (m[0][1] - m[1][0]) / s, 0.25 * s);
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    float s = sqrt(max(1e-8, 1.0 + m[0][0] - m[1][1] - m[2][2])) * 2.0;
    q = vec4(0.25 * s, (m[1][0] + m[0][1]) / s, (m[2][0] + m[0][2]) / s, (m[1][2] - m[2][1]) / s);
  } else if (m[1][1] > m[2][2]) {
    float s = sqrt(max(1e-8, 1.0 + m[1][1] - m[0][0] - m[2][2])) * 2.0;
    q = vec4((m[1][0] + m[0][1]) / s, 0.25 * s, (m[2][1] + m[1][2]) / s, (m[2][0] - m[0][2]) / s);
  } else {
    float s = sqrt(max(1e-8, 1.0 + m[2][2] - m[0][0] - m[1][1])) * 2.0;
    q = vec4((m[2][0] + m[0][2]) / s, (m[2][1] + m[1][2]) / s, 0.25 * s, (m[0][1] - m[1][0]) / s);
  }
  return normalize(q);
}
vec3 rotate(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec4 slerp(vec4 a, vec4 b, float t) {
  float d = dot(a, b);
  if (d < 0.0) { b = -b; d = -d; }
  if (d > 0.9995) return normalize(mix(a, b, t));
  float angle = acos(d);
  return (sin((1.0 - t) * angle) * a + sin(t * angle) * b) / sin(angle);
}
vec4 mulQuat(vec4 a, vec4 b) {
  return vec4(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz));
}

/** 変形後の位置と法線（PMXの座標系） */
void skin(out vec3 p, out vec3 n) {
  mat4 m0 = boneMatrix(skinIndex.x);
  if (extra.y == 0.0) {
    p = (m0 * vec4(position, 1.0)).xyz;
    n = mat3(m0) * normal;
  } else if (extra.y == 3.0) {
    mat4 m1 = boneMatrix(skinIndex.y);
    float w0 = skinWeight.x;
    float w1 = 1.0 - w0;
    vec4 q = slerp(toQuat(m0), toQuat(m1), w1);
    vec3 rw = sdefR0 * w0 + sdefR1 * w1;
    vec3 c0 = sdefC + (sdefR0 - rw) * 0.5;
    vec3 c1 = sdefC + (sdefR1 - rw) * 0.5;
    p = rotate(q, position - sdefC) + (m0 * vec4(c0, 1.0)).xyz * w0 + (m1 * vec4(c1, 1.0)).xyz * w1;
    n = rotate(q, normal);
  } else if (extra.y == 4.0) {
    vec4 real = vec4(0.0);
    vec4 dual = vec4(0.0);
    vec4 first = vec4(0.0);
    for (int i = 0; i < 4; i++) {
      if (skinWeight[i] == 0.0) continue;
      mat4 m = boneMatrix(skinIndex[i]);
      vec4 q = toQuat(m);
      if (first == vec4(0.0)) first = q;
      float w = dot(first, q) < 0.0 ? -skinWeight[i] : skinWeight[i];
      real += w * q;
      dual += w * 0.5 * mulQuat(vec4(m[3].xyz, 0.0), q);
    }
    float size = max(length(real), 1e-6);
    real /= size;
    dual /= size;
    p = rotate(real, position) + 2.0 * (real.w * dual.xyz - dual.w * real.xyz + cross(real.xyz, dual.xyz));
    n = rotate(real, normal);
  } else {
    mat4 m = m0 * skinWeight.x + boneMatrix(skinIndex.y) * skinWeight.y;
    if (extra.y == 2.0) m += boneMatrix(skinIndex.z) * skinWeight.z + boneMatrix(skinIndex.w) * skinWeight.w;
    p = (m * vec4(position, 1.0)).xyz;
    n = mat3(m) * normal;
  }
  n = dot(n, n) > 1e-12 ? normalize(n) : vec3(0.0, 1.0, 0.0);
}
`;

const materialHeader = /* glsl */`
precision highp float;
precision highp int;
precision mediump sampler2D;
uniform vec4 m[11];
#define diffuse m[0]
#define specular m[1]
#define ambient m[2]
#define textureTint m[4]
#define textureAdd m[5]
#define sphereTint m[6]
#define sphereAdd m[7]
#define toonTint m[8]
#define toonAdd m[9]
#define hasTexture (m[10].x > 0.5)
#define sphereMode int(m[10].y)
#define hasToon (m[10].z > 0.5)
#define highlight m[10].w
uniform sampler2D map;
`;

export const meshVertex = skinning + /* glsl */`
in vec2 uv;
in vec4 uv1;
uniform vec3 cameraPosition;
uniform bool isOrthographic;
out vec2 vUv;
out vec2 vUv1;
out vec3 vNormal;
out vec3 vEye;
out vec2 vSphere;
void main() {
  vec3 p, n;
  skin(p, n);
  vUv = uv;
  vUv1 = uv1.xy;
  vNormal = n;
  vEye = isOrthographic ? vec3(modelViewMatrix[0].z, modelViewMatrix[1].z, modelViewMatrix[2].z) : cameraPosition * vec3(1.0, 1.0, -1.0) - p;
  vSphere = (mat3(modelViewMatrix) * n).xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

export const meshFragment = materialHeader + /* glsl */`
uniform sampler2D sphereMap;
uniform sampler2D toonMap;
uniform vec3 lightDirection;
uniform vec3 lightColor;
uniform vec3 accent;
uniform float highlightGain;
in vec2 vUv;
in vec2 vUv1;
in vec3 vNormal;
in vec3 vEye;
in vec2 vSphere;
out vec4 result;
void main() {
  vec3 n = normalize(vNormal);
  vec3 eye = normalize(vEye);
  float light = dot(n, -lightDirection);
  vec4 color = clamp(vec4(ambient.rgb + diffuse.rgb * lightColor, diffuse.a), 0.0, 1.0);
  if (hasTexture) {
    vec4 t = texture(map, vUv);
    t.rgb = mix(vec3(1.0), t.rgb * textureTint.rgb + textureAdd.rgb, clamp(textureTint.a + textureAdd.a, 0.0, 1.0));
    color *= t;
  }
  if (sphereMode > 0) {
    vec4 s = texture(sphereMap, sphereMode == 3 ? vUv1 : vSphere * vec2(0.5, -0.5) + 0.5);
    float base = sphereMode == 2 ? 0.0 : 1.0;
    s.rgb = mix(vec3(base), s.rgb * sphereTint.rgb + sphereAdd.rgb, clamp(sphereTint.a + sphereAdd.a, 0.0, 1.0));
    if (sphereMode == 2) color.rgb += s.rgb; else color.rgb *= s.rgb;
    color.a *= s.a;
  }
  if (hasToon) {
    vec3 t = texture(toonMap, vec2(0.5, 0.5 - light * 0.5)).rgb;
    color.rgb *= mix(vec3(1.0), t * toonTint.rgb + toonAdd.rgb, clamp(toonTint.a + toonAdd.a, 0.0, 1.0));
  }
  vec3 h = normalize(eye - lightDirection);
  color.rgb += pow(max(dot(h, n), 1e-4), max(specular.a, 0.0)) * specular.rgb * lightColor;
  if (color.a < 0.004) discard;
  float mark = highlight * highlightGain;
  if (mark > 0.0) {
    float rim = pow(1.0 - abs(dot(n, eye)), 2.0);
    color.rgb = mix(clamp(color.rgb, 0.0, 1.0), accent, mark * min(1.0, 0.28 + 0.9 * rim));
    color.a = mix(color.a, 1.0, mark * 0.4);
  }
  result = vec4(clamp(color.rgb, 0.0, 1.0), color.a);
}`;

/**
 * PMX Editor と同じく、法線の向きへ「距離の平方根」に比例して押し出す。画面での太さは距離の平方根に反比例し、
 * 寄ると太く、引くと細くなるが、モデルの大きさほどには変わらない。
 * 係数と画角は PMX Editor の画面写真から測った値。距離は、画面で同じ大きさに写る PMX Editor のカメラまでの距離に直すので、
 * 画角や投影のしかたが違っても、同じ大きさに写っていれば同じ太さになる。
 */
export const edgeVertex = skinning + /* glsl */`
uniform vec4 m[11];
const float thickness = 0.0042;
const float tanHalfFov = 0.2217; // 25度
void main() {
  vec3 p, n;
  skin(p, n);
  float depth = (projectionMatrix * modelViewMatrix * vec4(p, 1.0)).w;
  float distance = max(depth, 0.0) / (projectionMatrix[1][1] * tanHalfFov);
  p += n * m[2].w * extra.x * thickness * sqrt(distance);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

export const edgeFragment = /* glsl */`
precision highp float;
uniform vec4 m[11];
out vec4 result;
void main() {
  if (m[3].a < 0.004) discard;
  result = clamp(m[3], 0.0, 1.0);
}`;

export const pickVertex = skinning + /* glsl */`
in vec2 uv;
out vec2 vUv;
void main() {
  vec3 p, n;
  skin(p, n);
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

export const pickFragment = materialHeader + /* glsl */`
uniform float id;
in vec2 vUv;
out vec4 result;
void main() {
  float a = hasTexture ? diffuse.a * texture(map, vUv).a : diffuse.a;
  if (a < 0.1 && diffuse.a > 0.1) discard;
  result = vec4(mod(id, 256.0), mod(floor(id / 256.0), 256.0), floor(id / 65536.0), 255.0) / 255.0;
}`;

/** 面の上に描く線が面に埋もれないよう、深度だけを画面の数画素分だけ手前に寄せる */
const closer = /* glsl */`
vec4 closer(vec4 view) {
  vec4 at = projectionMatrix * view;
  vec4 front = projectionMatrix * (view + vec4(0.0, 0.0, 0.006 * at.w / projectionMatrix[1][1], 0.0));
  return vec4(at.xy, front.z / front.w * at.w, at.w);
}
`;

export const wireVertex = skinning + closer + /* glsl */`
void main() {
  vec3 p, n;
  skin(p, n);
  gl_Position = closer(modelViewMatrix * vec4(p, 1.0));
}`;

export const normalVertex = skinning + closer + /* glsl */`
in float end;
uniform vec2 resolution;
void main() {
  vec3 p, n;
  skin(p, n);
  vec4 root = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  float unit = projectionMatrix[1][1] * resolution.y * 0.5 / max(root.w, 1e-4);
  gl_Position = closer(modelViewMatrix * vec4(p + n * end * min(0.3, 24.0 / unit), 1.0));
}`;

export const flatFragment = /* glsl */`
precision highp float;
uniform vec4 color;
out vec4 result;
void main() { result = color; }`;

/** 剛体とジョイントの表示。fixedPixels > 0 なら画面上の大きさをほぼ一定にする。 */
export const solidVertex = /* glsl */`
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec2 resolution;
uniform float fixedPixels;
uniform float bias;
uniform float whiten; // 選択中の色を白に寄せる割合
in vec3 position;
in vec3 normal;
in float cap;  // カプセルの両端を上下へ動かす向き
in vec3 tint;
in vec4 row0;
in vec4 row1;
in vec4 row2;
in vec4 row3;
in vec4 size;  // xyz: 形状の倍率, w: 円柱部分の高さの半分
in vec4 color; // a: 選択中なら1
out vec3 vNormal;
out vec4 vColor;
void main() {
  mat4 instance = mat4(row0, row1, row2, row3);
  vec3 local = position * size.xyz + vec3(0.0, cap * size.w, 0.0);
  if (fixedPixels > 0.0) {
    float w = (projectionMatrix * modelViewMatrix * vec4(row3.xyz, 1.0)).w;
    float unit = projectionMatrix[1][1] * resolution.y * 0.5 / max(w, 1e-4);
    local *= min(fixedPixels / unit, 0.25) * (1.0 + 0.5 * color.a);
  }
  vNormal = mat3(modelViewMatrix) * mat3(instance) * normal;
  vColor = vec4(dot(tint, vec3(1.0)) > 0.0 ? tint : mix(color.rgb, vec3(1.0), whiten * color.a), color.a);
  gl_Position = projectionMatrix * modelViewMatrix * instance * vec4(local, 1.0);
  gl_Position.z -= bias * gl_Position.w;
}`;

export const solidFragment = /* glsl */`
precision highp float;
uniform vec2 alpha; // 通常, 選択中
uniform float shade;
in vec3 vNormal;
in vec4 vColor;
out vec4 result;
void main() {
  float light = shade > 0.0 ? mix(0.62, 1.08, normalize(vNormal).z * 0.5 + normalize(vNormal).y * 0.3 + 0.3) : 1.0;
  result = vec4(vColor.rgb * light, mix(alpha.x, alpha.y, vColor.a));
}`;

export const boneVertex = /* glsl */`
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec2 resolution;
uniform float pixelRatio;
in vec3 position; // x, y: 円の中の位置 または 三角形の左右と先, z: 0 三角形 / 1 円
in vec3 head;
in vec3 tail;
in vec4 color;  // a: 不透明度
in float mark;  // 選択中なら1
out vec2 vPoint;
out vec4 vColor;
flat out vec2 vKind;
void main() {
  vec4 a = projectionMatrix * modelViewMatrix * vec4(head, 1.0);
  vec4 b = projectionMatrix * modelViewMatrix * vec4(tail, 1.0);
  vColor = color;
  vKind = vec2(position.z, mark);
  vPoint = position.xy;
  if (a.w < 0.001 || (position.z < 0.5 && b.w < 0.001)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float unit = projectionMatrix[1][1] * resolution.y * 0.5 / a.w;
  float radius = clamp(unit * 0.14, 2.2 * pixelRatio, 6.0 * pixelRatio) * (1.0 + 0.35 * mark);
  vec4 at = a;
  vec2 offset;
  if (position.z > 0.5) {
    offset = position.xy * (radius + pixelRatio);
    vPoint = position.xy * (radius + pixelRatio) / radius;
  } else {
    vec2 along = (b.xy / b.w - a.xy / a.w) * resolution;
    float size = length(along);
    along = size > 1e-3 ? along / size : vec2(0.0);
    if (size < radius) along = vec2(0.0);
    if (position.y > 0.5) at = b;
    offset = vec2(-along.y, along.x) * position.x * radius * 0.8;
  }
  gl_Position = at + vec4(offset * 2.0 / resolution * at.w, 0.0, 0.0);
  gl_Position.z = 0.0;
}`;

export const boneFragment = /* glsl */`
precision highp float;
uniform vec3 halo;
in vec2 vPoint;
in vec4 vColor;
flat in vec2 vKind;
out vec4 result;
void main() {
  if (vKind.x < 0.5) {
    result = vec4(vColor.rgb, vColor.a * mix(0.5, 0.85, vKind.y));
    return;
  }
  float d = length(vPoint);
  float w = fwidth(d);
  float disc = 1.0 - smoothstep(1.0 - w, 1.0 + w, d);
  float ring = smoothstep(0.62 - w, 0.62 + w, d);
  float dot_ = 1.0 - smoothstep(0.34 - w, 0.34 + w, d);
  vec3 c = mix(halo, vColor.rgb, max(ring, dot_));
  if (vKind.y > 0.5) c = mix(vColor.rgb, vec3(1.0), dot_);
  result = vec4(c, disc * vColor.a);
}`;

export const backdropVertex = /* glsl */`
precision highp float;
in vec3 position;
out float vHeight;
void main() { vHeight = position.y * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }`;

export const backdropFragment = /* glsl */`
precision highp float;
uniform vec3 top;
uniform vec3 bottom;
in float vHeight;
out vec4 result;
void main() {
  // 緩やかな階調が縞にならないよう、ごく弱い雑音を足す（Jorge Jimenez の interleaved gradient noise）
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  result = vec4(mix(bottom, top, vHeight) + noise / 255.0, 1.0);
}`;

export const gridVertex = /* glsl */`
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float extent;
in vec3 position;
out vec2 vPlane;
void main() {
  vPlane = position.xz * extent;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position * extent, 1.0);
  // いちばん奥に描くので深度は使わない。モデルに合わせて詰めた範囲の外でも切れないようにする
  gl_Position.z = 0.0;
}`;

export const gridFragment = /* glsl */`
precision highp float;
uniform vec4 color;
uniform float extent;
uniform float unit;
in vec2 vPlane;
out vec4 result;
float lines(vec2 p, float step_) {
  vec2 q = p / step_;
  vec2 w = fwidth(q);
  vec2 d = abs(fract(q - 0.5) - 0.5) / w;
  vec2 a = (1.0 - min(d, 1.0)) * (1.0 - smoothstep(0.15, 0.6, w));
  return max(a.x, a.y);
}
void main() {
  float a = 0.0;
  // 大きなモデルでは、寄るにつれて細かい目盛りも見せる
  for (float s = unit; s >= min(unit, 0.9); s *= 0.1) a = max(a, max(lines(vPlane, s) * 0.35, lines(vPlane, s * 5.0)));
  vec3 c = color.rgb;
  vec2 axis = 1.0 - min(abs(vPlane) / fwidth(vPlane) / 1.4, 1.0);
  c = mix(c, vec3(0.93, 0.36, 0.4), axis.y);
  c = mix(c, vec3(0.36, 0.56, 0.96), axis.x);
  a = max(a * color.a, max(axis.x, axis.y) * 0.75);
  a *= 1.0 - smoothstep(0.35, 1.0, length(vPlane) / extent);
  result = vec4(c, a);
}`;
