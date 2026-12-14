using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using FamilyAgent.Core;
using Newtonsoft.Json;

namespace FamilyAgent.SelfTest
{
    internal static class Program
    {
        private static int _failures;

        private static void Check(string name, Action test)
        {
            try
            {
                test();
                Console.WriteLine($"PASS  {name}");
            }
            catch (Exception ex)
            {
                _failures += 1;
                Console.WriteLine($"FAIL  {name}");
                Console.WriteLine($"      {ex.Message}");
            }
        }

        private static void Expect(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
        }

        private static void ExpectClose(double actual, double expected, double tolerance, string message)
        {
            if (Math.Abs(actual - expected) > tolerance)
                throw new Exception($"{message}: expected {expected}, got {actual}");
        }

        private static string FindSelfTestFixture(string fileName)
        {
            var directory = new DirectoryInfo(AppContext.BaseDirectory);
            while (directory != null)
            {
                var direct = Path.Combine(directory.FullName, "Fixtures", fileName);
                if (File.Exists(direct)) return direct;
                var fromRoot = Path.Combine(
                    directory.FullName, "revit-addin", "FamilyAgent.SelfTest", "Fixtures", fileName);
                if (File.Exists(fromRoot)) return fromRoot;
                directory = directory.Parent;
            }
            throw new FileNotFoundException($"Could not find SelfTest fixture Fixtures/{fileName}");
        }

        private static string FindExamplesDir()
        {
            var directory = new DirectoryInfo(AppContext.BaseDirectory);
            while (directory != null)
            {
                var candidate = Path.Combine(directory.FullName, "spec", "examples");
                if (Directory.Exists(candidate)) return candidate;
                directory = directory.Parent;
            }
            throw new DirectoryNotFoundException("Could not find spec/examples");
        }

        private static string FindExample()
        {
            var candidate = Path.Combine(FindExamplesDir(), "fcu-080.json");
            if (File.Exists(candidate)) return candidate;
            throw new FileNotFoundException("Could not find spec/examples/fcu-080.json");
        }

        private static int Main(string[] args)
        {
            if (args != null && args.Any(argument => argument == "--dump-parity"))
            {
                return DumpParity();
            }

            var lookup = new Func<string, double>(name =>
            {
                switch (name.ToLowerInvariant())
                {
                    case "casing length": return 1910;
                    case "flange width": return 30;
                    default: throw new ExpressionException($"Unknown parameter \"{name}\"");
                }
            });

            Check("arithmetic precedence", () =>
            {
                ExpectClose(Expression.Evaluate("1 + 2 * 3", lookup), 7, 1e-9, "1 + 2 * 3");
                ExpectClose(Expression.Evaluate("2 ^ 3 ^ 2", lookup), 512, 1e-9, "2 ^ 3 ^ 2");
            });

            Check("parameter references", () =>
            {
                ExpectClose(Expression.Evaluate("[Casing Length] + 2 * [Flange Width]", lookup), 1970, 1e-6, "overall width");
            });

            Check("unit literals", () =>
            {
                ExpectClose(Expression.Evaluate("1in + 1ft", lookup), 330.2, 1e-6, "inches and feet");
                ExpectClose(Expression.Evaluate("560mm - 140mm", lookup), 420, 1e-9, "mm literals");
            });

            Check("functions use degrees", () =>
            {
                ExpectClose(Expression.Evaluate("sin(30)", lookup), 0.5, 1e-9, "sin 30");
                ExpectClose(Expression.Evaluate("round(2.5)", lookup), 3, 1e-9, "round half away");
                ExpectClose(Expression.Evaluate("pi()", lookup), Math.PI, 1e-9, "pi()");
            });

            Check("division by zero is reported", () =>
            {
                try
                {
                    Expression.Evaluate("1 / 0", lookup);
                    throw new Exception("expected an exception");
                }
                catch (ExpressionException ex)
                {
                    Expect(ex.Message.Contains("zero"), "message should mention zero");
                }
            });

            Check("example spec loads and resolves", () =>
            {
                var json = File.ReadAllText(FindExample());
                var spec = SpecLoader.Load(json);
                var parameters = ParameterResolver.Resolve(spec);
                var model = GeometryResolver.Resolve(spec, parameters);

                Expect(spec.Name.StartsWith("Trane"), "family name");
                Expect(model.Warnings.Count == 0, $"unexpected warnings: {string.Join("; ", model.Warnings)}");
                Expect(model.Parts.Count == 13, $"expected 13 parts, got {model.Parts.Count}");

                var size = model.Bounds.Size;
                ExpectClose(size.X, 2020, 0.01, "overall width");
                ExpectClose(size.Z, 605, 0.01, "overall height");

                var casingLength = parameters.ByKey["Casing Length"];
                Expect(casingLength.Formula == null, "Casing Length is a base size");
                ExpectClose(casingLength.Number ?? -1, 1910, 0.01, "Casing Length value");
            });

            Check("frustum resolves with the larger-radius bounds", () =>
            {
                const string json = @"{
                  ""name"": ""Cone"",
                  ""category"": ""Generic Model"",
                  ""parameters"": [],
                  ""parts"": [{
                    ""id"": ""cone"",
                    ""name"": ""Cone"",
                    ""solid"": {
                      ""kind"": ""frustum"",
                      ""base"": { ""x"": 0, ""y"": 0, ""z"": 0 },
                      ""radiusBottom"": 200,
                      ""radiusTop"": 80,
                      ""height"": 300
                    }
                  }]
                }";

                var spec = SpecLoader.Load(json);
                var parameters = ParameterResolver.Resolve(spec);
                var model = GeometryResolver.Resolve(spec, parameters);

                Expect(model.Warnings.Count == 0, $"unexpected warnings: {string.Join("; ", model.Warnings)}");
                Expect(model.Parts.Count == 1, "one part");

                var solid = model.Parts[0].Solid;
                Expect(solid.Kind == "frustum", "kind");
                ExpectClose(solid.RadiusBottom, 200, 1e-9, "radiusBottom");
                ExpectClose(solid.RadiusTop, 80, 1e-9, "radiusTop");

                var bounds = GeometryResolver.BoundsOf(solid);
                ExpectClose(bounds.MaxX - bounds.MinX, 400, 1e-9, "width");
                ExpectClose(bounds.MaxZ - bounds.MinZ, 300, 1e-9, "height");
            });

