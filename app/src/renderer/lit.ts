// A lit surface for planets and moons: diffuse light from one direction
// over an ambient floor, in linear light, so a fully lit point shows the
// colour exactly as an unlit MeshBasicMaterial would.

import * as THREE from "three";

/** The share of light the side turned away still gets, so it stays visible. */
export const AMBIENT = 0.1;

const vertexShader = /* glsl */ `
  varying vec3 vNormal;
  void main() {
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColour;
  uniform vec3 uLight;
  uniform float uAmbient;
  varying vec3 vNormal;
  void main() {
    float d = max(dot(normalize(vNormal), uLight), 0.0);
    gl_FragColor = vec4(uColour * (uAmbient + (1.0 - uAmbient) * d), 1.0);
    #include <colorspace_fragment>
  }
`;

/**
 * `colour` lit from `uLight` (a unit vector toward the light, world space;
 * set it after creating). Depth writes follow `depthTest`.
 */
export function litMaterial(colour: string, depthTest: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uColour: { value: new THREE.Color(colour) },
      uLight: { value: new THREE.Vector3(0, 0, 1) },
      uAmbient: { value: AMBIENT },
    },
    depthTest,
    depthWrite: depthTest,
  });
}
