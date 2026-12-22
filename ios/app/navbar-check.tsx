// A harness for navbar.test.tsx, never part of the app: the pages' top bar alone, with a long back label, and
// buttons that change the title and what stands at the right.
import { mount, signal, Text, token, View } from "nsh";
import { Button } from "nsh/base";
import { NavBar, RoundButton } from "./ui";

const BACK = "A bot with a very long name indeed";
const TITLES = { short: "New topic", middle: "What merged this week?", long: "Everything that merged since the last release, in order" };

function Check() {
  const title = signal<keyof typeof TITLES>("short");
  const id = signal(false);
  return (
    <View class="flex-1 bg-sheet">
      <NavBar
        back={BACK}
        onBack={() => undefined}
        title={() => (
          <Text testID="title" class="min-w-0 shrink text-base font-semibold text-ink line-clamp-1">
            {TITLES[title()]}
          </Text>
        )}
        right={
          <>
            {() =>
              id() ? (
                <Text testID="wide" class="font-mono text-xs text-weak">
                  261221-s2sk
                </Text>
              ) : (
                <RoundButton icon="more" label="…" testID="more" color={token("mid")} onPress={() => undefined} />
              )
            }
          </>
        }
      />
      <View class="flex-row gap-2">
        {(["short", "middle", "long"] as const).map((one) => (
          <Button testID={`title:${one}`} onPress={() => title.set(one)}>
            <Text>{one}</Text>
          </Button>
        ))}
        <Button testID="right:id" onPress={() => id.set(true)}>
          <Text>id</Text>
        </Button>
      </View>
    </View>
  );
}

mount(Check);
