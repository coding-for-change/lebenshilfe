import path from "node:path";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// Proves that the native-dialog rule in eslint.config.mjs bites: code in src/
// asks its questions in the app's own dialog (ConfirmDialog), never in the
// browser's alert(), confirm() or prompt() box (decided 2026-12-24).
//
// Each sample is linted with the real config, as if it lived in a component
// in src/ (ESLint's lintText with `filePath`), so the rule's file pattern
// sees a real location.

const rootDir = path.resolve(import.meta.dirname, "../..");
const eslint = new ESLint({ cwd: rootDir });
const AS_COMPONENT = "src/features/children/components/zz-sample.tsx";

async function nativeDialogErrors(code: string, lintAs = AS_COMPONENT) {
  const [result] = await eslint.lintText(code, {
    filePath: path.join(rootDir, lintAs),
  });
  // A message without a rule is a parse error or "file ignored": either way
  // the sample would prove nothing.
  expect(result.messages.filter((message) => message.ruleId === null)).toEqual(
    [],
  );
  return result.messages.filter(
    (message) =>
      message.ruleId === "no-restricted-globals" ||
      message.ruleId === "no-restricted-properties",
  );
}

describe("no browser dialog boxes in src/", () => {
  // The first lint loads the plugins and the TypeScript parser.
  beforeAll(async () => {
    await eslint.lintText("", {
      filePath: path.join(rootDir, "src/lib/zz-warm-up.ts"),
    });
  }, 60_000);

  it.for([
    ["confirm()", `export const ask = () => confirm("Eintrag löschen?");`],
    ["alert()", `export const tell = () => alert("Gespeichert.");`],
    ["prompt()", `export const name = () => prompt("Name?");`],
    [
      "window.confirm()",
      `export const ask = () => window.confirm("Eintrag löschen?");`,
    ],
    [
      "window.alert()",
      `export const tell = () => window.alert("Gespeichert.");`,
    ],
    ["window.prompt()", `export const name = () => window.prompt("Name?");`],
    [
      "globalThis.confirm()",
      `export const ask = () => globalThis.confirm("Eintrag löschen?");`,
    ],
    [
      "self.confirm()",
      `export const ask = () => self.confirm("Eintrag löschen?");`,
    ],
    [
      "top.confirm()",
      `export const ask = () => top.confirm("Eintrag löschen?");`,
    ],
    ["top.alert()", `export const tell = () => top.alert("Gespeichert.");`],
    ["top.prompt()", `export const name = () => top.prompt("Name?");`],
    [
      "parent.confirm()",
      `export const ask = () => parent.confirm("Eintrag löschen?");`,
    ],
    [
      "parent.alert()",
      `export const tell = () => parent.alert("Gespeichert.");`,
    ],
    ["parent.prompt()", `export const name = () => parent.prompt("Name?");`],
    [
      "frames.confirm()",
      `export const ask = () => frames.confirm("Eintrag löschen?");`,
    ],
    [
      'window["confirm"]()',
      `export const ask = () => window["confirm"]("Eintrag löschen?");`,
    ],
    [
      "confirm taken from window",
      `const { confirm: ask } = window;\nexport const question = () => ask("Eintrag löschen?");`,
    ],
  ])("refuses %s", { timeout: 30_000 }, async ([, code]) => {
    const errors = await nativeDialogErrors(code);

    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      "ConfirmDialog from src/components/confirm-dialog.tsx",
    );
  });

  it("refuses it in any code in src/, not only in components", async () => {
    const code = `export const ask = () => confirm("Eintrag löschen?");`;

    for (const lintAs of [
      "src/app/admin/zz-sample/page.tsx",
      "src/components/zz-sample.tsx",
      "src/lib/zz-sample.ts",
    ]) {
      expect(await nativeDialogErrors(code, lintAs)).toHaveLength(1);
    }
  });

  it("allows a local function or variable of the same name", async () => {
    // The signature pad's confirm(), a test's button named confirm.
    const code = [
      `export function Pad({ onConfirm }: { onConfirm: () => void }) {`,
      `  const confirm = () => onConfirm();`,
      `  return confirm;`,
      `}`,
      `export function alert(text: string) {`,
      `  return text;`,
      `}`,
    ].join("\n");

    expect(await nativeDialogErrors(code)).toEqual([]);
  });
});
