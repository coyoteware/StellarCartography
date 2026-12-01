// The system map's sky: the Milky Way as seen from a band of places in the
// galaxy (sky-bands.ts), drawn at infinity behind the orrery.
//
// Each band's sky is a model galaxy, not Elite's own: an exponential disc
// with two spiral arms, a warm bulge, a thin dust lane. It's ray-marched from
// the band's observer into a cube map, one face per frame so opening the map
// never stalls, and only the two most recent bands are kept. Point stars
// aren't in the cube map: they're added per pixel from a hash of the view
// direction, so they stay sharp at any zoom and cost nothing to store.
//
// The model's core lies along −x from its observer; the sky is turned about
// the vertical so that faces the system's real bearing to the core. It's
// drawn first, rotation only, pushed to the far plane, so it doesn't move as
// the camera pans or zooms and never clips whatever the near and far planes.

import * as THREE from "three";
import { BAND_RADII_KLY, bandKey, observerFor, type SkyBand } from "../sky-bands";
import { srgb } from "./poi";

/** Cube face size: the glow is smooth, so this is plenty. */
const FACE_SIZE = 256;
/** Bands' skies kept at once. */
const MAX_CACHED = 2;
const MODEL_CORE = new THREE.Vector3(-1, 0, 0);

const glowVertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
  }
`;

// The model, in kly, from the observer at uObserver: emission from the disc
// and bulge, absorbed by the dust in front of it.
const glowFragment = /* glsl */ `
  uniform vec3 uObserver;
  varying vec3 vDir;
  const int STEPS = 200;
  const float REACH = 140.0;
  void main() {
    vec3 d = normalize(vDir);
    vec3 col = vec3(0.0);
    float T = 1.0;
    float prev = 0.0;
    for (int i = 1; i <= STEPS; i++) {
      float s = float(i) / float(STEPS);
      float t = REACH * s * s;
      float dt = t - prev;
      prev = t;
      vec3 p = uObserver + d * t;
      float r = length(p.xz);
      float th = atan(p.z, p.x);
      float arms = 1.0 + 0.65 * cos(2.0 * (th - log(max(r, 0.6)) / tan(0.22)));
      float sech = 1.0 / cosh(p.y / 0.85);
      float disc = exp(-r / 11.0) * sech * sech * arms;
      float bulge = 5.5 * exp(-length(vec3(p.x, p.y * 1.7, p.z)) / 1.4);
      float sd = 1.0 / cosh(p.y / 0.22);
      float dust = 1.6 * exp(-r / 10.0) * sd * sd * (0.4 + 0.6 * arms) * step(1.2, r);
      col += T * (vec3(0.72, 0.80, 1.0) * disc + vec3(1.0, 0.74, 0.46) * bulge) * dt;
      T *= exp(-dust * dt);
    }
    gl_FragColor = vec4((1.0 - exp(-col * 0.5)) * 0.55, 1.0);
  }
`;

// Rotation only, at the far plane.
const skyVertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    vec3 world = mat3(modelMatrix) * position;
    vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * world, 1.0);
    gl_Position = clip.xyww * vec4(1.0, 1.0, 0.99999, 1.0);
  }
`;

const skyFragment = /* glsl */ `
  uniform samplerCube uGlow;
  uniform float uReady;
  uniform float uRadius;
  uniform vec3 uFloor;
  varying vec3 vDir;
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  void main() {
    vec3 d = normalize(vDir);
    vec3 col = uReady > 0.5 ? textureCube(uGlow, d).rgb : vec3(0.0);
    // Point stars: more of them toward the core and where the glow is bright.
    vec3 cell = floor(d * 520.0);
    float dens = clamp(0.0025 + 0.03 * exp(-uRadius / 14.0) + 0.02 * (col.r + col.g + col.b), 0.0, 0.08);
    if (uReady > 0.5 && hash(cell) > 1.0 - dens) {
      float b = pow(hash(cell + 7.0), 6.0);
      col += vec3(0.8, 0.85, 1.0) * (0.18 + 0.9 * b);
    }
    gl_FragColor = vec4(col + uFloor, 1.0);
  }
`;

interface Entry {
  target: THREE.WebGLCubeRenderTarget;
  /** Faces rendered so far (6 when done). */
  faces: number;
  radius: number;
  observer: THREE.Vector3;
}

