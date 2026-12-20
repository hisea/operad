// A choice kept in a file and shown at once: the person's fonts, the interface scale. The file is read when the
// app opens, and the person may change the choice before the read ends. One rule for both:
//
// - Each change is a function of the choice (`chooseFamily`, `chooseSize`, "use the theme's fonts" that gives
//   the empty choice ...). While the read is under way it is applied to what is shown and kept in a list;
//   nothing is written.
// - When the read ends, the list is applied in order to what was read, that is shown, and it is written once.
//   When the read fails, the list is applied to the empty choice.
// - After the read a change is applied, shown and written at once.

export class ChoiceStore<T> {
  private value: T;
  private loading = true;
  private readonly pending: ((choice: T) => T)[] = [];

  constructor(
    private readonly empty: T,
    private readonly read: () => Promise<T>,
    private readonly write: (choice: T) => Promise<void> | void,
    private readonly show: (choice: T) => void,
  ) {
    this.value = empty;
  }

  /** What is shown now. */
  current(): T {
    return this.value;
  }

  /** Reads the file once; changes made meanwhile are laid over what was read, in the order they were made. */
  async load(): Promise<void> {
    let read = this.empty;
    try {
      read = await this.read();
    } catch {
      read = this.empty;
    }
    this.loading = false;
    if (this.pending.length === 0) {
      this.value = read;
      this.show(read);
      return;
    }
    let next = read;
    for (const change of this.pending) next = change(next);
    this.pending.length = 0;
    this.value = next;
    this.show(next);
    await this.write(next);
  }

  /** The person changes the choice: shown at once; written at once, or once the read has ended. */
  change(change: (choice: T) => T): void {
    this.value = change(this.value);
    this.show(this.value);
    if (this.loading) this.pending.push(change);
    else void this.write(this.value);
  }
}
