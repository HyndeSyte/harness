import { useRouter } from "expo-router";
import { OpenRow, Page } from "../components/Page";

// An address the site doesn't have.
export default function NotFound() {
  const router = useRouter();
  return (
    <Page finding="There is no page here" testID="not-found">
      <OpenRow name="Go to Today" last onPress={() => router.replace("/")} testID="to-today" />
    </Page>
  );
}
