import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { ResolvedPart, ResolvedSolid } from "@family/spec-core";
import {
  buildPartGeometry,
  csgEdgeGeometry,
  extractPartEdges,
  instanceEdgeGeometry,
  solidGeometry,
} from "./three-build";
import { deserializeGeometry, geometryTransferables, serializeGeometry } from "./geometry-transfer";

function sizeOf(geometry: THREE.BufferGeometry) {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  return box.getSize(new THREE.Vector3());
}

function geometrySignedVolume(geometry: THREE.BufferGeometry): number {
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  const count = index ? index.count : position.count;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const cross = new THREE.Vector3();
  let volume = 0;

  for (let i = 0; i < count; i += 3) {
    const ia = index ? index.getX(i) : i;
    const ib = index ? index.getX(i + 1) : i + 1;
    const ic = index ? index.getX(i + 2) : i + 2;
    a.fromBufferAttribute(position, ia);
    b.fromBufferAttribute(position, ib);
    c.fromBufferAttribute(position, ic);
    cross.crossVectors(b, c);
    volume += a.dot(cross);
  }
  return volume / 6;
}

function expectOutwardWinding(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const index = geometry.getIndex();
  const count = index ? index.count : position.count;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const cross = new THREE.Vector3();
  const average = new THREE.Vector3();
  for (let i = 0; i < count; i += 3) {
    const ia = index ? index.getX(i) : i;
    const ib = index ? index.getX(i + 1) : i + 1;
    const ic = index ? index.getX(i + 2) : i + 2;
    a.fromBufferAttribute(position, ia);
    b.fromBufferAttribute(position, ib);
    c.fromBufferAttribute(position, ic);
    cross.crossVectors(b.clone().sub(a), c.clone().sub(a));
    if (cross.lengthSq() < 1e-9) continue;
    average.set(
      normal.getX(ia) + normal.getX(ib) + normal.getX(ic),
      normal.getY(ia) + normal.getY(ib) + normal.getY(ic),
      normal.getZ(ia) + normal.getZ(ib) + normal.getZ(ic),
    );
    expect(cross.dot(average)).toBeGreaterThan(0);
  }
}

const box: ResolvedSolid = {
  kind: "box",
  origin: { x: 0, y: 0, z: 0 },
  size: { x: 100, y: 50, z: 20 },
  rotationZ: 0,
  cornerRadius: 0,
};

describe("solid geometry", () => {
  it("builds a box with the requested size and base on z = 0", () => {
    const geometry = solidGeometry(box);
    const size = sizeOf(geometry);
    expect(size.x).toBeCloseTo(100);
    expect(size.y).toBeCloseTo(50);
    expect(size.z).toBeCloseTo(20);
    geometry.computeBoundingBox();
    expect(geometry.boundingBox!.min.z).toBeCloseTo(0);
  });

  it("builds a frustum from the two radii", () => {
    const geometry = solidGeometry({
      kind: "frustum",
      base: { x: 0, y: 0, z: 0 },
      radiusBottom: 20,
      radiusTop: 5,
      height: 40,
      axis: "z",
      segments: 24,
    });
    const size = sizeOf(geometry);
    expect(size.x).toBeCloseTo(40, 1);
    expect(size.z).toBeCloseTo(40);
  });

  it("builds a tube instead of a solid rod", () => {
    const geometry = solidGeometry({
      kind: "cylinder",
      base: { x: 0, y: 0, z: 0 },
      radius: 20,
      innerRadius: 10,
      height: 30,
      axis: "z",
      segments: 24,
    });
    expect(sizeOf(geometry).z).toBeCloseTo(30);
    // A lathe profile has an inner and an outer wall, so the surface area is larger
    // than a capped solid cylinder of the same outer radius.
    expect(geometry.getAttribute("position").count).toBeGreaterThan(24 * 2);
  });
});

