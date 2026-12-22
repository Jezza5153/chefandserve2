/**
 * Minimal zod → JSON Schema converter — just enough to describe tool inputs to a model's
 * tool-calling API. Covers the shapes our tool inputs use; unknown types degrade to a
 * permissive {} rather than throwing, so adding a tool never crashes spec rendering
 * (tests/unit/ai-tool-definitions.test.ts names a tool that uses one).
 */
import type { ZodTypeAny } from "zod";

export type JsonSchema = Record<string, unknown>;

type Check = { kind: string; value?: number; inclusive?: boolean; regex?: RegExp };
type ZodDef = {
  typeName?: string;
  description?: string;
  checks?: Check[];
  values?: unknown;
  innerType?: ZodTypeAny;
  type?: ZodTypeAny;
  minLength?: { value: number } | null;
  maxLength?: { value: number } | null;
  defaultValue?: () => unknown;
};
const defOf = (s: ZodTypeAny): ZodDef => (s as unknown as { _def: ZodDef })._def;

const STRING_FORMATS: Record<string, [format: string, words: string]> = {
  date: ["date", "Datum als JJJJ-MM-DD"],
  datetime: ["date-time", "Datum en tijd in ISO-vorm"],
  email: ["email", "Een e-mailadres"],
  uuid: ["uuid", "Een id (uuid)"],
};

/** "1 t/m 25 tekens", "Minstens 1", "Hoogstens 200 tekens". */
function range(min: number | undefined, max: number | undefined, unit = ""): string {
  if (min !== undefined && max !== undefined) return `${min} t/m ${max}${unit}`;
  if (min !== undefined) return `Minstens ${min}${unit}`;
  return max !== undefined ? `Hoogstens ${max}${unit}` : "";
}

const sentences = (parts: (string | undefined)[]) =>
  parts
    .filter((p): p is string => Boolean(p))
    .map((p) => (/[.!?]$/.test(p) ? p : `${p}.`))
    .join(" ");

/**
 * Every limit is written into the description as well: a strict schema may not carry the
 * keyword, and a model follows a sentence better than a keyword.
 *
 * `strict` leaves out the keywords that Claude refuses or does not enforce in a strict tool. The gate in
 * execute.ts checks the full zod schema either way.
 */
export function zodToJsonSchema(schema: ZodTypeAny, opts: { strict?: boolean } = {}): JsonSchema {
  const def = defOf(schema);
  const checks = def.checks ?? [];
  const limits: JsonSchema = {};
  const words: string[] = [];
  const finish = (js: JsonSchema): JsonSchema => {
    const description = sentences([def.description, ...words]);
    return { ...js, ...(opts.strict ? {} : limits), ...(description ? { description } : {}) };
  };

  switch (def.typeName) {
    case "ZodObject": {
      const shape = (schema as unknown as { shape: Record<string, ZodTypeAny> }).shape;
      const all = Object.keys(shape);
      const required = all.filter((key) => !shape[key]!.isOptional());
      // Required fields first: in a strict tool Claude can skip an optional field that is listed first.
      const keys = [...required, ...all.filter((key) => !required.includes(key))];
      return finish({
        type: "object",
        properties: Object.fromEntries(keys.map((key) => [key, zodToJsonSchema(shape[key]!, opts)])),
        additionalProperties: false,
        ...(required.length > 0 ? { required } : {}),
      });
    }
    case "ZodString": {
      const js: JsonSchema = { type: "string" };
      const min = checks.find((c) => c.kind === "min")?.value;
      const max = checks.find((c) => c.kind === "max")?.value;
      if (min !== undefined) limits.minLength = min;
      if (max !== undefined) limits.maxLength = max;
      words.push(min === 1 && max === undefined ? "Niet leeg" : range(min, max, " tekens"));
      for (const c of checks) {
        const known = STRING_FORMATS[c.kind];
        if (known) {
          js.format = known[0];
          words.push(known[1]);
        }
        if (c.regex) {
          limits.pattern = c.regex.source;
          words.push(`Vorm: ${c.regex.source}`);
        }
      }
      return finish(js);
    }
    case "ZodNumber": {
      const min = checks.find((c) => c.kind === "min");
      const max = checks.find((c) => c.kind === "max");
      if (min) limits[min.inclusive ? "minimum" : "exclusiveMinimum"] = min.value;
      if (max) limits[max.inclusive ? "maximum" : "exclusiveMaximum"] = max.value;
      words.push(range(min?.inclusive ? min.value : undefined, max?.inclusive ? max.value : undefined));
      if (min && !min.inclusive) words.push(`Meer dan ${min.value}`);
      if (max && !max.inclusive) words.push(`Minder dan ${max.value}`);
      return finish({ type: checks.some((c) => c.kind === "int") ? "integer" : "number" });
    }
    case "ZodBoolean":
      return finish({ type: "boolean" });
    case "ZodEnum":
      return finish({ type: "string", enum: Array.isArray(def.values) ? def.values : [] });
    case "ZodArray": {
      const js: JsonSchema = { type: "array", items: def.type ? zodToJsonSchema(def.type, opts) : {} };
      const min = def.minLength?.value;
      const max = def.maxLength?.value;
      if (min !== undefined) (min <= 1 ? js : limits).minItems = min;
      if (max !== undefined) limits.maxItems = max;
      words.push(range(min, max, " in de lijst"));
      return finish(js);
    }
    case "ZodOptional":
    case "ZodNullable":
    case "ZodDefault": {
      if (!def.innerType) return {};
      // The outer description is the latest one; without it the one on the type inside counts.
      const js = zodToJsonSchema(def.description ? def.innerType.describe(def.description) : def.innerType, opts);
      if (def.typeName === "ZodOptional") return js;
      const { description, ...rest } = js;
      if (def.typeName === "ZodNullable") {
        const nullable = "enum" in rest ? { anyOf: [rest, { type: "null" }] } : { ...rest, type: [rest.type, "null"] };
        return { ...nullable, ...(description ? { description } : {}) };
      }
      const value = def.defaultValue?.();
      const standard = `Standaard: ${typeof value === "string" ? value : JSON.stringify(value)}`;
      return { ...rest, default: value, description: sentences([description as string | undefined, standard]) };
    }
    default:
      return finish({});
  }
}
