(function () {
  // 5-View Orthographic Visual Hull Reconstruction (Marching Tetrahedra) +
  // Multi-View Projective Texturing Shader for ShidoChess 3D Figurines.
  // Reconstructs a watertight 360-degree 3D sculpted mesh per chess piece from
  // Top, Front, Back, Left, and Right images in assets/pieces/views/.

  const GRID_X = 40;
  const GRID_Y = 50;
  const GRID_Z = 40;

  // Marching Tetrahedra edge lookup on a cube's 6 tetrahedra
  const TETRA_CORNERS = [
    [0, 5, 1, 6],
    [0, 1, 2, 6],
    [0, 2, 3, 6],
    [0, 3, 7, 6],
    [0, 7, 4, 6],
    [0, 4, 5, 6]
  ];
  const CORNER_OFFSETS = [
    [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
    [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]
  ];
  // For each 4-bit inside mask (0..15), oriented triangle triples referencing edges
  // Edges of a tetrahedron (v0..v3): 0:(0-1), 1:(0-2), 2:(0-3), 3:(1-2), 4:(1-3), 5:(2-3)
  const TETRA_TRIS = {
    0: [],
    1: [[0, 2, 1]],
    2: [[0, 3, 4]],
    3: [[1, 3, 2], [2, 3, 4]],
    4: [[1, 5, 3]],
    5: [[0, 2, 5], [0, 5, 3]],
    6: [[0, 5, 4], [0, 1, 5]],
    7: [[2, 5, 4]],
    8: [[2, 4, 5]],
    9: [[0, 1, 5], [0, 5, 4]],
    10: [[0, 5, 2], [0, 3, 5]],
    11: [[1, 3, 5]],
    12: [[1, 2, 3], [2, 4, 3]],
    13: [[0, 4, 3]],
    14: [[0, 1, 2]],
    15: []
  };
  const TETRA_EDGE_VERTS = [
    [0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]
  ];

  function analyzeViewImage(THREE, img, isTopView) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;

    // Mask & 2D Chamfer signed distance field (+ inside silhouette, - outside)
    const n = w * h;
    const inside = new Uint8Array(n);
    const distIn = new Float32Array(n);
    const distOut = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const ok = data[i * 4 + 3] > 68;
      inside[i] = ok ? 1 : 0;
      distIn[i] = ok ? 9999 : 0;
      distOut[i] = ok ? 0 : 9999;
    }

    const chamfer = (arr) => {
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          let d = arr[i];
          if (d === 0) continue;
          d = Math.min(d, arr[i - 1] + 1, arr[i - w] + 1, arr[i - w - 1] + 1.414, arr[i - w + 1] + 1.414);
          arr[i] = d;
        }
      }
      for (let y = h - 2; y >= 1; y--) {
        for (let x = w - 2; x >= 1; x--) {
          const i = y * w + x;
          let d = arr[i];
          if (d === 0) continue;
          d = Math.min(d, arr[i + 1] + 1, arr[i + w] + 1, arr[i + w + 1] + 1.414, arr[i + w - 1] + 1.414);
          arr[i] = d;
        }
      }
    };
    chamfer(distIn);
    chamfer(distOut);

    const sdf = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      sdf[i] = inside[i] ? distIn[i] : -distOut[i];
    }

    // Calibrate horizontal center axis from pedestal bottom band
    let cx = w * 0.5;
    let pedW = w * 0.85;
    if (!isTopView) {
      const yStart = Math.floor(h * 0.87);
      const yEnd = h - 2;
      let mnX = w;
      let mxX = -1;
      for (let y = yStart; y <= yEnd; y++) {
        for (let x = 0; x < w; x++) {
          if (inside[y * w + x]) {
            if (x < mnX) mnX = x;
            if (x > mxX) mxX = x;
          }
        }
      }
      if (mxX > mnX) {
        cx = (mnX + mxX) * 0.5;
        pedW = mxX - mnX + 1;
      }
    }

    // Premultiply/clean border RGB halos by bleeding nearest opaque RGB into alpha=0 border pixels
    // so bilinear texture filtering near edges never bleeds black/white fringe.
    const cleanCanvas = document.createElement("canvas");
    cleanCanvas.width = w;
    cleanCanvas.height = h;
    const cCtx = cleanCanvas.getContext("2d");
    const cImgData = cCtx.createImageData(w, h);
    const dst = cImgData.data;
    for (let i = 0; i < n * 4; i++) dst[i] = data[i];

    for (let pass = 0; pass < 2; pass++) {
      const copy = new Uint8ClampedArray(dst);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = (y * w + x) * 4;
          if (copy[i + 3] > 20) continue;
          let sr = 0, sg = 0, sb = 0, sc = 0;
          const nbs = [i - 4, i + 4, i - w * 4, i + w * 4];
          for (const nb of nbs) {
            if (copy[nb + 3] > 60) {
              sr += copy[nb]; sg += copy[nb + 1]; sb += copy[nb + 2]; sc++;
            }
          }
          if (sc > 0) {
            dst[i] = Math.round(sr / sc);
            dst[i + 1] = Math.round(sg / sc);
            dst[i + 2] = Math.round(sb / sc);
          }
        }
      }
    }
    cCtx.putImageData(cImgData, 0, 0);

    const texture = new THREE.CanvasTexture(cleanCanvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    const sampleSdf = (px, py) => {
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      if (ix < 0 || ix >= w - 1 || iy < 0 || iy >= h - 1) {
        const dx = px < 0 ? -px : px >= w - 1 ? px - (w - 1) : 0;
        const dy = py < 0 ? -py : py >= h - 1 ? py - (h - 1) : 0;
        return -(dx + dy + 1.5);
      }
      const fx = px - ix;
      const fy = py - iy;
      const i00 = iy * w + ix;
      const a = sdf[i00] * (1 - fx) + sdf[i00 + 1] * fx;
      const b = sdf[i00 + w] * (1 - fx) + sdf[i00 + w + 1] * fx;
      return a * (1 - fy) + b * fy;
    };

    return { w, h, cx, pedW, sampleSdf, texture };
  }

  function buildVisualHullGeometry(THREE, views, key) {
    const vf = views.front;
    const vb = views.back;
    const vl = views.left;
    const vr = views.right;
    const vt = views.top;

    // Reference metric scale: normalized upright height = 1.0
    const avgH = (vf.h + vb.h + vl.h + vr.h) * 0.25;
    const avgPed = (vf.pedW + vb.pedW + vl.pedW + vr.pedW) * 0.25;
    const pedRadiusNorm = (avgPed * 0.5) / avgH;

    // Bounding domain in normalized coordinates (y: 0..1)
    const halfX = Math.max(vf.w, vb.w) * 0.56 / avgH;
    const halfZ = Math.max(vl.w, vr.w) * 0.56 / avgH;
    const xMin = -halfX, xMax = halfX;
    const zMin = -halfZ, zMax = halfZ;
    const yMin = -0.02, yMax = 1.03;

    // Align Top view pedestal circle softly to upright pedRadiusNorm
    const topDiameterPx = Math.min(vt.w, vt.h) * 0.88;
    const topScale = topDiameterPx / Math.max(10, avgPed);

    const xSamples = new Float32Array(GRID_X);
    const zSamples = new Float32Array(GRID_Z);
    const sZRow = new Float32Array(GRID_X);
    const segMaxZ = new Float32Array(GRID_X);
    const sXRow = new Float32Array(GRID_Z);
    const segMaxX = new Float32Array(GRID_Z);

    for (let ix = 0; ix < GRID_X; ix++) xSamples[ix] = xMin + (ix / (GRID_X - 1)) * (xMax - xMin);
    for (let iz = 0; iz < GRID_Z; iz++) zSamples[iz] = zMin + (iz / (GRID_Z - 1)) * (zMax - zMin);

    const computeSegPeaks = (arr, outPeaks, len) => {
      let i = 0;
      while (i < len) {
        if (arr[i] <= 0) {
          outPeaks[i] = 0.02;
          i++;
          continue;
        }
        let j = i;
        let mx = arr[i];
        while (j < len && arr[j] > 0) {
          if (arr[j] > mx) mx = arr[j];
          j++;
        }
        const safeMx = Math.max(0.025, mx);
        for (let k = i; k < j; k++) outPeaks[k] = safeMx;
        i = j;
      }
    };

    const grid = new Float32Array(GRID_X * GRID_Y * GRID_Z);

    for (let iy = 0; iy < GRID_Y; iy++) {
      const ny = yMin + (iy / (GRID_Y - 1)) * (yMax - yMin);

      // Compute Z-projection 1D SDF & local connected-segment half-width peaks at row ny
      for (let ix = 0; ix < GRID_X; ix++) {
        const nx = xSamples[ix];
        const fPx = vf.cx + nx * avgH;
        const fPy = (1.0 - ny) * (vf.h - 1);
        const sdfF = vf.sampleSdf(fPx, fPy) / avgH;

        const bPx = vb.cx - nx * avgH;
        const bPy = (1.0 - ny) * (vb.h - 1);
        const sdfB = vb.sampleSdf(bPx, bPy) / avgH;
        sZRow[ix] = Math.max(sdfF, sdfB) * 0.58 + Math.min(sdfF, sdfB) * 0.42;
      }
      computeSegPeaks(sZRow, segMaxZ, GRID_X);

      // Compute X-projection 1D SDF & local connected-segment half-depth peaks at row ny
      for (let iz = 0; iz < GRID_Z; iz++) {
        const nz = zSamples[iz];
        const lPx = vl.cx - nz * avgH;
        const lPy = (1.0 - ny) * (vl.h - 1);
        const sdfL = vl.sampleSdf(lPx, lPy) / avgH;

        const rPx = vr.cx + nz * avgH;
        const rPy = (1.0 - ny) * (vr.h - 1);
        const sdfR = vr.sampleSdf(rPx, rPy) / avgH;
        sXRow[iz] = Math.max(sdfL, sdfR) * 0.58 + Math.min(sdfL, sdfR) * 0.42;
      }
      computeSegPeaks(sXRow, segMaxX, GRID_Z);

      for (let iz = 0; iz < GRID_Z; iz++) {
        const nz = zSamples[iz];
        const sX = sXRow[iz];
        const maxX = segMaxX[iz];
        const idxBase = (iz * GRID_Y + iy) * GRID_X;

        for (let ix = 0; ix < GRID_X; ix++) {
          const nx = xSamples[ix];
          const sZ = sZRow[ix];
          const maxZ = segMaxZ[ix];

          // Elliptical L2 Visual Hull intersection eliminates square box corners completely
          let val;
          if (sZ <= 0 || sX <= 0) {
            val = Math.min(sZ, sX);
          } else {
            const tx = Math.max(0, 1.0 - sZ / maxZ);
            const tz = Math.max(0, 1.0 - sX / maxX);
            val = (1.0 - Math.hypot(tx, tz)) * Math.min(maxZ, maxX);
          }

          // Gently apply Top (+Y) constraint without shearing narrow ears/wings
          const tPx = vt.w * 0.5 + nx * avgH * topScale;
          const tPy = vt.h * 0.5 + nz * avgH * topScale;
          const sdfT = vt.sampleSdf(tPx, tPy) / (avgH * topScale) + 0.045;
          val = Math.min(val, sdfT * 0.5 + val * 0.5);

          // Enforce clean circular pedestal base grounded flat at y = 0
          if (ny < 0.13 && ny >= 0.0) {
            const cyl = pedRadiusNorm * 1.03 - Math.hypot(nx, nz);
            const blend = 1.0 - Math.max(0, (ny - 0.045) / 0.085);
            val = val * (1 - blend) + cyl * blend;
          }
          if (ny < 0.0) {
            val = Math.min(val, ny * 2.5);
          }

          grid[idxBase + ix] = val;
        }
      }
    }

    // Marching Tetrahedra extraction with vertex welding per unique cube edge
    const vertices = [];
    const indices = [];
    const edgeVertMap = new Map();

    const getCornerCoords = (ix, iy, iz) => [
      xMin + (ix / (GRID_X - 1)) * (xMax - xMin),
      yMin + (iy / (GRID_Y - 1)) * (yMax - yMin),
      zMin + (iz / (GRID_Z - 1)) * (zMax - zMin)
    ];

    const gridIdx = (ix, iy, iz) => (iz * GRID_Y + iy) * GRID_X + ix;

    const interpEdge = (gA, gB, vA, vB, pA, pB) => {
      const lo = gA < gB ? gA : gB;
      const hi = gA < gB ? gB : gA;
      const eKey = lo * 131072 + hi;
      if (edgeVertMap.has(eKey)) return edgeVertMap.get(eKey);

      const denom = vA - vB;
      const t = Math.abs(denom) < 1e-6 ? 0.5 : Math.max(0, Math.min(1, vA / denom));
      const idx = vertices.length / 3;
      vertices.push(
        pA[0] + (pB[0] - pA[0]) * t,
        pA[1] + (pB[1] - pA[1]) * t,
        pA[2] + (pB[2] - pA[2]) * t
      );
      edgeVertMap.set(eKey, idx);
      return idx;
    };

    for (let iz = 0; iz < GRID_Z - 1; iz++) {
      for (let iy = 0; iy < GRID_Y - 1; iy++) {
        for (let ix = 0; ix < GRID_X - 1; ix++) {
          const cubeVals = new Float32Array(8);
          const cubeGIdx = new Int32Array(8);
          const cubePos = new Array(8);
          let hasPos = false, hasNeg = false;

          for (let c = 0; c < 8; c++) {
            const ox = ix + CORNER_OFFSETS[c][0];
            const oy = iy + CORNER_OFFSETS[c][1];
            const oz = iz + CORNER_OFFSETS[c][2];
            const gi = gridIdx(ox, oy, oz);
            const v = grid[gi];
            cubeGIdx[c] = gi;
            cubeVals[c] = v;
            cubePos[c] = getCornerCoords(ox, oy, oz);
            if (v >= 0) hasPos = true;
            else hasNeg = true;
          }
          if (!hasPos || !hasNeg) continue;

          for (let t = 0; t < 6; t++) {
            const tc = TETRA_CORNERS[t];
            let mask = 0;
            if (cubeVals[tc[0]] >= 0) mask |= 1;
            if (cubeVals[tc[1]] >= 0) mask |= 2;
            if (cubeVals[tc[2]] >= 0) mask |= 4;
            if (cubeVals[tc[3]] >= 0) mask |= 8;
            const tris = TETRA_TRIS[mask];
            if (!tris || tris.length === 0) continue;

            const edgeVerts = new Int32Array(6).fill(-1);
            for (const tri of tris) {
              const outTri = [];
              for (const e of tri) {
                if (edgeVerts[e] === -1) {
                  const ev = TETRA_EDGE_VERTS[e];
                  const c0 = tc[ev[0]], c1 = tc[ev[1]];
                  edgeVerts[e] = interpEdge(
                    cubeGIdx[c0], cubeGIdx[c1],
                    cubeVals[c0], cubeVals[c1],
                    cubePos[c0], cubePos[c1]
                  );
                }
                outTri.push(edgeVerts[e]);
              }
              // Orient winding consistently with outward normals
              indices.push(outTri[0], outTri[2], outTri[1]);
            }
          }
        }
      }
    }

    // Build adjacency list & apply 2 passes of gentle Laplacian smoothing
    const vCount = vertices.length / 3;
    const neighbors = Array.from({ length: vCount }, () => []);
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      if (!neighbors[a].includes(b)) neighbors[a].push(b);
      if (!neighbors[a].includes(c)) neighbors[a].push(c);
      if (!neighbors[b].includes(a)) neighbors[b].push(a);
      if (!neighbors[b].includes(c)) neighbors[b].push(c);
      if (!neighbors[c].includes(a)) neighbors[c].push(a);
      if (!neighbors[c].includes(b)) neighbors[c].push(b);
    }

    const posArr = new Float32Array(vertices);
    for (let pass = 0; pass < 3; pass++) {
      const next = new Float32Array(posArr);
      for (let v = 0; v < vCount; v++) {
        const nbs = neighbors[v];
        if (nbs.length === 0) continue;
        // Keep base floor pinned at y >= 0
        if (posArr[v * 3 + 1] <= 0.015) continue;
        let sx = 0, sy = 0, sz = 0;
        for (const nb of nbs) {
          sx += posArr[nb * 3];
          sy += posArr[nb * 3 + 1];
          sz += posArr[nb * 3 + 2];
        }
        const inv = 1 / nbs.length;
        const lam = 0.45;
        next[v * 3] = posArr[v * 3] + (sx * inv - posArr[v * 3]) * lam;
        next[v * 3 + 1] = posArr[v * 3 + 1] + (sy * inv - posArr[v * 3 + 1]) * lam;
        next[v * 3 + 2] = posArr[v * 3 + 2] + (sz * inv - posArr[v * 3 + 2]) * lam;
      }
      posArr.set(next);
    }

    // Clamp bottom base flush >= 0
    for (let v = 0; v < vCount; v++) {
      if (posArr[v * 3 + 1] < 0) posArr[v * 3 + 1] = 0;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(posArr, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    return {
      geometry: geo,
      avgH,
      topScale
    };
  }

  function create5ViewMaterial(THREE, views, meta) {
    const { avgH, topScale } = meta;
    const vf = views.front, vb = views.back, vl = views.left, vr = views.right, vt = views.top;

    // Pack UV affine transform uniforms: u = vec.x + coord * vec.y, v = ny
    const uniformsExtra = {
      uTexF: { value: vf.texture },
      uTexB: { value: vb.texture },
      uTexL: { value: vl.texture },
      uTexR: { value: vr.texture },
      uTexT: { value: vt.texture },
      uParamF: { value: new THREE.Vector2(vf.cx / vf.w, avgH / vf.w) },
      uParamB: { value: new THREE.Vector2(vb.cx / vb.w, -avgH / vb.w) },
      uParamL: { value: new THREE.Vector2(vl.cx / vl.w, -avgH / vl.w) },
      uParamR: { value: new THREE.Vector2(vr.cx / vr.w, avgH / vr.w) },
      uParamT: { value: new THREE.Vector2((avgH * topScale) / vt.w, (avgH * topScale) / vt.h) }
    };

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.08
    });

    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniformsExtra);

      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
          varying vec3 vHullPos;
          varying vec3 vHullNorm;`
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          vHullPos = position;
          vHullNorm = normal;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform sampler2D uTexF;
          uniform sampler2D uTexB;
          uniform sampler2D uTexL;
          uniform sampler2D uTexR;
          uniform sampler2D uTexT;
          uniform vec2 uParamF;
          uniform vec2 uParamB;
          uniform vec2 uParamL;
          uniform vec2 uParamR;
          uniform vec2 uParamT;
          varying vec3 vHullPos;
          varying vec3 vHullNorm;`
        )
        .replace(
          "#include <map_fragment>",
          `#include <map_fragment>
          vec3 hn = normalize(vHullNorm);
          float wF = pow(max(hn.z, 0.0), 3.0) + 0.002;
          float wB = pow(max(-hn.z, 0.0), 3.0) + 0.002;
          float wR = pow(max(hn.x, 0.0), 3.0) + 0.002;
          float wL = pow(max(-hn.x, 0.0), 3.0) + 0.002;
          float wT = pow(max(hn.y, 0.0), 4.0);

          float vCoord = clamp(vHullPos.y, 0.01, 0.99);
          vec4 cF = texture2D(uTexF, vec2(clamp(uParamF.x + vHullPos.x * uParamF.y, 0.01, 0.99), vCoord));
          vec4 cB = texture2D(uTexB, vec2(clamp(uParamB.x + vHullPos.x * uParamB.y, 0.01, 0.99), vCoord));
          vec4 cL = texture2D(uTexL, vec2(clamp(uParamL.x + vHullPos.z * uParamL.y, 0.01, 0.99), vCoord));
          vec4 cR = texture2D(uTexR, vec2(clamp(uParamR.x + vHullPos.z * uParamR.y, 0.01, 0.99), vCoord));
          vec4 cT = texture2D(uTexT, vec2(
            clamp(0.5 + vHullPos.x * uParamT.x, 0.01, 0.99),
            clamp(0.5 - vHullPos.z * uParamT.y, 0.01, 0.99)
          ));

          // Mask weights by sampled sprite opacity to prevent transparent edges tinting seams
          float mF = wF * smoothstep(0.15, 0.55, cF.a);
          float mB = wB * smoothstep(0.15, 0.55, cB.a);
          float mL = wL * smoothstep(0.15, 0.55, cL.a);
          float mR = wR * smoothstep(0.15, 0.55, cR.a);
          float mT = wT * smoothstep(0.25, 0.65, cT.a);

          float wSum = mF + mB + mL + mR + mT;
          vec3 projCol;
          if (wSum > 0.001) {
            projCol = (cF.rgb * mF + cB.rgb * mB + cL.rgb * mL + cR.rgb * mR + cT.rgb * mT) / wSum;
          } else {
            float rawSum = max(0.0001, wF + wB + wL + wR + wT);
            projCol = (cF.rgb * wF + cB.rgb * wB + cL.rgb * wL + cR.rgb * wR + cT.rgb * wT) / rawSum;
          }
          diffuseColor.rgb *= projCol;`
        );
    };

    return mat;
  }

  function loadImageAsync(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to load " + url));
      img.src = url;
    });
  }

  const hullTemplateCache = new Map();
  const hullPromises = new Map();

  function loadPieceHull(THREE, key, targetHeight, onReady) {
    if (hullTemplateCache.has(key)) {
      return Promise.resolve(hullTemplateCache.get(key));
    }
    if (hullPromises.has(key)) {
      return hullPromises.get(key);
    }

    const base = `assets/pieces/views/${key}`;
    const p = Promise.all([
      loadImageAsync(`${base}_front.png`),
      loadImageAsync(`${base}_back.png`),
      loadImageAsync(`${base}_left.png`),
      loadImageAsync(`${base}_right.png`),
      loadImageAsync(`${base}_top.png`)
    ])
      .then(([imgF, imgB, imgL, imgR, imgT]) => {
        const views = {
          front: analyzeViewImage(THREE, imgF, false),
          back: analyzeViewImage(THREE, imgB, false),
          left: analyzeViewImage(THREE, imgL, false),
          right: analyzeViewImage(THREE, imgR, false),
          top: analyzeViewImage(THREE, imgT, true)
        };

        const meta = buildVisualHullGeometry(THREE, views, key);
        const mat = create5ViewMaterial(THREE, views, meta);

        const mesh = new THREE.Mesh(meta.geometry, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;

        // Normalize uniformly so height = targetHeight and max width/depth fits within 0.86
        mesh.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(mesh);
        const sz = new THREE.Vector3();
        box.getSize(sz);

        const sH = targetHeight / Math.max(0.01, sz.y);
        const maxXZ = Math.max(sz.x, sz.z) * sH;
        const scale = maxXZ > 0.86 ? sH * (0.86 / maxXZ) : sH;
        mesh.scale.setScalar(scale);
        mesh.updateMatrixWorld(true);

        const normed = new THREE.Box3().setFromObject(mesh);
        const cen = new THREE.Vector3();
        normed.getCenter(cen);
        mesh.position.x -= cen.x;
        mesh.position.z -= cen.z;
        mesh.position.y -= normed.min.y;

        const group = new THREE.Group();
        group.add(mesh);

        hullTemplateCache.set(key, group);
        if (onReady) onReady(key, group);
        return group;
      })
      .catch((err) => {
        console.warn("Visual hull 5-view fallback untuk", key, err);
        hullTemplateCache.set(key, null);
        return null;
      });

    hullPromises.set(key, p);
    return p;
  }

  window.ChessPiecesHull3D = {
    getCached: (key) => hullTemplateCache.get(key) || null,
    loadPieceHull
  };
})();
