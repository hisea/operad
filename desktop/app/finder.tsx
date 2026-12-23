// The panel of Find a note (board WikiFind) and of the list of commands (boards Commands…): a scrim, a dialog with
// one field, the rows below it and a foot that says the keys. The one who opens it binds the keys and draws the rows.
import { Text, token, View, type JSX, type ViewRef } from "nsh";
import { Dialog, Input } from "nsh/base";
import { shadow } from "./raised";
import { Icon } from "./ui";

export function Finder(props: {
  // The start of its test ids.
  readonly testID: string;
  readonly presence: { readonly style: () => Record<string, unknown> };
  // The dialog's name.
  readonly label: string;
  // The field's and the list's name.
  readonly fieldLabel: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
  // At the end of the field: a shortcut, or what is being searched.
  readonly hint: string;
  // The keys of the foot, before "esc".
  readonly foot: JSX.Element;
  readonly inputRef?: (input: ViewRef) => void;
  readonly children: JSX.Element;
}) {
  return (
    // nsh's dialog is a layer of its own, and gives the keyboard back to where it was when it goes. Escape is the
    // opener's key; a press on the scrim closes it.
    <Dialog
      testID={`${props.testID}-dialog`}
      open
      animation="none"
      closeOnEscape={false}
      onOpenChange={() => props.onClose()}
      accessibilityLabel={props.label}
      backdropClass="bg-black/18"
      style={{ boxShadow: shadow("pop"), ...props.presence.style() }}
      class="absolute top-24 w-[560px] self-center rounded-2xl bg-menu p-1.5"
    >
      <View class="mb-1.5 h-11 flex-row items-center gap-2.5 border-b border-edge px-3">
        <Icon name="search" color={token("weak")} />
        <View class="min-w-0 flex-1">
          <Input
            testID={`${props.testID}-input`}
            autoFocus
            ref={(input: ViewRef) => props.inputRef?.(input)}
            accessibilityLabel={props.fieldLabel}
            value={props.value}
            onChange={({ value }) => props.onChange(value)}
            onSubmit={props.onSubmit}
            class="text-(length:--fs-ui-15) text-ink"
          />
        </View>
        <Text class="text-xs text-weak">{props.hint}</Text>
      </View>
      <View role="listbox" accessibilityLabel={props.fieldLabel}>
        {props.children}
      </View>
      <View class="mt-1.5 flex-row gap-4 border-t border-edge px-3 pt-2 pb-1">
        {props.foot}
        <View class="flex-1" />
        <Text class="text-xs text-weak">esc</Text>
      </View>
    </Dialog>
  );
}
