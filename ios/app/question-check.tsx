// A harness for task.test.tsx, never part of the app: the question card alone,
// with a question that the test changes while the card is open (the buttons).
// The card is the app's own; the session reads from the test's stand-in server.
import { mount, signal, View } from "nsh";
import { Button } from "nsh/base";
import { Text } from "nsh";
import type { Question } from "../../desktop/src/api/operad-api";
import { operadClient } from "../../desktop/src/api/operad-api";
import { ChatSession } from "./chat";
import { QuestionDrafts } from "./drafts";
import { QuestionCard } from "./foot";
import { SERVER, TOKEN } from "./stand-in";

const asked: Question = {
  id: "q1",
  text: "Which ones?",
  askedAt: 1,
  freeText: true,
  multiple: true,
  choices: [{ label: "First" }, { label: "Second" }, { label: "Third" }],
};
// Two offered choices, another text: the third is gone.
const fewer: Question = { ...asked, text: "Which two?", choices: [{ label: "First" }, { label: "Second" }] };
// A question that takes one choice and no words.
const single: Question = { ...asked, text: "Only one?", multiple: false, freeText: false, choices: [{ label: "Second" }] };

function Check() {
  const question = signal<Question>(asked);
  const session = new ChatSession(operadClient({ baseUrl: SERVER, token: TOKEN }), "chat-t1");
  const drafts = new QuestionDrafts();
  return (
    <View testID="check" class="flex-1 bg-sheet gap-2 p-2">
      <Button testID="change-fewer" onPress={() => question.set(fewer)}>
        <Text>fewer</Text>
      </Button>
      <Button testID="change-single" onPress={() => question.set(single)}>
        <Text>single</Text>
      </Button>
      <QuestionCard session={session} drafts={drafts} question={question} />
    </View>
  );
}

mount(Check);
