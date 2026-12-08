import assert from "node:assert/strict";
import { BrowserDriver } from "../src/drivers/browser.ts";

const driver = await BrowserDriver.start({
  headless: true,
  screenshot: false,
  initialHtml: `
    <!doctype html>
    <title>Driver regression fixture</title>
    <span id="removable"><input type="checkbox"></span>
    <input type="checkbox" checked>
    <button id="remove">Remove</button>
    <p id="message"></p>
    <button id="popup">Open popup</button>
    <script>
      document.querySelector('#remove').addEventListener('click', () => {
        setTimeout(() => {
          document.querySelector('#removable')?.remove();
          document.querySelector('#remove').textContent = 'Add';
          document.querySelector('#message').textContent = "It's gone!";
        }, 400);
      });
      document.querySelector('#popup').addEventListener('click', () => {
        const popup = window.open('', '_blank');
        popup.document.write('<!doctype html><title>Popup fixture</title><p>Popup content</p>');
        popup.document.close();
      });
    </script>
  `,
});

try {
  const initial = await driver.observe();
  const controls = initial.metadata?.structuredState as Array<Record<string, unknown>>;
  assert.deepEqual(
    controls.filter((control) => control.role === "checkbox").map((control) => ({
      name: control.name,
      checked: control.checked,
      ordinal: control.ordinal,
    })),
    [
      { name: "checkbox 1", checked: false, ordinal: 1 },
      { name: "checkbox 2", checked: true, ordinal: 2 },
    ],
  );
  assert.equal(controls.find((control) => control.name === "checkbox 2")?.value, undefined);

  const checkboxReceipt = await driver.execute({
    kind: "activate",
    target: { role: "checkbox", name: "checkbox 2" },
  });
  assert.equal(checkboxReceipt.ok, true);
  const afterCheckbox = await driver.observe();
  const updatedControls = afterCheckbox.metadata?.structuredState as Array<Record<string, unknown>>;
  assert.equal(updatedControls.find((control) => control.name === "checkbox 2")?.checked, false);
  const idempotentUncheck = await driver.execute({
    kind: "set_value",
    target: { role: "checkbox", name: "checkbox 2" },
    value: "off",
  });
  assert.equal(idempotentUncheck.ok, true);

  const removeStarted = performance.now();
  const removeReceipt = await driver.execute({
    kind: "activate",
    target: { role: "button", name: "Remove" },
  });
  assert.equal(removeReceipt.ok, true);
  assert.ok(performance.now() - removeStarted >= 350);
  assert.match((await driver.observe()).visibleText ?? "", /It's gone!/);

  const popupReceipt = await driver.execute({
    kind: "activate",
    target: { role: "button", name: "Open popup" },
  });
  assert.equal(popupReceipt.ok, true);
  const popup = await driver.observe();
  assert.equal(popup.title, "Popup fixture");
  assert.match(popup.visibleText ?? "", /Popup content/);
  assert.equal((popup.metadata?.openPages as unknown[]).length, 2);

  const switchReceipt = await driver.execute({ kind: "switch_page", pageIndex: 0 });
  assert.equal(switchReceipt.ok, true);
  const original = await driver.observe();
  assert.equal(original.title, "Driver regression fixture");
  console.log("browser driver regression passed");
} finally {
  await driver.close();
}
