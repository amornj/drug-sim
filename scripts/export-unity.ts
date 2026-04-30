import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ALL_METABOLISM_ENTRIES } from "../lib/cyp.ts";
import { UNITY_ROSTER, type DrugCategory, type GameRoute, type RosterAuthoringItem, type VitalDelta } from "./export-unity-roster.ts";

type PairSeverityCode = 1 | 2 | 3 | 4;

type ExportedDrug = {
  id: string;
  rxcui: string | null;
  name: string;
  category: DrugCategory;
  isCursed: boolean;
  color: string;
  routes: GameRoute[];
  onsetSec: number;
  peakSec: number;
  durationSec: number;
  baseEffects: VitalDelta[];
  cypTags: string[];
  stackTags: string[];
  bookText: {
    mechanism: string;
    flavor: string;
  };
};

type ExportedPair = {
  a: string;
  b: string;
  severity: PairSeverityCode;
  mechanism_class: string;
  verdict: string;
  management: string;
};

type ExportedStack = {
  domain: string;
  title: string;
  matches: string[];
  highRiskMatches: string[];
  gameVisual: string;
};

type OverlayEntry = {
  key: string;
  pair: [string, string];
  suppress?: boolean;
  severity?: "Contraindicated" | "Major" | "Moderate" | "Minor";
  verdict?: string;
  mechanism_class?: string;
  management?: string;
};

type DdinterIndex = {
  generatedAt: string;
  ddinterVersion: string;
  pairIndex: Record<string, number>;
  rxcuiNames: Record<string, string>;
};

type OverlayIndex = {
  generatedAt: string;
  overlayVersion: string;
  entries: OverlayEntry[];
};

