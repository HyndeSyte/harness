import { useLocalSearchParams } from "expo-router";
import { AreaPage } from "../../components/AreaPage";

// One area's page, at /area/<name>. The name is only matched against the snapshot's own areas.
export default function Area() {
  const { name } = useLocalSearchParams<{ name: string }>();
  return <AreaPage name={name} />;
}