describe("bend geometry", () => {
  const bend = (plane: "xy" | "xz" | "yz"): ResolvedSolid => ({
    kind: "bend",
    center: { x: 0, y: 0, z: 0 },
    radius: 150,
    tubeRadius: 40,
    angle: 90,
    startAngle: 0,
    plane,
    segments: 24,
  });

  it("puts the ring in the requested plane", () => {
    const xy = sizeOf(solidGeometry(bend("xy")));
    expect(xy.x).toBeCloseTo(190, 1);
    expect(xy.y).toBeCloseTo(190, 1);
    expect(xy.z).toBeCloseTo(80, 1);

    const xz = sizeOf(solidGeometry(bend("xz")));
    expect(xz.x).toBeCloseTo(190, 1);
    expect(xz.y).toBeCloseTo(80, 1);
    expect(xz.z).toBeCloseTo(190, 1);

    const yz = sizeOf(solidGeometry(bend("yz")));
    expect(yz.x).toBeCloseTo(80, 1);
    expect(yz.y).toBeCloseTo(190, 1);
    expect(yz.z).toBeCloseTo(190, 1);
  });

  it("winds every triangle outward, including the end caps", () => {
    for (const plane of ["xy", "xz", "yz"] as const) expectOutwardWinding(solidGeometry(bend(plane)));
  });
});

describe("frustum direction", () => {
  const geometry = (height: number) =>
    solidGeometry({
      kind: "frustum",
      base: { x: 0, y: 0, z: 0 },
      radiusBottom: 20,
      radiusTop: 5,
      height,
      axis: "z",
      segments: 24,
    });

  const radiusAt = (height: number, z: number) => {
    const position = geometry(height).getAttribute("position");
    let radius = 0;
    for (let i = 0; i < position.count; i += 1) {
      if (Math.abs(position.getZ(i) - z) > 0.01) continue;
      radius = Math.max(radius, Math.hypot(position.getX(i), position.getY(i)));
    }
    return radius;
  };

  it("keeps radiusBottom on the base for a positive height", () => {
    expect(radiusAt(40, 0)).toBeCloseTo(20, 1);
    expect(radiusAt(40, 40)).toBeCloseTo(5, 1);
  });

  it("keeps the base radius at the base for a negative height", () => {
    expect(radiusAt(-40, 0)).toBeCloseTo(5, 1);
    expect(radiusAt(-40, -40)).toBeCloseTo(20, 1);
  });
});

describe("prism holes", () => {
  it("adds an inner wall for a hole loop", () => {
    const solid: ResolvedSolid = {
      kind: "prism",
      plane: "xy",
      points: [
        [-50, -50],
        [50, -50],
        [50, 50],
        [-50, 50],
      ],
      holes: [
        [
          [-10, -10],
          [10, -10],
          [10, 10],
          [-10, 10],
        ],
      ],
      from: 0,
      to: 20,
    };

    const withHole = solidGeometry(solid);
    const withoutHole = solidGeometry({ ...solid, holes: [] });
    expect(withHole.getAttribute("position").count).toBeGreaterThan(
      withoutHole.getAttribute("position").count,
    );
    const size = sizeOf(withHole);
    expect(size.x).toBeCloseTo(100);
    expect(size.y).toBeCloseTo(100);
    expect(size.z).toBeCloseTo(20);
  });

  it("produces positive signed volume and outward normals on xy, xz, and yz prisms with and without cuts", () => {
    const lShape: [number, number][] = [
      [0, 0],
      [100, 0],
      [100, 20],
      [20, 20],
      [20, 80],
      [0, 80],
    ];
    // Expected 2D area = 100*20 + 20*60 = 3200; depth = 25 -> volume = 80,000.
    const expectedSolidVolume = 80_000;

    for (const plane of ["xy", "xz", "yz"] as const) {
      const solid: ResolvedSolid = {
        kind: "prism",
        plane,
        points: lShape,
        holes: [],
        from: -12.5,
        to: 12.5,
      };
      const raw = solidGeometry(solid);
      expect(geometrySignedVolume(raw)).toBeCloseTo(expectedSolidVolume, 0);
      expectOutwardWinding(raw);

      // Cut a 20x10 through-slot near the base leg in the same plane's coordinates.
      const cut: ResolvedSolid = {
        kind: "prism",
        plane,
        points: [
          [50, 5],
          [70, 5],
          [70, 15],
          [50, 15],
        ],
        holes: [],
        from: -12.5,
        to: 12.5,
      };
      const part: ResolvedPart = {
        id: `prism-${plane}`,
        name: `Prism ${plane}`,
        solid,
        cuts: [cut],
        array: { count: 1, axis: "x", spacing: 0 },
      };
      const built = buildPartGeometry(part);
      expect(built.hasCuts).toBe(true);
      expect(built.cutFailed).toBe(false);
      // Cut volume = 20 * 10 * 25 = 5,000 -> remaining = 75,000.
      expect(geometrySignedVolume(built.geometry)).toBeCloseTo(75_000, 0);
      expectOutwardWinding(built.geometry);
    }
  });
});

