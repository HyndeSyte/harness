import { useLocalSearchParams } from "expo-router";
import { areaFromSegment } from "../../areas";
import { AreaPage } from "../../components/AreaPage";

// One area's page, at /area/<name> (areaHref writes the segment). The name is decoded here and then
// only matched exactly against the snapshot's own areas; a segment that isn't one is the no-area line.
export default function Area() {
  const { name } = useLocalSearchParams<{ name: string }>();
  return <AreaPage name={areaFromSegment(name)} />;
}
