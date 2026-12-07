// The startup splash: what waits for it to lift (the app-update prompt)
// learns when it does.

import { expect, test } from "vitest";
import { Splash } from "./splash";

test("lifted resolves when the splash starts to lift", async () => {
  document.body.innerHTML = `<div id="splash"><blockquote></blockquote><div class="splash-from"></div></div>`;
  // The test DOM has no font loading.
  Object.defineProperty(document, "fonts", { value: { load: async () => [] }, configurable: true });
  const splash = new Splash(document.getElementById("splash")!);
  let lifted = false;
  void splash.lifted.then(() => (lifted = true));
  await new Promise((r) => setTimeout(r, 0));
  expect(lifted).toBe(false);

  splash.dismiss();
  expect(document.getElementById("splash")!.classList.contains("leaving")).toBe(true);
  await new Promise((r) => setTimeout(r, 0));
  expect(lifted).toBe(true);
});
