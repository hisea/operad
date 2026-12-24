import { MENU_ITEM } from "../src/logic/menurow";

// A menu item, in every menu: 8 above and below the text, 10 at its sides.
export const MENU_ITEM_CLASS = "rounded-(--radius-8) px-[calc(var(--u)*10)] py-[calc(var(--u)*8)]";

// The class of a row in the menu of a choice (`Select`): a menu item whose column is one text.
export const CHOICE_ITEM_CLASS = `group justify-center ${MENU_ITEM_CLASS} text-(length:--fs-ui-13) leading-[18px] text-ink ${MENU_ITEM} selected:font-medium`;
