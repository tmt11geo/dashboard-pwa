# Three.js 0.180.0

This browser bundle contains the renderer, GLTFLoader, and OrbitControls from
[Three.js r180](https://github.com/mrdoob/three.js/tree/r180). See [LICENSE](LICENSE).

To rebuild, copy `entry.mjs` to an empty working directory and run:

```sh
npm install --no-save three@0.180.0 esbuild@0.25.12
npx esbuild entry.mjs --bundle --format=esm --minify --outfile=preview-0.180.0.mjs
```
