// The web app's entry for the trusted job's own bundle (surface/deploy/build.ts; review round 1 of pull
// request 97, item 5): the same screen Expo Router shows at / (src/app/index.tsx), inside the safe-area
// provider its layout gives it, started by React Native for Web's AppRegistry. No router: the app has
// one screen. Bundled from source with every package from surface/app/vendor only.
import { AppRegistry } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import InMotion from "../src/app/index";

function App() {
  return (
    <SafeAreaProvider>
      <InMotion />
    </SafeAreaProvider>
  );
}

AppRegistry.registerComponent("surface", () => App);
const root = document.getElementById("root");
if (!root) throw new Error("the page has no #root");
// React Native's types name a native root tag here; React Native for Web takes the DOM element.
AppRegistry.runApplication("surface", { rootTag: root as never, initialProps: {} });
