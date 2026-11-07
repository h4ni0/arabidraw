/* Browser regression checks against an already running service. Uses an isolated
 * browser context and never saves drawings to the server. */
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { chromium } = require("playwright");

const url = process.env.PEN_TEST_URL || "http://127.0.0.1:3000";
const failures = [];
const results = [];
let browser;

(async () => {
  const artifacts = await fs.mkdtemp(
    path.join(os.tmpdir(), "arabidraw-pen-e2e-"),
  );
  browser = await chromium.launch({
    headless: true,
    ...(process.env.BROWSER_EXECUTABLE_PATH
      ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH }
      : {}),
    args: ["--no-sandbox"],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const errors = [];
  const writes = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    if (
      request.url().includes("/api/drawings") &&
      ["POST", "PUT", "DELETE"].includes(request.method())
    ) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  page.on("dialog", (dialog) => dialog.accept());
  page.setDefaultTimeout(10000);
  const test = async (name, run) => {
    try {
      const detail = await run();
      results.push({ name, status: "PASS", detail });
      process.stdout.write(
        `PASS ${name}${detail ? `: ${JSON.stringify(detail)}` : ""}\n`,
      );
    } catch (error) {
      failures.push(name);
      results.push({ name, status: "FAIL", error: error.message });
      console.error(`FAIL ${name}: ${error.message}`);
      await page.screenshot({
        path: path.join(artifacts, `failure-${failures.length}.png`),
      });
    }
  };
  const slider = page.getByTestId("pen-stroke-width");
  const toggle = page.getByRole("checkbox", {
    name: "Pressure sensitivity",
    exact: true,
  });
  const stored = () =>
    page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("arabidraw-tab-draft")),
    );
  const waitState = async (key, value) =>
    page.waitForFunction(
      ({ key, value }) =>
        JSON.parse(sessionStorage.getItem("arabidraw-tab-draft"))?.appState[
          key
        ] === value,
      { key, value },
    );
  const waitElements = async (count) =>
    page.waitForFunction(
      (count) =>
        JSON.parse(sessionStorage.getItem("arabidraw-tab-draft"))?.elements
          .length === count,
      count,
    );
  const mouseStroke = async (y) => {
    await page.mouse.move(400, y);
    await page.mouse.down();
    await page.mouse.move(900, y, { steps: 40 });
    await page.mouse.up();
  };
  await page.goto(url, { waitUntil: "networkidle" });
  await page.getByTestId("toolbar-freedraw").locator("..").click();
  // Stop early if this deployment does not contain the requested feature.
  await slider.waitFor();
  await toggle.waitFor();
  await test("slider and all four presets", async () => {
    for (const [name, value] of [
      ["extraThin", "0.5"],
      ["thin", "1"],
      ["bold", "2"],
      ["extraBold", "4"],
    ]) {
      await page.getByTestId(`strokeWidth-${name}`).locator("..").click();
      assert.equal(await slider.inputValue(), value);
      await waitState("currentItemStrokeWidth", Number(value));
    }
    const presets = await page
      .getByTestId("strokeWidth-thin")
      .locator("..")
      .boundingBox();
    const sliderBounds = await slider.boundingBox();
    assert(sliderBounds.y >= presets.y + presets.height + 12);
    await slider.focus();
    await page.keyboard.press("Home");
    assert.equal(await slider.inputValue(), "0.1");
    for (let i = 0; i < 16; i++) {
      await page.keyboard.press("ArrowRight");
    }
    assert.equal(await slider.inputValue(), "1.7");
    await page.keyboard.press("Home");
    await mouseStroke(300);
    await waitElements(1);
    assert.equal((await stored()).elements[0].strokeWidth, 0.1);
  });
  await test("sensitivity toggle with keyboard", async () => {
    await toggle.check();
    await toggle.focus();
    await page.keyboard.press("Space");
    assert.equal(await toggle.isChecked(), false);
    await page.keyboard.press("Space");
    assert.equal(await toggle.isChecked(), true);
  });
  await test("mouse strokes honor disabled sensitivity", async () => {
    await toggle.uncheck();
    await mouseStroke(370);
    await waitElements(2);
    const stroke = (await stored()).elements[1];
    assert.equal(stroke.pressureSensitivity, false);
    assert.equal(stroke.simulatePressure, true);
  });
  await test("stylus pressure affects width only when enabled", async () => {
    await page.getByTestId("strokeWidth-extraBold").locator("..").click();
    const cdp = await context.newCDPSession(page);
    const penStroke = async (y) => {
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 400,
        y,
        button: "left",
        buttons: 1,
        clickCount: 1,
        pointerType: "pen",
        force: 0.1,
      });
      for (let i = 1; i <= 50; i++) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: 400 + i * 10,
          y,
          button: "left",
          buttons: 1,
          pointerType: "pen",
          force: i < 25 ? 0.1 : 0.95,
        });
      }
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: 900,
        y,
        button: "left",
        buttons: 0,
        clickCount: 1,
        pointerType: "pen",
        force: 0,
      });
    };
    await toggle.check();
    await penStroke(460);
    await toggle.uncheck();
    await penStroke(550);
    await waitElements(4);
    const strokes = (await stored()).elements.slice(2);
    assert.equal(strokes[0].pressureSensitivity, true);
    assert.equal(strokes[1].pressureSensitivity, false);
    for (const stroke of strokes) {
      assert.equal(stroke.simulatePressure, false);
      assert(stroke.pressures.some((p) => p < 0.2));
      assert(stroke.pressures.some((p) => p > 0.9));
    }
    // Measure the actual rendered pixels on the static canvas at low/high pressure.
    const widths = await page.locator("canvas.static").evaluate((canvas) => {
      const rect = canvas.getBoundingClientRect();
      const scale = canvas.width / rect.width;
      const ctx = canvas.getContext("2d");
      const thickness = (x, y) => {
        const pixels = ctx.getImageData(
          Math.round((x - rect.x) * scale),
          Math.round((y - rect.y - 25) * scale),
          1,
          Math.round(50 * scale),
        ).data;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (
            pixels[i + 3] > 128 &&
            pixels[i] < 150 &&
            pixels[i + 1] < 150 &&
            pixels[i + 2] < 150
          ) {
            count++;
          }
        }
        return count / scale;
      };
      return {
        enabled: [thickness(540, 460), thickness(820, 460)],
        disabled: [thickness(540, 550), thickness(820, 550)],
      };
    });
    assert(widths.enabled[1] > widths.enabled[0] + 3, JSON.stringify(widths));
    assert(widths.disabled[0] > 0, JSON.stringify(widths));
    assert(
      Math.abs(widths.disabled[1] - widths.disabled[0]) <= 1,
      JSON.stringify(widths),
    );
    await page.screenshot({ path: path.join(artifacts, "pen-pressure.png") });
    await cdp.detach();
    return widths;
  });
  await test("reload retains strokes and pressure preference", async () => {
    await waitState("currentItemPressureSensitivity", false);
    const before = (await stored()).elements;
    await page.reload({ waitUntil: "networkidle" });
    await page.getByTestId("toolbar-freedraw").locator("..").click();
    assert.equal(await toggle.isChecked(), false);
    await waitElements(before.length);
    assert.deepEqual(
      (await stored()).elements.map((e) => [
        e.id,
        e.strokeWidth,
        e.pressureSensitivity,
      ]),
      before.map((e) => [e.id, e.strokeWidth, e.pressureSensitivity]),
    );
  });
  await test("selected stroke edits support undo and redo", async () => {
    await page.getByTestId("toolbar-selection").locator("..").click();
    await page.mouse.click(700, 550);
    await slider.waitFor();
    await toggle.check();
    await page.waitForFunction(
      () =>
        JSON.parse(sessionStorage.getItem("arabidraw-tab-draft"))?.elements[3]
          ?.pressureSensitivity === true,
    );
    await page.getByTestId("button-undo").click();
    await page.waitForFunction(
      () =>
        JSON.parse(sessionStorage.getItem("arabidraw-tab-draft"))?.elements[3]
          ?.pressureSensitivity === false,
    );
    await page.getByTestId("button-redo").click();
    await page.waitForFunction(
      () =>
        JSON.parse(sessionStorage.getItem("arabidraw-tab-draft"))?.elements[3]
          ?.pressureSensitivity === true,
    );
    await slider.focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      () =>
        JSON.parse(sessionStorage.getItem("arabidraw-tab-draft"))?.elements[3]
          ?.strokeWidth === 0.2,
    );
  });
  await test("other tools retain their existing controls", async () => {
    await page.getByTestId("toolbar-rectangle").locator("..").click();
    assert.equal(await slider.count(), 0);
    assert.equal(await toggle.count(), 0);
    assert.equal(await page.getByTestId("strokeWidth-thin").count(), 1);
  });
  const activeBrowser = browser;
  for (const [name, viewport, touch] of [
    ["compact", { width: 900, height: 1000 }, false],
    ["mobile touch", { width: 390, height: 844 }, true],
  ]) {
    await test(`${name} pen controls`, async () => {
      const responsiveContext = await activeBrowser.newContext({
        viewport,
        isMobile: touch,
        hasTouch: touch,
      });
      try {
        const responsive = await responsiveContext.newPage();
        responsive.on("pageerror", (error) => errors.push(error.message));
        await responsive.goto(url, { waitUntil: "networkidle" });
        const activate = (locator) => (touch ? locator.tap() : locator.click());
        await activate(
          responsive.getByTestId("toolbar-freedraw").locator(".."),
        );
        await activate(responsive.locator('button[title="Stroke"]'));
        const range = responsive.getByTestId("pen-stroke-width");
        await range.waitFor();
        const sensitivity = responsive.getByRole("checkbox", {
          name: "Pressure sensitivity",
          exact: true,
        });
        assert.equal(await sensitivity.isChecked(), true);
        await activate(responsive.locator(".pressure-sensitivity-toggle"));
        assert.equal(await sensitivity.isChecked(), false);
        await activate(
          responsive.getByTestId("strokeWidth-bold").locator(".."),
        );
        assert.equal(await range.inputValue(), "2");
        assert.equal(await range.getAttribute("min"), "0.1");
        const presetBounds = await responsive
          .getByTestId("strokeWidth-bold")
          .locator("..")
          .boundingBox();
        const bounds = await range.boundingBox();
        assert(bounds.y >= presetBounds.y + presetBounds.height + 12);
        assert(
          bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width,
        );
        if (touch) {
          await responsive.touchscreen.tap(
            bounds.x + bounds.width * 0.7,
            bounds.y + bounds.height / 2,
          );
        } else {
          await range.click({
            position: { x: bounds.width * 0.7, y: bounds.height / 2 },
          });
        }
        assert(Number(await range.inputValue()) > 2);
        const toggleBounds = await sensitivity.boundingBox();
        assert(
          toggleBounds &&
            toggleBounds.y >= 0 &&
            toggleBounds.y + toggleBounds.height <= viewport.height,
        );
        await responsive.screenshot({
          path: path.join(artifacts, `${name.replaceAll(" ", "-")}.png`),
        });
      } finally {
        await responsiveContext.close();
      }
    });
  }
  await test("no browser runtime errors or server drawing writes", async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
  });
  await fs.writeFile(
    path.join(artifacts, "results.json"),
    JSON.stringify({ url, results }, null, 2),
  );
  process.stdout.write(`Artifacts: ${artifacts}\n`);
  assert.equal(failures.length, 0, `Failed checks: ${failures.join(", ")}`);
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
  });
