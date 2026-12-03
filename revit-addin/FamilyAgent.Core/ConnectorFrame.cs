using System;
using System.Collections.Generic;

namespace FamilyAgent.Core
{
    public readonly struct ConnectorBasis
    {
        public readonly Vec3d Direction;
        public readonly Vec3d WidthAxis;
        public readonly Vec3d HeightAxis;
        public readonly bool IsAxisAligned;

        public ConnectorBasis(Vec3d direction, Vec3d widthAxis, Vec3d heightAxis, bool isAxisAligned)
        {
            Direction = direction;
            WidthAxis = widthAxis;
            HeightAxis = heightAxis;
            IsAxisAligned = isAxisAligned;
        }
    }

    /// <summary>
    /// Computes an orthonormal 3D frame (WidthAxis, HeightAxis, Direction) for an MEP
    /// connector without snapping tilted/diagonal directions onto a cardinal axis.
    /// </summary>
    public static class ConnectorFrame
    {
        private const double AxisAlignedMinDot = 0.999;

        public static ConnectorBasis Resolve(double dx, double dy, double dz)
        {
            var len = Math.Sqrt(dx * dx + dy * dy + dz * dz);
            Vec3d dir;
            if (double.IsNaN(len) || double.IsInfinity(len) || len < 1e-9)
            {
                dir = new Vec3d(0, 0, -1);
            }
            else
            {
                dir = new Vec3d(dx / len, dy / len, dz / len);
            }

            var isAxisAligned =
                Math.Abs(dir.X) >= AxisAlignedMinDot ||
                Math.Abs(dir.Y) >= AxisAlignedMinDot ||
                Math.Abs(dir.Z) >= AxisAlignedMinDot;

            var up = Math.Abs(dir.Z) < 0.9 ? new Vec3d(0, 0, 1) : new Vec3d(0, 1, 0);
            var width = Cross(up, dir);
            var wLen = Length(width);
            if (wLen < 1e-9)
            {
                width = Cross(new Vec3d(1, 0, 0), dir);
                wLen = Length(width);
            }
            width = wLen < 1e-9
                ? new Vec3d(0, 1, 0)
                : new Vec3d(width.X / wLen, width.Y / wLen, width.Z / wLen);

            // The face width axis must stay the same for both connector directions
            // on the same plane; do not flip it with the flow sign.
            if (Math.Abs(width.X) >= Math.Abs(width.Y) && Math.Abs(width.X) >= Math.Abs(width.Z))
            {
                if (width.X < 0) width = new Vec3d(-width.X, -width.Y, -width.Z);
            }
            else if (Math.Abs(width.Y) >= Math.Abs(width.Z))
            {
                if (width.Y < 0) width = new Vec3d(-width.X, -width.Y, -width.Z);
            }
            else if (width.Z < 0)
            {
                width = new Vec3d(-width.X, -width.Y, -width.Z);
            }

            var height = Cross(dir, width);
            var hLen = Length(height);
            height = hLen < 1e-9
                ? new Vec3d(0, 0, 1)
                : new Vec3d(height.X / hLen, height.Y / hLen, height.Z / hLen);

            return new ConnectorBasis(dir, width, height, isAxisAligned);
        }

