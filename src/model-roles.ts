import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Model } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

import { isHttpUrl } from "./url.ts";

export type ModelRole = "judge" | "worker" | "scout";

export interface BackgroundConfig {
  maxConcurrent?: number;
  maxTotal?: number;
  timeoutMs?: number;
}

interface SearxngConfig {
  url?: string;
}

export interface CompatConfig {
  models?: Partial<Record<ModelRole, string[]>>;
  background?: BackgroundConfig;
  searxng?: SearxngConfig;
}

export interface CompatConfigResult {
  config: CompatConfig;
  problems: string[];
  searchConfigProblem?: string;
}

export interface ResolvedModel {
  model?: Model<never>;
  role?: ModelRole;
  note?: string;
  error?: string;
}

export type RoleRotation = Map<ModelRole, number>;

const ROLE_ALIASES: Record<string, ModelRole> = {
  opus: "judge",
  sonnet: "worker",
  haiku: "scout",
};

const RENAMED_ROLES: Record<string, ModelRole> = {
  judgment: "judge",
  explorer: "scout",
};

const ROLE_NAMES = new Set<ModelRole>(["judge", "worker", "scout"]);
const MAX_CONFIG_BYTES = 64 * 1024;

function configPath(): string {
  return join(getAgentDir(), "claude-compat.json");
}

function parseModelList(role: string, value: unknown): string[] | string {
  const entries = typeof value === "string" ? [value] : value;
  if (!Array.isArray(entries) || entries.length === 0)
    return `models.${role} must be a provider/model string or a non-empty list of them.`;
  const specs: string[] = [];
  for (const entry of entries as unknown[]) {
    const spec = typeof entry === "string" ? entry.trim() : "";
    if (!spec.includes("/") || spec.startsWith("/") || spec.endsWith("/"))
      return `models.${role} has ${JSON.stringify(entry)}, which is not a provider/model id.`;
    specs.push(spec);
  }
  return specs;
}

function parseSearxngUrl(
  value: unknown,
): { url: string } | { problem: string } {
  if (typeof value !== "string")
    return { problem: "searxng.url must be a non-empty http(s) base URL." };
  const trimmed = value.trim();
  if (!trimmed)
    return { problem: "searxng.url must be a non-empty http(s) base URL." };
  if (!isHttpUrl(trimmed))
    return { problem: "searxng.url must be an http(s) base URL." };
  if (/[?#]/.test(trimmed))
    return {
      problem:
        "searxng.url must be an http(s) base URL without a query or fragment.",
    };
  return { url: trimmed.replace(/\/+$/, "") };
}

export function parseCompatConfig(raw: string): CompatConfigResult {
  const config: CompatConfig = {};
  const problems: string[] = [];
  let searchConfigProblem: string | undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const problem = "claude-compat.json is not valid JSON.";
    return { config, problems: [problem], searchConfigProblem: problem };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const problem = "claude-compat.json must contain a JSON object.";
    return { config, problems: [problem], searchConfigProblem: problem };
  }
  const value = parsed as Record<string, unknown>;
  if (value.models !== undefined) {
    const entries = value.models;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
      problems.push("models must be an object keyed by role.");
    } else {
      const models: Partial<Record<ModelRole, string[]>> = {};
      for (const [role, entry] of Object.entries(entries)) {
        const renamed = Object.hasOwn(RENAMED_ROLES, role)
          ? RENAMED_ROLES[role]
          : undefined;
        const target = ROLE_NAMES.has(role as ModelRole)
          ? (role as ModelRole)
          : renamed;
        if (!target) {
          problems.push(
            `models.${role} is not a role. The roles are judge, worker, and scout.`,
          );
          continue;
        }
        if (renamed)
          problems.push(
            `models.${role} is now models.${renamed}. It still applies, unless models.${renamed} is also set.`,
          );
        const list = parseModelList(role, entry);
        if (typeof list === "string") problems.push(list);
        else if (renamed) models[target] ??= list;
        else models[target] = list;
      }
      if (Object.keys(models).length > 0) config.models = models;
    }
  }
  if (value.background && typeof value.background === "object") {
    const background: BackgroundConfig = {};
    for (const key of ["maxConcurrent", "maxTotal", "timeoutMs"] as const) {
      const number = (value.background as Record<string, unknown>)[key];
      if (typeof number === "number" && Number.isFinite(number) && number > 0) {
        background[key] = Math.floor(number);
      }
    }
    if (Object.keys(background).length > 0) config.background = background;
  }
  if (value.searxng !== undefined) {
    const searxng = value.searxng;
    if (!searxng || typeof searxng !== "object" || Array.isArray(searxng)) {
      searchConfigProblem = "searxng must be an object.";
    } else {
      const url = (searxng as Record<string, unknown>).url;
      if (url !== undefined) {
        const urlResult = parseSearxngUrl(url);
        if ("problem" in urlResult) searchConfigProblem = urlResult.problem;
        else config.searxng = { url: urlResult.url };
      }
    }
    if (searchConfigProblem) problems.push(searchConfigProblem);
  }
  return searchConfigProblem
    ? { config, problems, searchConfigProblem }
    : { config, problems };
}