describe("loft geometry", () => {
  it("builds a closed transition between two rings", () => {
    const solid: ResolvedSolid = {
      kind: "loft",
      axis: "z",
      sections: [
        {
          at: 0,
          points: [
            [-50, -50],
            [50, -50],
            [50, 50],
            [-50, 50],
          ],
        },
        {
          at: 100,
          points: [
            [-25, -25],
            [25, -25],
            [25, 25],
            [-25, 25],
          ],
        },
      ],
    };

    const geometry = solidGeometry(solid);
    const size = sizeOf(geometry);
    expect(size.x).toBeCloseTo(100);
    expect(size.y).toBeCloseTo(100);
    expect(size.z).toBeCloseTo(100);
    expect(geometry.getIndex()?.count).toBeGreaterThan(0);
  });

  it("builds a revolve solid of revolution using LatheGeometry", () => {
    const solid: ResolvedSolid = {
      kind: "revolve",
      axis: "z",
      origin: { x: 0, y: 0, z: 0 },
      points: [
        [0, 0],
        [50, 0],
        [30, 80],
        [0, 80],
      ],
      angle: 360,
      startAngle: 0,
      segments: 24,
    };

    const geometry = solidGeometry(solid);
    const size = sizeOf(geometry);
    expect(size.x).toBeCloseTo(100, 0);
    expect(size.y).toBeCloseTo(100, 0);
    expect(size.z).toBeCloseTo(80, 0);
  });

  it("keeps positive volume and outward normals on revolve across point orders, axes, and angles", () => {
    // Negative-height profile (like center_pin / evaporator_end_cap_front) and its reversed copy.
    const negativeHeightProfile: [number, number][] = [
      [0, 0],
      [20, 0],
      [20, -35],
      [15, -40],
      [0, -40],
    ];
    const reversedProfile = [...negativeHeightProfile].reverse();

    for (const axis of ["x", "y", "z"] as const) {
      for (const angle of [360, 180, 90, -90]) {
        for (const points of [negativeHeightProfile, reversedProfile]) {
          const solid: ResolvedSolid = {
            kind: "revolve",
            axis,
            origin: { x: 120, y: -40, z: 30 },
            points,
            angle,
            startAngle: 25,
            segments: 24,
          };
          const geometry = solidGeometry(solid);
          const volume = geometrySignedVolume(geometry);
          expect(volume).toBeGreaterThan(10_000);
          expectOutwardWinding(geometry);
        }
      }
    }
  });

  it("uses a denser mesh in high preview quality", () => {
    const cylinder: ResolvedSolid = {
      kind: "cylinder",
      base: { x: 0, y: 0, z: 0 },
      radius: 100,
      innerRadius: 0,
      height: 50,
      axis: "z",
      segments: 24,
    };
    const standard = solidGeometry(cylinder, "standard");
    const high = solidGeometry(cylinder, "high");
    expect(high.getAttribute("position").count).toBeGreaterThan(
      standard.getAttribute("position").count,
    );
  });

  it("builds an arbitrary-axis tube between start and end", () => {
    const solid: ResolvedSolid = {
      kind: "tube",
      start: { x: 0, y: 0, z: 0 },
      end: { x: 0, y: 0, z: 100 },
      radius: 20,
      innerRadius: 0,
      direction: { x: 0, y: 0, z: 1 },
      length: 100,
      segments: 24,
    };

    const geometry = solidGeometry(solid);
    const size = sizeOf(geometry);
    expect(size.x).toBeCloseTo(40, 0);
    expect(size.y).toBeCloseTo(40, 0);
    expect(size.z).toBeCloseTo(100, 0);
    geometry.computeBoundingBox();
    expect(geometry.boundingBox!.min.z).toBeCloseTo(0, 0);
  });

  it("scales revolve segments with quality and radius beyond 96 in high quality", () => {
    const drainCone: ResolvedSolid = {
      kind: "revolve",
      axis: "z",
      origin: { x: 0, y: 0, z: 0 },
      points: [
        [150, 0],
        [150, -10],
        [60, -80],
        [56, -80],
        [146, -10],
        [146, 0],
      ],
      angle: 360,
      startAngle: 0,
      segments: 32,
    };

    const standard = solidGeometry(drainCone, "standard");
    const high = solidGeometry(drainCone, "high");
    expect(high.getAttribute("position").count).toBeGreaterThan(
      standard.getAttribute("position").count,
    );

    // Count distinct points on the top outer rim (z = 0, r = 150) to verify high quality > 96 segments.
    const pos = high.getAttribute("position");
    const rimAngles = new Set<string>();
    for (let i = 0; i < pos.count; i += 1) {
      if (Math.abs(pos.getZ(i)) < 1e-4) {
        const r = Math.hypot(pos.getX(i), pos.getY(i));
        if (Math.abs(r - 150) < 1e-3) {
          rimAngles.add(`${Math.round(pos.getX(i) * 100)}|${Math.round(pos.getY(i) * 100)}`);
        }
      }
    }
    expect(rimAngles.size).toBeGreaterThan(128);
  });

  it("keeps revolve smooth around curved walls while preserving sharp step/rim creases and exact hollow volume", () => {
    // Stepped hollow floor drain body + bottom reducing cone (no points on r = 0).
    const profile: [number, number][] = [
      [55, 0],
      [55, -5],
      [48, -5],
      [48, -25],
      [25, -55],
      [25, -85],
      [23, -85],
      [23, -54],
      [46, -24],
      [46, -3],
      [53, -3],
      [53, 0],
    ];
    const solid: ResolvedSolid = {
      kind: "revolve",
      axis: "z",
      origin: { x: 0, y: 0, z: 0 },
      points: profile,
      angle: 360,
      startAngle: 0,
      segments: 32,
    };

    const geometry = solidGeometry(solid, "high");
    expectOutwardWinding(geometry);

    // Exact Pappus volume: 2 * pi * sum((r0 + r1)/2 * signedAreaTriangle)
    // Computed directly from 2D polygon decomposition around origin:
    let expectedVolume = 0;
    for (let i = 0; i < profile.length; i += 1) {
      const [r0, h0] = profile[i];
      const [r1, h1] = profile[(i + 1) % profile.length];
      expectedVolume += ((r0 * h1 - r1 * h0) / 2) * ((r0 + r1) / 3);
    }
    expectedVolume = Math.abs(expectedVolume) * 2 * Math.PI;

    const actualVolume = geometrySignedVolume(geometry);
    expect(actualVolume).toBeGreaterThan(0);
    expect(Math.abs(actualVolume - expectedVolume) / expectedVolume).toBeLessThan(0.005);

    const pos = geometry.getAttribute("position");
    const norm = geometry.getAttribute("normal");
    let rimFlatTopCount = 0;
    let rimOuterWallCount = 0;
    for (let i = 0; i < pos.count; i += 1) {
      const nx = norm.getX(i);
      const ny = norm.getY(i);
      const nz = norm.getZ(i);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3);

      // At the sharp outer top rim (r = 55, z = 0), cap vertices must be pure +Z and wall vertices pure radial (nz = 0).
      const r = Math.hypot(pos.getX(i), pos.getY(i));
      if (Math.abs(pos.getZ(i)) < 1e-4 && Math.abs(r - 55) < 1e-3) {
        if (Math.abs(nz - 1) < 1e-3) rimFlatTopCount += 1;
        else if (Math.abs(nz) < 1e-3) rimOuterWallCount += 1;
        else throw new Error(`Smeared normal at sharp rim: (${nx}, ${ny}, ${nz})`);
      }
    }
    expect(rimFlatTopCount).toBeGreaterThan(32);
    expect(rimOuterWallCount).toBeGreaterThan(32);

    const extracted = extractPartEdges(geometry, 24);
    expect(extracted.edges.getAttribute("position").count).toBeGreaterThan(0);
    expect(extracted.smoothEdges.getAttribute("position").count).toBeGreaterThan(0);
    expect(extracted.tangentEdges.getAttribute("position").count).toBe(0);
  });

  it("smooths gentle meridian arcs (< 24°) on revolve while keeping sharp end rims", () => {
    // Bell-mouth profile with 10-degree curved arc steps (< 24° crease) bounded by flat rims (90°).
    const arcPoints: [number, number][] = [[40, 0]];
    for (let step = 0; step <= 9; step += 1) {
      const a = (step / 9) * (Math.PI / 2);
      arcPoints.push([40 + 20 * (1 - Math.cos(a)), 20 * Math.sin(a)]);
    }
    arcPoints.push([60, 25], [38, 25], [38, 0]);

    const geometry = solidGeometry(
      {
        kind: "revolve",
        axis: "z",
        origin: { x: 0, y: 0, z: 0 },
        points: arcPoints,
        angle: 360,
        startAngle: 0,
        segments: 32,
      },
      "high",
    );

    expectOutwardWinding(geometry);
    const extracted = extractPartEdges(geometry, 24);
    // Smooth arc interior lines stay in smoothEdges, sharp top/bottom rims stay in edges.
    expect(extracted.smoothEdges.getAttribute("position").count).toBeGreaterThan(0);
    expect(extracted.edges.getAttribute("position").count).toBeGreaterThan(0);
  });

  it("builds hollow cylinders and hollow tubes with smooth walls, sharp cap rims, and accurate volume", () => {
    const hollowCylinder: ResolvedSolid = {
      kind: "cylinder",
      base: { x: 0, y: 0, z: 0 },
      radius: 60,
      innerRadius: 52,
      height: 80,
      axis: "z",
      segments: 32,
    };
    const hollowTube: ResolvedSolid = {
      kind: "tube",
      start: { x: 10, y: -20, z: 0 },
      end: { x: 10, y: 60, z: 60 },
      radius: 60,
      innerRadius: 52,
      direction: { x: 0, y: 0.8, z: 0.6 },
      length: 100,
      segments: 32,
    };

    const expectedCylVolume = Math.PI * (60 * 60 - 52 * 52) * 80;
    const expectedTubeVolume = Math.PI * (60 * 60 - 52 * 52) * 100;

    const cylStd = solidGeometry(hollowCylinder, "standard");
    const cylHigh = solidGeometry(hollowCylinder, "high");
    expect(cylHigh.getAttribute("position").count).toBeGreaterThan(
      cylStd.getAttribute("position").count,
    );

    for (const [geom, expectedVol] of [
      [cylHigh, expectedCylVolume],
      [solidGeometry(hollowTube, "high"), expectedTubeVolume],
    ] as const) {
      expectOutwardWinding(geom);
      const vol = geometrySignedVolume(geom);
      expect(Math.abs(vol - expectedVol) / expectedVol).toBeLessThan(0.005);

      const edges = extractPartEdges(geom, 24);
      // 4 circular cap rims in `edges`, wall edges in `smoothEdges`, 0 false tangent seams.
      expect(edges.edges.getAttribute("position").count).toBeGreaterThanOrEqual(4 * 90 * 2);
      expect(edges.smoothEdges.getAttribute("position").count).toBeGreaterThan(0);
      expect(edges.tangentEdges.getAttribute("position").count).toBe(0);
    }

    // Verify outer/inner wall normals on hollowCylinder are strictly radial & smooth, and cap normals strictly axial.
    const pos = cylHigh.getAttribute("position");
    const norm = cylHigh.getAttribute("normal");
    let capVerts = 0;
    let wallVerts = 0;
    for (let i = 0; i < pos.count; i += 1) {
      const nz = norm.getZ(i);
      const r = Math.hypot(pos.getX(i), pos.getY(i));
      const nr = Math.hypot(norm.getX(i), norm.getY(i));
      if (Math.abs(Math.abs(nz) - 1) < 1e-4) {
        capVerts += 1;
        expect(nr).toBeCloseTo(0, 4);
      } else {
        wallVerts += 1;
        expect(nz).toBeCloseTo(0, 4);
        const radialDot =
          (pos.getX(i) * norm.getX(i) + pos.getY(i) * norm.getY(i)) / r;
        expect(Math.abs(radialDot - (r > 56 ? 1 : -1))).toBeLessThan(1e-4);
      }
    }
    expect(capVerts).toBeGreaterThan(0);
    expect(wallVerts).toBeGreaterThan(0);

    // CSG cut through a hollow cylinder must succeed with outward normals and positive volume.
    const cutPart: ResolvedPart = {
      id: "hollow-cut",
      name: "Hollow Pipe With Side Hole",
      solid: hollowCylinder,
      cuts: [
        {
          kind: "cylinder",
          base: { x: -70, y: 0, z: 40 },
          radius: 12,
          innerRadius: 0,
          height: 140,
          axis: "x",
          segments: 24,
        },
      ],
      array: { count: 1, axis: "x", spacing: 0 },
    };
    const built = buildPartGeometry(cutPart, "high");
    expect(built.cutFailed).toBe(false);
    expect(geometrySignedVolume(built.geometry)).toBeGreaterThan(expectedCylVolume * 0.8);
    expectOutwardWinding(built.geometry);
  });
});

