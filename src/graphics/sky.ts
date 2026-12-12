import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { clamp, lerp, mulberry32, smoothstep } from '../core/noise';

export interface SkyUpdateResult {
  sunDirection: THREE.Vector3;
  sunColor: THREE.Color;
  ambientColor: THREE.Color;
  fogColor: THREE.Color;
  isNightFactor: number;
}

function createMoonTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D context for moon texture');
  }

  const grad = ctx.createRadialGradient(
    size * 0.44,
    size * 0.42,
    size * 0.05,
    size * 0.5,
    size * 0.5,
    size * 0.5,
  );
  grad.addColorStop(0, '#f8fbff');
  grad.addColorStop(0.65, '#dfe8f5');
  grad.addColorStop(0.92, '#bac7dc');
  grad.addColorStop(1, '#98a8c4');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.5, size * 0.49, 0, Math.PI * 2);
  ctx.fill();

  const rand = mulberry32(907);
  // Subtle lunar maria patches
  for (let i = 0; i < 18; i++) {
    const a = rand() * Math.PI * 2;
    const d = rand() * size * 0.34;
    const cx = size * 0.5 + Math.cos(a) * d;
    const cy = size * 0.5 + Math.sin(a) * d;
    const r = 12 + rand() * 26;
    ctx.fillStyle = `rgba(128, 144, 170, ${0.12 + rand() * 0.14})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, r, r * (0.65 + rand() * 0.5), rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp small craters
  for (let i = 0; i < 28; i++) {
    const a = rand() * Math.PI * 2;
    const d = rand() * size * 0.4;
    const cx = size * 0.5 + Math.cos(a) * d;
    const cy = size * 0.5 + Math.sin(a) * d;
    const r = 3 + rand() * 8;
    ctx.fillStyle = 'rgba(110, 125, 150, 0.22)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createMoonHaloTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D context for moon halo texture');
  }

  const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.08, size * 0.5, size * 0.5, size * 0.5);
  grad.addColorStop(0, 'rgba(220, 236, 255, 0.72)');
  grad.addColorStop(0.28, 'rgba(175, 206, 255, 0.34)');
  grad.addColorStop(0.65, 'rgba(130, 170, 240, 0.09)');
  grad.addColorStop(1, 'rgba(110, 150, 225, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const NIGHT_DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const NIGHT_DOME_FRAG = /* glsl */ `
uniform float uNightOpacity;
uniform float uTime;
uniform float uTrip;
varying vec3 vDir;

void main() {
  float h = clamp(vDir.y, -0.2, 1.0);
  vec3 zenith = vec3(0.015, 0.032, 0.085);
  vec3 mid = vec3(0.032, 0.062, 0.145);
  vec3 horizon = vec3(0.055, 0.095, 0.195);

  vec3 col = mix(horizon, mid, smoothstep(-0.05, 0.25, h));
  col = mix(col, zenith, smoothstep(0.22, 0.85, h));

  // Faint Milky Way band diagonal across the sky
  float bandCoord = dot(vDir, normalize(vec3(0.45, 0.55, -0.70)));
  float band = exp(-bandCoord * bandCoord * 14.0) * smoothstep(0.02, 0.45, h);
  float bandPatch = 0.65 + 0.35 * sin(vDir.x * 9.0 + vDir.z * 7.0) * cos(vDir.y * 11.0 - vDir.x * 5.0);
  col += vec3(0.04, 0.055, 0.095) * band * bandPatch;

  if (uTrip > 0.001) {
    float swirl = 0.5 + 0.5 * sin(vDir.x * 6.0 + vDir.z * 5.0 + uTime * 0.9);
    vec3 tripCol = mix(vec3(0.08, 0.02, 0.16), vec3(0.02, 0.14, 0.18), swirl);
    col += tripCol * (uTrip * 0.45);
  }

  gl_FragColor = vec4(col, clamp(uNightOpacity, 0.0, 1.0));
}
`;

const STAR_VERT = /* glsl */ `
attribute float aSize;
attribute float aPhase;
attribute vec3 aColor;
uniform float uTime;
uniform float uTrip;
varying vec3 vColor;
varying float vTwinkle;

void main() {
  vColor = aColor;
  float speed = 1.6 + mod(aPhase, 2.3);
  vTwinkle = 0.62 + 0.38 * sin(uTime * speed + aPhase * 12.0);
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  float tripScale = 1.0 + uTrip * (0.45 + 0.35 * sin(uTime * 3.0 + aPhase * 9.0));
  gl_PointSize = aSize * tripScale * (260.0 / max(1.0, -mvPos.z));
  gl_Position = projectionMatrix * mvPos;
}
`;

const STAR_FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uTrip;
uniform float uTime;
varying vec3 vColor;
varying float vTwinkle;

void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d) * 2.0;
  if (r > 1.0) discard;
  float core = pow(max(0.0, 1.0 - r), 2.1);
  vec3 col = vColor;
  if (uTrip > 0.001) {
    vec3 prism = 0.5 + 0.5 * cos(uTime * 2.2 + vec3(0.0, 2.1, 4.2) + vColor.rb * 6.0);
    col = mix(col, prism * 1.35, uTrip * 0.65);
  }
  gl_FragColor = vec4(col, core * vTwinkle * uOpacity);
}
`;

const AURORA_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const AURORA_FRAG = /* glsl */ `
uniform float uTime;
uniform float uOpacity;
uniform float uTrip;
varying vec3 vDir;

void main() {
  float elev = vDir.y;
  float bandMask = smoothstep(0.08, 0.32, elev) * (1.0 - smoothstep(0.55, 0.90, elev));
  if (bandMask <= 0.001 || uOpacity <= 0.001) {
    discard;
  }

  float az = atan(vDir.z, vDir.x);
  float w1 = sin(az * 3.0 + uTime * 0.28 + sin(az * 5.0 - uTime * 0.19) * 1.4);
  float w2 = cos(az * 6.0 - uTime * 0.36 + cos(elev * 9.0 + uTime * 0.42) * 1.1);
  float curtain = pow(clamp(0.5 + 0.5 * (w1 * 0.62 + w2 * 0.38), 0.0, 1.0), 2.4);

  // Vertical rays
  float rays = 0.65 + 0.35 * sin(az * 24.0 + uTime * 0.75 + w1 * 3.0);
  float intensity = bandMask * curtain * rays;

  vec3 emerald = vec3(0.14, 0.92, 0.58);
  vec3 cyan = vec3(0.16, 0.74, 0.98);
  vec3 violet = vec3(0.68, 0.25, 0.96);

  vec3 col = mix(emerald, cyan, smoothstep(0.18, 0.48, elev));
  col = mix(col, violet, smoothstep(0.42, 0.78, elev) * (0.45 + 0.55 * uTrip));

  if (uTrip > 0.001) {
    vec3 neon = 0.5 + 0.5 * cos(uTime * 1.4 + az * 2.0 + vec3(0.0, 2.094, 4.188));
    col = mix(col, neon * 1.35, uTrip * 0.58);
  }

  gl_FragColor = vec4(col, clamp(intensity * uOpacity, 0.0, 0.85));
}
`;

export class IslandSky {
  private readonly scene: THREE.Scene;
  private readonly sky: Sky;
  private readonly nightDome: THREE.Mesh;
  private readonly nightDomeMat: THREE.ShaderMaterial;
  private readonly stars: THREE.Points;
  private readonly starsMat: THREE.ShaderMaterial;
  private readonly auroraDome: THREE.Mesh;
  private readonly auroraMat: THREE.ShaderMaterial;
  private readonly moonGroup: THREE.Group;
  private readonly moonMat: THREE.MeshBasicMaterial;
  private readonly moonHaloMat: THREE.SpriteMaterial;
  private readonly moonTexture: THREE.CanvasTexture;
  private readonly moonHaloTexture: THREE.CanvasTexture;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly moonLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly fog: THREE.FogExp2;

  private readonly sunDir = new THREE.Vector3(0.4, 0.75, 0.3);
  private readonly moonDir = new THREE.Vector3(-0.4, 0.6, -0.2);
  private readonly sunColor = new THREE.Color(0xfff4de);
  private readonly ambientColor = new THREE.Color(0x8bb6e0);
  private readonly fogColor = new THREE.Color(0x9bcbe8);

  // Scratch colors to avoid per-frame allocations
  private readonly cDaySun = new THREE.Color(0xfff6e5);
  private readonly cGoldenSun = new THREE.Color(0xff8e42);
  private readonly cNightSun = new THREE.Color(0x3a4870);
  private readonly cDaySky = new THREE.Color(0x88c4f4);
  private readonly cGoldenSky = new THREE.Color(0xd87c5a);
  private readonly cNightSky = new THREE.Color(0x1b2c52);
  private readonly cDayGround = new THREE.Color(0x6c6548);
  private readonly cNightGround = new THREE.Color(0x0c1322);
  private readonly cDayFog = new THREE.Color(0xa2d2ec);
  private readonly cGoldenFog = new THREE.Color(0xd98a5f);
  private readonly cNightFog = new THREE.Color(0x0d182e);
  private readonly cTripTint = new THREE.Color();

  constructor(scene: THREE.Scene, mobileQuality = false) {
    this.scene = scene;

    // 1. Preetham atmospheric Sky
    this.sky = new Sky();
    this.sky.scale.setScalar(4500);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    const skyMat = this.sky.material;
    skyMat.uniforms['turbidity'].value = 2.6;
    skyMat.uniforms['rayleigh'].value = 1.45;
    skyMat.uniforms['mieCoefficient'].value = 0.0045;
    skyMat.uniforms['mieDirectionalG'].value = 0.82;
    this.scene.add(this.sky);

    // 2. Night Sky Dome
    const domeGeo = new THREE.SphereGeometry(420, 32, 24);
    this.nightDomeMat = new THREE.ShaderMaterial({
      uniforms: {
        uNightOpacity: { value: 0 },
        uTime: { value: 0 },
        uTrip: { value: 0 },
      },
      vertexShader: NIGHT_DOME_VERT,
      fragmentShader: NIGHT_DOME_FRAG,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
    });
    this.nightDome = new THREE.Mesh(domeGeo, this.nightDomeMat);
    this.nightDome.frustumCulled = false;
    this.nightDome.renderOrder = -8;
    this.scene.add(this.nightDome);

    // 3. ~1,400 Twinkling Stars
    const starCount = 1400;
    const starPositions = new Float32Array(starCount * 3);
    const starSizes = new Float32Array(starCount);
    const starPhases = new Float32Array(starCount);
    const starColors = new Float32Array(starCount * 3);
    const rand = mulberry32(1337);
    const radius = 395;

    for (let i = 0; i < starCount; i++) {
      const u = rand();
      const v = rand();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(lerp(0.02, 1.0, v));
      const sinPhi = Math.sin(phi);

      starPositions[i * 3] = radius * sinPhi * Math.cos(theta);
      starPositions[i * 3 + 1] = radius * Math.cos(phi);
      starPositions[i * 3 + 2] = radius * sinPhi * Math.sin(theta);

      starSizes[i] = 1.4 + Math.pow(rand(), 2.2) * 3.8;
      starPhases[i] = rand() * 10.0;

      // Subtle stellar temperature palette (blue-white to warm gold)
      const temp = rand();
      if (temp < 0.25) {
        starColors[i * 3] = 0.78;
        starColors[i * 3 + 1] = 0.88;
        starColors[i * 3 + 2] = 1.0;
      } else if (temp < 0.75) {
        starColors[i * 3] = 0.96;
        starColors[i * 3 + 1] = 0.97;
        starColors[i * 3 + 2] = 1.0;
      } else {
        starColors[i * 3] = 1.0;
        starColors[i * 3 + 1] = 0.88;
        starColors[i * 3 + 2] = 0.72;
      }
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSizes, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhases, 1));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(starColors, 3));

    this.starsMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uTrip: { value: 0 },
      },
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.stars = new THREE.Points(starGeo, this.starsMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -7;
    this.scene.add(this.stars);

    // 4. Translucent Aurora Ribbons Dome
    const auroraGeo = new THREE.SphereGeometry(375, 40, 20);
    this.auroraMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uTrip: { value: 0 },
      },
      vertexShader: AURORA_VERT,
      fragmentShader: AURORA_FRAG,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.auroraDome = new THREE.Mesh(auroraGeo, this.auroraMat);
    this.auroraDome.frustumCulled = false;
    this.auroraDome.renderOrder = -6;
    this.scene.add(this.auroraDome);

    // 5. Moon Disc + Halo
    this.moonTexture = createMoonTexture();
    this.moonHaloTexture = createMoonHaloTexture();
    this.moonGroup = new THREE.Group();
    this.moonGroup.renderOrder = -5;

    this.moonMat = new THREE.MeshBasicMaterial({
      map: this.moonTexture,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    const moonDisc = new THREE.Mesh(new THREE.CircleGeometry(13.5, 32), this.moonMat);
    this.moonGroup.add(moonDisc);

    this.moonHaloMat = new THREE.SpriteMaterial({
      map: this.moonHaloTexture,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    const moonHalo = new THREE.Sprite(this.moonHaloMat);
    moonHalo.scale.set(76, 76, 1);
    moonHalo.position.z = -0.5;
    this.moonGroup.add(moonHalo);
    this.scene.add(this.moonGroup);

    const sunShadowSize = mobileQuality ? 1024 : 2048;

    // 6. Sun DirectionalLight
    this.sunLight = new THREE.DirectionalLight(0xfff4de, 2.3);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(sunShadowSize, sunShadowSize);
    this.sunLight.shadow.camera.left = -75;
    this.sunLight.shadow.camera.right = 75;
    this.sunLight.shadow.camera.top = 75;
    this.sunLight.shadow.camera.bottom = -75;
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 260;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.035;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // 7. Moon DirectionalLight (cool silver night shadows)
    this.moonLight = new THREE.DirectionalLight(0x8db6e8, 0);
    this.moonLight.castShadow = false;
    this.moonLight.shadow.mapSize.set(1024, 1024);
    this.moonLight.shadow.camera.left = -75;
    this.moonLight.shadow.camera.right = 75;
    this.moonLight.shadow.camera.top = 75;
    this.moonLight.shadow.camera.bottom = -75;
    this.moonLight.shadow.camera.near = 1;
    this.moonLight.shadow.camera.far = 260;
    this.moonLight.shadow.bias = -0.0004;
    this.moonLight.shadow.normalBias = 0.035;
    this.scene.add(this.moonLight);
    this.scene.add(this.moonLight.target);

    // 8. Hemisphere ambient fill
    this.hemiLight = new THREE.HemisphereLight(0x88c4f4, 0x6c6548, 0.72);
    this.scene.add(this.hemiLight);

    // 9. Dynamic exponential fog
    this.fog = new THREE.FogExp2(0xa2d2ec, 0.0032);
    this.scene.fog = this.fog;
  }

  update(timeOfDay: number, tripIntensity: number, elapsedTime: number): SkyUpdateResult {
    const trip = clamp(tripIntensity, 0, 1);
    const wrappedTime = ((timeOfDay % 24) + 24) % 24;

    // 06:00 sunrise (+X), 12:00 solar noon, 18:00 sunset (-X)
    const dayAngle = ((wrappedTime - 6.0) / 24.0) * Math.PI * 2;
    const tilt = 0.36;
    this.sunDir
      .set(
        Math.cos(dayAngle),
        Math.sin(dayAngle) * Math.cos(tilt),
        Math.sin(dayAngle) * Math.sin(tilt),
      )
      .normalize();

    this.moonDir
      .set(-this.sunDir.x, -this.sunDir.y, -this.sunDir.z * 0.55 + 0.24)
      .normalize();

    const sunElev = this.sunDir.y;
    const moonElev = this.moonDir.y;

    const isNightFactor = smoothstep(0.16, -0.14, sunElev);
    const goldenFactor = clamp(1 - Math.abs(sunElev - 0.04) / 0.24, 0, 1) * (1 - smoothstep(0.02, -0.16, sunElev));
    const dayFactor = smoothstep(-0.02, 0.26, sunElev);

    // Update Preetham sky uniforms
    const skyUniforms = this.sky.material.uniforms;
    skyUniforms['sunPosition'].value.copy(this.sunDir);
    skyUniforms['turbidity'].value = lerp(2.2, 6.2, goldenFactor);
    skyUniforms['rayleigh'].value = lerp(1.35, 3.1, goldenFactor);
    skyUniforms['mieCoefficient'].value = lerp(0.004, 0.011, goldenFactor);

    // Sun color & intensity
    this.sunColor.copy(this.cDaySun).lerp(this.cGoldenSun, goldenFactor);
    if (sunElev < 0) {
      this.sunColor.lerp(this.cNightSun, smoothstep(0, -0.18, sunElev));
    }
    const sunIntensity = smoothstep(-0.04, 0.22, sunElev) * lerp(2.5, 1.35, goldenFactor);
    this.sunLight.position.copy(this.sunDir).multiplyScalar(120);
    this.sunLight.color.copy(this.sunColor);
    this.sunLight.intensity = sunIntensity;
    this.sunLight.castShadow = sunIntensity > 0.05;

    // Moon light & moon mesh
    const moonVisible = smoothstep(-0.05, 0.14, moonElev) * isNightFactor;
    const moonIntensity = moonVisible * 0.42;
    this.moonLight.position.copy(this.moonDir).multiplyScalar(120);
    this.moonLight.intensity = moonIntensity;
    this.moonLight.castShadow = !this.sunLight.castShadow && moonIntensity > 0.04;

    this.moonGroup.position.copy(this.moonDir).multiplyScalar(360);
    this.moonGroup.lookAt(0, 0, 0);
    this.moonGroup.visible = moonVisible > 0.01;
    this.moonMat.opacity = moonVisible * 0.96;
    this.moonHaloMat.opacity = moonVisible * 0.52;

    // Night dome, stars, and aurora
    const nightDomeAlpha = smoothstep(0.08, -0.15, sunElev);
    this.nightDome.visible = nightDomeAlpha > 0.005;
    this.nightDomeMat.uniforms['uNightOpacity'].value = nightDomeAlpha;
    this.nightDomeMat.uniforms['uTime'].value = elapsedTime;
    this.nightDomeMat.uniforms['uTrip'].value = trip;

    const starAlpha = smoothstep(0.02, -0.18, sunElev);
    this.stars.visible = starAlpha > 0.005 || trip > 0.25;
    this.starsMat.uniforms['uTime'].value = elapsedTime;
    this.starsMat.uniforms['uOpacity'].value = Math.max(starAlpha, trip * 0.45);
    this.starsMat.uniforms['uTrip'].value = trip;

    const auroraAlpha = Math.max(nightDomeAlpha * 0.2, trip * (0.55 + 0.35 * nightDomeAlpha));
    this.auroraDome.visible = auroraAlpha > 0.01;
    this.auroraMat.uniforms['uTime'].value = elapsedTime;
    this.auroraMat.uniforms['uOpacity'].value = auroraAlpha;
    this.auroraMat.uniforms['uTrip'].value = trip;

    // Hemisphere ambient lighting
    this.ambientColor
      .copy(this.cNightSky)
      .lerp(this.cDaySky, dayFactor)
      .lerp(this.cGoldenSky, goldenFactor * 0.72);
    const groundCol = this.cNightGround.clone().lerp(this.cDayGround, dayFactor);
    this.hemiLight.color.copy(this.ambientColor);
    this.hemiLight.groundColor.copy(groundCol);
    this.hemiLight.intensity = lerp(0.32, 0.78, dayFactor) + goldenFactor * 0.1;

    // Exponential fog
    this.fogColor
      .copy(this.cNightFog)
      .lerp(this.cDayFog, dayFactor)
      .lerp(this.cGoldenFog, goldenFactor * 0.8);

    if (trip > 0.001) {
      const hue = ((elapsedTime * 0.045) % 1 + 1) % 1;
      this.cTripTint.setHSL(hue, 0.55, lerp(0.45, 0.22, isNightFactor));
      this.fogColor.lerp(this.cTripTint, trip * 0.28);
      this.ambientColor.lerp(this.cTripTint, trip * 0.2);
    }

    this.fog.color.copy(this.fogColor);
    this.fog.density = lerp(0.006, 0.0031, dayFactor) + goldenFactor * 0.0012 + trip * 0.0008;

    return {
      sunDirection: this.sunDir.clone(),
      sunColor: this.sunColor.clone(),
      ambientColor: this.ambientColor.clone(),
      fogColor: this.fogColor.clone(),
      isNightFactor,
    };
  }

  dispose(): void {
    this.scene.remove(
      this.sky,
      this.nightDome,
      this.stars,
      this.auroraDome,
      this.moonGroup,
      this.sunLight,
      this.sunLight.target,
      this.moonLight,
      this.moonLight.target,
      this.hemiLight,
    );
    this.scene.fog = null;

    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.nightDome.geometry.dispose();
    this.nightDomeMat.dispose();
    this.stars.geometry.dispose();
    this.starsMat.dispose();
    this.auroraDome.geometry.dispose();
    this.auroraMat.dispose();

    for (const child of this.moonGroup.children) {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
      }
    }
    this.moonMat.dispose();
    this.moonHaloMat.dispose();
    this.moonTexture.dispose();
    this.moonHaloTexture.dispose();
  }
}
