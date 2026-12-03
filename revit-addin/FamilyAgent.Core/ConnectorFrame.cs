using System;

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

        private static double Length(Vec3d v) => Math.Sqrt(v.X * v.X + v.Y * v.Y + v.Z * v.Z);

        private static Vec3d Cross(Vec3d a, Vec3d b) =>
            new Vec3d(
                a.Y * b.Z - a.Z * b.Y,
                a.Z * b.X - a.X * b.Z,
                a.X * b.Y - a.Y * b.X);
    }
}
