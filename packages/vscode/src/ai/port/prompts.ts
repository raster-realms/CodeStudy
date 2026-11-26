/** The parts of a port spec prompt shared by the Playground and the Plotter (see portSpec.ts). */

/** The port's fields, as they appear in the requested JSON. */
export const PORT_FIELDS = `  "title": "short name",
  "inputs": [
    {"name": "speed", "label": "Speed", "kind": "number", "min": 0, "max": 300, "step": 1, "default": 120, "unit": "km/h"},
    {"name": "drifting", "label": "Drifting", "kind": "boolean", "default": false},
    {"name": "surface", "label": "Surface", "kind": "choice", "options": ["asphalt", "dirt"], "default": "asphalt"},
    {"name": "items", "label": "Items", "kind": "list", "default": [5, 2, 4, 1]}
  ],
  "outputs": [{"name": "grip", "label": "Grip", "unit": ""}],
  "notes": ["what the port simplifies"]`;

export const PORT_RULES = `- inputs: as few as possible, 1 to 4: only what a person would want to change to see what the code does, with
  realistic ranges taken from the code (constants, clamps, comments). Names are JavaScript identifiers. An array or
  list of numbers is ONE input of kind "list" (the user types "5, 2, 4, 1"), never one input per element or a
  separate length input. Keep defaults small and readable (a list of 4 to 6 items).
- outputs: 1 to 3 values the code computes that matter most, numbers or lists of numbers.
- code: plain JavaScript defining \`function run(input)\`, returning an object with every output by name. Pure: no
  imports, DOM, network or timers; no randomness unless the original is random (then use a fixed seed). Port the
  logic faithfully, line by line where possible, keeping the original names; inline the small helpers it calls.
- Things you can't port (engine or framework calls, global state) become inputs with sensible defaults, or
  constants. List each one in notes (1 to 4 short strings).`;

export const NO_PORT = `If the code can't sensibly run like this (nothing an input changes), reply with one short paragraph saying why,
and no JSON.`;
