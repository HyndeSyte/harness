// Where he finds what his step needs, right under it: an address opens in a new tab that isn't told where he came from, and
// plain words are said. Only with the lock open, also on a thing whose every word may be read shut.
import { createElement } from "react";
import { StyleSheet, View } from "react-native";
import { isLink } from "../../../shared/life";
import { cap } from "../calendar";
import { holder, type One } from "../life";
import { useLock } from "../lock";
import { useLook } from "../look";
import { isBlind } from "../sums";
import { LockedRest } from "./Lock";
import { Say } from "./Say";

const host = (at: string) => at.split("/")[2]!.split(/[?#]/)[0]!.toLowerCase();

export function Where({ t }: { t: One }) {
  const look = useLook();
  const lock = useLock();
  if (!(t.where || t.placed) || t.end || isBlind(t) || holder(t) !== "me") return null;
  if (lock !== "open" || !t.where) return <LockedRest name="Where to find it is locked" />;
  const hosts = t.where.filter(isLink).map(host);
  return (
    <View style={styles.gap} testID="where">
      {t.where.map((at, i) => {
        if (!isLink(at)) return <Say key={i}>{cap(at)}</Say>;
        // Two at one place are told apart by their order.
        const of = hosts.filter((h) => h === host(at)).length, nth = t.where!.slice(0, i + 1).filter((x) => isLink(x) && host(x) === host(at)).length;
        return createElement(
          "a",
          { key: i, href: at, target: "_blank", rel: "noopener noreferrer", referrerPolicy: "no-referrer", style: { display: "flex", alignItems: "center", minHeight: 44, color: look.ink, overflowWrap: "anywhere" } },
          <Say as="strong" style={styles.link}>{`Open ${host(at)}${of > 1 ? `, ${nth} of ${of}` : ""}`}</Say>,
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({ gap: { marginTop: 6 }, link: { flexShrink: 1, textDecorationLine: "underline" } });