type RxcuiMap = {
  generatedAt: string;
  ddinterVersion: string;
  mappings: Record<string, { rxcui: string | null; query: string | null }>;
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const UNITY_GAME_DATA_DIR = path.join(
  ROOT,
  "unity",
  "Assets",
  "StreamingAssets",
  "game-data"
);
const UNITY_DTO_DIR = path.join(ROOT, "unity", "Assets", "Scripts", "Data");

const DDINTER_INDEX_PATH = path.join(ROOT, "lib", "data", "ddinter", "index.json");
const DDINTER_RXCUI_MAP_PATH = path.join(
  ROOT,
  "lib",
  "data",
  "ddinter",
  "rxcui-map.json"
);
const OVERLAY_INDEX_PATH = path.join(ROOT, "lib", "data", "overlay", "index.json");
const STACKS_TS_PATH = path.join(ROOT, "lib", "stacks.ts");

const severityToCode: Record<NonNullable<OverlayEntry["severity"]>, PairSeverityCode> = {
  Minor: 1,
  Moderate: 2,
  Major: 3,
  Contraindicated: 4,
};

const STACK_GAME_VISUALS: Record<string, string> = {
  qt: "torsades",
  bleeding: "bleeding",
  serotonergic: "serotonin-storm",
  anticholinergic: "anticholinergic",
  eps: "dystonia",
  ergotism: "vasospasm",
  myocardialdepression: "cardiogenic-shock",
  fluidretention: "edema",
  lacticacidosis: "acidosis",
  nephrotoxic: "renal-failure",
  hyperkalemia: "peaked-t-wave",
  hypokalemia: "u-wave",
  hypercalcemia: "stone-heart",
  hypocalcemia: "tetany",
  hyponatremia: "cerebral-edema",
  hypernatremia: "desiccation",
  hyperuricemia: "crystal-pain",
  hypoglycemia: "neuroglycopenia",
  hyperglycemia: "osmotic-chaos",
  hagma: "anion-gap",
  normalgapacidosis: "acidotic-slump",
  bradycardia: "brady-flatline",
  druginducedseizure: "seizure",
  cnsdepression: "opioid-toxidrome",
};

const DEFAULT_PAIR_MANAGEMENT = "No specific management text in current deterministic export.";

function sortedKey(a: string, b: string) {
  return [a, b].sort((left, right) => left.localeCompare(right)).join("|");
}

function normalizeName(value: string) {
  return value
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function slugifyRole(role: string) {
  const normalized = role.toLowerCase();
  if (normalized.includes("sub")) {
    return "substrate";
  }
  if (normalized.includes("inh")) {
    return "inhibitor";
  }
  if (normalized.includes("ind")) {
    return "inducer";
  }
  if (normalized.includes("transport")) {
    return "transport";
  }
  if (normalized.includes("elim")) {
    return "clearance";
  }
  return normalized.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function tagifySystem(system: string) {
  return system.replace(/\+\+/g, "pp").replace(/[^A-Za-z0-9]+/g, "-");
}

function defaultVerdict(severity: PairSeverityCode) {
  switch (severity) {
    case 1:
      return "Minor interaction listed in DDInter 2.0.";
    case 2:
      return "Moderate interaction listed in DDInter 2.0.";
    case 3:
      return "Major interaction listed in DDInter 2.0.";
    case 4:
      return "Contraindicated interaction listed in DDInter 2.0.";
  }
}

function extractQuotedStrings(block: string) {
  return [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

function parseArrayProperty(objectBlock: string, propertyName: string) {
  const propertyIndex = objectBlock.indexOf(`${propertyName}:`);
  if (propertyIndex < 0) {
    return [];
  }

  const arrayStart = objectBlock.indexOf("[", propertyIndex);
  if (arrayStart < 0) {
    return [];
  }

  let depth = 0;
  for (let index = arrayStart; index < objectBlock.length; index += 1) {
    const char = objectBlock[index];
    if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth === 0) {
        return extractQuotedStrings(objectBlock.slice(arrayStart, index + 1));
      }
    }
  }

  return [];
}

function parseStackRules(source: string): ExportedStack[] {
  const anchor = "const stackRules: StackRule[] = [";
  const anchorIndex = source.indexOf(anchor);
  if (anchorIndex < 0) {
    throw new Error("Unable to find stackRules in lib/stacks.ts");
  }

  const bodyStart = source.indexOf("[", anchorIndex) + 1;
  const bodyEnd = source.indexOf("\n];", bodyStart);
  if (bodyStart <= 0 || bodyEnd < 0) {
    throw new Error("Unable to isolate stackRules array body in lib/stacks.ts");
  }

  const body = source.slice(bodyStart, bodyEnd).trim();
  const objectBlocks = body
    .split(/\n  (?=\{[\r\n]+\s+domain: )/)
    .map((block) => block.trim())
    .filter(Boolean);

  return objectBlocks
    .map((block) => {
      const domain = block.match(/domain:\s*"([^"]+)"/)?.[1];
      const title = block.match(/title:\s*"([^"]+)"/)?.[1];
      if (!domain || !title) {
        return null;
      }

      return {
        domain,
        title,
        matches: parseArrayProperty(block, "matches"),
        highRiskMatches: parseArrayProperty(block, "highRiskMatches"),
        gameVisual: STACK_GAME_VISUALS[domain] ?? "generic-warning",
      } satisfies ExportedStack;
    })
    .filter((entry): entry is ExportedStack => entry !== null);
}

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

function resolveRxcui(item: RosterAuthoringItem, map: RxcuiMap) {
  if (item.rxcuiOverride !== undefined) {
    return item.rxcuiOverride;
  }

  const lookupNames = item.lookupNames ?? [item.name];
  for (const lookupName of lookupNames) {
    const exact = map.mappings[lookupName];
    if (exact?.rxcui) {
      return exact.rxcui;
    }
  }

  for (const lookupName of lookupNames) {
    const normalizedLookup = normalizeName(lookupName);
    const match = Object.entries(map.mappings).find(([name, value]) => {
      return value.rxcui && normalizeName(name) === normalizedLookup;
    });
    if (match?.[1].rxcui) {
      return match[1].rxcui;
    }
  }

  throw new Error(`Unable to resolve RxCUI for roster item "${item.name}"`);
}

function buildCypTags(item: RosterAuthoringItem) {
  const lookupMatches = (item.metabolismMatches ?? [item.name]).map(normalizeName);
  const tagSet = new Set<string>();

  for (const entry of ALL_METABOLISM_ENTRIES) {
    const entryMatch = normalizeName(entry.match);
    if (!lookupMatches.some((lookup) => lookup.includes(entryMatch) || entryMatch.includes(lookup))) {
      continue;
    }

    for (const annotation of entry.annotations) {
      tagSet.add(`${tagifySystem(annotation.system)}-${slugifyRole(annotation.role)}`);
    }
  }

  return [...tagSet].sort((left, right) => left.localeCompare(right));
}

function buildStackTags(item: RosterAuthoringItem, stackRules: ExportedStack[]) {
  const normalizedTargets = [item.name, ...(item.metabolismMatches ?? [])].map(normalizeName);
  const domains = new Set<string>();

  for (const rule of stackRules) {
    if (
      rule.matches.some((match) =>
        normalizedTargets.some((target) => target.includes(normalizeName(match)))
      )
    ) {
      domains.add(rule.domain);
    }
  }

  return [...domains].sort((left, right) => left.localeCompare(right));
}

function buildExportedDrugs(stackRules: ExportedStack[], map: RxcuiMap) {
  return UNITY_ROSTER.map((item) => ({
    id: item.id,
    rxcui: resolveRxcui(item, map),
    name: item.name,
    category: item.category,
    isCursed: item.isCursed,
    color: item.color,
    routes: item.routes,
    onsetSec: item.onsetSec,
    peakSec: item.peakSec,
    durationSec: item.durationSec,
    baseEffects: item.baseEffects,
    cypTags: buildCypTags(item),
    stackTags: buildStackTags(item, stackRules),
    bookText: item.bookText,
  })) satisfies ExportedDrug[];
}

function buildRosterPairMap(drugs: ExportedDrug[]) {
  const rosterPairMap = new Map<string, string>();

  UNITY_ROSTER.forEach((item, index) => {
    const exported = drugs[index];
    const pairRxcuis = item.pairRxcuis ?? (exported.rxcui && /^\d+$/.test(exported.rxcui) ? [exported.rxcui] : []);
    for (const rxcui of pairRxcuis) {
      rosterPairMap.set(rxcui, item.id);
    }
  });

  return rosterPairMap;
}

function maybeUpsertPair(
  map: Map<string, ExportedPair>,
  pair: ExportedPair,
  preferExplicitText: boolean
) {
  const key = sortedKey(pair.a, pair.b);
  const existing = map.get(key);
  if (!existing) {
    map.set(key, pair);
    return;
  }

  const existingTextScore = Number(existing.mechanism_class !== "DDInter listed interaction") + Number(existing.management !== DEFAULT_PAIR_MANAGEMENT);
  const nextTextScore = Number(pair.mechanism_class !== "DDInter listed interaction") + Number(pair.management !== DEFAULT_PAIR_MANAGEMENT);

  if (pair.severity > existing.severity) {
    map.set(key, pair);
    return;
  }

  if (pair.severity === existing.severity && (preferExplicitText ? nextTextScore >= existingTextScore : nextTextScore > existingTextScore)) {
    map.set(key, pair);
  }
}

function buildPairs(
  drugs: ExportedDrug[],
  ddinter: DdinterIndex,
  overlay: OverlayIndex
) {
  const rosterPairMap = buildRosterPairMap(drugs);
  const pairMap = new Map<string, ExportedPair>();

  for (const [rawKey, rawSeverity] of Object.entries(ddinter.pairIndex)) {
    const [rxcuiA, rxcuiB] = rawKey.split("|");
    const slugA = rosterPairMap.get(rxcuiA);
    const slugB = rosterPairMap.get(rxcuiB);
    if (!slugA || !slugB || slugA === slugB) {
      continue;
    }

    maybeUpsertPair(
      pairMap,
      {
        a: slugA,
        b: slugB,
        severity: rawSeverity as PairSeverityCode,
        mechanism_class: "DDInter listed interaction",
        verdict: defaultVerdict(rawSeverity as PairSeverityCode),
        management: DEFAULT_PAIR_MANAGEMENT,
      },
      false
    );
  }

  for (const entry of overlay.entries) {
    const [rxcuiA, rxcuiB] = entry.pair;
    const slugA = rosterPairMap.get(rxcuiA);
    const slugB = rosterPairMap.get(rxcuiB);
    if (!slugA || !slugB || slugA === slugB) {
      continue;
    }

    const key = sortedKey(slugA, slugB);
    if (entry.suppress) {
      pairMap.delete(key);
      continue;
    }
    if (!entry.severity || !entry.verdict) {
      continue;
    }

    maybeUpsertPair(
      pairMap,
      {
        a: slugA,
        b: slugB,
        severity: severityToCode[entry.severity],
        mechanism_class: entry.mechanism_class ?? "Overlay interaction",
        verdict: entry.verdict,
        management: entry.management ?? DEFAULT_PAIR_MANAGEMENT,
      },
      true
    );
  }

  return [...pairMap.values()].sort((left, right) => {
    if (right.severity !== left.severity) {
      return right.severity - left.severity;
    }
    const leftKey = sortedKey(left.a, left.b);
    const rightKey = sortedKey(right.a, right.b);
    return leftKey.localeCompare(rightKey);
  });
}

function buildPgxPayload() {
  return {
    generatedAt: new Date().toISOString(),
    version: "unity-v1-placeholder",
    note: "BOOK flavor placeholder only. Genetics are not simulated in v1.",
    entries: [],
  };
}

async function writeUnityDtos() {
  const files = [
    {
      name: "DrugData.cs",
      contents: `using System;\n\nnamespace DrugSandbox.Data\n{\n    [Serializable]\n    public sealed class VitalDeltaData\n    {\n        public string vital = string.Empty;\n        public float amount;\n        public string curve = string.Empty;\n        public float startSec;\n        public float durationSec;\n    }\n\n    [Serializable]\n    public sealed class BookTextData\n    {\n        public string mechanism = string.Empty;\n        public string flavor = string.Empty;\n    }\n\n    [Serializable]\n    public sealed class DrugData\n    {\n        public string id = string.Empty;\n        public string? rxcui;\n        public string name = string.Empty;\n        public string category = string.Empty;\n        public bool isCursed;\n        public string color = string.Empty;\n        public string[] routes = Array.Empty<string>();\n        public float onsetSec;\n        public float peakSec;\n        public float durationSec;\n        public VitalDeltaData[] baseEffects = Array.Empty<VitalDeltaData>();\n        public string[] cypTags = Array.Empty<string>();\n        public string[] stackTags = Array.Empty<string>();\n        public BookTextData bookText = new BookTextData();\n    }\n}\n`,
    },
    {
      name: "PairData.cs",
      contents: `using System;\n\nnamespace DrugSandbox.Data\n{\n    [Serializable]\n    public sealed class PairData\n    {\n        public string a = string.Empty;\n        public string b = string.Empty;\n        public int severity;\n        public string mechanism_class = string.Empty;\n        public string verdict = string.Empty;\n        public string management = string.Empty;\n    }\n}\n`,
    },
    {
      name: "StackData.cs",
      contents: `using System;\n\nnamespace DrugSandbox.Data\n{\n    [Serializable]\n    public sealed class StackData\n    {\n        public string domain = string.Empty;\n        public string title = string.Empty;\n        public string[] matches = Array.Empty<string>();\n        public string[] highRiskMatches = Array.Empty<string>();\n        public string gameVisual = string.Empty;\n    }\n}\n`,
    },
    {
      name: "PgxData.cs",
      contents: `using System;\n\nnamespace DrugSandbox.Data\n{\n    [Serializable]\n    public sealed class PgxData\n    {\n        public string generatedAt = string.Empty;\n        public string version = string.Empty;\n        public string note = string.Empty;\n    }\n}\n`,
    },
  ];

  await mkdir(UNITY_DTO_DIR, { recursive: true });
  for (const file of files) {
    await writeFile(path.join(UNITY_DTO_DIR, file.name), file.contents);
  }
}

async function main() {
  const [ddinter, overlay, rxcuiMap, stacksSource] = await Promise.all([
    readJson<DdinterIndex>(DDINTER_INDEX_PATH),
    readJson<OverlayIndex>(OVERLAY_INDEX_PATH),
    readJson<RxcuiMap>(DDINTER_RXCUI_MAP_PATH),
    readFile(STACKS_TS_PATH, "utf8"),
  ]);

  const stackRules = parseStackRules(stacksSource);
  const drugs = buildExportedDrugs(stackRules, rxcuiMap);
  const pairs = buildPairs(drugs, ddinter, overlay);
  const pgx = buildPgxPayload();

  await mkdir(UNITY_GAME_DATA_DIR, { recursive: true });
  await Promise.all([
    writeFile(path.join(UNITY_GAME_DATA_DIR, "drugs.json"), JSON.stringify(drugs, null, 2) + "\n"),
    writeFile(path.join(UNITY_GAME_DATA_DIR, "pairs.json"), JSON.stringify(pairs, null, 2) + "\n"),
    writeFile(path.join(UNITY_GAME_DATA_DIR, "stacks.json"), JSON.stringify(stackRules, null, 2) + "\n"),
    writeFile(path.join(UNITY_GAME_DATA_DIR, "pgx.json"), JSON.stringify(pgx, null, 2) + "\n"),
  ]);

  await writeUnityDtos();

  console.log(
    `Exported ${drugs.length} roster items, ${pairs.length} roster-filtered pairs, and ${stackRules.length} stack rules to unity/Assets/StreamingAssets/game-data/.`
  );
}

await main();
