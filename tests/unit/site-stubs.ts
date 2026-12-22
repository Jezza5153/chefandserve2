import { stubModule } from "../_support/preload";

// The app is built with `skipTrailingSlashRedirect`: a link is shown as it was written.
process.env.__NEXT_MANUAL_TRAILING_SLASH = "1";

// Only exist while Next builds.
const font = () => ({ variable: "font", className: "font" });
stubModule("next/font/google", { Prata: font, Roboto: font, Poppins: font });
stubModule("@/app/globals.css", {});

// The form pages read their questions from the database. Without a form they show how to
// reach the office.
stubModule("@/lib/domain/forms", { getPublishedForm: () => Promise.resolve(null) });
