// Stylized miniature-diorama Three.js renderer, procedural HDRI IBL & silky 16-tap Vogel soft shadows.
import * as THREE from 'three';

let softShadowChunkPatched = false;
function patchSoftShadowShader() {
  if (softShadowChunkPatched) return;
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  if (!chunk) return;
  const re = /shadow\s*=\s*\(\s*texture\s*\(\s*shadowMap[\s\S]*?vogelDiskSample\s*\(\s*4\s*,\s*5\s*,\s*phi\s*\)[\s\S]*?\)\s*\*\s*0\.2\s*;/;
  if (re.test(chunk)) {
    THREE.ShaderChunk.shadowmap_pars_fragment = chunk.replace(
      re,
      `shadow = 0.0;
				for ( int i = 0; i < 16; i ++ ) {
					shadow += texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( i, 16, phi ) * radius, shadowCoord.z ) );
				}
				shadow *= 0.0625;`
    );
  }
  softShadowChunkPatched = true;
}

// Procedural floating-point HDRI sky dome rendered into a PMREM HalfFloat cubemap
function createProceduralHDRI(renderer, sunDir) {
  const envScene = new THREE.Scene();
  const envGeo = new THREE.SphereGeometry(32, 48, 32);
  const envMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      varying vec3 vWorldDir;

      float envHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.5);
        return fract(p.x * p.y);
      }
      float envNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(envHash(i), envHash(i + vec2(1.0, 0.0)), f.x),
          mix(envHash(i + vec2(0.0, 1.0)), envHash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      float envFbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 r = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += a * envNoise(p);
          p = r * p * 2.04 + vec2(3.1, 1.7);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float y = dir.y;
        float sunDot = max(0.0, dot(dir, uSunDir));

        // Rayleigh/Mie sky dome gradient (balanced linear HDR radiance for crisp contrast)
        vec3 zenithCol  = vec3(0.22, 0.50, 1.15);
        vec3 midSkyCol  = vec3(0.50, 0.82, 1.24);
        vec3 horizonCol = vec3(1.15, 1.05, 0.82);

        vec3 skyCol;
        if (y >= 0.0) {
          float tLow = smoothstep(0.0, 0.28, y);
          float tHi  = smoothstep(0.22, 0.92, y);
          skyCol = mix(horizonCol, midSkyCol, tLow);
          skyCol = mix(skyCol, zenithCol, tHi);

          // Cool clear sky fill opposite the sun
          float antiSun = max(0.0, -dot(dir, uSunDir));
          skyCol = mix(skyCol, vec3(0.32, 0.58, 1.08), antiSun * 0.24 * smoothstep(0.0, 0.45, y));

          // Soft sunlit cumulus clouds projected onto upper sky hemisphere
          if (y > 0.06) {
            vec2 cUv = dir.xz / (y + 0.28) * 1.45;
            float cN = envFbm(cUv + vec2(1.4, -0.8));
            float cloudMask = smoothstep(0.48, 0.78, cN) * smoothstep(0.06, 0.24, y);
            vec3 cloudCol = mix(vec3(1.05, 1.10, 1.20), vec3(1.65, 1.60, 1.50), 0.45 + 0.55 * sunDot);
            skyCol = mix(skyCol, cloudCol, cloudMask * 0.55);
          }

          // True HDR sun disc + golden atmospheric corona
          vec3 sunCore = pow(sunDot, 220.0) * vec3(8.5, 6.8, 4.2);
          vec3 sunHalo = pow(sunDot, 36.0) * vec3(2.0, 1.60, 1.02) + pow(sunDot, 8.0) * vec3(0.95, 0.78, 0.50);
          skyCol += sunCore + sunHalo;
        } else {
          // Grounded meadow/earth lower-hemisphere bounce irradiance
          vec3 meadowBounce = vec3(0.20, 0.30, 0.12);
          vec3 nadirCol     = vec3(0.10, 0.14, 0.07);
          float downT = smoothstep(0.0, -0.32, y);
          float deepT = smoothstep(-0.25, -0.95, y);
          skyCol = mix(horizonCol * 0.55, meadowBounce, downT);
          skyCol = mix(skyCol, nadirCol, deepT);
        }

        gl_FragColor = vec4(skyCol, 1.0);
      }
    `,
  });

  const envMesh = new THREE.Mesh(envGeo, envMat);
  envScene.add(envMesh);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(envScene, 0.035);
  envGeo.dispose();
  envMat.dispose();
  pmrem.dispose();
  return envRT.texture;
}

export function createRendererAndLighting(container, scene) {
  // Upgrade r188 PCF 5-tap Vogel shadow shader to silky 16-tap rotated Vogel-disk PCF before materials compile
  patchSoftShadowShader();

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  container.appendChild(renderer.domElement);

  // Crisp diorama sky backdrop (no fog so pulled-back orthographic camera keeps vibrant colors)
  scene.background = new THREE.Color('#8ec5eb');
  scene.fog = null;

  // Primary warm golden sunlight direction from top-left-front (matching Flagstead diorama direction)
  const sunOffset = new THREE.Vector3(-34, 48, 28);
  const sunDir = sunOffset.clone().normalize();

  // True procedural HDRI Image-Based Lighting (PMREM HalfFloat cubemap with HDR sun, sky, clouds & meadow bounce)
  try {
    scene.environment = createProceduralHDRI(renderer, sunDir);
    if ('environmentIntensity' in scene) scene.environmentIntensity = 0.38;
  } catch {
    // Graceful skip if PMREM unavailable in software WebGL
  }

  // Subtle sky-to-meadow bounce fill (HDRI supplies primary sky + ground irradiance without washing out shadows)
  const hemiLight = new THREE.HemisphereLight('#c4e2ff', '#3f5e27', 0.24);
  hemiLight.position.set(0, 60, 0);
  scene.add(hemiLight);

  // Primary warm golden sunlight casting silky 16-tap soft shadows
  const sunLight = new THREE.DirectionalLight('#fff1d0', 2.15);
  sunLight.position.copy(sunOffset);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 160;
  const sBound = 40;
  sunLight.shadow.camera.left = -sBound;
  sunLight.shadow.camera.right = sBound;
  sunLight.shadow.camera.top = sBound;
  sunLight.shadow.camera.bottom = -sBound;
  sunLight.shadow.bias = -0.00035;
  sunLight.shadow.normalBias = 0.055;
  sunLight.shadow.radius = 7.2;
  sunLight.shadow.intensity = 0.92;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Subtle cool sky rim light from opposite rear-right for crisp 3D silhouettes
  const rimLight = new THREE.DirectionalLight('#b4d8ff', 0.18);
  rimLight.position.set(36, 22, -32);
  scene.add(rimLight);

  // Keep shadow frustum & physically consistent penumbra softness locked smoothly around camera target
  function updateShadowFocus(target, viewRadius = 38) {
    const bound = Math.max(22, Math.min(58, viewRadius));
    if (Math.abs(sunLight.shadow.camera.right - bound) > 2.5) {
      sunLight.shadow.camera.left = -bound;
      sunLight.shadow.camera.right = bound;
      sunLight.shadow.camera.top = bound;
      sunLight.shadow.camera.bottom = -bound;
      sunLight.shadow.camera.updateProjectionMatrix();
    }
    sunLight.shadow.radius = Math.max(4.5, Math.min(10.5, (1024 / bound) * 0.28));
    sunLight.target.position.set(target.x, 0, target.z);
    sunLight.position.set(target.x + sunOffset.x, sunOffset.y, target.z + sunOffset.z);
    sunLight.target.updateMatrixWorld();
  }

  return { renderer, sunLight, hemiLight, rimLight, updateShadowFocus };
}
