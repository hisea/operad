// What a view test drags with is the app `open` of nsh/test gave it.
interface Drags {
  scroll(selector: string, distance: number): Promise<void>;
}

// Drags a list to its first row, in a view test (`nsh test`).
//
// Since nsh 0.11 a drag keeps what the list moves by meanwhile (longbridge/nsh#6688), as a finger does: a row measured
// on the way up takes its real height, the list keeps its place, and one drag ends that far short of the first row.
// So it is dragged again until the runner refuses because the list is at 0, which also shows that it got there.
//
// Not for a list that reads older rows when it reaches the top: there the next drag would go on into them.
export async function toTop(app: Drags, selector = "id:messages"): Promise<void> {
  await app.scroll(selector, -100_000);
  for (let more = 0; more < 3; more += 1) {
    try {
      await app.scroll(selector, -100_000);
    } catch (error) {
      if (error instanceof Error && error.message.includes("it is at 0 of")) return;
      throw error;
    }
  }
  throw new Error(`${selector} did not reach its first row`);
}
