import { Redirect } from "expo-router";
import { areaPage } from "../frame";

// Everything else's old address goes where its area's does.
export default function EverythingElse() {
  return <Redirect href={areaPage("else")} />;
}