export class SystemSky {
  readonly object: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly glowScene = new THREE.Scene();
  private readonly glowMaterial: THREE.ShaderMaterial;
  private readonly cubeCamera: THREE.CubeCamera;
  /** Least recently used first. */
  private readonly cache = new Map<string, Entry>();
  private current: string | null = null;
  private coordinatesSet = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly hdr: boolean,
  ) {
    this.glowMaterial = new THREE.ShaderMaterial({
      vertexShader: glowVertex,
      fragmentShader: glowFragment,
      uniforms: { uObserver: { value: new THREE.Vector3() } },
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
    });
    this.glowScene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), this.glowMaterial));
    // The target is swapped per band; this one only gives the camera a shape.
    this.cubeCamera = new THREE.CubeCamera(0.1, 10, new THREE.WebGLCubeRenderTarget(1));

    this.material = new THREE.ShaderMaterial({
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      uniforms: {
        uGlow: { value: null },
        uReady: { value: 0 },
        uRadius: { value: BAND_RADII_KLY[3] },
        uFloor: { value: srgb("#03040a") },
      },
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
    });
    this.object = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), this.material);
    this.object.frustumCulled = false;
    this.object.renderOrder = -10;
    this.object.visible = false;
  }

  /** Shows `band`'s sky, its core turned toward `core` (a unit horizontal vector). */
  set(band: SkyBand, core: THREE.Vector3): void {
    const key = bandKey(band);
    let entry = this.cache.get(key);
    if (entry) {
      // Most recently used goes last.
      this.cache.delete(key);
    } else {
      const { r, y } = observerFor(band);
      entry = {
        target: new THREE.WebGLCubeRenderTarget(FACE_SIZE, {
          type: this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
          generateMipmaps: false,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
        }),
        faces: 0,
        radius: r,
        observer: new THREE.Vector3(r, y, 0),
      };
    }
    this.cache.set(key, entry);
    while (this.cache.size > MAX_CACHED) {
      const [oldest, old] = this.cache.entries().next().value as [string, Entry];
      old.target.dispose();
      this.cache.delete(oldest);
    }
    this.current = key;
    this.material.uniforms.uGlow.value = entry.target.texture;
    this.material.uniforms.uRadius.value = entry.radius;
    this.material.uniforms.uReady.value = entry.faces >= 6 ? 1 : 0;
    // Turn the model's core direction onto the bearing.
    const flat = new THREE.Vector3(core.x, 0, core.z);
    if (flat.lengthSq() < 1e-12) flat.set(0, 0, -1);
    flat.normalize();
    this.object.quaternion.setFromUnitVectors(MODEL_CORE, flat);
    this.object.visible = true;
  }

  /** Hides the sky; any rendering under way stops until the next `set`. */
  clear(): void {
    this.current = null;
    this.object.visible = false;
  }

  /** Per frame: renders at most one face of the current band. True if it drew one. */
  step(): boolean {
    const entry = this.current ? this.cache.get(this.current) : undefined;
    if (!entry || entry.faces >= 6) return false;
    const r = this.renderer;
    if (!this.coordinatesSet || this.cubeCamera.coordinateSystem !== r.coordinateSystem) {
      this.cubeCamera.coordinateSystem = r.coordinateSystem;
      this.cubeCamera.updateCoordinateSystem();
      this.cubeCamera.updateMatrixWorld();
      this.coordinatesSet = true;
    }
    this.glowMaterial.uniforms.uObserver.value.copy(entry.observer);
    const previous = r.getRenderTarget();
    const autoClear = r.autoClear;
    r.autoClear = true;
    r.setRenderTarget(entry.target, entry.faces);
    r.render(this.glowScene, this.cubeCamera.children[entry.faces] as THREE.Camera);
    r.setRenderTarget(previous);
    r.autoClear = autoClear;
    entry.faces++;
    if (entry.faces >= 6) this.material.uniforms.uReady.value = 1;
    return true;
  }

  get ready(): boolean {
    const entry = this.current ? this.cache.get(this.current) : undefined;
    return !!entry && entry.faces >= 6;
  }

  cachedKeys(): string[] {
    return [...this.cache.keys()];
  }
}
