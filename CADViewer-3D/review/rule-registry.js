const RULE_META = {
  "DuplicateDims": {
    "id": "R1",
    "name": "DuplicateDims",
    "ruleLabel": "DuplicateDims",
    "category": "design",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "GB/T 4458",
      "GB/T 12212"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "DimChains": {
    "id": "R2",
    "name": "DimChains",
    "ruleLabel": "DimChains",
    "category": "design",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 4458"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "MissingTolerance": {
    "id": "R3",
    "name": "MissingTolerance",
    "ruleLabel": "MissingTolerance",
    "category": "design",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "GB/T 1804"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "DimValueMatch": {
    "id": "R4",
    "name": "DimValueMatch",
    "ruleLabel": "DimValueMatch",
    "category": "design",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 4458.4"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "Roughness": {
    "id": "R5",
    "name": "Roughness",
    "ruleLabel": "Roughness",
    "category": "design",
    "severity": "warn",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 3505",
      "GB/T 1031"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "Material": {
    "id": "R6",
    "name": "Material",
    "ruleLabel": "Material",
    "category": "design",
    "severity": "warn",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 700",
      "GB/T 699",
      "GB/T 3190",
      "JIS H 4000"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "TitleBlock": {
    "id": "R7",
    "name": "TitleBlock",
    "ruleLabel": "TitleBlock",
    "category": "design",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 10609"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "DatumRefs": {
    "id": "R8",
    "name": "DatumRefs",
    "ruleLabel": "DatumRefs",
    "category": "design",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "GB/T 1182"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "TechReq": {
    "id": "R9",
    "name": "TechReq",
    "ruleLabel": "TechReq",
    "category": "design",
    "severity": "info",
    "processScope": [],
    "standards": [
      "企业标准"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "Scale": {
    "id": "R10",
    "name": "Scale",
    "ruleLabel": "Scale",
    "category": "design",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 4457"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "ProcessMatch": {
    "id": "R11",
    "name": "ProcessMatch",
    "ruleLabel": "ProcessMatch",
    "category": "design",
    "severity": "info",
    "processScope": [],
    "standards": [
      "DFM 通用"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "PrecisionRoughness": {
    "id": "R12",
    "name": "PrecisionRoughness",
    "ruleLabel": "PrecisionRoughness",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 1804",
      "GB/T 3505"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "HoleMachining": {
    "id": "R13",
    "name": "HoleMachining",
    "ruleLabel": "HoleMachining",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 13288"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "SharpCorners": {
    "id": "R14",
    "name": "SharpCorners",
    "ruleLabel": "SharpCorners",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "DFM 通用"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "ThreadMinor": {
    "id": "R15",
    "name": "ThreadMinor",
    "ruleLabel": "ThreadMinor",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 192"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "ChamferNote": {
    "id": "R16",
    "name": "ChamferNote",
    "ruleLabel": "ChamferNote",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 4458.4"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "WeldNote": {
    "id": "R17",
    "name": "WeldNote",
    "ruleLabel": "WeldNote",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 324"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "CounterboreDepth": {
    "id": "R18",
    "name": "CounterboreDepth",
    "ruleLabel": "CounterboreDepth",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 702"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "FitNote": {
    "id": "R19",
    "name": "FitNote",
    "ruleLabel": "FitNote",
    "category": "design",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "GB/T 1800.2"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "CenterHole": {
    "id": "R20",
    "name": "CenterHole",
    "ruleLabel": "CenterHole",
    "category": "design",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 1459"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "GeoTolerance": {
    "id": "R21",
    "name": "GeoTolerance",
    "ruleLabel": "GeoTolerance",
    "category": "design",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "GB/T 1182"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "LayerNaming": {
    "id": "R22",
    "name": "LayerNaming",
    "ruleLabel": "LayerNaming",
    "category": "design",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 18229"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "GeoTolBasis": {
    "id": "R23",
    "name": "GeoTolBasis",
    "ruleLabel": "GeoTolBasis",
    "category": "design",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "GB/T 1182"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "ThreadPitch": {
    "id": "R24",
    "name": "ThreadPitch",
    "ruleLabel": "ThreadPitch",
    "category": "design",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 192"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "DuplicateNote": {
    "id": "R25",
    "name": "DuplicateNote",
    "ruleLabel": "DuplicateNote",
    "category": "design",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "规范"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "WeldK": {
    "id": "R26",
    "name": "WeldK",
    "ruleLabel": "WeldK",
    "category": "design",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 324"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "SectionMarks": {
    "id": "R27",
    "name": "SectionMarks",
    "ruleLabel": "SectionMarks",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 4458"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "TolZero": {
    "id": "R28",
    "name": "TolZero",
    "ruleLabel": "TolZero",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 1804"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "FitDetached": {
    "id": "R29",
    "name": "FitDetached",
    "ruleLabel": "FitDetached",
    "category": "design",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "规范"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "DimLayerColor": {
    "id": "R30",
    "name": "DimLayerColor",
    "ruleLabel": "DimLayerColor",
    "category": "design",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 18229"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "DatumCaseInconsistent": {
    "id": "R31",
    "name": "DatumCaseInconsistent",
    "ruleLabel": "DatumCaseInconsistent",
    "category": "design",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "规范"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "SmallHole": {
    "id": "R32",
    "name": "SmallHole",
    "ruleLabel": "SmallHole",
    "category": "design",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "DFM 通用"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "HoleSpacing": {
    "id": "R33",
    "name": "HoleSpacing",
    "ruleLabel": "HoleSpacing",
    "category": "design",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "DFM 通用"
    ],
    "allowAIExplain": true,
    "allowAutoFix": false,
    "evidenceRequired": [
      "text"
    ]
  },
  "MinEdgeDistance": {
    "id": "R34",
    "name": "MinEdgeDistance",
    "ruleLabel": "MinEdgeDistance",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [],
    "standards": [
      "DFM 通用"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "CountersinkAngle": {
    "id": "R35",
    "name": "CountersinkAngle",
    "ruleLabel": "CountersinkAngle",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [],
    "standards": [
      "GB/T 702"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "ThreadClearance": {
    "id": "R36",
    "name": "ThreadClearance",
    "ruleLabel": "ThreadClearance",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 192"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "LaserSharpCorner": {
    "id": "R37",
    "name": "LaserSharpCorner",
    "ruleLabel": "LaserSharpCorner",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "激光切割"
    ],
    "standards": [
      "激光切割 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "ThinWallStamping": {
    "id": "R38",
    "name": "ThinWallStamping",
    "ruleLabel": "ThinWallStamping",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "钣金"
    ],
    "standards": [
      "DFM 通用"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "MinArcRadius": {
    "id": "R39",
    "name": "MinArcRadius",
    "ruleLabel": "MinArcRadius",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [],
    "standards": [
      "DFM 通用"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "ThreadOversizeHole": {
    "id": "R40",
    "name": "ThreadOversizeHole",
    "ruleLabel": "ThreadOversizeHole",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "GB/T 192"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "HoleArrayUneven": {
    "id": "R41",
    "name": "HoleArrayUneven",
    "ruleLabel": "HoleArrayUneven",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "通用"
    ],
    "standards": [
      "规范"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintMinHole": {
    "id": "R42",
    "name": "PrintMinHole",
    "ruleLabel": "PrintMinHole",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "3D打印",
      "通用"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "LaserOpenLoop": {
    "id": "R43",
    "name": "LaserOpenLoop",
    "ruleLabel": "LaserOpenLoop",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "激光切割"
    ],
    "standards": [
      "激光切割 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "ZeroAreaLoop": {
    "id": "R44",
    "name": "ZeroAreaLoop",
    "ruleLabel": "ZeroAreaLoop",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "规范"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "SheetHoleToBend": {
    "id": "R45",
    "name": "SheetHoleToBend",
    "ruleLabel": "SheetHoleToBend",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "钣金",
      "通用"
    ],
    "standards": [
      "钣金 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "CncMinFeature": {
    "id": "R46",
    "name": "CncMinFeature",
    "ruleLabel": "CncMinFeature",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "CNC"
    ],
    "standards": [
      "CNC DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintMinFeature2D": {
    "id": "R47",
    "name": "PrintMinFeature2D",
    "ruleLabel": "PrintMinFeature2D",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "FdmOverhang": {
    "id": "R48",
    "name": "FdmOverhang",
    "ruleLabel": "FdmOverhang",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "SharpInteriorCorner": {
    "id": "R49",
    "name": "SharpInteriorCorner",
    "ruleLabel": "SharpInteriorCorner",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "CNC DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "ThinWall3D": {
    "id": "R50",
    "name": "ThinWall3D",
    "ruleLabel": "ThinWall3D",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [],
    "standards": [
      "DFM 通用"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "MoldZeroDraft": {
    "id": "R51",
    "name": "MoldZeroDraft",
    "ruleLabel": "MoldZeroDraft",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "注塑"
    ],
    "standards": [
      "注塑 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintMinWall": {
    "id": "R52",
    "name": "PrintMinWall",
    "ruleLabel": "PrintMinWall",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintOverhang": {
    "id": "R53",
    "name": "PrintOverhang",
    "ruleLabel": "PrintOverhang",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "CncSharpCorner": {
    "id": "R54",
    "name": "CncSharpCorner",
    "ruleLabel": "CncSharpCorner",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "CNC"
    ],
    "standards": [
      "CNC DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "CncDeepHole3D": {
    "id": "R55",
    "name": "CncDeepHole3D",
    "ruleLabel": "CncDeepHole3D",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "CNC",
      "通用"
    ],
    "standards": [
      "CNC DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintBridgeSpan": {
    "id": "R56",
    "name": "PrintBridgeSpan",
    "ruleLabel": "PrintBridgeSpan",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "CncSharpExternal": {
    "id": "R57",
    "name": "CncSharpExternal",
    "ruleLabel": "CncSharpExternal",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "CNC"
    ],
    "standards": [
      "CNC DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "MoldUndercut": {
    "id": "R58",
    "name": "MoldUndercut",
    "ruleLabel": "MoldUndercut",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "注塑"
    ],
    "standards": [
      "注塑 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintBedContact": {
    "id": "R59",
    "name": "PrintBedContact",
    "ruleLabel": "PrintBedContact",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "MoldStepWall": {
    "id": "R60",
    "name": "MoldStepWall",
    "ruleLabel": "MoldStepWall",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "注塑"
    ],
    "standards": [
      "注塑 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "MoldPinFillet": {
    "id": "R61",
    "name": "MoldPinFillet",
    "ruleLabel": "MoldPinFillet",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "注塑"
    ],
    "standards": [
      "注塑 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintCusp": {
    "id": "R62",
    "name": "PrintCusp",
    "ruleLabel": "PrintCusp",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintSupportRatio": {
    "id": "R63",
    "name": "PrintSupportRatio",
    "ruleLabel": "PrintSupportRatio",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "MoldBossWallRatio": {
    "id": "R64",
    "name": "MoldBossWallRatio",
    "ruleLabel": "MoldBossWallRatio",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "注塑"
    ],
    "standards": [
      "注塑 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "CncDeepCavity": {
    "id": "R65",
    "name": "CncDeepCavity",
    "ruleLabel": "CncDeepCavity",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "CNC"
    ],
    "standards": [
      "CNC DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintOverhangArea": {
    "id": "R66",
    "name": "PrintOverhangArea",
    "ruleLabel": "PrintOverhangArea",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "MoldUniformity": {
    "id": "R67",
    "name": "MoldUniformity",
    "ruleLabel": "MoldUniformity",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "注塑"
    ],
    "standards": [
      "注塑 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "PrintThinFeature": {
    "id": "R68",
    "name": "PrintThinFeature",
    "ruleLabel": "PrintThinFeature",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "3D打印"
    ],
    "standards": [
      "3D打印 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "CncThinWall3D": {
    "id": "R69",
    "name": "CncThinWall3D",
    "ruleLabel": "CncThinWall3D",
    "category": "manufacturing",
    "severity": "warn",
    "processScope": [
      "CNC"
    ],
    "standards": [
      "CNC DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  },
  "MoldHoleProximity": {
    "id": "R70",
    "name": "MoldHoleProximity",
    "ruleLabel": "MoldHoleProximity",
    "category": "manufacturing",
    "severity": "info",
    "processScope": [
      "注塑",
      "通用"
    ],
    "standards": [
      "注塑 DFM"
    ],
    "allowAIExplain": true,
    "allowAutoFix": true,
    "evidenceRequired": [
      "geometry"
    ]
  }
};

// RULE_NAME_CN_MAP — 中文规则名 → RULE_META key（显式映射表，优先于模糊匹配）
// 对于同一中文 rule 字符串对应多个 RULE_META key 的情况，值为数组，enrichIssues 会用 title 关键词做二次 disambiguation
const RULE_NAME_CN_MAP = {
  // ========== 图纸规范性审查 (design) ==========
  '重复标注': 'DuplicateDims',
  '矛盾标注': 'DuplicateDims',                       // 同属标注类错误，复用 R1
  '尺寸链不闭合': 'DimChains',
  '公差缺失': 'MissingTolerance',
  '标注值不符': 'DimValueMatch',
  '粗糙度': 'Roughness',
  '材料': 'Material',
  '标题栏': 'TitleBlock',
  '基准引用': 'DatumRefs',
  '技术要求': 'TechReq',
  '比例': 'Scale',
  '工艺性-材料': 'ProcessMatch',
  '规范-配合代号': 'FitDetached',
  '工艺性-配合代号': 'FitNote',
  '规范-图层命名': 'LayerNaming',
  '规范-重复文本': 'DuplicateNote',
  '形位公差-带值': 'GeoTolerance',
  '形位公差-基准': ['GeoTolBasis', 'DatumCaseInconsistent'],  // ⚠️ 按 title 关键词 disambiguation
  '形位公差-公差带值': 'TolZero',
  '规范-尺寸标注': 'DimLayerColor',
  '工艺性-中心孔': 'CenterHole',
  '规范-剖面标识': 'SectionMarks',
  '内部错误': null,                                  // 不映射到任何 RULE_META

  // ========== 可加工性审查 (manufacturing) ==========
  '工艺性-精度': 'PrecisionRoughness',
  '工艺性-孔加工': 'HoleMachining',
  '工艺性-清角': 'SharpCorners',
  '工艺性-螺纹底孔': 'ThreadMinor',
  '工艺性-倒角规范': 'ChamferNote',
  '工艺性-焊缝规范': 'WeldNote',
  '工艺性-沉头沉孔': ['CounterboreDepth', 'CountersinkAngle'], // ⚠️ title 含「深度」→ CounterboreDepth；含「角度」→ CountersinkAngle
  '工艺性-细牙螺纹': 'ThreadPitch',
  '工艺性-焊缝标注': 'WeldK',
  '规范-孔间距': 'HoleSpacing',
  '规范-最小边距': 'MinEdgeDistance',
  '工艺性-螺纹': ['ThreadClearance', 'ThreadOversizeHole'],    // ⚠️ title 含「间距」→ Clearance；含「底孔」→ Oversize
  '工艺性-激光切割': 'LaserSharpCorner',
  '工艺性-冲压': 'ThinWallStamping',
  '工艺性-圆角': 'MinArcRadius',
  '规范-孔阵列': 'HoleArrayUneven',
  '规范-零面积轮廓': 'ZeroAreaLoop',
  '工艺性-深孔': 'SmallHole',
  '工艺性-薄壁': 'ThinWall3D',

  // ========== 2D/3D 混合 ==========
  '钣金-孔到折弯距离': 'SheetHoleToBend',
  '激光切割-开轮廓': 'LaserOpenLoop',
  'CNC-最小特征': 'CncMinFeature',
  'CNC-内尖角': 'SharpInteriorCorner',
  'CNC-内尖角清根': 'CncSharpCorner',
  'CNC-深径比过大': 'CncDeepHole3D',
  'CNC-外尖角无圆角': 'CncSharpExternal',
  'CNC-细长薄壁': 'CncThinWall3D',
  'CNC-深腔/深口袋': 'CncDeepCavity',

  // ========== 3D打印 ==========
  '3D打印-最小特征': 'PrintMinFeature2D',
  '3D打印-最小孔径': 'PrintMinHole',
  '3D打印-悬垂角': ['FdmOverhang', 'PrintOverhang'],           // ⚠️ title 含「三角面」→ FdmOverhang；含「悬垂面」→ PrintOverhang
  '3D打印-最小壁厚': 'PrintMinWall',
  '3D打印-悬空桥跨距': 'PrintBridgeSpan',
  '3D打印-底面接触面积': 'PrintBedContact',
  '3D打印-阶梯效应': 'PrintCusp',
  '3D打印-支撑占比过高': 'PrintSupportRatio',
  '3D打印-大面积极端悬垂': 'PrintOverhangArea',
  '3D打印-细柱/薄刃特征': 'PrintThinFeature',

  // ========== 注塑 ==========
  '注塑-零拔模角': 'MoldZeroDraft',
  '注塑-倒扣': 'MoldUndercut',
  '注塑-壁厚突变': 'MoldStepWall',
  '注塑-立柱无根部圆角': 'MoldPinFillet',
  '注塑-凸台壁厚过薄': 'MoldBossWallRatio',
  '注塑-壁厚不均匀': 'MoldUniformity',
  '注塑-孔到侧壁距离过近': 'MoldHoleProximity',
};

// disambiguationRules：对 RULE_NAME_CN_MAP 里值为数组的重复组，用 issue.title 关键词选 key
const RULE_DISAMBIGUATION = {
  '形位公差-基准': {
    'GeoTolBasis':         ['缺基准', '无基准', '无基准字母'],
    'DatumCaseInconsistent':['小写', '大小写', '写成了小写'],
  },
  '工艺性-沉头沉孔': {
    'CounterboreDepth':    ['未标注深度', '沉孔深度', '沉头深度', '深度'],
    'CountersinkAngle':    ['缺角度', '标注缺角度', '角度'],
  },
  '工艺性-螺纹': {
    'ThreadClearance':     ['间距', '间距偏小', '加工空间'],
    'ThreadOversizeHole':  ['底孔', '底孔过大', '底孔/大径'],
  },
  '3D打印-悬垂角': {
    'FdmOverhang':         ['三角面', 'FDM', '悬垂 >'],
    'PrintOverhang':       ['悬垂面', 'avgNz', '平均法向'],
  },
};
