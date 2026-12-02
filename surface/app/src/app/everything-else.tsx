import { AreaPage } from "../components/AreaPage";

// Everything else, at its own fixed address (/everything-else), outside /area/ so no area's name can
// reach it: the areas past the nine, "other" and No area, each grouped by its own area.
export default function EverythingElse() {
  return <AreaPage view="everything-else" />;
}
