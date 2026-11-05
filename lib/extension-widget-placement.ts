/**
 * `placement` split for extension widgets.
 *
 * The extension contract gives each widget a placement: `aboveEditor` (the strip
 * before the composer) or `belowEditor` (after it). Annovibe ignored the field
 * and piled everything into one block — shipped and only caught by a rendered
 * screenshot, so the split is now a pure function with its own test.
 *
 * Dependency-free (type-only import) so `npm test` can load it.
 */

import type { ExtensionWidgetItem } from "./types";

export interface PlacementSplit {
  above: ExtensionWidgetItem[];
  below: ExtensionWidgetItem[];
}

export function splitByPlacement(widgets: readonly ExtensionWidgetItem[]): PlacementSplit {
  const above: ExtensionWidgetItem[] = [];
  const below: ExtensionWidgetItem[] = [];
  for (const widget of widgets) {
    // An absent placement means "above": that is what every pre-placement
    // extension (and the SDK default) expects.
    if (widget.placement === "belowEditor") below.push(widget);
    else above.push(widget);
  }
  return { above, below };
}
