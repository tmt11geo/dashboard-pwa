// SPDX-License-Identifier: GPL-3.0-or-later
import {
  Box3, Color, DirectionalLight, GLTFLoader, HemisphereLight, OrbitControls,
  PerspectiveCamera, Scene, Sphere, Vector3, WebGLRenderer,
} from "./vendor/three/preview-0.180.0.mjs";

const directions = {
  iso: [1, 0.8, 1],
  top: [0, 1, 0.0001],
  front: [0, 0, 1],
  right: [1, 0, 0],
};

export function createViewer(canvas) {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const camera = new PerspectiveCamera(38, 1, 0.01, 100);
  const scene = new Scene();
  scene.background = new Color(0x18251e);
  scene.add(new HemisphereLight(0xe6f4ff, 0xa1ad9c, 2.8));
  const light = new DirectionalLight(0xffffff, 2.6);
  light.position.set(3, 5, 4);
  scene.add(light);

  const controls = new OrbitControls(camera, canvas);
  controls.listenToKeyEvents(canvas);
  const bounds = new Sphere();
  let model;

  function render() {
    if (model && !canvas.hidden) renderer.render(scene, camera);
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  }

  controls.addEventListener("change", render);
  new ResizeObserver(resize).observe(canvas);

  function orient(view) {
    resize();
    const halfVertical = camera.fov * Math.PI / 360;
    const halfHorizontal = Math.atan(Math.tan(halfVertical) * camera.aspect);
    const distance = 1.12 * bounds.radius / Math.sin(Math.min(halfVertical, halfHorizontal));
    controls.target.copy(bounds.center);
    camera.position.copy(bounds.center).addScaledVector(new Vector3(...directions[view]).normalize(), distance);
    controls.update();
    render();
  }

  function clear() {
    canvas.hidden = true;
    if (!model) return;
    scene.remove(model);
    model.traverse(({ geometry, material }) => {
      geometry?.dispose();
      for (const item of [material].flat()) item?.dispose();
    });
    model = undefined;
  }

  return {
    clear,
    orient,
    async show(bytes, view) {
      const { scene: next } = await new GLTFLoader().parseAsync(bytes.buffer, "");
      clear();
      model = next;
      scene.add(model);
      new Box3().setFromObject(model).getBoundingSphere(bounds);
      bounds.radius = Math.max(bounds.radius, 0.000001);
      camera.near = bounds.radius * 0.005;
      camera.far = bounds.radius * 250;
      controls.minDistance = bounds.radius * 0.08;
      controls.maxDistance = bounds.radius * 100;
      canvas.hidden = false;
      orient(view);
    },
  };
}
