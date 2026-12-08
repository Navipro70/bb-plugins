// Runs on the machine that holds the file (BB's daemon starts it on demand),
// so the project's own prettier/eslint/ruff/... format the buffer on save.
import path from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./contract.js";
import { formatContent } from "./lib/formatters.js";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    format: ({ path: filePath, content, format, lint }) => {
      if (!path.isAbsolute(filePath)) {
        throw new Error("format needs an absolute file path");
      }
      return formatContent(filePath, content, { format, lint });
    },
  },
});
