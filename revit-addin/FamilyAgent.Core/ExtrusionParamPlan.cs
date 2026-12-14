using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace FamilyAgent.Core
{
    public sealed class ExtrusionOffsetPlan
    {
        public bool CanAssociate => !string.IsNullOrWhiteSpace(StartParam) || !string.IsNullOrWhiteSpace(EndParam);
        public bool SketchAtZero { get; set; }
        public string NormalAxis { get; set; } = "z";
        public string StartParam { get; set; }
        public string EndParam { get; set; }
        public string BaseParamForDerived { get; set; }
        public bool NeedsHalf { get; set; }
        public bool NeedsNegHalf { get; set; }
    }

    public sealed class DerivedHalfRequirement
    {
        public string SourceParam { get; set; }
        public bool NeedsHalf { get; set; }
        public bool NeedsNegHalf { get; set; }
    }

    /// <summary>
    /// Analyses raw spec expressions to identify extrusions, circles, boxes and connectors
    /// that can be driven natively through Revit parameter association or derived Half
    /// ("P / 2", "-P / 2") helper parameters before any dimension is created.
    /// </summary>
    public static class ExtrusionParamPlan
    {
        private static readonly Regex SingleParamRegex = new Regex(
            @"^\s*(?:\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_ ]*))\s*$",
            RegexOptions.Compiled);

        private static readonly Regex NegSingleParamRegex = new Regex(
            @"^\s*-\s*(?:\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_ ]*))\s*$",
            RegexOptions.Compiled);

        private static readonly Regex HalfDiv2Regex = new Regex(
            @"^\s*(-?)\s*(?:\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_ ]*))\s*/\s*2(?:\.0+)?\s*$",
            RegexOptions.Compiled);

        private static readonly Regex HalfMulRegex = new Regex(
            @"^\s*(-?)\s*0\.5\s*\*\s*(?:\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_ ]*))\s*$",
            RegexOptions.Compiled);

        public static bool TryZero(Num? value)
        {
            if (!value.HasValue) return true;
            var n = value.Value;
            if (!n.IsExpression) return Math.Abs(n.Value) < 1e-9;
            var trimmed = (n.Expression ?? string.Empty).Trim();
            return trimmed == "0" || trimmed == "0.0";
        }

        public static bool TrySingleLengthParam(
            Num? value,
            IDictionary<string, ResolvedParameter> byKey,
            out string paramName)
        {
            paramName = null;
            if (!value.HasValue || !value.Value.IsExpression || byKey == null) return false;
            var match = SingleParamRegex.Match(value.Value.Expression ?? string.Empty);
            if (!match.Success) return false;
            var candidate = (match.Groups[1].Success ? match.Groups[1].Value : match.Groups[2].Value).Trim();
            if (!IsUsableLengthParam(candidate, byKey, out var canonical)) return false;
            paramName = canonical;
            return true;
        }

        public static bool TryNegSingleLengthParam(
            Num? value,
            IDictionary<string, ResolvedParameter> byKey,
            out string paramName)
        {
            paramName = null;
            if (!value.HasValue || !value.Value.IsExpression || byKey == null) return false;
            var match = NegSingleParamRegex.Match(value.Value.Expression ?? string.Empty);
            if (!match.Success) return false;
            var candidate = (match.Groups[1].Success ? match.Groups[1].Value : match.Groups[2].Value).Trim();
            if (!IsUsableLengthParam(candidate, byKey, out var canonical)) return false;
            paramName = canonical;
            return true;
        }

        public static bool TryHalfLengthParam(
            Num? value,
            IDictionary<string, ResolvedParameter> byKey,
            out string paramName,
            out bool isNegative)
        {
            paramName = null;
            isNegative = false;
            if (!value.HasValue || !value.Value.IsExpression || byKey == null) return false;

            var expr = value.Value.Expression ?? string.Empty;
            var match = HalfDiv2Regex.Match(expr);
            if (!match.Success) match = HalfMulRegex.Match(expr);
            if (!match.Success) return false;

            isNegative = match.Groups[1].Value == "-";
            var candidate = (match.Groups[2].Success ? match.Groups[2].Value : match.Groups[3].Value).Trim();
            if (!IsUsableLengthParam(candidate, byKey, out var canonical)) return false;
            paramName = canonical;
            return true;
        }

        private static bool IsUsableLengthParam(
            string candidate,
            IDictionary<string, ResolvedParameter> byKey,
            out string canonical)
        {
            canonical = null;
            if (string.IsNullOrWhiteSpace(candidate)) return false;
            if (!byKey.TryGetValue(candidate, out var resolved)) return false;
            if (!string.Equals(resolved.Type, "Length", StringComparison.OrdinalIgnoreCase)) return false;
            if (!string.IsNullOrEmpty(resolved.Error)) return false;
            canonical = resolved.Name;
            return true;
        }

        public static ExtrusionOffsetPlan AnalyzeExtrusionOffsets(
            SolidPrimitive raw,
            ResolvedSolid resolved,
            ParameterSet parameters)
        {
            if (raw == null || resolved == null || parameters?.ByKey == null) return null;
            var byKey = parameters.ByKey;
            var kind = (resolved.Kind ?? string.Empty).Trim().ToLowerInvariant();

            if (kind == "box")
            {
                if (resolved.Size.Z <= 1e-6) return null;

                if (TryZero(raw.Origin.Z) && TrySingleLengthParam(raw.Size.Z, byKey, out var h))
                {
                    return new ExtrusionOffsetPlan
                    {
                        SketchAtZero = true,
                        NormalAxis = "z",
                        EndParam = h,
                    };
                }

                if (TryHalfLengthParam(raw.Origin.Z, byKey, out var p1, out var neg1) &&
                    neg1 &&
                    TrySingleLengthParam(raw.Size.Z, byKey, out var p2) &&
                    string.Equals(p1, p2, StringComparison.OrdinalIgnoreCase))
                {
                    return new ExtrusionOffsetPlan
                    {
                        SketchAtZero = true,
                        NormalAxis = "z",
                        BaseParamForDerived = p1,
                        NeedsHalf = true,
                        NeedsNegHalf = true,
                        StartParam = p1 + " Neg Half",
                        EndParam = p1 + " Half",
                    };
                }

                return null;
            }

            if (kind == "cylinder")
            {
                if (resolved.Height <= 1e-6) return null;
                var axis = (resolved.Axis ?? "z").Trim().ToLowerInvariant();
                var baseCoord = axis == "x" ? raw.Base.X : axis == "y" ? raw.Base.Y : raw.Base.Z;

                if (TryZero(baseCoord) && TrySingleLengthParam(raw.Height, byKey, out var h))
                {
                    return new ExtrusionOffsetPlan
                    {
                        SketchAtZero = true,
                        NormalAxis = axis,
                        EndParam = h,
                    };
                }

                if (TryHalfLengthParam(baseCoord, byKey, out var p1, out var neg1) &&
                    neg1 &&
                    TrySingleLengthParam(raw.Height, byKey, out var p2) &&
                    string.Equals(p1, p2, StringComparison.OrdinalIgnoreCase))
                {
                    return new ExtrusionOffsetPlan
                    {
                        SketchAtZero = true,
                        NormalAxis = axis,
                        BaseParamForDerived = p1,
                        NeedsHalf = true,
                        NeedsNegHalf = true,
                        StartParam = p1 + " Neg Half",
                        EndParam = p1 + " Half",
                    };
                }

                return null;
            }

            if (kind == "prism")
            {
                var plane = (resolved.Plane ?? "xy").Trim().ToLowerInvariant();
                var normalAxis = plane == "xy" ? "z" : plane == "xz" ? "y" : "x";

                // Symmetric [-P/2, +P/2] works identically for xy, yz, and xz (whose normal is -Y).
                if (TryHalfLengthParam(raw.From, byKey, out var p1, out var neg1) &&
                    neg1 &&
                    TryHalfLengthParam(raw.To, byKey, out var p2, out var neg2) &&
                    !neg2 &&
                    string.Equals(p1, p2, StringComparison.OrdinalIgnoreCase) &&
                    resolved.To > resolved.From + 1e-6)
                {
                    return new ExtrusionOffsetPlan
                    {
                        SketchAtZero = true,
                        NormalAxis = normalAxis,
                        BaseParamForDerived = p1,
                        NeedsHalf = true,
                        NeedsNegHalf = true,
                        StartParam = p1 + " Neg Half",
                        EndParam = p1 + " Half",
                    };
                }

                if (plane == "xy" || plane == "yz")
                {
                    if (TryZero(raw.From) &&
                        TrySingleLengthParam(raw.To, byKey, out var toParam) &&
                        resolved.To > 1e-6)
                    {
                        return new ExtrusionOffsetPlan
                        {
                            SketchAtZero = true,
                            NormalAxis = normalAxis,
                            EndParam = toParam,
                        };
                    }

                    if (TrySingleLengthParam(raw.From, byKey, out var fromParam) &&
                        TrySingleLengthParam(raw.To, byKey, out var endParam) &&
                        !string.Equals(fromParam, endParam, StringComparison.OrdinalIgnoreCase) &&
                        resolved.To > resolved.From + 1e-6)
                    {
                        return new ExtrusionOffsetPlan
                        {
                            SketchAtZero = true,
                            NormalAxis = normalAxis,
                            StartParam = fromParam,
                            EndParam = endParam,
                        };
                    }
                }
                else if (plane == "xz")
                {
                    // On xz, u=+X and v=+Z so normal = u x v = -Y.
                    // Extruding from 0 to -P along Y is +P along the extrusion normal (-Y).
                    if (TryNegSingleLengthParam(raw.From, byKey, out var p) &&
                        TryZero(raw.To) &&
                        resolved.From < -1e-6)
                    {
                        return new ExtrusionOffsetPlan
                        {
                            SketchAtZero = true,
                            NormalAxis = normalAxis,
                            EndParam = p,
                        };
                    }
                }
            }

            return null;
        }

        public static List<DerivedHalfRequirement> CollectDerivedHalfRequirements(
            FamilySpec spec,
            ParameterSet parameters)
        {
            var result = new List<DerivedHalfRequirement>();
            if (spec == null || parameters?.ByKey == null) return result;

            var byName = new Dictionary<string, DerivedHalfRequirement>(StringComparer.OrdinalIgnoreCase);

            void Require(string paramName, bool half, bool negHalf)
            {
                if (string.IsNullOrWhiteSpace(paramName)) return;
                if (!byName.TryGetValue(paramName, out var entry))
                {
                    entry = new DerivedHalfRequirement { SourceParam = paramName };
                    byName[paramName] = entry;
                    result.Add(entry);
                }
                entry.NeedsHalf |= half;
                entry.NeedsNegHalf |= negHalf;
            }

            foreach (var part in spec.Parts ?? new List<FamilyPart>())
            {
                var solid = part?.Solid;
                if (solid == null) continue;

                var kind = (solid.Kind ?? string.Empty).Trim().ToLowerInvariant();
                if (kind == "box")
                {
                    if (TryZero(solid.Origin.Z) == false &&
                        TryHalfLengthParam(solid.Origin.Z, parameters.ByKey, out var hz, out var negZ) &&
                        negZ &&
                        TrySingleLengthParam(solid.Size.Z, parameters.ByKey, out var sz) &&
                        string.Equals(hz, sz, StringComparison.OrdinalIgnoreCase))
                    {
                        Require(hz, half: true, negHalf: true);
                    }

                    if (TrySingleLengthParam(solid.Size.X, parameters.ByKey, out var wx))
                        Require(wx, half: true, negHalf: false);
                    if (TrySingleLengthParam(solid.Size.Y, parameters.ByKey, out var wy))
                        Require(wy, half: true, negHalf: false);
                }
                else if (kind == "cylinder")
                {
                    var axis = (solid.Axis ?? "z").Trim().ToLowerInvariant();
                    var baseCoord = axis == "x" ? solid.Base.X : axis == "y" ? solid.Base.Y : solid.Base.Z;
                    if (TryHalfLengthParam(baseCoord, parameters.ByKey, out var hl, out var negL) &&
                        negL &&
                        TrySingleLengthParam(solid.Height, parameters.ByKey, out var h) &&
                        string.Equals(hl, h, StringComparison.OrdinalIgnoreCase))
                    {
                        Require(hl, half: true, negHalf: true);
                    }

                    if (TryHalfLengthParam(solid.Radius, parameters.ByKey, out var d1, out var negD1) && !negD1)
                        Require(d1, half: true, negHalf: false);
                    if (TryHalfLengthParam(solid.InnerRadius, parameters.ByKey, out var d2, out var negD2) && !negD2)
                        Require(d2, half: true, negHalf: false);
                }
                else if (kind == "prism")
                {
                    if (TryHalfLengthParam(solid.From, parameters.ByKey, out var p1, out var neg1) &&
                        neg1 &&
                        TryHalfLengthParam(solid.To, parameters.ByKey, out var p2, out var neg2) &&
                        !neg2 &&
                        string.Equals(p1, p2, StringComparison.OrdinalIgnoreCase))
                    {
                        Require(p1, half: true, negHalf: true);
                    }
                }

                foreach (var cut in part.Cuts ?? new List<SolidPrimitive>())
                {
                    if (cut == null) continue;
                    if (TryHalfLengthParam(cut.Radius, parameters.ByKey, out var cd, out var negCd) && !negCd)
                        Require(cd, half: true, negHalf: false);
                }
            }

            foreach (var connector in spec.Connectors ?? new List<MepConnector>())
            {
                if (connector == null) continue;
                if (TrySingleLengthParam(connector.Diameter, parameters.ByKey, out var cd))
                    Require(cd, half: true, negHalf: false);
            }

            return result;
        }
    }
}
