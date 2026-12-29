// The open things of his life, on the site: every thing he or Cain carries, whoever has it, as one record that every
// screen draws from. The third sealed page (sealed.ts), at /life on the Worker. This file is the shape; what checks it
// comes with the parcel.
//
// A thing says only what the record says. A day is given only when the record has it: `by` is a real last day unless
// `guess` says it is not. A field with nothing behind it is left out, and the page says so in words, never a stand-in.
export const LIFE_V = 1;
export const AREAS = ["family", "work", "farm", "money", "home", "health", "self", "cain"] as const; // cars and gear are home's
export const WHO = ["me", "cain", "wait"] as const; // whose move it is: his, Cain's, or someone else's
export const WHEN = ["now", "week", "month", "later", "none", "parked"] as const; // none: open, with no day yet. parked: put away
export const ENDS = ["done", "gone"] as const; // finished, or let go; kept a while so it can come back

export interface Option {
  t: string; // its name, at most 40
  cost?: string; // money, in words: "about $1,900". Left out when nobody has looked
  time?: string; // his own hours or days, in words
  crowds?: string; // what it pushes out or leans on: a week, another thing, a sum
  good?: string; // the one best reason for it
  bad?: string; // the one best reason against it
}
export interface Choice {
  q: string; // the question, as one sentence, at most 120
  opts: Option[]; // two to four
  pick?: number; // Cain's pick, by its place in `opts`; left out when he has none
  why?: string; // why that one, in a line
  safe?: string; // the last day it can be decided with every option still open
  none?: string; // what happens if he never answers
  lacks?: string[]; // what nobody knows yet and would change the answer, at most 3
}
export interface Thing {
  k: string; // 22 characters, minted at home and kept for its life
  t: string; // its short name, at most 28
  a: (typeof AREAS)[number];
  who: (typeof WHO)[number];
  whom?: string; // with who "wait": who it waits on, by name or office
  when: (typeof WHEN)[number];
  by?: string; // its last day
  guess?: true; // `by` is an estimate
  back?: string; // the day it returns, when it was put off or waits for a season
  about?: string; // what it is, for someone who forgot, at most 160
  next?: string; // the next step, at most 90
  mine?: string; // his part in it, at most 90; left out when he has none
  can?: string; // what Cain would do if he took it, and where he stops; left out when he can do no part
  cost?: string;
  time?: string;
  ends?: string; // what finished looks like
  choice?: Choice;
  moved?: string; // the day it last moved
  from?: string; // where this is known from: "your message", "an email from the county"
  on?: string; // the day of that source
  end?: (typeof ENDS)[number];
  ended?: string; // the day it ended; with end, and only then
}
export interface Duty {
  a: (typeof AREAS)[number];
  t: string; // "Morning and evening chores"
  how: string; // "twice a day", "school days"
  sure?: true; // he confirmed it
}
export interface Life {
  v: typeof LIFE_V;
  made: string; // a moment
  tz: string;
  things: Thing[]; // in no order the page may lean on
  duties: Duty[];
  more: number; // things that didn't fit and stayed home
}
