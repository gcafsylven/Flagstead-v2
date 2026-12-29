// Stylized miniature-diorama Three.js renderer, lighting rig & dynamic shadow frustum.
import * as THREE from 'three';

export function createRendererAndLighting(container, scene) {
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  container.appendChild(renderer.domElement);

  // Crisp diorama sky backdrop (no fog so pulled-back orthographic camera keeps vibrant colors)
  scene.background = new THREE.Color('#8ec5eb');
  scene.fog = null;

  // Lightweight procedural sky-to-meadow PMREM environment map so PBR stone, terracotta, iron & brass gleam naturally
  try {
    const envCanvas = document.createElement('canvas');
    envCanvas.width = 64;
    envCanvas.height = 32;
    const ectx = envCanvas.getContext('2d');
    const grad = ectx.createLinearGradient(0, 0, 0, 32);
    grad.addColorStop(0.0, '#6aaae6');
    grad.addColorStop(0.45, '#cfe7fa');
    grad.addColorStop(0.52, '#fff4dc');
    grad.addColorStop(0.62, '#698548');
    grad.addColorStop(1.0, '#364d24');
    ectx.fillStyle = grad;
    ectx.fillRect(0, 0, 64, 32);
    const envTex = new THREE.CanvasTexture(envCanvas);
    envTex.mapping = THREE.EquirectangularReflectionMapping;
    envTex.colorSpace = THREE.SRGBColorSpace;
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromEquirectangular(envTex).texture;
    if ('environmentIntensity' in scene) scene.environmentIntensity = 0.45;
    envTex.dispose();
    pmrem.dispose();
  } catch {
    // Graceful skip if PMREM unavailable in software WebGL
  }

  // Sky-to-meadow bounce hemisphere fill (keeps shadows rich olive-blue instead of pitch black!)
  const hemiLight = new THREE.HemisphereLight('#c8e6ff', '#4b6b32', 0.92);
  hemiLight.position.set(0, 60, 0);
  scene.add(hemiLight);

  // Primary warm golden sunlight from top-left-front (matching Flagstead diorama direction)
  const sunOffset = new THREE.Vector3(-34, 48, 28);
  const sunLight = new THREE.DirectionalLight('#fff2d4', 2.05);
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
  sunLight.shadow.bias = -0.00045;
  sunLight.shadow.normalBias = 0.045;
  sunLight.shadow.radius = 2.6;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Cool sky rim light from opposite rear-right for crisp 3D building & tree silhouettes
  const rimLight = new THREE.DirectionalLight('#a8d2ff', 0.42);
  rimLight.position.set(36, 22, -32);
  scene.add(rimLight);

  // Keep shadow frustum locked smoothly around the active camera target for razor-sharp shadows everywhere
  function updateShadowFocus(target, viewRadius = 38) {
    const bound = Math.max(22, Math.min(58, viewRadius));
    if (Math.abs(sunLight.shadow.camera.right - bound) > 2.5) {
      sunLight.shadow.camera.left = -bound;
      sunLight.shadow.camera.right = bound;
      sunLight.shadow.camera.top = bound;
      sunLight.shadow.camera.bottom = -bound;
      sunLight.shadow.camera.updateProjectionMatrix();
    }
    sunLight.target.position.set(target.x, 0, target.z);
    sunLight.position.set(target.x + sunOffset.x, sunOffset.y, target.z + sunOffset.z);
    sunLight.target.updateMatrixWorld();
  }

  return { renderer, sunLight, hemiLight, rimLight, updateShadowFocus };
}
