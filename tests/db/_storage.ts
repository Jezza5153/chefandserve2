/** Invented file storage, so a download link can be signed. Import this first: `src/lib/env.ts` reads it once. */
import { stubModule } from "../_support/preload";

Object.assign(process.env, {
  R2_ACCESS_KEY_ID: "test-key",
  R2_SECRET_ACCESS_KEY: "test-secret",
  R2_BUCKET: "test-bucket",
  R2_ENDPOINT: "https://storage.test.invalid",
});

/** The company's own account number, which the settings screen cannot hold yet. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const settings = require("@/lib/business-settings") as typeof import("@/lib/business-settings");
stubModule("@/lib/business-settings", {
  ...settings,
  getMoneyAssumptions: async () => ({ ...(await settings.getMoneyAssumptions()), companyIban: "NL91ABNA0417164300" }),
});
