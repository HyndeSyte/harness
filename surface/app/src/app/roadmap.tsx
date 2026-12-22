import { Redirect } from "expo-router";

// The Roadmap's old address now opens In motion.
export default function Roadmap() {
  return <Redirect href="/in-motion" />;
}