        /// <summary>
        /// Computes the geometric center (axis-aligned bounding-box midpoint) of a planar
        /// face's boundary vertices. For any parallelogram/rectangle at any 3D tilt, this
        /// equals the exact face center — unlike Revit's PlanarFace.Origin, which may lie
        /// at a sketch datum or world-origin projection far from the face.
        /// </summary>
        public static Vec3d BoundingCenter(IEnumerable<Vec3d> points, Vec3d fallback)
        {
            if (points == null) return fallback;

            var minX = double.PositiveInfinity;
            var minY = double.PositiveInfinity;
            var minZ = double.PositiveInfinity;
            var maxX = double.NegativeInfinity;
            var maxY = double.NegativeInfinity;
            var maxZ = double.NegativeInfinity;
            var count = 0;

            foreach (var pt in points)
            {
                if (double.IsNaN(pt.X) || double.IsNaN(pt.Y) || double.IsNaN(pt.Z)) continue;
                if (pt.X < minX) minX = pt.X;
                if (pt.Y < minY) minY = pt.Y;
                if (pt.Z < minZ) minZ = pt.Z;
                if (pt.X > maxX) maxX = pt.X;
                if (pt.Y > maxY) maxY = pt.Y;
                if (pt.Z > maxZ) maxZ = pt.Z;
                count += 1;
            }

            if (count == 0) return fallback;
            return new Vec3d((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
        }

        /// <summary>
        /// Translation needed to move a host face's true geometric center onto the spec
        /// origin.
        /// </summary>
        public static Vec3d TabAlignmentMove(Vec3d specOrigin, Vec3d faceCenter) =>
            new Vec3d(
                specOrigin.X - faceCenter.X,
                specOrigin.Y - faceCenter.Y,
                specOrigin.Z - faceCenter.Z);

        public static double PlaneDistance(Vec3d point, Vec3d planeOrigin, Vec3d unitNormal) =>
            Math.Abs(
                (point.X - planeOrigin.X) * unitNormal.X +
                (point.Y - planeOrigin.Y) * unitNormal.Y +
                (point.Z - planeOrigin.Z) * unitNormal.Z);

        /// <summary>
        /// Revit reports ConnectorElement.Origin either as the profile centre or as one of
        /// its four corners. Evaluate all five readings against the target origin and only
        /// accept a corner match when it lands cleanly on the target rather than mistaking
        /// an unrelated in-plane offset for a rectangular corner.
        /// </summary>
        public static Vec3d ResolveProfileCentre(
            Vec3d elementOrigin,
            bool isRound,
            Vec3d widthAxis,
            Vec3d heightAxis,
            double halfWidth,
            double halfHeight,
            Vec3d target,
            double cornerTolerance,
            out string reading)
        {
            reading = "centre";
            var best = elementOrigin;
            var centreDistance = Distance(elementOrigin, target);
            var bestDistance = centreDistance;
            if (isRound) return best;

            var maxCornerError = cornerTolerance > 0 ? cornerTolerance : centreDistance * 0.25;
            foreach (var sx in new[] { -1.0, 1.0 })
            {
                foreach (var sy in new[] { -1.0, 1.0 })
                {
                    var point = new Vec3d(
                        elementOrigin.X + widthAxis.X * (sx * halfWidth) + heightAxis.X * (sy * halfHeight),
                        elementOrigin.Y + widthAxis.Y * (sx * halfWidth) + heightAxis.Y * (sy * halfHeight),
                        elementOrigin.Z + widthAxis.Z * (sx * halfWidth) + heightAxis.Z * (sy * halfHeight));
                    var distance = Distance(point, target);
                    if (distance >= bestDistance - 1e-9 || distance > maxCornerError) continue;

                    best = point;
                    bestDistance = distance;
                    reading = sx > 0 ? (sy > 0 ? "corner++" : "corner+-") : (sy > 0 ? "corner-+" : "corner--");
                }
            }

            return best;
        }

        private static double Distance(Vec3d a, Vec3d b)
        {
            var dx = a.X - b.X;
            var dy = a.Y - b.Y;
            var dz = a.Z - b.Z;
            return Math.Sqrt(dx * dx + dy * dy + dz * dz);
        }

        private static double Length(Vec3d v) => Math.Sqrt(v.X * v.X + v.Y * v.Y + v.Z * v.Z);

        private static Vec3d Cross(Vec3d a, Vec3d b) =>
            new Vec3d(
                a.Y * b.Z - a.Z * b.Y,
                a.Z * b.X - a.X * b.Z,
                a.X * b.Y - a.Y * b.X);
    }
}
