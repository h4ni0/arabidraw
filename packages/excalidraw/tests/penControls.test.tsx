import { pointFrom } from "@excalidraw/math";
import {
  getFreedrawOutlinePoints,
  newFreeDrawElement,
} from "@excalidraw/element";

import { Excalidraw } from "../index";
import { clearAppStateForLocalStorage } from "../appState";
import { restoreAppState, restoreElements } from "../data/restore";

import { API } from "./helpers/api";
import { Keyboard, Pointer, UI } from "./helpers/ui";
import { fireEvent, render, screen } from "./test-utils";

const { h } = window;
const mouse = new Pointer("mouse");

describe("pen controls", () => {
  beforeEach(async () => {
    await render(<Excalidraw handleKeyboardGlobally={true} />);
    UI.clickTool("freedraw");
  });

  it("keeps the size slider and all four presets in sync", () => {
    const slider = screen.getByTestId("pen-stroke-width");
    fireEvent.change(slider, { target: { value: "1.7" } });
    expect(h.state.currentItemStrokeWidth).toBe(1.7);

    mouse.down(10, 10);
    mouse.up(100, 0);
    expect(h.elements[0].strokeWidth).toBe(1.7);

    for (const [name, value] of [
      ["extraThin", 0.5],
      ["thin", 1],
      ["bold", 2],
      ["extraBold", 4],
    ] as const) {
      fireEvent.click(screen.getByTestId(`strokeWidth-${name}`));
      expect(slider).toHaveValue(String(value));
      expect(h.state.currentItemStrokeWidth).toBe(value);
    }
  });

  it("saves the pressure preference and applies it to new strokes", () => {
    const toggle = screen.getByRole("checkbox", {
      name: "Pressure sensitivity",
    });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();

    mouse.down(10, 10);
    mouse.up(100, 0);
    expect(h.elements[0]).toMatchObject({ pressureSensitivity: false });

    const stored = clearAppStateForLocalStorage(h.state);
    expect(restoreAppState(stored, null).currentItemPressureSensitivity).toBe(
      false,
    );
    expect(restoreAppState({}, null).currentItemPressureSensitivity).toBe(true);

    fireEvent.click(toggle);
    mouse.down(0, 50);
    mouse.up(100, 0);
    expect(h.elements[1]).toMatchObject({ pressureSensitivity: true });
    expect(h.elements[0]).toMatchObject({ pressureSensitivity: false });
  });

  it("edits selected strokes and supports undo", () => {
    const stroke = API.createElement({ type: "freedraw" });
    API.setElements([stroke]);
    UI.clickTool("selection");
    API.setSelectedElements([stroke]);

    fireEvent.change(screen.getByTestId("pen-stroke-width"), {
      target: { value: "2.5" },
    });
    expect(h.elements[0].strokeWidth).toBe(2.5);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Pressure sensitivity" }),
    );
    expect(h.elements[0]).toMatchObject({ pressureSensitivity: false });
    Keyboard.undo();
    expect(h.elements[0]).not.toHaveProperty("pressureSensitivity", false);
  });

  it("does not show pen controls for other tools", () => {
    UI.clickTool("rectangle");
    expect(screen.queryByTestId("pen-stroke-width")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "Pressure sensitivity" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("strokeWidth-thin")).toBeInTheDocument();
  });
});

describe("pen pressure rendering", () => {
  const makeStroke = (pressureSensitivity?: boolean) =>
    newFreeDrawElement({
      type: "freedraw",
      x: 0,
      y: 0,
      points: [
        pointFrom(0, 0),
        pointFrom(20, 0),
        pointFrom(60, 0),
        pointFrom(100, 0),
      ],
      pressures: [0.1, 0.2, 0.9, 0.4],
      simulatePressure: false,
      pressureSensitivity,
    });

  it("ignores actual and simulated pressure when sensitivity is disabled", () => {
    const stroke = makeStroke(false);
    const outline = getFreedrawOutlinePoints(stroke);
    expect(
      getFreedrawOutlinePoints({ ...stroke, pressures: [1, 1, 1, 1] }),
    ).toEqual(outline);
    expect(
      getFreedrawOutlinePoints({
        ...stroke,
        simulatePressure: true,
        pressures: [],
      }),
    ).toEqual(outline);
    expect(
      getFreedrawOutlinePoints({ ...stroke, pressureSensitivity: true }),
    ).not.toEqual(outline);
  });

  it("preserves old drawings and round-trips the sensitivity setting", () => {
    const legacy = makeStroke();
    expect(getFreedrawOutlinePoints(legacy)).toEqual(
      getFreedrawOutlinePoints({ ...legacy, pressureSensitivity: true }),
    );
    const stroke = makeStroke(false);
    const [restored] = restoreElements(
      JSON.parse(JSON.stringify([stroke])),
      null,
    );
    expect(restored).toMatchObject({ pressureSensitivity: false });
    if (restored.type !== "freedraw") {
      throw new Error("Expected a freedraw element");
    }
    expect(getFreedrawOutlinePoints(restored)).toEqual(
      getFreedrawOutlinePoints(stroke),
    );
  });
});