export function loadCompatConfig(): CompatConfigResult {
  let raw: string;
  try {
    raw = readFileSync(configPath(), "utf8").slice(0, MAX_CONFIG_BYTES);
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    if (missing) return { config: {}, problems: [] };
    const problem = `Could not read ${configPath()}: ${String(error)}`;
    return { config: {}, problems: [problem], searchConfigProblem: problem };
  }
  return parseCompatConfig(raw);
}

export function registryProblems(
  ctx: ExtensionContext,
  config: CompatConfig,
): string[] {
  if (!config.models) return [];
  const all = ctx.modelRegistry.getAll() as Model<never>[];
  const available = ctx.modelRegistry.getAvailable() as Model<never>[];
  const problems: string[] = [];
  for (const [role, specs] of Object.entries(config.models)) {
    for (const spec of specs) {
      if (findModel(ctx, spec, all) === undefined)
        problems.push(
          `models.${role} lists ${spec}, which is not in the model registry.`,
        );
      else if (findModel(ctx, spec, available) === undefined)
        problems.push(
          `models.${role} lists ${spec}, which has no API key or login. It is skipped until one is set.`,
        );
    }
  }
  return problems;
}

export function backgroundLimits(
  config: CompatConfig = loadCompatConfig().config,
): Required<BackgroundConfig> {
  return {
    maxConcurrent: Math.min(config.background?.maxConcurrent ?? 2, 8),
    maxTotal: Math.min(config.background?.maxTotal ?? 16, 64),
    timeoutMs: Math.min(
      config.background?.timeoutMs ?? 10 * 60 * 1000,
      60 * 60 * 1000,
    ),
  };
}

export function roleForAlias(value: string): ModelRole | undefined {
  const normalized = value.trim().toLowerCase();
  if (ROLE_NAMES.has(normalized as ModelRole)) return normalized as ModelRole;
  return ROLE_ALIASES[normalized];
}

export function findModel(
  ctx: ExtensionContext,
  spec: string,
  available: Model<never>[] = ctx.modelRegistry.getAvailable() as Model<never>[],
): Model<never> | undefined {
  const trimmed = spec.trim();
  if (!trimmed) return undefined;
  const slash = trimmed.indexOf("/");
  const provider = slash > 0 ? trimmed.slice(0, slash) : undefined;
  const id = slash > 0 ? trimmed.slice(slash + 1) : trimmed;
  const matches = available.filter(
    (model) =>
      (provider === undefined || model.provider === provider) &&
      model.id.toLowerCase() === id.toLowerCase(),
  );
  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];
  const parentProvider = ctx.model?.provider;
  return (
    matches.find((model) => model.provider === parentProvider) ?? matches[0]
  );
}

export function resolveModel(
  ctx: ExtensionContext,
  requested: string | undefined,
  config: CompatConfig,
  rotation: RoleRotation,
): ResolvedModel {
  const parent = ctx.model as Model<never> | undefined;
  if (!requested || requested.trim().length === 0) {
    return parent
      ? { model: parent }
      : { error: "No active model is available." };
  }

  const role = roleForAlias(requested);
  if (!role) {
    const model = findModel(ctx, requested);
    return model
      ? { model }
      : {
          error: `Unknown model: ${requested}. Use a real provider/model ID or a role (judge, worker, scout).`,
        };
  }

  const list = config.models?.[role] ?? [];
  if (list.length === 0)
    return parent
      ? { model: parent, role }
      : { error: `No model is available for the ${role} role.` };

  const available = ctx.modelRegistry.getAvailable() as Model<never>[];
  const start = rotation.get(role) ?? 0;
  const skipped: string[] = [];
  for (let step = 0; step < list.length; step++) {
    const index = (start + step) % list.length;
    const spec = list[index];
    if (!spec) continue;
    const model = findModel(ctx, spec, available);
    if (!model) {
      skipped.push(spec);
      continue;
    }
    rotation.set(role, (index + 1) % list.length);
    return skipped.length > 0
      ? {
          model,
          role,
          note: `${role} model ${skipped.join(", ")} is unavailable and was skipped.`,
        }
      : { model, role };
  }

  return parent
    ? {
        model: parent,
        role,
        note: `${role} models ${skipped.join(", ")} are unavailable; using ${parent.provider}/${parent.id}.`,
      }
    : {
        error: `The ${role} models ${skipped.join(", ")} are unavailable and no active model can be used instead.`,
      };
}

export function modelSpec(model: Model<never> | undefined): string | undefined {
  return model ? `${model.provider}/${model.id}` : undefined;
}
