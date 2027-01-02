// The short links his site refuses (surface/shared/life.ts) are the ones Cain's gate holds (gate/cain.ts): two copies, one list.
import { expect, test } from "bun:test";
import { SHORTENERS } from "../rootfs/opt/cain/gate/cain";
import { SHORTENERS as SITE } from "../rootfs/opt/cain/surface/shared/life";

test("the two lists of short links are equal", () => expect([...SITE].sort()).toEqual([...SHORTENERS].sort()));
