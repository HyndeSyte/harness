import { AreaPage } from "../../components/AreaPage";

// /area with no name: the unknown area's one line and the way Home, never a blank screen.
export default function NoArea() {
  return <AreaPage name={null} />;
}
