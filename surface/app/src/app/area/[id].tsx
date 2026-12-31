import { Redirect, useLocalSearchParams } from "expo-router";
import { areaPage } from "../../frame";

// An area's old address opens the page its part of life has now.
export default function OldArea() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={areaPage(id)} />;
}
