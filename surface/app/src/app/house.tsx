import { useRouter } from "expo-router";
import { OpenRow, Page } from "../components/Page";

// Money and home, until its pictures are here: the two parts it is made of, and nothing it can't show.
export default function House() {
  const router = useRouter();
  return (
    <Page finding="Money and home" sub="No balances or house readings here yet." testID="house">
      <OpenRow name="Money" under="What is open and what is set aside" onPress={() => router.push("/part/money")} testID="has-money" />
      <OpenRow name="Home" under="What is open and what is set aside, cars and gear too" last onPress={() => router.push("/part/home")} testID="has-home" />
    </Page>
  );
}
