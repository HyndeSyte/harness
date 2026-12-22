import { Redirect } from "expo-router";

// Everything else's old address now opens its area.
export default function EverythingElse() {
  return <Redirect href="/area/else" />;
}
