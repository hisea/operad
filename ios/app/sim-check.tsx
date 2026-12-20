// A harness for simulator.test.tsx, never part of the app: it reads and removes
// the one keychain item and the one storage key the test's pairing wrote, so
// that the test can look at the real keychain and leave nothing behind.
// It says whether the item is there, never what it holds.
import { mount, signal, Storage, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Keychain } from "nsh-keychain";
import { KEYCHAIN_SERVICE, SETTINGS_KEY } from "./ports";
import { SERVER, TOKEN } from "./stand-in";

function SimCheck() {
  const keychain = signal("keychain:idle");
  const storage = signal("storage:idle");
  const look = (): void => {
    void Keychain.get(KEYCHAIN_SERVICE, SERVER).then(
      (value) => keychain.set(value === null ? "keychain:absent" : value === TOKEN ? "keychain:present" : "keychain:other"),
      () => keychain.set("keychain:error"),
    );
  };
  const forget = (): void => {
    void Keychain.delete(KEYCHAIN_SERVICE, SERVER).then(
      () => keychain.set("keychain:removed"),
      () => keychain.set("keychain:error"),
    );
    void Storage.removeItem(SETTINGS_KEY).then(
      () => storage.set("storage:removed"),
      () => storage.set("storage:error"),
    );
  };
  return (
    <View class="flex-1 gap-3 bg-sheet p-5">
      <Text testID="keychain">{keychain()}</Text>
      <Text testID="storage">{storage()}</Text>
      <Button testID="look" onPress={look} class="h-11 items-center justify-center">
        <Text>look</Text>
      </Button>
      <Button testID="forget" onPress={forget} class="h-11 items-center justify-center">
        <Text>forget</Text>
      </Button>
    </View>
  );
}

mount(SimCheck);
