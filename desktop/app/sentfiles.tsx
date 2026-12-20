// The files of a message, under its text: a picture as a small one that opens to the size the message has room for
// (and shrinks again), any other file as its name and size. A picture is made from the bytes the server gives back and
// the attachment's type; while they come, or when they cannot be read, the picture is a file with its name.
import { cleanup, Image, signal, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { Attachment, Message, OperadClient } from "../src/api/operad-api";
import { isPictureType, pictureUrl, sizeText } from "../src/logic/botfield";
import { Icon } from "./ui";

/** The pictures read so far, by the message's file: scrolling back to a message does not read it again. */
const pictures = new Map<string, string>();
const PICTURES_KEPT = 24;

function remember(key: string, url: string): void {
  pictures.delete(key);
  pictures.set(key, url);
  const oldest = pictures.keys().next();
  if (pictures.size > PICTURES_KEPT && oldest.done !== true) pictures.delete(oldest.value);
}

/** A file that is not shown as a picture: its mark, its name and its size. */
function FileLine(props: { readonly testID: string; readonly attachment: Attachment }) {
  return (
    <View testID={props.testID} class="h-10 max-w-full flex-row items-center gap-[calc(var(--u)*8)] self-start rounded-(--radius-12) border border-edge px-[calc(var(--u)*6)]">
      <View class="size-7 shrink-0 items-center justify-center rounded-[7px] bg-fill">
        <Icon name="file" color={token("weak")} size={14} />
      </View>
      <View class="min-w-0 shrink">
        <Text class="max-w-[260px] text-(length:--fs-ui-13) leading-[15px] font-medium text-ink line-clamp-1">{props.attachment.name}</Text>
        <Text class="text-xs leading-[15px] tabular-nums text-weak">{sizeText(props.attachment.size)}</Text>
      </View>
    </View>
  );
}

/** A picture of a message: small, and a press makes it as large as the message allows (at most its own size); another press makes it small. */
function Picture(props: { readonly client: OperadClient; readonly chat: string; readonly message: string; readonly index: number; readonly attachment: Attachment }) {
  const key = `${props.chat}/${props.message}/${props.index}`;
  const source = signal<string | undefined>(pictures.get(key));
  const size = signal<{ readonly width: number; readonly height: number } | undefined>(undefined);
  const large = signal(false);
  const stop = new AbortController();
  cleanup(() => stop.abort());
  if (source() === undefined) {
    void props.client.readMessageFile(props.chat, props.message, String(props.index), stop.signal).then(
      async (response) => {
        const url = pictureUrl(new Uint8Array(await response.arrayBuffer()), props.attachment.type);
        if (url === undefined || stop.signal.aborted) return;
        remember(key, url);
        source.set(url);
      },
      () => undefined,
    );
  }
  const id = `${props.message}:${props.index}`;
  return (
    <View class="max-w-full self-start">
      {() => {
        const src = source();
        if (src === undefined) return <FileLine testID={`file:${id}`} attachment={props.attachment} />;
        const open = large();
        return (
          <BaseButton
            testID={`picture:${id}`}
            accessibilityLabel={props.attachment.name}
            expanded={open}
            onPress={() => large.set(!open)}
            class={`${open ? "w-full" : ""} overflow-hidden rounded-(--radius-12) border border-edge focus-visible:ring-2 focus-visible:ring-now`}
          >
            <Image
              src={src}
              onLoad={({ size: read }) => size.set(read)}
              onError={() => source.set(undefined)}
              class={open ? "w-full" : "h-24 w-40"}
              style={{
                objectFit: open ? "contain" : "cover",
                ...(open ? { aspectRatio: (size()?.width ?? 16) / (size()?.height ?? 10), maxWidth: size()?.width ?? 0 } : {}),
              }}
            />
          </BaseButton>
        );
      }}
    </View>
  );
}

/** The files a message carries, in their order. */
export function SentFiles(props: { readonly client: OperadClient; readonly chat: string; readonly message: Message }) {
  const { attachments } = props.message;
  if (attachments.length === 0) return null;
  return (
    <View testID={`files:${props.message.id}`} class="flex-row flex-wrap items-start gap-[calc(var(--u)*8)]">
      {attachments.map((attachment, index) =>
        attachment.picture ?? isPictureType(attachment.type) ? (
          <Picture client={props.client} chat={props.chat} message={props.message.id} index={index} attachment={attachment} />
        ) : (
          <FileLine testID={`file:${props.message.id}:${index}`} attachment={attachment} />
        ),
      )}
    </View>
  );
}
