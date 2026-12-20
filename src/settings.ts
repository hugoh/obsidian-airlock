import type { AttestationMode } from "./policy";

interface Override {
  minAgeDays?: number;
  mode?: AttestationMode;
}

export interface Settings {
  minAgeDays: number;
  checkHours: number;
  mode: AttestationMode;
  notice: boolean;
  ribbon: boolean;
  statusBar: boolean;
  tokenSecret: string;
  enableMobile: boolean;
  overrides: Record<string, Override>;
  attested: Record<string, string[]>;
  repos: Record<string, string>;
  /** What GitHub.repoId() said of each of `repos`. */
  repoIds: Record<string, string>;
}

export const DEFAULTS: Settings = {
  minAgeDays: 7,
  checkHours: 12,
  mode: "regressions",
  notice: true,
  ribbon: true,
  statusBar: true,
  tokenSecret: "",
  enableMobile: false,
  overrides: {},
  attested: {},
  repos: {},
  repoIds: {},
};

export const MODES: Record<AttestationMode, string> = {
  regressions: "Block if attestation disappears",
  warn: "Warn only",
  require: "Require attestation",
};

const isAge = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;
const isMode = (v: unknown): v is AttestationMode =>
  typeof v === "string" && Object.hasOwn(MODES, v);

const record = (v: unknown) =>
  (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;

const strings = (v: unknown) =>
  Object.fromEntries(
    Object.entries(record(v)).filter(
      (e): e is [string, string] => typeof e[1] === "string",
    ),
  );

export function normalize(data: unknown): Settings {
  const raw = (data ?? {}) as Record<string, unknown>;
  const flag = (key: "notice" | "ribbon" | "statusBar" | "enableMobile") =>
    typeof raw[key] === "boolean" ? raw[key] : DEFAULTS[key];
  const overrides: Record<string, Override> = {};
  for (const [id, entry] of Object.entries(record(raw.overrides))) {
    const value = record(entry);
    const o: Override = {};
    if (isAge(value.minAgeDays)) o.minAgeDays = value.minAgeDays;
    if (isMode(value.mode)) o.mode = value.mode;
    if (Object.keys(o).length) overrides[id] = o;
  }
  return {
    minAgeDays: isAge(raw.minAgeDays) ? raw.minAgeDays : DEFAULTS.minAgeDays,
    checkHours:
      isAge(raw.checkHours) && raw.checkHours >= 1
        ? raw.checkHours
        : DEFAULTS.checkHours,
    mode: isMode(raw.mode) ? raw.mode : DEFAULTS.mode,
    notice: flag("notice"),
    ribbon: flag("ribbon"),
    statusBar: flag("statusBar"),
    enableMobile: flag("enableMobile"),
    tokenSecret: typeof raw.tokenSecret === "string" ? raw.tokenSecret : "",
    overrides,
    attested: Object.fromEntries(
      Object.entries(record(raw.attested)).filter(
        (e): e is [string, string[]] => Array.isArray(e[1]),
      ),
    ),
    repos: strings(raw.repos),
    repoIds: strings(raw.repoIds),
  };
}

export function effective(settings: Settings, id: string) {
  const o = settings.overrides[id];
  return {
    minAgeMs: (o?.minAgeDays ?? settings.minAgeDays) * 86_400_000,
    mode: o?.mode ?? settings.mode,
  };
}

export function dueForCheck(last: number, hours: number, now: number) {
  return last <= 0 || now < last || now - last >= hours * 3_600_000;
}
