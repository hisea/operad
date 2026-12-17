// A small use of the keychain module, for `nsh test`: it keeps, reads and
// removes a secret by the service and account the app chooses.
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Keychain } from "nsh-keychain";

const SERVICE = "com.example.app";
const ACCOUNT = "http://127.0.0.1:4777";

function App() {
  const token = signal("token: none");

  const show = async (): Promise<void> => {
    const kept = await Keychain.get(SERVICE, ACCOUNT);
    token.set(`token: ${kept ?? "none"}`);
  };

  return (
    <View style={{ flex: 1, gap: 8, padding: 16 }}>
      <Text>{token()}</Text>
      <Text onPress={() => void Keychain.set(SERVICE, ACCOUNT, "t-1").then(show)}>Keep token</Text>
      <Text onPress={() => void Keychain.delete(SERVICE, ACCOUNT).then(show)}>Remove token</Text>
    </View>
  );
}

mount(() => <Window id="main">{App}</Window>);