            Check("bend resolves with an elbow envelope", () =>
            {
                const string json = @"{
                  ""name"": ""Elbow"",
                  ""category"": ""Pipe Fitting"",
                  ""parameters"": [],
                  ""parts"": [{
                    ""id"": ""elbow"",
                    ""name"": ""Elbow"",
                    ""solid"": {
                      ""kind"": ""bend"",
                      ""center"": { ""x"": 0, ""y"": 0, ""z"": 0 },
                      ""radius"": 150,
                      ""tubeRadius"": 40,
                      ""angle"": 90,
                      ""plane"": ""xy""
                    }
                  }]
                }";

                var spec = SpecLoader.Load(json);
                var parameters = ParameterResolver.Resolve(spec);
                var model = GeometryResolver.Resolve(spec, parameters);

                Expect(model.Warnings.Count == 0, $"unexpected warnings: {string.Join("; ", model.Warnings)}");
                Expect(model.Parts.Count == 1, "one part");

                var solid = model.Parts[0].Solid;
                Expect(solid.Kind == "bend", "kind");
                ExpectClose(solid.Radius, 150, 1e-9, "radius");
                ExpectClose(solid.TubeRadius, 40, 1e-9, "tubeRadius");
                ExpectClose(solid.Angle, 90, 1e-9, "angle");

                var bounds = GeometryResolver.BoundsOf(solid);
                ExpectClose(bounds.MaxX - bounds.MinX, 190, 1e-6, "width");
                ExpectClose(bounds.MaxY - bounds.MinY, 190, 1e-6, "depth");
                ExpectClose(bounds.MaxZ - bounds.MinZ, 80, 1e-6, "height");
            });

