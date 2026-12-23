/** Every form of a page as it stands while it is on its way, also the ones that open after a tap. Import this first. */
import * as React from "react";
import * as ReactDOM from "react-dom";

import { stubModule } from "../_support/preload";

export const sending = { now: false };

stubModule("react", {
  ...React,
  useState: (start: unknown) => React.useState(sending.now && start === false ? true : start),
});
stubModule("react-dom", { ...ReactDOM, useFormStatus: () => ({ pending: sending.now }) });
