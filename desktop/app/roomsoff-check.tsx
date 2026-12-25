// The whole app, with the Pixel rooms switch turned off a minute after it opened, for `nsh test` (App.test.tsx): the
// switch stands on the Settings page, so no press on the page Projects turns it.
import "./App";
import { choosePixelRooms } from "./pixelroomchoice";

setTimeout(() => choosePixelRooms(false), 60_000);