            Check("part anchor is resolved", () =>
            {
                const string json = @"{
                  ""name"": ""Anchored"",
                  ""category"": ""Generic Model"",
                  ""parameters"": [],
                  ""parts"": [{
                    ""id"": ""body"",
                    ""name"": ""Body"",
                    ""anchor"": { ""x"": ""min"", ""z"": ""max"" },
                    ""solid"": {
                      ""kind"": ""box"",
                      ""origin"": { ""x"": 0, ""y"": 0, ""z"": 0 },
                      ""size"": { ""x"": 100, ""y"": 100, ""z"": 100 }
                    }
                  }]
                }";

                var spec = SpecLoader.Load(json);
                var parameters = ParameterResolver.Resolve(spec);
                var model = GeometryResolver.Resolve(spec, parameters);

                Expect(model.Parts.Count == 1, "one part");
                var anchor = model.Parts[0].Anchor;
                Expect(anchor != null, "anchor present");
                Expect(anchor.X == "min", "x = min");
                Expect(anchor.Z == "max", "z = max");
                Expect(anchor.ForAxis("y") == null, "y unset");
            });

            Check("formula errors do not throw", () =>
            {
                var spec = new FamilySpec
                {
                    Name = "Broken",
                    Parts = new List<FamilyPart>
                    {
                        new FamilyPart
                        {
                            Id = "one",
                            Name = "One",
                            Solid = new SolidPrimitive
                            {
                                Kind = "box",
                                Origin = new Vec3(0, 0, 0),
                                Size = new Vec3("nope(", 100, 100),
                            },
                        },
                    },
                    Parameters = new List<FamilyParameter>
                    {
                        new FamilyParameter { Name = "A", Type = "Length", Formula = "[Missing] * 2" },
                    },
                };

                var parameters = ParameterResolver.Resolve(spec);
                var model = GeometryResolver.Resolve(spec, parameters);
                Expect(parameters.Errors.Count > 0, "parameter error expected");
                Expect(model.Warnings.Count > 0, "geometry warning expected");
                Expect(model.Parts.Count == 0, "broken part should be skipped");
            });

            Check("loft resolves both profiles to one ring", () =>
            {
                const string json = @"{
                  ""name"": ""Transition"",
                  ""category"": ""Duct Transition"",
                  ""parameters"": [],
                  ""parts"": [{
                    ""id"": ""transition"",
                    ""name"": ""Transition"",
                    ""solid"": {
                      ""kind"": ""loft"",
                      ""axis"": ""z"",
                      ""segments"": 16,
                      ""sections"": [
                        { ""at"": 0, ""profile"": { ""kind"": ""rect"", ""width"": 500, ""height"": 300 } },
                        { ""at"": 400, ""profile"": { ""kind"": ""circle"", ""radius"": 150 } }
                      ]
                    }
                  }]
                }";

                var spec = SpecLoader.Load(json);
                var parameters = ParameterResolver.Resolve(spec);
                var model = GeometryResolver.Resolve(spec, parameters);

                Expect(model.Warnings.Count == 0, $"unexpected warnings: {string.Join("; ", model.Warnings)}");
                Expect(model.Parts.Count == 1, "one part");
                var solid = model.Parts[0].Solid;
                Expect(solid.Kind == "loft", "kind");
                Expect(solid.Sections.Count == 2, "two sections");
                Expect(solid.Sections[0].Points.Count == solid.Sections[1].Points.Count, "same ring size");

                var bounds = GeometryResolver.BoundsOf(solid);
                ExpectClose(bounds.MaxX - bounds.MinX, 500, 1e-6, "width");
                ExpectClose(bounds.MaxY - bounds.MinY, 300, 1e-6, "depth");
                ExpectClose(bounds.MaxZ - bounds.MinZ, 400, 1e-6, "height");
            });

            Check("revolve resolves profile into native revolution envelope", () =>
            {
                const string json = @"{
                  ""name"": ""Handwheel"",
                  ""category"": ""Pipe Fitting"",
                  ""parameters"": [],
                  ""parts"": [{
                    ""id"": ""wheel"",
                    ""name"": ""Handwheel"",
                    ""solid"": {
                      ""kind"": ""revolve"",
                      ""axis"": ""z"",
                      ""origin"": { ""x"": 0, ""y"": 0, ""z"": 100 },
                      ""points"": [
                        [0, 0],
                        [80, 0],
                        [70, 20],
                        [0, 20]
                      ],
                      ""angle"": 360,
                      ""startAngle"": 0
                    }
                  }]
                }";

                var spec = SpecLoader.Load(json);
                var parameters = ParameterResolver.Resolve(spec);
                var model = GeometryResolver.Resolve(spec, parameters);

                Expect(model.Warnings.Count == 0, $"unexpected warnings: {string.Join("; ", model.Warnings)}");
                Expect(model.Parts.Count == 1, "one part");
                var solid = model.Parts[0].Solid;
                Expect(solid.Kind == "revolve", "kind");

                var bounds = GeometryResolver.BoundsOf(solid);
                ExpectClose(bounds.MaxX - bounds.MinX, 160, 1e-6, "width");
                ExpectClose(bounds.MaxY - bounds.MinY, 160, 1e-6, "depth");
                ExpectClose(bounds.MaxZ - bounds.MinZ, 20, 1e-6, "height");
            });

            Check("tube resolves an arbitrary-axis envelope", () =>
            {
                const string json = @"{
                  ""name"": ""Inclined Branch"",
                  ""category"": ""Pipe Fitting"",
                  ""parameters"": [],
                  ""parts"": [{
                    ""id"": ""branch"",
                    ""name"": ""Inclined Branch"",
                    ""solid"": {
                      ""kind"": ""tube"",
                      ""start"": { ""x"": 0, ""y"": 0, ""z"": 0 },
                      ""end"": { ""x"": 100, ""y"": 0, ""z"": 100 },
                      ""radius"": 20
                    }
                  }]
                }";

                var spec = SpecLoader.Load(json);
                var parameters = ParameterResolver.Resolve(spec);
                var model = GeometryResolver.Resolve(spec, parameters);

                Expect(model.Warnings.Count == 0, $"unexpected warnings: {string.Join("; ", model.Warnings)}");
                Expect(model.Parts.Count == 1, "one part");
                var solid = model.Parts[0].Solid;
                Expect(solid.Kind == "tube", "kind");

                var bounds = GeometryResolver.BoundsOf(solid);
                var extent = 20.0 * Math.Sqrt(0.5);
                ExpectClose(bounds.MinX, -extent, 1e-6, "min x");
                ExpectClose(bounds.MaxX, 100 + extent, 1e-6, "max x");
                ExpectClose(bounds.MinY, -20, 1e-6, "min y");
                ExpectClose(bounds.MaxY, 20, 1e-6, "max y");
                ExpectClose(bounds.MinZ, -extent, 1e-6, "min z");
                ExpectClose(bounds.MaxZ, 100 + extent, 1e-6, "max z");
            });

            Check("every example spec resolves in the C# resolver", () =>
            {
                var examples = FindExamplesDir();
                var files = Directory.GetFiles(examples, "*.json");
                Expect(files.Length >= 3, "expected at least three example specs");

                foreach (var file in files)
                {
                    var name = Path.GetFileName(file);
                    var spec = SpecLoader.Load(File.ReadAllText(file));
                    var parameters = ParameterResolver.Resolve(spec);
                    Expect(
                        parameters.Errors.Count == 0,
                        $"{name}: {string.Join("; ", parameters.Errors)}");

                    var model = GeometryResolver.Resolve(spec, parameters);
                    Expect(model.Parts.Count > 0, $"{name} produced no parts");
                    Expect(
                        model.Bounds.Size.X > 0 && model.Bounds.Size.Y > 0 && model.Bounds.Size.Z > 0,
                        $"{name} has empty bounds");
                }
            });

            Check("cable tray and pipe fittings map to their BuiltInCategory", () =>
            {
                Expect(
                    CategoryCatalog.BuiltInCategoryName("Cable Tray Fitting") == "OST_CableTrayFitting",
                    "Cable Tray Fitting should map to OST_CableTrayFitting");
                Expect(
                    CategoryCatalog.BuiltInCategoryName("cable tray fitting") == "OST_CableTrayFitting",
                    "the mapping is case-insensitive");
                Expect(
                    CategoryCatalog.BuiltInCategoryName("Pipe Fitting") == "OST_PipeFitting",
                    "Pipe Fitting should map to OST_PipeFitting");
                Expect(
                    CategoryCatalog.BuiltInCategoryName("Unknown Category") == null,
                    "unknown categories must not be mapped");
            });

            Check("fitting categories expose a part type", () =>
            {
                Expect(CategoryCatalog.IsFittingCategory("Cable Tray Fitting"), "cable tray is a fitting");
                Expect(CategoryCatalog.IsFittingCategory("Duct Fitting"), "duct is a fitting");
                Expect(!CategoryCatalog.IsFittingCategory("Electrical Equipment"), "equipment is not a fitting");
                Expect(CategoryCatalog.PartTypeName("tee") == "Tee", "part type is normalized");
                Expect(CategoryCatalog.PartTypeName("Banana") == null, "an unknown part type is rejected");
            });

            Check("a cable tray fitting spec keeps category and part type", () =>
            {
                var spec = SpecLoader.Load(
                    "{\"schemaVersion\":\"1.0\",\"name\":\"Cable Tray Tee\",\"category\":\"Cable Tray Fitting\"," +
                    "\"partType\":\"Tee\",\"units\":\"mm\",\"parameters\":[],\"parts\":[{\"id\":\"body\"," +
                    "\"name\":\"Body\",\"solid\":{\"kind\":\"box\",\"origin\":{\"x\":0,\"y\":0,\"z\":0}," +
                    "\"size\":{\"x\":600,\"y\":300,\"z\":100}}}]}");

                Expect(spec.Category == "Cable Tray Fitting", "category survives loading");
                Expect(spec.PartType == "Tee", "partType survives loading");
                Expect(
                    CategoryCatalog.BuiltInCategoryName(spec.Category) == "OST_CableTrayFitting",
                    "category maps to the Revit category");
            });

            Check("blind cut policy matches the spec-core rule", () =>
            {
                // A 94 mm prism with a blind cut uses the boolean path (no skip).
                var thickRemaining = PrismCutPolicy.RemainingForBlindCut(0, 94, 0, 10);
                Expect(!PrismCutPolicy.IsTooThinForBoolean(94, thickRemaining), "94 mm prism must not skip");
                Expect(thickRemaining > 80, "most of the 94 mm block remains");

                // A 2 mm sheet with 1.5 mm cut leaves 0.5 mm: too fragile for a boolean.
                var thinRemaining = PrismCutPolicy.RemainingForBlindCut(0, 2, 0, 1.5);
                Expect(thickRemaining > 80 && thinRemaining < 0.8, "0.5 mm remains under the cut");
                Expect(PrismCutPolicy.IsTooThinForBoolean(2, thinRemaining), "2 mm sheet must keep native");

                // A through cut leaves nothing to protect.
                Expect(
                    double.IsPositiveInfinity(PrismCutPolicy.RemainingForBlindCut(0, 2, -1, 3)),
                    "a through cut reports infinite remaining material");
            });

            Check("cable tray cross builds 4 plan centerline segments without warnings", () =>
            {
                var crossPath = FindSelfTestFixture("cable-tray-cross-400x100.json");
                var spec = SpecLoader.Load(File.ReadAllText(crossPath));
                var parameters = ParameterResolver.Resolve(spec);
                Expect(parameters.Errors.Count == 0, $"parameter errors: {string.Join("; ", parameters.Errors)}");

                var model = GeometryResolver.Resolve(spec, parameters);
                Expect(model.Warnings.Count == 0, $"geometry warnings: {string.Join("; ", model.Warnings)}");
                Expect(model.Category == "Cable Tray Fitting", "category preserved");
                Expect(model.Connectors.Count == 4, "4 connectors preserved");

                var segments = CableTrayPlan.Build(model.Connectors, parameters, model.Bounds);
                Expect(segments.Count == 4, "expected 4 centerline segments for 4-way cross");
                foreach (var seg in segments)
                {
                    var len = Math.Sqrt(
                        (seg.EndX - seg.StartX) * (seg.EndX - seg.StartX) +
                        (seg.EndY - seg.StartY) * (seg.EndY - seg.StartY));
                    Expect(len > 0.5, $"expected non-zero segment length (> 0.5 ft), got {len:F3}");
                }
            });

            Check("tilted 45-degree connector keeps diagonal direction and orthonormal frame", () =>
            {
                var basis = ConnectorFrame.Resolve(0, 0.707, -0.707);
                Expect(!basis.IsAxisAligned, "45-degree vector must not be treated as axis-aligned");
                ExpectClose(basis.Direction.X, 0.0, 1e-6, "direction x");
                ExpectClose(basis.Direction.Y, Math.Sqrt(0.5), 1e-5, "direction y");
                ExpectClose(basis.Direction.Z, -Math.Sqrt(0.5), 1e-5, "direction z");

                var dotWU =
                    basis.WidthAxis.X * basis.Direction.X +
                    basis.WidthAxis.Y * basis.Direction.Y +
                    basis.WidthAxis.Z * basis.Direction.Z;
                var dotHU =
                    basis.HeightAxis.X * basis.Direction.X +
                    basis.HeightAxis.Y * basis.Direction.Y +
                    basis.HeightAxis.Z * basis.Direction.Z;
                ExpectClose(dotWU, 0.0, 1e-6, "widthAxis orthogonal to direction");
                ExpectClose(dotHU, 0.0, 1e-6, "heightAxis orthogonal to direction");

                // Right-handed frame: WidthAxis x HeightAxis == Direction.
                var crossX = basis.WidthAxis.Y * basis.HeightAxis.Z - basis.WidthAxis.Z * basis.HeightAxis.Y;
                var crossY = basis.WidthAxis.Z * basis.HeightAxis.X - basis.WidthAxis.X * basis.HeightAxis.Z;
                var crossZ = basis.WidthAxis.X * basis.HeightAxis.Y - basis.WidthAxis.Y * basis.HeightAxis.X;
                ExpectClose(crossX, basis.Direction.X, 1e-6, "normal x");
                ExpectClose(crossY, basis.Direction.Y, 1e-6, "normal y");
                ExpectClose(crossZ, basis.Direction.Z, 1e-6, "normal z");

                var axisAligned = ConnectorFrame.Resolve(0.01, 1.0, 0.0);
                Expect(axisAligned.IsAxisAligned, "tiny jitter stays on axis-aligned box host");
            });

            Check("tilted 45-degree host face aligns on bounding center rather than PlanarFace.Origin", () =>
            {
                var cos45 = Math.Cos(Math.PI / 4.0);
                var sin45 = Math.Sin(Math.PI / 4.0);
                var basis = ConnectorFrame.Resolve(0, cos45, sin45);
                Expect(!basis.IsAxisAligned, "45-degree +Y/+Z outlet must use tilted tab");

                // Matches conn-port-2 on the 45-degree vertical bend cable ladder (mm).
                var specOrigin = new Vec3d(0.0, 200.0 + 220.0 * cos45 - 50.0 * sin45, 220.0 * sin45 + 50.0 * cos45);
                const double halfTab = 6.0;
                const double tabThickness = 2.0;

                Vec3d Corner(double su, double sv, double along) => new Vec3d(
                    specOrigin.X + basis.WidthAxis.X * (su * halfTab) + basis.HeightAxis.X * (sv * halfTab) + basis.Direction.X * along,
                    specOrigin.Y + basis.WidthAxis.Y * (su * halfTab) + basis.HeightAxis.Y * (sv * halfTab) + basis.Direction.Y * along,
                    specOrigin.Z + basis.WidthAxis.Z * (su * halfTab) + basis.HeightAxis.Z * (sv * halfTab) + basis.Direction.Z * along);

                var frontCorners = new[]
                {
                    Corner(-1, -1, 0),
                    Corner( 1, -1, 0),
                    Corner( 1,  1, 0),
                    Corner(-1,  1, 0),
                };
                var backCorners = new[]
                {
                    Corner(-1, -1, -tabThickness),
                    Corner( 1, -1, -tabThickness),
                    Corner( 1,  1, -tabThickness),
                    Corner(-1,  1, -tabThickness),
                };

                // Simulate Revit's PlanarFace.Origin sitting at the world origin projected onto the 45-deg plane.
                var dotOrigin = specOrigin.X * basis.Direction.X + specOrigin.Y * basis.Direction.Y + specOrigin.Z * basis.Direction.Z;
                var offCenterFaceOrigin = new Vec3d(
                    dotOrigin * basis.Direction.X,
                    dotOrigin * basis.Direction.Y,
                    dotOrigin * basis.Direction.Z);
                var bogusMove = ConnectorFrame.TabAlignmentMove(specOrigin, offCenterFaceOrigin);
                var bogusLen = Math.Sqrt(bogusMove.X * bogusMove.X + bogusMove.Y * bogusMove.Y + bogusMove.Z * bogusMove.Z);
                Expect(bogusLen > 90.0, $"expected PlanarFace.Origin drift > 90 mm on 45-deg plane, got {bogusLen:F2}");

                var frontCenter = ConnectorFrame.BoundingCenter(frontCorners, offCenterFaceOrigin);
                var backCenter = ConnectorFrame.BoundingCenter(backCorners, offCenterFaceOrigin);
                ExpectClose(frontCenter.X, specOrigin.X, 1e-9, "front face center x");
                ExpectClose(frontCenter.Y, specOrigin.Y, 1e-9, "front face center y");
                ExpectClose(frontCenter.Z, specOrigin.Z, 1e-9, "front face center z");

                var realMove = ConnectorFrame.TabAlignmentMove(specOrigin, frontCenter);
                ExpectClose(realMove.X, 0.0, 1e-9, "zero alignment drift x");
                ExpectClose(realMove.Y, 0.0, 1e-9, "zero alignment drift y");
                ExpectClose(realMove.Z, 0.0, 1e-9, "zero alignment drift z");

                var frontPlaneDist = ConnectorFrame.PlaneDistance(frontCenter, specOrigin, basis.Direction);
                var backPlaneDist = ConnectorFrame.PlaneDistance(backCenter, specOrigin, basis.Direction);
                Expect(frontPlaneDist < 1e-9 && Math.Abs(backPlaneDist - tabThickness) < 1e-9,
                    "front face sits on spec origin while back face sits behind by thickness");

                // ProfileCentre must stay on "centre" at specOrigin, reject bogus corners under
                // PlanarFace.Origin drift, and still recover true rectangular corner anchors.
                var resolvedAtOrigin = ConnectorFrame.ResolveProfileCentre(
                    specOrigin, false, basis.WidthAxis, basis.HeightAxis, 150.0, 50.0, specOrigin, 10.0, out var readingCenter);
                Expect(readingCenter == "centre", $"expected centre reading, got {readingCenter}");
                ExpectClose(resolvedAtOrigin.Y, specOrigin.Y, 1e-9, "profile centre y");

                ConnectorFrame.ResolveProfileCentre(
                    offCenterFaceOrigin, false, basis.WidthAxis, basis.HeightAxis, 50.0, 50.0, specOrigin, 10.0, out var readingDrift);
                Expect(readingDrift == "centre", $"in-plane face.Origin drift must not snap to corner, got {readingDrift}");

                var anchoredAtCorner = new Vec3d(
                    specOrigin.X - basis.WidthAxis.X * 150.0 - basis.HeightAxis.X * 50.0,
                    specOrigin.Y - basis.WidthAxis.Y * 150.0 - basis.HeightAxis.Y * 50.0,
                    specOrigin.Z - basis.WidthAxis.Z * 150.0 - basis.HeightAxis.Z * 50.0);
                var recoveredCorner = ConnectorFrame.ResolveProfileCentre(
                    anchoredAtCorner, false, basis.WidthAxis, basis.HeightAxis, 150.0, 50.0, specOrigin, 10.0, out var readingCorner);
                Expect(readingCorner == "corner++", $"expected corner++ recovery, got {readingCorner}");
                ExpectClose(recoveredCorner.X, specOrigin.X, 1e-9, "recovered corner x");
                ExpectClose(recoveredCorner.Y, specOrigin.Y, 1e-9, "recovered corner y");
                ExpectClose(recoveredCorner.Z, specOrigin.Z, 1e-9, "recovered corner z");
            });

            Check("extrusion param plan detects symmetric, zero-based and diameter half parameters", () =>
            {
                var spec = SpecLoader.Load(@"{
                    ""name"": ""Test Valve"",
                    ""category"": ""Pipe Fitting"",
                    ""parameters"": [
                        { ""name"": ""Outer Diameter"", ""type"": ""Length"", ""value"": 100 },
                        { ""name"": ""Body Length"", ""type"": ""Length"", ""value"": 200 },
                        { ""name"": ""Flange Thickness"", ""type"": ""Length"", ""value"": 20 },
                        { ""name"": ""Plate Width"", ""type"": ""Length"", ""value"": 150 },
                        { ""name"": ""Plate Depth"", ""type"": ""Length"", ""value"": 120 },
                        { ""name"": ""Finish"", ""type"": ""Material"", ""value"": ""Brass"" }
                    ],
                    ""parts"": [
                        {
                            ""id"": ""cyl-sym"",
                            ""solid"": {
                                ""kind"": ""cylinder"",
                                ""axis"": ""x"",
                                ""base"": { ""x"": ""-[Body Length]/2"", ""y"": 0, ""z"": 0 },
                                ""radius"": ""[Outer Diameter]/2"",
                                ""height"": ""[Body Length]""
                            }
                        },
                        {
                            ""id"": ""box-z"",
                            ""solid"": {
                                ""kind"": ""box"",
                                ""origin"": { ""x"": 0, ""y"": 0, ""z"": 0 },
                                ""size"": { ""x"": ""[Plate Width]"", ""y"": ""[Plate Depth]"", ""z"": ""[Flange Thickness]"" }
                            }
                        },
                        {
                            ""id"": ""prism-xz"",
                            ""solid"": {
                                ""kind"": ""prism"",
                                ""plane"": ""xz"",
                                ""points"": [[0, 0], [50, 0], [50, 50]],
                                ""from"": ""-[Plate Depth]/2"",
                                ""to"": ""[Plate Depth]/2""
                            }
                        }
                    ],
                    ""connectors"": [
                        {
                            ""id"": ""p1"",
                            ""systemType"": ""Hydronic Supply"",
                            ""shape"": ""round"",
                            ""origin"": { ""x"": -100, ""y"": 0, ""z"": 0 },
                            ""directionVector"": { ""x"": -1, ""y"": 0, ""z"": 0 },
                            ""diameter"": ""[Outer Diameter]""
                        }
                    ]
                }");

                var parameters = ParameterResolver.Resolve(spec);
                Expect(parameters.ByKey["Finish"].Text == "Brass", "material parameter keeps text name");
                var model = GeometryResolver.Resolve(spec, parameters);

                var cylPlan = ExtrusionParamPlan.AnalyzeExtrusionOffsets(spec.Parts[0].Solid, model.Parts[0].Solid, parameters);
                Expect(cylPlan != null && cylPlan.CanAssociate && cylPlan.SketchAtZero, "symmetric cylinder associates");
                Expect(cylPlan.StartParam == "Body Length Neg Half" && cylPlan.EndParam == "Body Length Half",
                    $"unexpected cylinder start/end params: {cylPlan.StartParam} / {cylPlan.EndParam}");

                var boxPlan = ExtrusionParamPlan.AnalyzeExtrusionOffsets(spec.Parts[1].Solid, model.Parts[1].Solid, parameters);
                Expect(boxPlan != null && boxPlan.CanAssociate && boxPlan.EndParam == "Flange Thickness" && boxPlan.StartParam == null,
                    "zero-based box associates EndParam to Flange Thickness");

                var prismPlan = ExtrusionParamPlan.AnalyzeExtrusionOffsets(spec.Parts[2].Solid, model.Parts[2].Solid, parameters);
                Expect(prismPlan != null && prismPlan.CanAssociate && prismPlan.NormalAxis == "y",
                    "symmetric xz prism associates along y");

                var halfReqs = ExtrusionParamPlan.CollectDerivedHalfRequirements(spec, parameters);
                var bodyReq = halfReqs.Find(r => r.SourceParam == "Body Length");
                var odReq = halfReqs.Find(r => r.SourceParam == "Outer Diameter");
                var depthReq = halfReqs.Find(r => r.SourceParam == "Plate Depth");
                Expect(bodyReq != null && bodyReq.NeedsHalf && bodyReq.NeedsNegHalf, "Body Length needs Half and Neg Half");
                Expect(odReq != null && odReq.NeedsHalf && !odReq.NeedsNegHalf, "Outer Diameter needs Half for circle & connector");
                Expect(depthReq != null && depthReq.NeedsHalf && depthReq.NeedsNegHalf, "Plate Depth needs Half and Neg Half");
            });

            Console.WriteLine();
            Console.WriteLine(_failures == 0 ? "All core checks passed." : $"{_failures} check(s) failed.");
            return _failures == 0 ? 0 : 1;
        }

        /// <summary>
        /// Machine-readable dump used by scripts/parity.mjs to compare the TS and C#
        /// resolvers on every example spec. Kept out of the normal self-test output so
        /// the console checks stay readable.
        /// </summary>
        private static int DumpParity()
        {
            var examples = FindExamplesDir();
            var files = Directory.GetFiles(examples, "*.json");
            Array.Sort(files, StringComparer.OrdinalIgnoreCase);
            var results = new List<object>();

            foreach (var file in files)
            {
                var name = Path.GetFileName(file);
                try
                {
                    var spec = SpecLoader.Load(File.ReadAllText(file));
                    var parameters = ParameterResolver.Resolve(spec);
                    var model = GeometryResolver.Resolve(spec, parameters);

                    var partBounds = new List<object>();
                    foreach (var part in model.Parts)
                    {
                        var bounds = GeometryResolver.BoundsOf(part.Solid);
                        partBounds.Add(new
                        {
                            id = part.Id,
                            min = new { x = bounds.MinX, y = bounds.MinY, z = bounds.MinZ },
                            max = new { x = bounds.MaxX, y = bounds.MaxY, z = bounds.MaxZ },
                        });
                    }

                    results.Add(new
                    {
                        file = name,
                        ok = parameters.Errors.Count == 0,
                        errors = parameters.Errors,
                        parts = model.Parts.Count,
                        instances = model.Instances,
                        parameters = parameters.Ordered.Count,
                        bounds = new
                        {
                            min = new
                            {
                                x = model.Bounds.MinX,
                                y = model.Bounds.MinY,
                                z = model.Bounds.MinZ,
                            },
                            max = new
                            {
                                x = model.Bounds.MaxX,
                                y = model.Bounds.MaxY,
                                z = model.Bounds.MaxZ,
                            },
                            size = new
                            {
                                x = model.Bounds.Size.X,
                                y = model.Bounds.Size.Y,
                                z = model.Bounds.Size.Z,
                            },
                        },
                        partBounds,
                    });
                }
                catch (Exception ex)
                {
                    results.Add(new { file = name, ok = false, error = ex.Message });
                }
            }

            Console.WriteLine(JsonConvert.SerializeObject(results, Formatting.None));
            return 0;
        }
    }
}
