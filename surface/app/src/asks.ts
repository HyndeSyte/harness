// Cain's questions while the lock is shut: how many there are, and nothing else. A question comes with no mark of its own, and
// it is never tied to a thing by its words: twice a wrong pair could be found. So its words, its answers, what it is about
// and how an answer went are read with the lock open, and only then is one taken. Every page asks the lock, not the question.
import { cap } from "./calendar";
import { word } from "./time";

export const PLAIN_ASK = "Cain has a question";
// What the lock doesn't hold of them, so opening it shows nothing of those. more: how many of all are held only in Discord.
export const inDiscord = (more: number, all: number) => (more ? `${more === all ? (more > 1 ? "They are" : "It is") : `${cap(word(more))} ${more > 1 ? "are" : "is"}`} only in Discord.` : null);
// todo: how many of them are things to do, which are no questions.
export const needLine = (asked: number, todo: number) => (!todo ? asksLine(asked) : asked + todo === 1 ? "One thing needs you" : `${cap(word(asked + todo))} things need you`);
export const asksLine = (n: number) => (n === 1 ? PLAIN_ASK : `Cain has ${word(n)} questions`);