describe("worker transfer", () => {
  it("round-trips positions, normals and index", () => {
    const source = solidGeometry(box);
    const data = serializeGeometry(source);
    const copy = deserializeGeometry(data);

    expect(data.positions.length).toBe(source.getAttribute("position").count * 3);
    expect(data.normals).not.toBeNull();
    expect(data.index).not.toBeNull();
    expect(sizeOf(copy).x).toBeCloseTo(100);
    expect(copy.getIndex()?.count).toBe(source.getIndex()?.count);
    expect(geometryTransferables(data).length).toBeGreaterThan(0);
  });
});

describe("edge outlines", () => {
  it("keeps the twelve creases of a box and drops triangulation diagonals", () => {
    const outline = csgEdgeGeometry(solidGeometry(box));
    expect(outline.getAttribute("position").count).toBe(24);
  });

  it("keeps straight outer crease edges on rounded CSG boxes with countersunk cuts and drops flat-face diagonals", () => {
    const leaf: ResolvedPart = {
      id: "csg-leaf",
      name: "CSG Leaf",
      solid: {
        kind: "box",
        origin: { x: -16.75, y: 3.5, z: -22.5 },
        size: { x: 31.5, y: 7, z: 45 },
        rotationZ: 0,
        cornerRadius: 3,
      },
      cuts: [
        {
          kind: "cylinder",
          axis: "y",
          base: { x: -20, y: -1, z: -12.5 },
          radius: 3.25,
          innerRadius: 0,
          height: 9,
          segments: 24,
        },
        {
          kind: "frustum",
          axis: "y",
          base: { x: -20, y: 5, z: -12.5 },
          radiusBottom: 3.25,
          radiusTop: 5.75,
          height: 2.5,
          segments: 24,
        },
      ],
      array: { count: 1, axis: "x", spacing: 0 },
    };

    const built = buildPartGeometry(leaf, "high");
    expect(built.hasCuts).toBe(true);
    expect(built.cutFailed).toBe(false);

    const outline = csgEdgeGeometry(built.geometry, 24);
    outline.computeBoundingBox();
    expect(outline.boundingBox!.min.x).toBeCloseTo(-32.5, 1);
    expect(outline.boundingBox!.max.x).toBeCloseTo(-1, 1);
    expect(outline.boundingBox!.min.y).toBeCloseTo(0, 1);
    expect(outline.boundingBox!.max.y).toBeCloseTo(7, 1);
    expect(outline.boundingBox!.min.z).toBeCloseTo(-22.5, 1);
    expect(outline.boundingBox!.max.z).toBeCloseTo(22.5, 1);

    const pos = outline.getAttribute("position");
    let longStraightEdges = 0;
    let flatFaceDiagonals = 0;
    for (let i = 0; i < pos.count; i += 2) {
      const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
      const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
      const len = Math.hypot(bx - ax, by - ay, bz - az);
      if (len > 20 && Math.abs(by - ay) < 1e-3 && Math.abs(bz - az) < 1e-3) {
        longStraightEdges += 1;
      }
      const onFrontOrBackPlane =
        (Math.abs(ay) < 1e-3 && Math.abs(by) < 1e-3) ||
        (Math.abs(ay - 7) < 1e-3 && Math.abs(by - 7) < 1e-3);
      if (onFrontOrBackPlane && len > 10 && Math.abs(bx - ax) > 1 && Math.abs(bz - az) > 1) {
        flatFaceDiagonals += 1;
      }
    }

    expect(longStraightEdges).toBe(4);
    expect(flatFaceDiagonals).toBe(0);
  });

  it("extracts flat-to-curved tangent seams and horizon smoothEdges separately from sharp creases", () => {
    const roundedBox: ResolvedSolid = {
      kind: "box",
      origin: { x: 0, y: 0, z: 0 },
      size: { x: 40, y: 12, z: 50 },
      rotationZ: 0,
      cornerRadius: 4,
    };
    const roundedGeom = solidGeometry(roundedBox);
    const rounded = extractPartEdges(roundedGeom, 24);
    // 4 flat sides x 2 edges (meeting 4 corner fillets) = 8 vertical tangent seams.
    expect(rounded.tangentEdges.getAttribute("position").count).toBe(16);
    expect(rounded.smoothEdges.getAttribute("position").count).toBeGreaterThan(0);
    expect(rounded.smoothEdges.getAttribute("aEdgeMid")?.count).toBe(
      rounded.smoothEdges.getAttribute("position").count,
    );
    expect(rounded.smoothEdges.getAttribute("aNormalA")).toBeDefined();
    expect(rounded.smoothEdges.getAttribute("aNormalB")).toBeDefined();

    // Cylinders should keep circular caps in edges, 0 false barrel seams in tangentEdges,
    // and curved barrel edges in smoothEdges for view-dependent GPU silhouettes.
    const cyl: ResolvedSolid = {
      kind: "cylinder",
      base: { x: 0, y: 0, z: 0 },
      radius: 25,
      innerRadius: 0,
      height: 100,
      axis: "z",
      segments: 32,
    };
    const cylGeom = solidGeometry(cyl);
    const cylEdges = extractPartEdges(cylGeom, 24);
    const capCount = cylEdges.edges.getAttribute("position").count;
    const barrelCount = cylEdges.smoothEdges.getAttribute("position").count;
    expect(capCount).toBeGreaterThanOrEqual(128);
    expect(capCount).toBe(barrelCount * 2); // 2 circular caps vs 1 curved barrel
    expect(cylEdges.tangentEdges.getAttribute("position").count).toBe(0);
  });

  it("merges array copies into one line geometry", () => {
    const edges = new THREE.EdgesGeometry(solidGeometry(box));
    const merged = instanceEdgeGeometry(edges, 3, "x", 10)!;
    const position = merged.getAttribute("position");
    const perCopy = edges.getAttribute("position").count;

    expect(position.count).toBe(perCopy * 3);
    expect(position.getX(perCopy)).toBeCloseTo(position.getX(0) + 10);
    expect(position.getX(perCopy * 2)).toBeCloseTo(position.getX(0) + 20);
  });
});
