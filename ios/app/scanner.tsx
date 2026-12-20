// The camera in the frame of the board Pair: 300 tall, radius 16, on #1A1A1E, with the four white corners of the board
// (28px, 3px, radius 8, 56px from the sides and 40px from the top and bottom). The picture is the native component
// of nsh-qr; it gives the text of a QR code and nothing else. Without a camera, or when the person does not allow it,
// the frame is not drawn at all.
import { nativeComponent, signal, Text, View, type Signal } from "nsh";
import { Scanner } from "nsh-qr";
import { WORDS } from "../../desktop/src/logic/words";

/** The native camera: it runs while `active`, gives `scan` with the text of a code and `state` when it cannot show. */
const Camera = nativeComponent<{ active: boolean }, { scan: { text: string }; state: { state: string } }>("operad.qr-scanner", {
  props: ["active"],
  events: ["scan", "state"],
});

export type CameraState = "checking" | "ready" | "off";

/** What the camera can do on this phone: asked once, when the page opens (this asks the person for the camera when they were not asked). */
export function cameraState(): Signal<CameraState> {
  const state = signal<CameraState>("checking");
  void Scanner.prepare().then(
    (answer) => state.set(answer === "ready" ? "ready" : "off"),
    () => state.set("off"),
  );
  return state;
}

const CORNER = "absolute size-7 border-white";

/** The camera's frame with its corners, and the line under it. `onRead` hears the text of each code the camera reads. */
export function ScannerFrame(props: { readonly state: Signal<CameraState>; readonly active: () => boolean; readonly onRead: (text: string) => void }) {
  return (
    <View testID="scanner">
      <View testID="scanner-frame" class="relative h-[300px] overflow-hidden" style={{ borderRadius: 16, backgroundColor: "#1A1A1E" }}>
        <Camera
          testID="camera"
          active={props.active()}
          class="absolute inset-0"
          onScan={(read) => props.onRead(read.text)}
          onState={(now) => {
            if (now.state !== "ready") props.state.set("off");
          }}
        />
        <View class={`${CORNER} left-14 top-10 border-l-[3px] border-t-[3px]`} style={{ borderTopLeftRadius: 8 }} />
        <View class={`${CORNER} right-14 top-10 border-r-[3px] border-t-[3px]`} style={{ borderTopRightRadius: 8 }} />
        <View class={`${CORNER} bottom-10 left-14 border-b-[3px] border-l-[3px]`} style={{ borderBottomLeftRadius: 8 }} />
        <View class={`${CORNER} bottom-10 right-14 border-b-[3px] border-r-[3px]`} style={{ borderBottomRightRadius: 8 }} />
      </View>
      <Text testID="scanner-line" class="mt-5 text-base leading-6 text-mid">
        {WORDS.scanLine.split("`").map((part, at) => (at % 2 === 1 ? <Text class="font-mono text-sm text-ink">{part}</Text> : part))}
      </Text>
    </View>
  );
}
