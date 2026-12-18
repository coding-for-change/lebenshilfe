import { prisma } from "@/lib/prisma";
import { drawWithFinger, expect, signIn, test } from "../fixtures";
import { readObject } from "../s3";
import { CHILD_NAME, SCHOOL_DAY, SCHULBEGLEITER } from "../test-data";

// Phone: a Schulbegleiter records the day's work for the assigned child and
// signs it with a finger. Proves sign-in, the entry form with the times from
// the Stundenplan, the signature upload to S3 and the saved entry together.

/** The first 8 bytes of every PNG file. */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test("a Schulbegleiter records the day's work and signs it", async ({
  page,
  seeded,
  workDay,
}) => {
  await signIn(page, SCHULBEGLEITER.email);

  // The day view opens on the work day ("today" for the browser).
  const dayTitle = new Intl.DateTimeFormat("de-DE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${workDay}T00:00:00Z`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(dayTitle);
  await expect(page.getByText("Keine Einträge")).toBeVisible();

  await page.getByRole("button", { name: "Neuer Eintrag" }).click();
  const form = page.getByRole("dialog", { name: "Neuer Eintrag" });
  await form.getByRole("button", { name: "Direkt", exact: true }).click();
  // The only child assigned today, and the times of its Stundenplan.
  await expect(form.getByText(`Kind: ${CHILD_NAME}`)).toBeVisible();
  await expect(form.getByLabel("Start")).toHaveValue(SCHOOL_DAY.startTime);
  await expect(form.getByLabel("Ende")).toHaveValue(SCHOOL_DAY.endTime);
  await form.getByRole("button", { name: "Speichern & signieren" }).click();

  const signature = page.getByRole("dialog", {
    name: "Arbeitszeit bestätigen",
  });
  const confirm = signature.getByRole("button", { name: "Bestätigen" });
  const canvas = signature.getByTestId("signature-canvas");
  await expect(confirm).toBeDisabled();
  // The field takes strokes once the dialog has finished opening.
  await expect(async () => {
    await drawWithFinger(page, canvas);
    await expect(confirm).toBeEnabled({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  // The size of the drawing in pixels, and how big the PNG of an empty canvas
  // of that size is: what the stored signature is checked against below.
  const drawn = await canvas.evaluate((field: HTMLCanvasElement) => {
    const empty = document.createElement("canvas");
    empty.width = field.width;
    empty.height = field.height;
    const emptyPng = empty.toDataURL("image/png");
    return {
      width: field.width,
      height: field.height,
      emptyPngBytes: atob(emptyPng.slice(emptyPng.indexOf(",") + 1)).length,
    };
  });
  await confirm.click();

  await expect(page.getByText("Eintrag gespeichert (1 Kind)")).toBeVisible();
  await expect(signature).toBeHidden();

  // After a reload the entry comes from the database: signed, with its times.
  await page.reload();
  const entries = page.getByRole("list", { name: "Arbeitseinträge" });
  await expect(entries.getByRole("listitem")).toHaveCount(1);
  const entry = entries.getByRole("listitem").filter({ hasText: CHILD_NAME });
  await expect(entry).toContainText(
    `${SCHOOL_DAY.startTime}–${SCHOOL_DAY.endTime}`,
  );
  await expect(entry).toContainText("4h 30m");
  await expect(entry).toContainText("Signiert");

  // "Signiert" only says the entry has a signature key. The drawing itself
  // must be in S3 under that key: a PNG of the field's size, with more in it
  // than an empty field.
  const saved = await prisma.event.findMany({
    where: { userId: seeded.schulbegleiter.id },
    select: { signatureKey: true },
  });
  expect(saved).toHaveLength(1);
  const { signatureKey } = saved[0];
  expect(signatureKey).toBeTruthy();
  const png = await readObject(signatureKey!);
  expect([...png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  expect(png.toString("latin1", 12, 16)).toBe("IHDR");
  expect({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) }).toEqual(
    { width: drawn.width, height: drawn.height },
  );
  expect(png.length).toBeGreaterThan(drawn.emptyPngBytes);
});
