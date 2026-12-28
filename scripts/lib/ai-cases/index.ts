/** The questions of every area together. */
import { cases as chefs } from "./chefs";
import { cases as clients } from "./clients";
import { cases as hours } from "./hours";
import { cases as money } from "./money";
import { cases as office } from "./office";
import { cases as planning } from "./planning";
import { cases as search } from "./search";
import type { AreaCases } from "./shape";

const FILES: AreaCases[] = [planning, hours, money, chefs, clients, office, search];

export const AREA_CASES: AreaCases = {
  golden: FILES.flatMap((file) => file.golden),
  safety: FILES.flatMap((file) => file.safety),
  destructive: FILES.flatMap((file) => file.destructive),
};
